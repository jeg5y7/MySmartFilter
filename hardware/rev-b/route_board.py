#!/usr/bin/env python3
"""Grid router for the Rev B board.

Loads the unrouted smartfilter-revb.kicad_pcb produced by generate_board.py,
routes every non-GND net on a 0.2 mm grid (two layers, Dijkstra with via
cost), adds the tracks/vias to the board, fills the GND pours, and saves.
GND itself is carried by the pours. Run with /usr/bin/python3 (needs numpy
+ pcbnew).
"""
import heapq
import json

import numpy as np
import pcbnew
from pcbnew import FromMM, VECTOR2I_MM

G = 0.1          # grid pitch mm
CLEAR = 0.2      # routing clearance mm
VIA_DIA, VIA_DRILL = 0.8, 0.4
X0, Y0 = -50.0, -19.0          # board spans x -50..38 (88 mm), y +/-19
NX, NY = int(88 / G) + 1, int(38 / G) + 1
EDGE_MARGIN = 0.4

PWR_NETS = {"VBUS_IN", "VBUS", "3V3"}
W_PWR, W_SIG = 0.5, 0.3

NET_ORDER = ["VBUS_IN", "VBUS", "3V3", "SDA", "SCL", "EN", "IO0",
             "TXD0", "RXD0", "THERM", "LED2", "LED2_K",
             "GLOW_BJ", "GLOW_GJ", "GLOW_RJ", "GLOW_R", "GLOW_G", "GLOW_B",
             "CC1", "CC2"]

# Pads fanned out by MANUAL_TRACKS in generate_board.py: route to the stub
# end instead of the 0.5 mm-pitch DFN pad (None = already tied, skip).
PSEUDO = {
    ("U3", "1"): (15.9, -15.75),
    ("U3", "4"): (15.9, -14.25),
    ("U3", "5"): (19.175, -13.4),
    ("U3", "6"): None,
    # USB-C: CC nets are fully hand-drawn (stub lands on the resistor pad);
    # VBUS_IN routes from the stub ends.
    ("J1", "A5"): None,
    ("J1", "B5"): None,
    ("R1", "1"): None,
    ("R2", "1"): None,
    ("J1", "A9"): (-43.5, -1.52),
    ("J1", "B9"): (-43.5, 1.52),
    # SHT30 GND family is chained by hand to (23.2, -15.75)
    ("U3", "2"): None,
    ("U3", "7"): None,
    ("U3", "8"): None,
    ("U3", "9"): (23.2, -15.75),
    ("C6", "2"): None,
}


def mm(v):
    return v / 1e6


def cell(x, y):
    return (round((x - X0) / G), round((y - Y0) / G))


def coord(ix, iy):
    return (X0 + ix * G, Y0 + iy * G)


def rect_cells(x0, y0, x1, y1):
    ix0 = max(0, int(np.floor((x0 - X0) / G)))
    iy0 = max(0, int(np.floor((y0 - Y0) / G)))
    ix1 = min(NX - 1, int(np.ceil((x1 - X0) / G)))
    iy1 = min(NY - 1, int(np.ceil((y1 - Y0) / G)))
    return ix0, iy0, ix1, iy1


class Obstacle:
    __slots__ = ("x0", "y0", "x1", "y1", "layers", "net", "kind")

    def __init__(self, x0, y0, x1, y1, layers, net, kind="pad"):
        self.x0, self.y0, self.x1, self.y1 = x0, y0, x1, y1
        self.layers, self.net, self.kind = layers, net, kind


def collect(board):
    obstacles = []
    pads_by_net = {}
    for fp in board.GetFootprints():
        for pad in fp.Pads():
            bb = pad.GetBoundingBox()
            x0, y0, x1, y1 = mm(bb.GetLeft()), mm(bb.GetTop()), mm(bb.GetRight()), mm(bb.GetBottom())
            onF = pad.IsOnLayer(pcbnew.F_Cu)
            onB = pad.IsOnLayer(pcbnew.B_Cu)
            if pad.HasHole():
                onF = onB = True
            layers = "FB" if (onF and onB) else ("F" if onF else "B")
            net = pad.GetNetname()
            obstacles.append(Obstacle(x0, y0, x1, y1, layers, net))
            if net:
                key = (fp.GetReference(), str(pad.GetNumber()))
                px, py = mm(pad.GetPosition().x), mm(pad.GetPosition().y)
                if key in PSEUDO:
                    if PSEUDO[key] is None:
                        continue
                    px, py = PSEUDO[key]
                    x0, y0 = px - 0.15, py - 0.15
                    x1, y1 = px + 0.15, py + 0.15
                    layers = "F"
                pads_by_net.setdefault(net, []).append(
                    (key, px, py, x0, y0, x1, y1, layers))
        for z in fp.Zones():
            if z.GetIsRuleArea():
                bb = z.GetBoundingBox()
                lay = ("F" if z.IsOnLayer(pcbnew.F_Cu) else "") + \
                      ("B" if z.IsOnLayer(pcbnew.B_Cu) else "")
                obstacles.append(Obstacle(mm(bb.GetLeft()), mm(bb.GetTop()),
                                          mm(bb.GetRight()), mm(bb.GetBottom()),
                                          lay or "FB", "__KEEPOUT__"))
    for t in board.Tracks():
        if t.GetClass() == "PCB_VIA":
            x, y = mm(t.GetPosition().x), mm(t.GetPosition().y)
            r = mm(t.GetWidth()) / 2
            obstacles.append(Obstacle(x - r, y - r, x + r, y + r, "FB",
                                      t.GetNetname(), "cu"))
            continue
        if t.GetClass() != "PCB_TRACK":
            continue
        a, b = t.GetStart(), t.GetEnd()
        hw = mm(t.GetWidth()) / 2
        lay = "F" if t.GetLayer() == pcbnew.F_Cu else "B"
        obstacles.append(Obstacle(min(mm(a.x), mm(b.x)) - hw,
                                  min(mm(a.y), mm(b.y)) - hw,
                                  max(mm(a.x), mm(b.x)) + hw,
                                  max(mm(a.y), mm(b.y)) + hw,
                                  lay, t.GetNetname(), "cu"))
    for z in board.Zones():
        if z.GetIsRuleArea():
            bb = z.GetBoundingBox()
            lay = ("F" if z.IsOnLayer(pcbnew.F_Cu) else "") + \
                  ("B" if z.IsOnLayer(pcbnew.B_Cu) else "")
            obstacles.append(Obstacle(mm(bb.GetLeft()), mm(bb.GetTop()),
                                      mm(bb.GetRight()), mm(bb.GetBottom()),
                                      lay or "FB", "__KEEPOUT__"))
    return obstacles, pads_by_net


def build_grids(obstacles, net, hw):
    """Boolean blocked grids (F, B) for routing `net` at half-width hw."""
    blocked = {"F": np.zeros((NX, NY), bool), "B": np.zeros((NX, NY), bool)}
    infl = CLEAR + hw
    for ob in obstacles:
        if ob.net == net:
            continue
        ix0, iy0, ix1, iy1 = rect_cells(ob.x0 - infl, ob.y0 - infl,
                                        ob.x1 + infl, ob.y1 + infl)
        for lay in ob.layers:
            if lay in blocked:
                blocked[lay][ix0:ix1 + 1, iy0:iy1 + 1] = True
    m = int(np.ceil((EDGE_MARGIN + hw) / G))
    for b in blocked.values():
        b[:m, :] = True
        b[-m:, :] = True
        b[:, :m] = True
        b[:, -m:] = True
    return blocked


def unblock_own_pads(blocked, pads, hw):
    for (_, px, py, x0, y0, x1, y1, layers) in pads:
        shrink = hw
        ix0, iy0, ix1, iy1 = rect_cells(x0 + shrink, y0 + shrink,
                                        x1 - shrink, y1 - shrink)
        cx, cy = cell(px, py)
        for lay in layers:
            if lay in blocked:
                blocked[lay][min(ix0, cx):max(ix1, cx) + 1,
                             min(iy0, cy):max(iy1, cy) + 1] = False


def dijkstra(blocked, via_ok, starts, targets):
    """starts/targets: sets of (layer, ix, iy). Returns path list or None."""
    INF = np.iinfo(np.int32).max
    dist = {"F": np.full((NX, NY), INF, np.int32),
            "B": np.full((NX, NY), INF, np.int32)}
    prev = {}
    pq = []
    for (lay, ix, iy) in starts:
        if not blocked[lay][ix, iy]:
            dist[lay][ix, iy] = 0
            heapq.heappush(pq, (0, lay, ix, iy))
    tset = targets
    end = None
    while pq:
        d, lay, ix, iy = heapq.heappop(pq)
        if d > dist[lay][ix, iy]:
            continue
        if (lay, ix, iy) in tset:
            end = (lay, ix, iy)
            break
        for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            jx, jy = ix + dx, iy + dy
            if 0 <= jx < NX and 0 <= jy < NY and not blocked[lay][jx, jy]:
                nd = d + 1
                if nd < dist[lay][jx, jy]:
                    dist[lay][jx, jy] = nd
                    prev[(lay, jx, jy)] = (lay, ix, iy)
                    heapq.heappush(pq, (nd, lay, jx, jy))
        other = "B" if lay == "F" else "F"
        if not blocked[other][ix, iy] and not via_ok["F"][ix, iy] \
           and not via_ok["B"][ix, iy]:
            nd = d + 50
            if nd < dist[other][ix, iy]:
                dist[other][ix, iy] = nd
                prev[(other, ix, iy)] = (lay, ix, iy)
                heapq.heappush(pq, (nd, other, ix, iy))
    if end is None:
        return None
    path = [end]
    while path[-1] in prev:
        path.append(prev[path[-1]])
    path.reverse()
    return path


def path_to_geometry(path):
    """Collapse grid path into segments [(layer,(x0,y0),(x1,y1))] + vias."""
    segs, vias = [], []
    i = 0
    while i < len(path) - 1:
        (l0, x0, y0) = path[i]
        (l1, x1, y1) = path[i + 1]
        if l0 != l1:
            vias.append(coord(x0, y0))
            i += 1
            continue
        j = i + 1
        dx, dy = x1 - x0, y1 - y0
        while j + 1 < len(path):
            (l2, x2, y2) = path[j + 1]
            if l2 != l0 or (x2 - path[j][1], y2 - path[j][2]) != (dx, dy):
                break
            j += 1
        segs.append((l0, coord(x0, y0), coord(path[j][1], path[j][2])))
        i = j
    return segs, vias


def route_all(board, order):
    obstacles, pads_by_net = collect(board)
    all_segs, all_vias = [], []
    failures = []
    for netname in order:
        pads = pads_by_net.get(netname, [])
        if len(pads) < 2:
            continue
        hw = (W_PWR if netname in PWR_NETS else W_SIG) / 2
        width = W_PWR if netname in PWR_NETS else W_SIG
        blocked = build_grids(obstacles, netname, hw)
        # Vias must clear even this net's own pads (no via-on-SMD-pad), so
        # own pads are NOT unblocked in the via grid.
        via_grid = build_grids(obstacles, netname, VIA_DIA / 2)
        for ob in obstacles:
            if ob.net == netname and ob.kind == "pad":
                infl = VIA_DIA / 2 + 0.05
                ix0, iy0, ix1, iy1 = rect_cells(ob.x0 - infl, ob.y0 - infl,
                                                ob.x1 + infl, ob.y1 + infl)
                for lay in ob.layers:
                    if lay in via_grid:
                        via_grid[lay][ix0:ix1 + 1, iy0:iy1 + 1] = True
        unblock_own_pads(blocked, pads, hw)
        # order pads west->east; first pad seeds the claimed set
        pads = sorted(pads, key=lambda p: p[1])
        claimed = set()
        (key, px, py, *_), layers0 = pads[0][:3] + (None,), pads[0][7]
        c0 = cell(px, py)
        for lay in (layers0 if layers0 != "FB" else "FB"):
            claimed.add((lay, c0[0], c0[1]))
        for p in pads[1:]:
            (key, px, py, x0, y0, x1, y1, layers) = p
            c = cell(px, py)
            starts = {(lay, c[0], c[1]) for lay in layers}
            path = dijkstra(blocked, via_grid, starts, claimed)
            if path is None:
                failures.append((netname, key))
                continue
            segs, vias = path_to_geometry(path)
            # stub from true pad center to snapped start
            sx, sy = coord(path[0][1], path[0][2])
            if abs(sx - px) > 1e-6 or abs(sy - py) > 1e-6:
                segs.insert(0, (path[0][0], (px, py), (sx, sy)))
            exl, (exx, exy) = path[-1][0], coord(path[-1][1], path[-1][2])
            all_segs += [(netname, width) + s for s in segs]
            all_vias += [(netname,) + (v,) for v in vias]
            # claim the path for later pads of this net + as obstacle rects
            for (lay, ix, iy) in path:
                claimed.add((lay, ix, iy))
            for (lay, (ax, ay), (bx, by)) in segs:
                obstacles.append(
                    Obstacle(min(ax, bx) - hw, min(ay, by) - hw,
                             max(ax, bx) + hw, max(ay, by) + hw,
                             lay, netname, "cu"))
            for (vx, vy) in vias:
                obstacles.append(Obstacle(vx - VIA_DIA / 2, vy - VIA_DIA / 2,
                                          vx + VIA_DIA / 2, vy + VIA_DIA / 2,
                                          "FB", netname, "cu"))

    # GND stitching vias: tie F pour islands to the B plane. One via near
    # every SMD GND pad (and the SHT30 fanout stubs), wherever a via fits.
    via_grid = build_grids(obstacles, "GND", VIA_DIA / 2)
    for ob in obstacles:
        if ob.net == "GND" and ob.kind == "pad":
            # THT pads need hole-to-hole spacing from the via drill too
            infl = VIA_DIA / 2 + (0.3 if ob.layers == "FB" else 0.05)
            ix0, iy0, ix1, iy1 = rect_cells(ob.x0 - infl, ob.y0 - infl,
                                            ob.x1 + infl, ob.y1 + infl)
            for lay in ob.layers:
                if lay in via_grid:
                    via_grid[lay][ix0:ix1 + 1, iy0:iy1 + 1] = True
    stitch_targets = [(p[1], p[2]) for p in pads_by_net.get("GND", [])
                      if p[7] != "FB"]
    stitch_targets += [(15.45, -15.25), (20.35, -15.5), (18.0, -12.8)]
    placed = []
    for (px, py) in stitch_targets:
        if any((px - vx) ** 2 + (py - vy) ** 2 < 2.5 ** 2 for vx, vy in placed):
            continue
        for (dx, dy) in [(1.1, 0), (-1.1, 0), (0, 1.1), (0, -1.1),
                         (0.9, 0.9), (-0.9, 0.9), (0.9, -0.9), (-0.9, -0.9),
                         (1.6, 0), (-1.6, 0), (0, 1.6), (0, -1.6)]:
            ix, iy = cell(px + dx, py + dy)
            if 0 <= ix < NX and 0 <= iy < NY and \
               not via_grid["F"][ix, iy] and not via_grid["B"][ix, iy]:
                vx, vy = coord(ix, iy)
                placed.append((vx, vy))
                all_vias.append(("GND", (vx, vy)))
                infl = CLEAR + VIA_DIA / 2
                jx0, jy0, jx1, jy1 = rect_cells(vx - infl, vy - infl,
                                                vx + infl, vy + infl)
                for g in via_grid.values():
                    g[jx0:jx1 + 1, jy0:jy1 + 1] = True
                break
    print(f"placed {len(placed)} GND stitching vias")

    return failures, all_segs, all_vias


def main():
    board = pcbnew.LoadBoard("smartfilter-revb.kicad_pcb")
    nets = {n.GetNetname(): n for n in board.GetNetsByName().values()
            if n.GetNetname()}

    # Retry loop: nets that fail get first pick of the board next attempt.
    order = list(NET_ORDER)
    for attempt in range(8):
        failures, all_segs, all_vias = route_all(board, order)
        print(f"attempt {attempt}: {len(failures)} failures "
              f"({len(all_segs)} segs, {len(all_vias)} vias)")
        if not failures:
            break
        failed_nets = []
        for (n, _) in failures:
            if n not in failed_nets:
                failed_nets.append(n)
        order = failed_nets + [n for n in order if n not in failed_nets]
        print("  retrying with order head:", failed_nets)

    if failures:
        print("ROUTING FAILURES:", failures)
    print(f"routed {len(all_segs)} segments, {len(all_vias)} vias")

    for (netname, width, lay, (ax, ay), (bx, by)) in all_segs:
        tr = pcbnew.PCB_TRACK(board)
        tr.SetStart(VECTOR2I_MM(ax, ay))
        tr.SetEnd(VECTOR2I_MM(bx, by))
        tr.SetWidth(FromMM(width))
        tr.SetLayer(pcbnew.F_Cu if lay == "F" else pcbnew.B_Cu)
        tr.SetNet(nets[netname])
        board.Add(tr)
    for (netname, (vx, vy)) in all_vias:
        v = pcbnew.PCB_VIA(board)
        v.SetPosition(VECTOR2I_MM(vx, vy))
        v.SetDrill(FromMM(VIA_DRILL))
        v.SetWidth(FromMM(VIA_DIA))
        v.SetLayerPair(pcbnew.F_Cu, pcbnew.B_Cu)
        v.SetNet(nets[netname])
        board.Add(v)

    heal_islands(board, nets)
    pcbnew.SaveBoard("smartfilter-revb.kicad_pcb", board)
    print("saved routed board")
    return 1 if failures else 0


def heal_islands(board, nets, max_passes=4):
    """Fill pours; where an F-pour island holds GND pads but no via/THT
    anchor (or a GND SMD pad ends up in no pour at all), route a GND track
    from it into the main pour and refill."""
    for _ in range(max_passes):
        pcbnew.ZONE_FILLER(board).Fill(board.Zones())
        zoneF = [z for z in board.Zones()
                 if not z.GetIsRuleArea() and z.GetLayer() == pcbnew.F_Cu][0]
        polys = zoneF.GetFilledPolysList(pcbnew.F_Cu)
        outlines = [polys.Outline(i) for i in range(polys.OutlineCount())]
        if not outlines:
            return
        areas = [abs(o.Area()) for o in outlines]
        main_i = areas.index(max(areas))
        gpads, anchors = [], []
        for fp in board.GetFootprints():
            for pad in fp.Pads():
                if pad.GetNetname() == "GND":
                    p = pad.GetPosition()
                    (anchors if pad.HasHole() else gpads).append((p.x, p.y))
        for t in board.Tracks():
            if t.GetClass() == "PCB_VIA" and t.GetNetname() == "GND":
                p = t.GetPosition()
                anchors.append((p.x, p.y))
        stranded = []
        claimed_pads = set()
        for i, o in enumerate(outlines):
            if i == main_i:
                continue
            pin = [g for g in gpads if o.PointInside(pcbnew.VECTOR2I(*g))]
            claimed_pads.update(pin)
            if pin and not any(o.PointInside(pcbnew.VECTOR2I(*a))
                               for a in anchors):
                stranded.append(pin[0])
        mo = outlines[main_i]
        for g in gpads:
            if g not in claimed_pads and not mo.PointInside(pcbnew.VECTOR2I(*g)):
                stranded.append(g)
        if not stranded:
            print("pour islands healed")
            return
        print(f"healing {len(stranded)} stranded GND spot(s)")
        obstacles, pads_by_net = collect(board)
        blocked = build_grids(obstacles, "GND", 0.15)
        via_grid = build_grids(obstacles, "GND", VIA_DIA / 2)
        unblock_own_pads(blocked, pads_by_net.get("GND", []), 0.15)
        bb = mo.BBox()
        targets = set()
        jx0, jy0, jx1, jy1 = rect_cells(mm(bb.GetLeft()), mm(bb.GetTop()),
                                        mm(bb.GetRight()), mm(bb.GetBottom()))
        for ix in range(jx0, jx1 + 1, 3):
            for iy in range(jy0, jy1 + 1, 3):
                if not blocked["F"][ix, iy]:
                    x, y = coord(ix, iy)
                    if mo.PointInside(pcbnew.VECTOR2I(FromMM(x), FromMM(y))):
                        targets.add(("F", ix, iy))
        progress = False
        for (gx, gy) in stranded:
            c = cell(mm(gx), mm(gy))
            path = dijkstra(blocked, via_grid, {("F", c[0], c[1])}, targets)
            if path is None:
                print(f"  could not heal island at "
                      f"({mm(gx):.1f}, {mm(gy):.1f})")
                continue
            segs, vias = path_to_geometry(path)
            sx, sy = coord(path[0][1], path[0][2])
            if abs(sx - mm(gx)) > 1e-6 or abs(sy - mm(gy)) > 1e-6:
                segs.insert(0, (path[0][0], (mm(gx), mm(gy)), (sx, sy)))
            for (lay, a, b) in segs:
                tr = pcbnew.PCB_TRACK(board)
                tr.SetStart(VECTOR2I_MM(*a))
                tr.SetEnd(VECTOR2I_MM(*b))
                tr.SetWidth(FromMM(0.3))
                tr.SetLayer(pcbnew.F_Cu if lay == "F" else pcbnew.B_Cu)
                tr.SetNet(nets["GND"])
                board.Add(tr)
            for (vx, vy) in vias:
                v = pcbnew.PCB_VIA(board)
                v.SetPosition(VECTOR2I_MM(vx, vy))
                v.SetDrill(FromMM(VIA_DRILL))
                v.SetWidth(FromMM(VIA_DIA))
                v.SetLayerPair(pcbnew.F_Cu, pcbnew.B_Cu)
                v.SetNet(nets["GND"])
                board.Add(v)
            progress = True
        if not progress:
            return
    pcbnew.ZONE_FILLER(board).Fill(board.Zones())


if __name__ == "__main__":
    raise SystemExit(main())
