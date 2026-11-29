# Ordering the Rev B board from PCBWay

Everything you need is in this folder. The whole flow is browser-based.

## What you're ordering

- **Bare PCBs** from `smartfilter-revb-gerbers.zip` (the board itself)
- **SMT assembly** (optional but recommended): PCBWay solders every surface
  part using `smartfilter-revb-BOM.csv` + `smartfilter-revb-CPL.csv`
- **You hand-solder afterwards:** the SDP810's 4-wire pigtail (solder the
  pre-crimped JST leads to the sensor's 4 pins; the JST plug clicks into
  J5 on the board) and, if you want it populated, the 1×6 programming
  header. The sensor itself screws to the enclosure end wall with its
  barbs out through the tube holes — same geometry as the pilot.

## Step by step

1. Go to pcbway.com → "PCB Instant Quote" → "Quick-order PCB".
2. Click "Add Gerber File" and upload `smartfilter-revb-gerbers.zip`.
   Their viewer will show the board; check it looks like the renders in
   this repo (88 × 38 mm, 2 layers).
3. Specs to set (everything else stays default):
   - Size: 88 × 38 mm (auto-detected), Quantity: 10 (good price break)
   - Layers: 2, Thickness: 1.6 mm
   - Surface finish: **HASL with lead-free** (fine) or ENIG (+$ but nicer
     for the fine-pitch SHT30)
   - Solder mask: your pick — green is cheapest/fastest
   - **Min hole size note:** the design contains 0.2 mm vias (inside the
     ESP32 module's thermal pad — they're from the official footprint).
     PCBWay's standard service covers 0.2 mm; if the quote flags it,
     accept the small "vias 0.25 mm or less" surcharge.
4. For assembly, on the same quote tick **"Assembly Service"**:
   - Board type: Top side only, ~28 unique parts, 29 SMT joints-wise
   - Upload `smartfilter-revb-BOM.csv` as the BOM and
     `smartfilter-revb-CPL.csv` as the centroid/pick-and-place file.
   - The BOM's LCSC column lets them source everything; U4 (the SDP810,
     off-board) and J2 are marked not-for-assembly — confirm those stay
     off the job.
   - They'll email a parts-confirmation sheet; approve substitutions for
     passives freely (any 1% 0603 of the right value is fine), but keep
     **U1, U3, J1, F1** exactly as listed.
5. Order the SDP810-500Pa separately (Digi-Key/Mouser, ~$25-30 ea) if we
   don't have stock — solder it last, after a first power-on check.

## First power-up checklist (per board)

1. Plug USB-C in — D1 should light (firmware absent, but the 3.3 V rail +
   LED path prove out; measure 3.3 V across C2).
2. Flash via the 6-pin header with the USB-UART adapter
   (3V3, GND, EN, IO0, RX0, TX0 — hold BOOT, tap EN, release BOOT).
   Same `smartfilter-X.Y.Z-usb.bin` images as the pilot.
3. Make the sensor pigtail: solder four pre-crimped JST-PH leads to the
   SDP810's pins — J5 pins 1-4 are SCL, VDD, GND, SDA, the same
   left-to-right order as the sensor's own pins, so the pigtail is
   straight-through. Click the plug into J5.
4. The monitor should join WiFi setup mode exactly like a Rev A unit; the
   sensor then screws to the enclosure end wall, barbs out the tube holes.

## Files

| File | What it is |
|---|---|
| smartfilter-revb-gerbers.zip | Upload this for the PCB quote |
| smartfilter-revb-BOM.csv | Assembly bill of materials (LCSC numbers) |
| smartfilter-revb-CPL.csv | Pick-and-place centroids (top side) |
| gerbers/ | The unzipped originals, for reference |
