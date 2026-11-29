# Enclosure — 3D-printable

Three variants, all parametric CadQuery models:

- **Rev B (for the custom PCB in hardware/rev-b/)** — `enclosure_usb_revb.py`
  → `base-usb-revb.stl` / `lid-usb-revb.stl` / `enclosure-usb-revb.step`.
  Same **116.8 × 46.8 × 28.4 mm** shell, magnets, lid and screws as the
  Rev A USB variant, interior reworked: no bay fences; four PCB posts
  (**#4 × 3/8" self-tappers** — shorter than the lid's 1/2" so they don't
  bottom out); the SDP810 screws to the right end wall on two raised pads
  (**M2 × 16 self-tapping**, through the sensor's own screw channels) with
  its barbs out through Ø6.5 holes at the true 12.6 mm barb spacing — the
  tubes now connect OUTSIDE the box and the Ø8 barb flanges seat against
  the wall from inside. USB-C opening raised to board-on-posts height.
  `fitcheck_revb.py` rebuilds the board+sensor-in-base assembly
  (`fitcheck-revb.png`) for clearance checks after any parameter change.

Rev A, kept for the pilot units:

- **USB-powered (current pilot direction)** — `enclosure_usb.py` →
  `base-usb.stl` / `lid-usb.stl` / `enclosure-usb.step`.
  **116.8 × 46.8 × 28.4 mm.** No battery bay; the dev board's USB port
  faces a 16 × 10 mm wall opening, so the power cable plugs straight into
  the board. Tubes enter the opposite end.
- **Battery (parked with Rev B firmware)** — `enclosure.py` →
  `base.stl` / `lid.stl` / `enclosure.step`. **136.8 × 60.8 × 31.4 mm**
  with a 3×AA bay and a grommeted power-cable hole.

Everything below applies to both unless noted.

## Print settings (Bambu Studio)

| Setting | Value |
|---|---|
| Material | **PETG** (handles furnace-room temps better than PLA) |
| Layer height | 0.2 mm |
| Walls | 3 |
| Infill | 15 % gyroid |
| Supports | **None needed** |
| Orientation | base: cavity up (as imported) · lid: top face down (as imported) |
| Plate | textured PEI, no brim needed |

Import both STLs into one plate — combined print is roughly 3–4 h on a P1/X1.

## What goes where

- **USB variant power**: route a micro-USB/USB-C cable through the wall
  opening straight into the dev board — no internal power wiring at all
- **Battery bay** (battery variant only — large fence, left): flat 3×AA
  holder (~58×48×16 mm), drops in; dab of hot glue or foam tape to stop
  rattle
- **ESP32 bay** (long fence, front-right): 30-pin dev board drops in flat
- **Sensor bay** (small fence, back-right): SDP810 sits inside; the kit's
  two tubes pass through the **two grommeted holes in the right end wall**
  (Ø7.6 — fits a standard 8 mm rubber grommet with tube through it)
- **Power** (Ø8.2 hole, front wall): adapter cable enters over the ESP32
  bay; knot the cable inside as a strain relief
- **Magnets**: 4 × Ø12×3 mm neodymium discs glue into the pockets on the
  **outside bottom** (CA or E6000, flush = full grip on the furnace cabinet;
  adhesive pad is the backup for non-steel cabinets)
- **Lid**: 12 mm panel-mount momentary button + 5 mm LED press into the two
  lid holes; skirt drops into the cavity; 4 × #4 × ½″ self-tapping screws
  into the corner posts

## Tweaking the fit

Everything is a named parameter at the top of `enclosure.py` (bay sizes,
hole diameters, wall thickness, magnet size…). Change a number, rerun:

```bash
pip install cadquery
python hardware/enclosure/enclosure.py
```

First-print checklist: verify your battery holder and dev-board footprints
against `BAT_L/BAT_W` and `ESP_L/ESP_W` before slicing — clone boards vary
by a millimeter or two.
