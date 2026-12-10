#!/usr/bin/env python3
"""SDP810 sensor carrier board (Rev B.1) — makes final assembly solder-free.

The SDP810 wave/hand-solders onto this tiny board (a normal THT job for any
assembler), which carries a latching JST-PH jack. The unit's sensor link
then becomes an off-the-shelf double-ended JST-PH 4-wire jumper (1:1 /
same-side type): plug into J5 on the main board, plug into J6 here, done.

Mechanics: the carrier rides the sensor's back (pin face). The sensor's
locating pegs index into the footprint's peg holes; the two M2 screws pass
through the carrier's clearance holes, through the sensor's own screw
channels, into the enclosure wall pads (use M2 x 18 instead of x 16).
Barbs face away, through the end wall, exactly as in the Rev B enclosure —
no enclosure change.

Pinout: J6 pins 1-4 = SCL, VDD, GND, SDA — identical order to J5 on the
main board, so a straight-through (same-side crimped) PH-PH assembly maps
1:1. Do NOT use a "crossed" assembly.

Run with /usr/bin/python3 (KiCad 7 pcbnew). Outputs carrier-sdp810.kicad_pcb.
"""
import pcbnew
from pcbnew import VECTOR2I_MM, FromMM

W = 30.0                      # outline width; origin at sensor center
TOP, BOT = -13.2, 10.5        # asymmetric outline: sensor up top, jack below
SENSOR_AT = (0.0, -3.0)
JACK_AT = (-3.0, 7.0)         # pin1 lands at x=-3: pins align with sensor's

NETS = {
    "SCL": [("U1", "1"), ("J6", "1")],
    "VDD": [("U1", "2"), ("J6", "2")],
    "GND": [("U1", "3"), ("J6", "3")],
    "SDA": [("U1", "4"), ("J6", "4")],
}


def build():
    board = pcbnew.CreateEmptyBoard()
    ds = board.GetDesignSettings()
    ds.m_CopperEdgeClearance = FromMM(0.3)

    w2 = W / 2
    corners = [(-w2, TOP), (w2, TOP), (w2, BOT), (-w2, BOT)]
    for i in range(4):
        seg = pcbnew.PCB_SHAPE(board)
        seg.SetShape(pcbnew.SHAPE_T_SEGMENT)
        seg.SetStart(VECTOR2I_MM(*corners[i]))
        seg.SetEnd(VECTOR2I_MM(*corners[(i + 1) % 4]))
        seg.SetLayer(pcbnew.Edge_Cuts)
        seg.SetWidth(FromMM(0.1))
        board.Add(seg)

    netmap = {}
    for name in NETS:
        n = pcbnew.NETINFO_ITEM(board, name)
        board.Add(n)
        netmap[name] = n
    pad_net = {(r, p): n for n, pins in NETS.items() for (r, p) in pins}

    u1 = pcbnew.FootprintLoad("monitor.pretty", "SDP810_Tube")
    u1.SetReference("U1")
    u1.SetValue("SDP810-500Pa")
    u1.SetPosition(VECTOR2I_MM(*SENSOR_AT))
    board.Add(u1)

    # The jack lives on the BACK face (B side): the front face holds the
    # sensor and sits 4.6 mm from the wall — no room for a connector there.
    # Back-side mounting also un-mirrors the pin order relative to the
    # sensor pins, so the four traces run without crossings.
    j6 = pcbnew.FootprintLoad(
        "/usr/share/kicad/footprints/Connector_JST.pretty",
        "JST_PH_S4B-PH-K_1x04_P2.00mm_Horizontal")
    j6.SetReference("J6")
    j6.SetValue("TO J5")
    board.Add(j6)
    j6.Flip(VECTOR2I_MM(0, 0), False)
    j6.SetPosition(VECTOR2I_MM(*JACK_AT))
    # after the vertical flip the wire entry already faces the bottom edge
    print("J6 layer:", j6.GetLayerName())

    for fp in board.GetFootprints():
        for pad in fp.Pads():
            key = (fp.GetReference(), str(pad.GetNumber()))
            if key in pad_net:
                pad.SetNet(netmap[pad_net[key]])

    # Tracks: sensor pins at y = -3+2.75 = -0.25, x -3/-1/+1/+3 (SCL,VDD,GND,SDA)
    # J6 at (1.5,7) rot180: pin1 at x 1.5-? — set after measuring; routed below
    # with simple verticals + jogs. Jack pin pitch 2.0.
    j6pins = {str(p.GetNumber()): (p.GetPosition().x / 1e6, p.GetPosition().y / 1e6)
              for p in j6.Pads() if str(p.GetNumber()) in "1234"}
    u1pins = {str(p.GetNumber()): (p.GetPosition().x / 1e6, p.GetPosition().y / 1e6)
              for p in u1.Pads() if str(p.GetNumber()) in "1234"}

    def track(net, pts, width=0.5, layer=pcbnew.F_Cu):
        for a, b in zip(pts, pts[1:]):
            t = pcbnew.PCB_TRACK(board)
            t.SetStart(VECTOR2I_MM(*a))
            t.SetEnd(VECTOR2I_MM(*b))
            t.SetWidth(FromMM(width))
            t.SetLayer(layer)
            t.SetNet(netmap[net])
            board.Add(t)

    # route each sensor pin straight down, then jog to its jack pin at a
    # staggered y so paths never cross (pin order is identical on both)
    for num, net in [("1", "SCL"), ("2", "VDD"), ("3", "GND"), ("4", "SDA")]:
        sx, sy = u1pins[num]
        jx, jy = j6pins[num]
        track(net, [(sx, sy), (sx, 2.0), (jx, 5.0), (jx, jy)])

    # B.Cu GND pour for a little shielding/stiffness
    z = pcbnew.ZONE(board)
    z.SetLayer(pcbnew.B_Cu)
    z.SetNet(netmap["GND"])
    z.SetPadConnection(pcbnew.ZONE_CONNECTION_FULL)
    z.SetLocalClearance(FromMM(0.3))
    z.SetMinThickness(FromMM(0.25))
    ol = z.Outline()
    ol.NewOutline()
    for px, py in [(-w2 + .3, TOP + .3), (w2 - .3, TOP + .3),
                   (w2 - .3, BOT - .3), (-w2 + .3, BOT - .3)]:
        ol.Append(FromMM(px), FromMM(py))
    board.Add(z)
    # GND pin needs the pour: add a via next to the GND track on F? GND is
    # routed on F; tie pour with one via on the GND run.
    v = pcbnew.PCB_VIA(board)
    v.SetPosition(VECTOR2I_MM(u1pins["3"][0], 1.2))
    v.SetDrill(FromMM(0.4))
    v.SetWidth(FromMM(0.8))
    v.SetLayerPair(pcbnew.F_Cu, pcbnew.B_Cu)
    v.SetNet(netmap["GND"])
    board.Add(v)

    t = pcbnew.PCB_TEXT(board)
    t.SetText("SDP810 carrier · to J5")
    t.SetPosition(VECTOR2I_MM(8.8, -5))
    t.SetLayer(pcbnew.F_SilkS)
    t.SetTextSize(pcbnew.VECTOR2I(FromMM(1.1), FromMM(1.1)))
    t.SetTextThickness(FromMM(0.2))
    board.Add(t)

    pcbnew.SaveBoard("carrier-sdp810.kicad_pcb", board)
    board = pcbnew.LoadBoard("carrier-sdp810.kicad_pcb")
    pcbnew.ZONE_FILLER(board).Fill(board.Zones())
    pcbnew.SaveBoard("carrier-sdp810.kicad_pcb", board)
    print("wrote carrier-sdp810.kicad_pcb")
    print("J6 pins:", j6pins)
    print("U1 pins:", u1pins)


if __name__ == "__main__":
    build()
