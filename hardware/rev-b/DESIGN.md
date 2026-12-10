# Rev B monitor board — design spec

One custom 2-layer PCB that replaces the Rev A build (ESP32 dev board + hand-
soldered loom + breadboard-era splices). Every field failure we logged gets a
design-level fix:

| Rev A field failure | Rev B fix |
|---|---|
| Loose jumper connectors mimicking firmware bugs | No jumpers — sensor solders directly to the board |
| Unsoldered / floating I2C pull-ups | 10 kΩ pull-ups are board components (R3, R4) |
| 220 Ω splices in the glow-LED legs | Resistors on board (R7–R9); lid LED plugs into a keyed JST latch connector |
| Dev-board micro-USB strain | USB-C receptacle, power-only |

## Electrical architecture

- **MCU:** ESP32-WROOM-32E-N4 module (same silicon family + 4 MB flash as the
  dev board the firmware runs on today — v1.12.0 flashes unchanged).
  Land pattern is the stock `RF_Module:ESP32-WROOM-32D` footprint; Espressif's
  migration note makes -32E drop-in compatible with the -32D pattern.
- **Power:** USB-C power-only receptacle (GCT USB4125-GF-A, 6-pad) → 750 mA
  polyfuse → AMS1117-3.3 LDO (SOT-223). CC1/CC2 each pull down through 5.1 kΩ
  so USB-C chargers actually enable VBUS. D+/D− don't exist on the 6-pad part;
  flashing stays on the UART header exactly like today's factory flow.
  Reservoir caps: 22 µF at LDO in, LDO out, and at the module, plus 100 nF
  locals.
- **Pressure sensor:** SDP810-500Pa (fleet standard), **off-board** — it
  mounts to the enclosure end wall with its barbs straight out through the
  existing tube holes (the Rev A geometry the pilot proved). It stands
  ~24 mm tall barbs-up, so board-mounting doesn't fit the 22 mm interior
  and would move the tube exit; wall-mounting keeps both. It connects by a
  ~10 cm 4-wire pigtail: soldered at the sensor, **latching JST-PH (J5)**
  at the board end — the same latched-connector pattern as the lid's glow
  LED, nothing like Rev A's push-fit jumpers. J5 pins 1-4 = SCL, VDD, GND,
  SDA (the sensor's own pin order, so the pigtail is straight-through).
- **Humidity/temp:** SHT30-DIS-B on the shared I2C bus (addr 0x44; no clash
  with SDP810 at 0x25). Placed at the far end of the board from the LDO so
  self-heating doesn't bias RH. (SHT40 is the drop-in successor if SHT30
  stocks out — different footprint, revisit then.)
- **Strapping/boot:** EN 10 kΩ→3V3 + 100 nF→GND; IO0 10 kΩ→3V3 with BOOT
  button to GND; EN button to GND. GPIO2 carries the status LED to GND
  (keeps the pin low at boot, same as the dev board). GPIO12 left untouched.
- **Programming:** 1×6 2.54 mm header — 3V3, GND, EN, IO0, RX0, TX0 — for the
  factory USB-UART adapter. EN/BOOT tactile buttons on board for bench work.

## Firmware pin map (must match esp32/src/captive_portal.cpp)

| GPIO | Module pin | Function |
|---|---|---|
| 21 | 33 | I2C SDA (`Wire.begin(21, 22)`) |
| 22 | 36 | I2C SCL |
| 2 | 24 | Status LED (blink patterns) |
| 25 | 10 | Glow LED red leg (220 Ω) |
| 26 | 11 | Glow LED green leg (220 Ω) |
| 27 | 12 | Glow LED blue leg (220 Ω) |
| 34 | 6 | **Rev B new:** supply-temp thermistor ADC (10 kΩ divider from 3V3; input-only pin, needs no strapping care). Firmware support is a future task — safe to leave the jack empty. |
| TXD0/RXD0 | 35/34(RX0 pin #34 = IC pin RXD0) | UART flash header |

Lid connectors (JST-PH, keyed + latching — the anti-loose-jumper choice):
- **J3 glow (4-pin):** 1=R, 2=G, 3=B, 4=GND — common-cathode RGB in the lid,
  resistors already on board, so the lid LED wires are plain wires.
- **J4 thermistor (2-pin):** 1=sense (to divider/GPIO34), 2=GND. 10 kΩ NTC.

## SDP810 footprint (custom: `monitor.pretty/SDP810_Tube.kicad_mod`)

**Not used on the main board** (the sensor is wall-mounted, above). It IS
used on the **carrier board** below.

## SDP810 carrier board (Rev B.1 — makes assembly solder-free)

`generate_carrier.py` → `carrier-sdp810.kicad_pcb` +
`fab/carrier-sdp810-gerbers.zip` (30 × 23.7 mm, 2-layer). The sensor
wave/hand-solders onto this little board (a routine THT job for any
assembler), which carries a back-side latching JST-PH jack (J6, pins 1-4 =
SCL/VDD/GND/SDA — identical to J5). The unit's sensor link then becomes an
off-the-shelf **double-ended JST-PH 4-wire jumper (straight / same-side
type, ~100 mm)**: plug-plug, no soldering anywhere in final assembly.
Mechanics: the sensor's pegs index into the carrier, and the same two end-
wall screws clamp sensor + carrier against the wall pads — use **M2 × 18**
(2 mm longer than the carrier-less build). Enclosure unchanged. For the
10-board prototype run the pigtail-soldered-to-sensor path is fine; the
carrier is the production path (~$5 for a batch of boards).

From the SDP8xx datasheet (v1.1 Apr 2019) Figure 3, "top view = sensor side",
cross-checked against the MIT-licensed community footprint (barafael/
sdp8xx.pretty). KiCad +y is page-down:

- 4 signal pins, Ø0.8 mm drill, Ø1.5 mm pads, at y=+2.75:
  SCL (−3, 2.75), VDD (−1, 2.75), GND (+1, 2.75), SDA (+3, 2.75)
- 2 locating pegs, Ø0.9 NPTH (0.8 peg + fit): (−11.1, +3) and (+11.1, −3)
- 2 screw holes Ø2.2 NPTH at (±12, 0) — line up with the Ø2.9 holes through
  the sensor body; M2 screws are optional, the pins + pegs + hooks hold it
- 4 corner snap-hook holes Ø2.4 NPTH at (−11.1, −4.45), (−11.1, +5.95),
  (+11.1, −5.95), (+11.1, +5.95). The datasheet's left/right top asymmetry
  (4.45 vs 5.95) is real; the extra 0.4 mm of drill slop covers the drawing's
  ambiguity between the 11.1/11.3 callouts. Position is fixed by the pegs,
  so loose hook holes cost nothing.
- Body outline 29×18 on fab layer; courtyard 30×19.

**Soldering constraint:** the SDP8xx is wave/hand-solder only — reflow damages
it. So the SDP810 is NOT in the SMT assembly job; it gets hand-soldered after
the boards arrive (4 pins, 30 seconds each — far easier than the Rev A loom).

## Board mechanics

- 88 × 38 mm, 1.6 mm FR-4, 2-layer, HASL. The enclosure interior is
  112 × 42: the board occupies the left ~90 mm and leaves a ~22 mm **end
  bay** for the wall-mounted sensor (body ~10 mm + barbs into the wall
  holes). Mounting holes Ø3.2 at (−46, ±14.5) and (+34, ±14.5) in board
  coordinates (x spans −50..+38).
- USB-C on the left short edge; WROOM antenna over a copper-free keepout
  at the top edge; J5 (sensor jack) at the right edge, wire entry facing
  the end bay.
- Enclosure Rev B deltas (the generator is parametric,
  hardware/enclosure/enclosure_usb.py): tube-hole spacing 12.0 → **12.6**
  to match the barbs exactly; two M2 bosses on the end wall at the
  sensor's Ø2.9 screw holes (**24 mm apart**, centered on the tube axis,
  hole centers at the existing TUBE_Z height); four PCB bosses matching
  the mounting holes above.
- Both layers pour GND (solid connect + stitching vias); 0.5 mm power
  traces, 0.3 mm signals, 0.2 mm clearance, 0.8/0.4 vias. The ESP32
  module's thermal pad carries the footprint's stock 0.2 mm vias — within
  PCBWay standard capability (possible tiny surcharge).
- Status LED polarity: D1 pad 1 = cathode → GND; GPIO2 → R11 → anode.

## Bill of materials (SMT assembly side)

| Ref | Part | Package | Qty |
|---|---|---|---|
| U1 | ESP32-WROOM-32E-N4 | SMD module | 1 |
| U2 | AMS1117-3.3 | SOT-223 | 1 |
| U3 | SHT30-DIS-B | DFN-8 2.5×2.5 | 1 |
| J1 | GCT USB4125-GF-A (USB-C 6P power) | SMT+TH tabs | 1 |
| J2 | 1×6 pin header 2.54 (DNP option) | THT | 1 |
| J3 | JST B4B-PH-K | THT | 1 |
| J4 | JST B2B-PH-K | THT | 1 |
| SW1, SW2 | Tactile switch (PTS645) | SMD | 2 |
| F1 | Polyfuse 750 mA hold (MF-MSMF075) | 1206 | 1 |
| D1 | Green LED | 0805 | 1 |
| R1, R2 | 5.1 kΩ | 0603 | 2 |
| R3–R6, R10 | 10 kΩ | 0603 | 5 |
| R7–R9, R11 | 220 Ω | 0603 | 4 |
| C1–C3 | 22 µF 16 V X5R | 0805 | 3 |
| C4–C7 | 100 nF | 0603 | 4 |
| J5 | JST S4B-PH-K (sensor pigtail jack) | THT side-entry | 1 |
| U4 | SDP810-500Pa | **off-board**, wall-mounted, on pigtail | 1 |

## Net list (single source of truth: `generate_board.py` SPEC)

VBUS_IN (USB→fuse), VBUS (fuse→LDO), 3V3, GND, CC1, CC2, EN, IO0, TXD0,
RXD0, SDA, SCL, LED2 (GPIO2→R11→D1), GLOW_R/G/B (GPIO→220 Ω→J3), THERM
(divider→J4/GPIO34).

## How the files are made (all reproducible)

- `generate_board.py` — single source of truth: NETS + PARTS tables, board
  outline, placement, hand-drawn fanout copper (USB-C escapes, SHT30 DFN
  stubs), GND pours. Run with `/usr/bin/python3` (needs KiCad 7's pcbnew).
- `route_board.py` — grid autorouter (0.1 mm Dijkstra, 2 layers, via cost,
  retry-reordering on failures), GND stitching vias, pour-island healing.
- `generate_schematic.py` — emits the .kicad_sch from the same tables;
  `kicad-cli sch export netlist` + `generate_schematic.py verify` proves
  the schematic matches NETS pin-for-pin.
- DRC: pcbnew.WriteDRCReport → drc.txt. Current state: 0 unconnected pads,
  0 electrical/mechanical violations (remaining entries are silkscreen
  cosmetics and a headless-environment library notice).

## 3D model (assembled board)

`smartfilter-revb.step` (MCAD, for viewers + enclosure fit-checks) and
`smartfilter-revb.glb` (web/AR viewers), with preview renders and the
reproducible render pipeline in `render3d/`. The sensor is not on the
board; Sensirion's official SDP810 model stays in `monitor.3dshapes/` for
the enclosure fit-check of the wall mount.

## Fab outputs (hardware/rev-b/fab/)

`smartfilter-revb-gerbers.zip` (upload to PCBWay), BOM + CPL CSVs for SMT
assembly, unzipped gerbers for reference. Ordering walkthrough in
`fab/ORDERING.md` — including the two hand-solder steps that remain
(SDP810: wave/hand-solder only; optional programming header).
