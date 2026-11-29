#!/usr/bin/env python3
"""Rev B monitor board generator.

Builds smartfilter-revb.kicad_pcb with KiCad 7's pcbnew Python API from the
SPEC table below (the same table drives the schematic generator), then fills
the GND pours. Run DRC + renders afterwards:

    python3 generate_board.py            # writes the .kicad_pcb
    python3 run_drc.py                   # DRC report
    kicad-cli pcb export svg ...         # visual check

Positions in mm, origin at board center, +y down (KiCad convention).
"""
import json
import sys

import pcbnew
from pcbnew import VECTOR2I_MM, FromMM

SYS_FP = "/usr/share/kicad/footprints"
LOCAL_FP = "monitor.pretty"

# Asymmetric outline keeps every placement coordinate stable from the
# 100 mm revision: the right 12 mm (the old on-board sensor bay) is cut off,
# freeing enclosure length for the wall-mounted SDP810 + tube couplings.
X_MIN, X_MAX, BOARD_H = -50, 38, 38
EDGE = 0.05  # edge-cut line half-width fudge for outline coords

# ---------------------------------------------------------------------------
# Netlist (net name -> list of (ref, pad_number))
# ---------------------------------------------------------------------------
NETS = {
    "VBUS_IN": [("J1", "A9"), ("J1", "B9"), ("F1", "1")],
    "VBUS": [("F1", "2"), ("U2", "3"), ("C1", "1")],
    "3V3": [("U2", "2"), ("C2", "1"), ("C3", "1"), ("C5", "1"),
            ("U1", "2"), ("R3", "1"), ("R4", "1"), ("R5", "1"), ("R6", "1"),
            ("R10", "1"), ("U3", "5"), ("C6", "1"), ("J5", "2"), ("J2", "1")],
    "GND": [("J1", "A12"), ("J1", "B12"), ("J1", "S1"), ("U2", "1"),
            ("C1", "2"), ("C2", "2"), ("C3", "2"), ("C4", "2"), ("C5", "2"),
            ("C6", "2"), ("C7", "2"),
            ("U1", "1"), ("U1", "15"), ("U1", "38"), ("U1", "39"),
            ("U3", "2"), ("U3", "8"), ("U3", "9"),  # ADDR low, VSS, EP
            ("J5", "3"), ("D1", "1"), ("J3", "4"), ("J4", "2"),  # D1.1 = cathode
            ("SW1", "2"), ("SW2", "2"), ("R1", "2"), ("R2", "2"),
            ("J2", "2"), ("MH1", "1"), ("MH2", "1"), ("MH3", "1"), ("MH4", "1")],
    "CC1": [("J1", "A5"), ("R1", "1")],  # R1/R2 5.1k pulldowns -> charger enables VBUS
    "CC2": [("J1", "B5"), ("R2", "1")],
    "EN": [("U1", "3"), ("R5", "2"), ("C7", "1"), ("SW1", "1"), ("J2", "3")],
    "IO0": [("U1", "25"), ("R6", "2"), ("SW2", "1"), ("J2", "4")],
    "RXD0": [("U1", "34"), ("J2", "5")],
    "TXD0": [("U1", "35"), ("J2", "6")],
    "SDA": [("U1", "33"), ("R3", "2"), ("U3", "1"), ("J5", "4")],
    "SCL": [("U1", "36"), ("R4", "2"), ("U3", "4"), ("J5", "1")],
    "SHT_NRST": [("U3", "6"), ("C6_nc", "x")],  # placeholder, replaced below
    "LED2": [("U1", "24"), ("R11", "1")],
    "LED2_K": [("R11", "2"), ("D1", "2")],  # resistor into the anode
    "GLOW_R": [("U1", "10"), ("R7", "1")],
    "GLOW_G": [("U1", "11"), ("R8", "1")],
    "GLOW_B": [("U1", "12"), ("R9", "1")],
    "GLOW_RJ": [("R7", "2"), ("J3", "1")],
    "GLOW_GJ": [("R8", "2"), ("J3", "2")],
    "GLOW_BJ": [("R9", "2"), ("J3", "3")],
    "THERM": [("U1", "6"), ("R10", "2"), ("J4", "1")],
}
# SHT30 nRESET just ties high; ALERT (pin 3) left floating; pin 7 (R) to GND
NETS["3V3"].append(("U3", "6"))
NETS["GND"].append(("U3", "7"))
del NETS["SHT_NRST"]

# ---------------------------------------------------------------------------
# Parts: ref -> (library, footprint, value, (x, y), rotation_deg)
# ---------------------------------------------------------------------------
PARTS = {
    "J1": ("Connector_USB", "USB_C_Receptacle_GCT_USB4125-xx-x_6P_TopMnt_Horizontal",
           "USB4125-GF-A", (-45.9, 0), 90),
    "F1": ("Fuse", "Fuse_1206_3216Metric", "MF-MSMF075", (-40, -7), 0),
    # CC pulldowns sit in line with their hand-drawn escape stubs from J1
    "R1": ("Resistor_SMD", "R_0603_1608Metric", "5.1k", (-39.2, 0.95), 0),
    "R2": ("Resistor_SMD", "R_0603_1608Metric", "5.1k", (-39.2, -0.95), 0),
    "U2": ("Package_TO_SOT_SMD", "SOT-223-3_TabPin2", "AMS1117-3.3", (-33.1, 4), 0),
    "C1": ("Capacitor_SMD", "C_0805_2012Metric", "22uF", (-41, 4), 90),
    "C2": ("Capacitor_SMD", "C_0805_2012Metric", "22uF", (-27.2, 4), 90),
    "C3": ("Capacitor_SMD", "C_0805_2012Metric", "22uF", (-21, -10), 90),
    "C4": ("Capacitor_SMD", "C_0603_1608Metric", "100nF", (-23.5, -10), 90),
    # rot 0 = antenna toward -y (top edge); the stock footprint carries its
    # own antenna keepout rule area, which must land ON the top edge strip
    "U1": ("RF_Module", "ESP32-WROOM-32D", "ESP32-WROOM-32E-N4", (-9, -3.5), 0),
    "R5": ("Resistor_SMD", "R_0603_1608Metric", "10k", (-24, 8), 0),
    "C7": ("Capacitor_SMD", "C_0603_1608Metric", "100nF", (-24, 10.5), 0),
    "R6": ("Resistor_SMD", "R_0603_1608Metric", "10k", (-24, 13), 0),
    "SW1": ("Button_Switch_SMD", "SW_SPST_PTS645", "EN", (-33, 11.4), 0),
    "SW2": ("Button_Switch_SMD", "SW_SPST_PTS645", "BOOT", (-14, 11.5), 0),
    "J2": ("Connector_PinHeader_2.54mm", "PinHeader_1x06_P2.54mm_Vertical",
           "PROG", (-35, 17), 90),
    "R11": ("Resistor_SMD", "R_0603_1608Metric", "220", (2, -1), 90),
    "D1": ("LED_SMD", "LED_0805_2012Metric", "LED_GREEN", (2, -5), 90),
    "R3": ("Resistor_SMD", "R_0603_1608Metric", "10k", (6, 2), 90),
    "R4": ("Resistor_SMD", "R_0603_1608Metric", "10k", (8.5, 2), 90),
    "U3": ("Sensor_Humidity", "Sensirion_DFN-8-1EP_2.5x2.5mm_P0.5mm_EP1.1x1.7mm",
           "SHT30-DIS-B", (18, -15), 0),
    "C6": ("Capacitor_SMD", "C_0603_1608Metric", "100nF", (21.5, -15), 90),
    "R7": ("Resistor_SMD", "R_0603_1608Metric", "220", (-2, 9), 90),
    "R8": ("Resistor_SMD", "R_0603_1608Metric", "220", (0.5, 9), 90),
    "R9": ("Resistor_SMD", "R_0603_1608Metric", "220", (3, 9), 90),
    "J3": ("Connector_JST", "JST_PH_B4B-PH-K_1x04_P2.00mm_Vertical", "GLOW", (1, 15), 0),
    "J4": ("Connector_JST", "JST_PH_B2B-PH-K_1x02_P2.00mm_Vertical", "THERM", (13, 15), 0),
    "R10": ("Resistor_SMD", "R_0603_1608Metric", "10k", (13, 10), 0),
    "C5": ("Capacitor_SMD", "C_0603_1608Metric", "100nF", (-21, -6.5), 90),
    # SDP810 pigtail jack: latching JST-PH, wire entry toward the board end
    # where the wall-mounted sensor sits. Pins 1-4 = SCL, VDD, GND, SDA
    # (the sensor's own left-to-right pin order).
    "J5": ("Connector_JST", "JST_PH_S4B-PH-K_1x04_P2.00mm_Horizontal",
           "SDP810", (33.5, 3), 90),
    "MH1": ("MountingHole", "MountingHole_3.2mm_M3", "MH", (-46, -14.5), 0),
    "MH2": ("MountingHole", "MountingHole_3.2mm_M3", "MH", (-46, 14.5), 0),
    "MH3": ("MountingHole", "MountingHole_3.2mm_M3", "MH", (34, -14.5), 0),
    "MH4": ("MountingHole", "MountingHole_3.2mm_M3", "MH", (34, 14.5), 0),
}

# Hand-drawn copper the grid router can't do: escape stubs + ties for the
# 0.5 mm-pitch SHT30 DFN (U3). The router (route_board.py) treats stub ends
# as the pads' routing points. All F.Cu.
MANUAL_TRACKS = [
    # net, width, (x0, y0), (x1, y1)
    ("SDA", 0.25, (16.825, -15.75), (15.9, -15.75)),   # U3.1 escape west
    ("SCL", 0.25, (16.825, -14.25), (15.9, -14.25)),   # U3.4 escape west
    ("3V3", 0.25, (19.175, -14.25), (19.175, -13.4)),  # U3.5 escape north
    ("3V3", 0.25, (19.175, -14.25), (19.9, -14.25)),   # tie 5-6 (nRESET high)
    ("3V3", 0.25, (19.9, -14.25), (19.9, -14.75)),
    ("3V3", 0.25, (19.9, -14.75), (19.175, -14.75)),
    # U3.2 ADDR -> GND: west escape, then north through the gap between the
    # WROOM antenna keepout (x<=15) and the SDP810 courtyard (y>=-9.5),
    # ending in open pour territory.
    ("GND", 0.25, (16.825, -15.25), (15.35, -15.25)),
    ("GND", 0.25, (15.35, -15.25), (15.35, -10.3)),
    ("GND", 0.25, (15.35, -10.3), (23.5, -10.3)),
    ("GND", 0.25, (19.175, -15.25), (19.9, -15.25)),   # U3.7 R escape
    ("GND", 0.25, (19.175, -15.75), (19.9, -15.75)),   # U3.8 VSS escape
    ("GND", 0.25, (19.9, -15.25), (19.9, -15.75)),     # tie 7-8
    ("GND", 0.25, (19.9, -15.75), (23.2, -15.75)),     # chain east thru C6.2
    ("GND", 0.25, (18.0, -15.0), (18.0, -13.2)),       # EP stub north (pour aid)
    # USB-C escapes (the corner is too tight for the grid router): CC pins
    # run straight into their pulldowns' pad-1; VBUS pair stops clear of the
    # shell for the router to pick up.
    ("CC1", 0.3, (-48.98, 0.5), (-41.3, 0.5)),         # J1.A5 -> R1.1
    ("CC1", 0.3, (-41.3, 0.5), (-40.85, 0.95)),
    ("CC1", 0.3, (-40.85, 0.95), (-40.025, 0.95)),
    ("CC2", 0.3, (-48.98, -0.5), (-41.3, -0.5)),       # J1.B5 -> R2.1
    ("CC2", 0.3, (-41.3, -0.5), (-40.85, -0.95)),
    ("CC2", 0.3, (-40.85, -0.95), (-40.025, -0.95)),
    ("VBUS_IN", 0.5, (-48.98, -1.52), (-43.5, -1.52)),  # J1.A9 escape
    ("VBUS_IN", 0.5, (-48.98, 1.52), (-43.5, 1.52)),    # J1.B9 escape
]


def build():
    board = pcbnew.CreateEmptyBoard()

    # Design rules (defaults are fine; netclass API shifted across 7.x, so
    # guard it — explicit widths are set on every track anyway)
    ds = board.GetDesignSettings()
    # the WROOM EP ships 0.2 mm thermal vias (PCBWay-capable)
    ds.m_MinThroughDrill = FromMM(0.2)
    # J1 sits at the board edge by design
    ds.m_CopperEdgeClearance = FromMM(0.1)

    # Board outline
    h2 = BOARD_H / 2
    corners = [(X_MIN, -h2), (X_MAX, -h2), (X_MAX, h2), (X_MIN, h2)]
    for i in range(4):
        seg = pcbnew.PCB_SHAPE(board)
        seg.SetShape(pcbnew.SHAPE_T_SEGMENT)
        seg.SetStart(VECTOR2I_MM(*corners[i]))
        seg.SetEnd(VECTOR2I_MM(*corners[(i + 1) % 4]))
        seg.SetLayer(pcbnew.Edge_Cuts)
        seg.SetWidth(FromMM(0.1))
        board.Add(seg)

    # Nets
    netmap = {}
    for name in NETS:
        n = pcbnew.NETINFO_ITEM(board, name)
        board.Add(n)
        netmap[name] = n

    pad_net = {}
    for name, pins in NETS.items():
        for ref, num in pins:
            pad_net[(ref, num)] = name

    # Footprints
    consumed = set()
    for ref, (lib, fpname, value, (x, y), rot) in PARTS.items():
        libpath = LOCAL_FP if lib is None else f"{SYS_FP}/{lib}.pretty"
        fp = pcbnew.FootprintLoad(libpath, fpname)
        assert fp is not None, f"footprint not found: {libpath}/{fpname}"
        fp.SetReference(ref)
        fp.SetValue(value)
        fp.SetPosition(VECTOR2I_MM(x, y))
        fp.SetOrientationDegrees(rot)
        board.Add(fp)
        # 3D model fixes: the stock lib has no ESP32-WROOM-32D or 2.5 mm
        # Sensirion DFN model; nearest equivalents keep the STEP/renders
        # complete. (U4's model transform lives in its .kicad_mod.)
        MODEL_FIX = {
            "U1": "${KICAD6_3DMODEL_DIR}/RF_Module.3dshapes/ESP32-WROOM-32.step",
            "U3": "${KICAD6_3DMODEL_DIR}/Package_DFN_QFN.3dshapes/"
                  "DFN-8-1EP_2x2mm_P0.5mm_EP1.05x1.75mm.step",
        }
        if ref in MODEL_FIX:
            models = fp.Models()
            models.clear()
            m3d = pcbnew.FP_3DMODEL()
            m3d.m_Filename = MODEL_FIX[ref]
            models.push_back(m3d)
        for pad in fp.Pads():
            key = (ref, str(pad.GetNumber()))
            if key in pad_net:
                pad.SetNet(netmap[pad_net[key]])
                consumed.add(key)
    leftovers = [k for k in pad_net
                 if k not in consumed and not k[0].startswith("MH")]
    if leftovers:
        print("WARNING: net entries that matched no pad:", leftovers)

    # Silk branding
    t = pcbnew.PCB_TEXT(board)
    t.SetText("MySmartFilter  ·  Rev B")
    t.SetPosition(VECTOR2I_MM(29, -16.5))
    t.SetLayer(pcbnew.F_SilkS)
    t.SetTextSize(pcbnew.VECTOR2I(FromMM(1.5), FromMM(1.5)))
    t.SetTextThickness(FromMM(0.25))
    board.Add(t)

    # (The WROOM footprint's own antenna keepout covers BOTH copper layers.)

    # Hand-drawn fanout copper (see MANUAL_TRACKS)
    for (netname, width, a, b) in MANUAL_TRACKS:
        tr = pcbnew.PCB_TRACK(board)
        tr.SetStart(VECTOR2I_MM(*a))
        tr.SetEnd(VECTOR2I_MM(*b))
        tr.SetWidth(FromMM(width))
        tr.SetLayer(pcbnew.F_Cu)
        tr.SetNet(netmap[netname])
        board.Add(tr)

    # GND pours, both layers
    for lyr in (pcbnew.F_Cu, pcbnew.B_Cu):
        z = pcbnew.ZONE(board)
        z.SetLayer(lyr)
        z.SetNet(netmap["GND"])
        z.SetPadConnection(pcbnew.ZONE_CONNECTION_FULL)
        z.SetLocalClearance(FromMM(0.3))
        z.SetMinThickness(FromMM(0.25))
        # GND is also routed as a net; fill fragments with no connection to
        # it are noise, so drop them.
        z.SetIslandRemovalMode(pcbnew.ISLAND_REMOVAL_MODE_ALWAYS)
        ol = z.Outline()
        ol.NewOutline()
        zi = 0.3  # keep pour off the routed board edge
        for px, py in [(X_MIN + zi, -h2 + zi), (X_MAX - zi, -h2 + zi),
                       (X_MAX - zi, h2 - zi), (X_MIN + zi, h2 - zi)]:
            ol.Append(FromMM(px), FromMM(py))
        board.Add(z)

    # Save, reload (attaches a project — ZONE_FILLER segfaults on a bare
    # CreateEmptyBoard board), fill pours, save again.
    pcbnew.SaveBoard("smartfilter-revb.kicad_pcb", board)
    board = pcbnew.LoadBoard("smartfilter-revb.kicad_pcb")
    filler = pcbnew.ZONE_FILLER(board)
    filler.Fill(board.Zones())
    pcbnew.SaveBoard("smartfilter-revb.kicad_pcb", board)

    # Pad coordinate report for routing
    report = {}
    for fp in board.GetFootprints():
        for pad in fp.Pads():
            num = str(pad.GetNumber())
            if not num:
                continue
            p = pad.GetPosition()
            report[f"{fp.GetReference()}.{num}"] = {
                "xy": [round(p.x / 1e6, 3), round(p.y / 1e6, 3)],
                "net": pad.GetNetname(),
                "layers": "THT" if pad.HasHole() else
                          ("F" if pad.IsOnLayer(pcbnew.F_Cu) else "B"),
            }
    json.dump(report, open("pads_report.json", "w"), indent=0, sort_keys=True)
    print("saved smartfilter-revb.kicad_pcb;", len(report), "pads")


if __name__ == "__main__":
    build()
