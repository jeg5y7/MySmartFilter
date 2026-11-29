"""
MySmartFilter Rev B enclosure — for the custom 88 x 38 PCB (hardware/rev-b/).

Same shell, lid, magnets and screws as the Rev A USB variant, with the
interior reworked around the Rev B board and the wall-mounted SDP810:

- No bay fences. The PCB screws to four posts (same #4 self-tappers as the
  lid, but 3/8" long so they don't bottom out); the sensor screws to the
  right end wall.
- SDP810 wall mount: two raised pads with M2 pilot holes, 24 mm apart
  (the sensor's own screw holes), body centered on the box. Its barbs pass
  through the end wall and the tubes connect OUTSIDE — the Ø8 barb flange
  seats against the wall from inside. Use M2 x 16 self-tapping screws
  (they pass through the sensor body's 10 mm screw channels).
- Tube holes: 12.6 mm apart (the barb spacing) at the barb axis height.
- USB-C opening raised to the board-on-posts height.
- The sensor-end lid posts slim to Ø6 so the 29 mm-wide sensor body clears
  them.

Board placement: the PCB's coordinate frame (x -50..+38, y ±19) sits at
enclosure x -54..+34, i.e. enclosure_x = board_x - 4. Pigtail from J5 (board
right edge) to the sensor has ~15 mm of slack space.

Regenerate:  python hardware/enclosure/enclosure_usb_revb.py
Outputs:     base-usb-revb.stl, lid-usb-revb.stl, enclosure-usb-revb.step
Print (Bambu, PETG): 0.2 mm layer, 3 walls, 15 % infill, no supports.
"""
import cadquery as cq

# ── Shared shell parameters (unchanged from Rev A) ──────────────────────────
WALL = 2.4
FLOOR = 4.0
INT_L = 112.0
INT_W = 42.0
INT_H = 22.0
CORNER_R = 5.0

EXT_L = INT_L + 2 * WALL
EXT_W = INT_W + 2 * WALL
BASE_H = FLOOR + INT_H

LID_T = 2.4
SKIRT_H = 5.0
SKIRT_T = 1.5
SKIRT_CLR = 0.25

POST_D, POST_D_SENSOR_END, PILOT_D, PILOT_DEPTH = 7.0, 6.0, 2.4, 12.0
SCREW_CLR_D, CBORE_D, CBORE_DEPTH = 3.2, 6.2, 1.2
# (x, y, d): the two sensor-end posts are slimmer and tucked tighter into
# the corners so the sensor body (29 wide) clears them by 0.5 mm per side.
POSTS = (
    [(-INT_L / 2 + POST_D / 2, y, POST_D)
     for y in (-INT_W / 2 + POST_D / 2, INT_W / 2 - POST_D / 2)]
    + [(INT_L / 2 - POST_D_SENSOR_END / 2, y, POST_D_SENSOR_END)
       for y in (-INT_W / 2 + POST_D_SENSOR_END / 2,
                 INT_W / 2 - POST_D_SENSOR_END / 2)]
)

MAG_D, MAG_H = 12.4, 3.2
MAGNETS = [(-38, -13), (-38, 13), (38, -13), (38, 13)]

GLOW_D = 30.0
GLOW_MEMBRANE = 0.8
GLOW_POS = (12.0, 0.0)
TEXT, TEXT_DEPTH = "MySmartFilter", 0.6

# ── Rev B interior ──────────────────────────────────────────────────────────
BOARD_DX = -4.0            # enclosure_x = board_x + BOARD_DX
PCB_POST_D, PCB_POST_H = 7.0, 4.0
PCB_PILOT_D = 2.4          # #4 self-tapper, 3/8" long
# Board mounting holes in board coordinates (see hardware/rev-b)
PCB_HOLES = [(-46, -14.5), (-46, 14.5), (34, -14.5), (34, 14.5)]

# SDP810 wall mount (sensor datasheet: screw holes 24 mm apart on the body
# centerline; barbs offset 4.45 mm from the centerline, 12.6 mm apart)
SEN_PAD_D, SEN_PAD_H = 6.0, 3.0
SEN_SCREW_SPACING = 24.0
SEN_PILOT_D = 1.7          # M2 self-tapping
BARB_AXIS_Z = FLOOR + 14.5          # barb/tube axis height
SEN_BODY_CTR_Z = BARB_AXIS_Z - 4.45  # body bottom then sits 1.05 above floor

TUBE_D, TUBE_SPACING, TUBE_Z = 6.5, 12.6, BARB_AXIS_Z

# USB-C opening (board top = FLOOR + PCB_POST_H + 1.6 = 9.6)
USB_W, USB_H = 13.0, 8.0
USB_Z0 = FLOOR + PCB_POST_H + 1.0


def rounded_box(length, width, height, radius):
    return (
        cq.Workplane("XY")
        .box(length, width, height, centered=(True, True, False))
        .edges("|Z")
        .fillet(radius)
    )


# ── Base ────────────────────────────────────────────────────────────────────
base = rounded_box(EXT_L, EXT_W, BASE_H, CORNER_R)
base = base.cut(
    rounded_box(INT_L, INT_W, INT_H + 1, CORNER_R - WALL).translate((0, 0, FLOOR))
)

# Corner screw posts (lid) + pilot holes
for (px, py, d) in POSTS:
    base = base.union(
        cq.Workplane("XY").center(px, py).circle(d / 2).extrude(BASE_H)
    )
    base = base.cut(
        cq.Workplane("XY").center(px, py).circle(PILOT_D / 2)
        .extrude(PILOT_DEPTH).translate((0, 0, BASE_H - PILOT_DEPTH))
    )

# PCB posts + pilots
for (bx, by) in PCB_HOLES:
    px = bx + BOARD_DX
    base = base.union(
        cq.Workplane("XY").center(px, by).circle(PCB_POST_D / 2)
        .extrude(FLOOR + PCB_POST_H)
    )
    base = base.cut(
        cq.Workplane("XY").center(px, by).circle(PCB_PILOT_D / 2)
        .extrude(FLOOR + PCB_POST_H)
    )

# Magnet pockets through the outside bottom
for (mx, my) in MAGNETS:
    base = base.cut(
        cq.Workplane("XY").center(mx, my).circle(MAG_D / 2).extrude(MAG_H)
    )

# USB plug-through opening, left end wall
usb = (
    cq.Workplane("XY")
    .box(WALL + 6, USB_W, USB_H, centered=(True, True, False))
    .translate((-EXT_L / 2 + WALL / 2, 0, USB_Z0))
)
base = base.cut(usb)

# SDP810 mount, right end wall: two raised pads with M2 pilots
wall_inner_x = INT_L / 2
for sign in (-1, 1):
    base = base.union(
        cq.Workplane("YZ")
        .center(sign * SEN_SCREW_SPACING / 2, SEN_BODY_CTR_Z)
        .circle(SEN_PAD_D / 2).extrude(-SEN_PAD_H)
        .translate((wall_inner_x, 0, 0))
    )
    base = base.cut(
        cq.Workplane("YZ")
        .center(sign * SEN_SCREW_SPACING / 2, SEN_BODY_CTR_Z)
        .circle(SEN_PILOT_D / 2).extrude(WALL + SEN_PAD_H + 1)
        .translate((wall_inner_x - SEN_PAD_H, 0, 0))
    )

# Two barb pass-through holes, right end wall (barbs stick out; tubes
# connect outside; the Ø8 barb flange seats inside)
for sign in (-1, 1):
    base = base.cut(
        cq.Workplane("YZ").center(sign * TUBE_SPACING / 2, TUBE_Z)
        .circle(TUBE_D / 2).extrude(WALL + 2)
        .translate((INT_L / 2 - 1, 0, 0))
    )

# ── Lid (identical construction to Rev A, driven by the POSTS list) ─────────
lid = rounded_box(EXT_L, EXT_W, LID_T, CORNER_R)

skirt_outer = rounded_box(
    INT_L - 2 * SKIRT_CLR, INT_W - 2 * SKIRT_CLR, SKIRT_H, CORNER_R - WALL
)
skirt_inner = rounded_box(
    INT_L - 2 * (SKIRT_CLR + SKIRT_T), INT_W - 2 * (SKIRT_CLR + SKIRT_T),
    SKIRT_H + 1, max(CORNER_R - WALL - SKIRT_T, 1.0),
)
skirt = skirt_outer.cut(skirt_inner).translate((0, 0, -SKIRT_H))
for (px, py, d) in POSTS:
    skirt = skirt.cut(
        cq.Workplane("XY").center(px, py).circle(d / 2 + 1.2)
        .extrude(SKIRT_H + 1).translate((0, 0, -SKIRT_H))
    )
lid = lid.union(skirt)

for (px, py, d) in POSTS:
    lid = lid.cut(
        cq.Workplane("XY").center(px, py).circle(SCREW_CLR_D / 2)
        .extrude(LID_T + SKIRT_H + 2).translate((0, 0, -SKIRT_H - 1))
    )
    lid = lid.cut(
        cq.Workplane("XY").center(px, py).circle(CBORE_D / 2)
        .extrude(CBORE_DEPTH + 0.01).translate((0, 0, LID_T - CBORE_DEPTH))
    )

lid = lid.cut(
    cq.Workplane("XY").center(*GLOW_POS).circle(GLOW_D / 2)
    .extrude(LID_T - GLOW_MEMBRANE)
)

lid = lid.cut(
    cq.Workplane("XY").center(-31, 0)
    .text(TEXT, 6, -TEXT_DEPTH, font="DejaVu Sans", kind="bold")
    .translate((0, 0, LID_T))
)

# ── Export ──────────────────────────────────────────────────────────────────
if __name__ == "__main__":
    import os

    out = os.path.dirname(os.path.abspath(__file__))
    cq.exporters.export(base, os.path.join(out, "base-usb-revb.stl"))
    cq.exporters.export(lid, os.path.join(out, "lid-usb-revb.stl"))

    assy = cq.Assembly()
    assy.add(base, name="base")
    assy.add(lid.translate((0, 0, BASE_H + SKIRT_H + 8)), name="lid")
    assy.export(os.path.join(out, "enclosure-usb-revb.step"))

    print(f"exterior: {EXT_L:.1f} x {EXT_W:.1f} x {BASE_H + LID_T:.1f} mm")
    print(f"barb axis z={TUBE_Z:.1f}, sensor pads z={SEN_BODY_CTR_Z:.2f}, "
          f"board top z={FLOOR + PCB_POST_H + 1.6:.1f}")
    print("wrote base-usb-revb.stl, lid-usb-revb.stl, enclosure-usb-revb.step")
