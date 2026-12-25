# Flashing a monitor from your browser (no tools to install)

Ready-to-flash images, each a single file written at address `0x0`:

- **`smartfilter-usb-pilot-TEST-v1.12.1.bin`** — bench-test build. Needs no
  sensor: a bare dev board sends simulated blower cycles (≈38 Pa on /
  ~0 Pa off, 15-minute cycles) to production. Use this to prove the whole
  pipeline the day the boards arrive.
- **`smartfilter-usb-pilot-v1.12.1.bin`** — real build for assembled units
  with the SDP810 wired (I2C on pins 21/22).

## v1.12.1 — Nordic Arch setup portal (SHIP THIS ONE)

Cosmetic + encoding patch, no behavior change. The captive-portal setup
page now matches the site's branding (paper background, white bordered
card, sage pill button, serif heading, MYSMARTFILTER eyebrow) instead of
the generic purple-gradient template, and declares `charset=utf-8` —
fixing the mojibake heading ("ðŸ"§") that Apple's captive view showed.
Toolchain note: `platformio.ini` now pins `espressif32@6.9.0` (Arduino
core 2.x); an unpinned install pulled core 3.x, whose renamed watchdog
and LEDC APIs don't compile this codebase. Porting to core 3.x is a
separate, deliberate task.

## v1.12.0 — batched uploads: 4-6x fewer requests

One HTTPS request per reading (~6/min while the blower ran) was the
dominant serverless-compute cost — the thing that blew through Vercel's
free tier. Readings are still aggregated on the same cadence (10 s
active / 60 s idle — identical data resolution in the cloud); they now
buffer locally and flush together in one POST /sensor/batch per minute,
each carrying ageSeconds so the server reconstructs exact timestamps.
A failed flush KEEPS the buffer (up to 30 readings) and retries next
minute, so brief network blips lose nothing; the send-failure watchdog
still reboots after 5 consecutive failed flushes. First reading after
boot flushes immediately so the dashboard sees the unit online right
away. Server accepts both paths — older firmware keeps working.

## v1.11.0 — oversampled readings: median + spread

Loss-in-weight-feeder trick, adapted: instead of one snapshot per publish,
the monitor now sub-samples the sensor once a second (each sub-read is
itself the sensor's internal 0.5 ms-sampled average since the previous
read — continuous averaging mode was already on) and publishes the
window's MEDIAN as the pressure value. A median can't be dragged by a
single spike or a blower-transition sample, so every stored reading is a
true window statistic. Also publishes `pressureStd` (the window's spread)
— a free turbulence index that scales with airflow, groundwork for the
flow-drop diagnostics. Server accepts both from this version; older
firmware keeps working unchanged.

## v1.10.5 — over-range readings pegged, fault reasons

Field finding: rail rejection (v1.8.0) has a second trigger besides a
dead sensor — a HEALTHY 125 Pa part whose blower-on dP exceeds ~136 Pa
rails every reading, blacking out entire cycles in a way that mimics a
wiring fault (instant mute at blower start, hands-free recovery at
blower stop). Now: a CRC-valid rail with sane temperature publishes as
a PEGGED 136.5 Pa reading (chart shows a flat ceiling instead of
silence); rails with nonsense temperature still reject (dead sensor).
Fault heartbeats carry the reason: error-nack / error-crc / error-temp.
If a unit pegs, the cure is the SDP810-500Pa part (auto-detected) or
tap relocation.

## v1.10.4 — sensor faults are visible + self-healing

Field lesson: a mute sensor (loose jumper wire) froze BOTH readings and
last-seen — indistinguishable from a dead device, and it mimicked the
BLE bugs all day. Now, after 3 invalid reads the monitor:
- heartbeats the server every 60 s with status "error" (dashboard shows
  ONLINE + sensor fault instead of fake offline)
- blinks the onboard blue LED fast (~5 Hz) — no glow LED required
- re-initializes the sensor every 30 s, which self-heals flaky
  connections, and reports "active" the moment reads recover
Root fix for the pilot unit remains physical: soldered loom / glued
connectors per the build sheet.

## v1.10.3 — presence parked, hardware watchdog added

v1.10.2 still froze solid after ~30-40 min in the field — a hang, not
failed sends, so the software watchdog never ran. Two decisions:
- BLE presence is COMPILED OUT until it's bench-debugged over serial
  (the code remains, off by default). Data reliability beats the glow
  trick. Flash back to 80% of the OTA slot.
- The chip's hardware task watchdog now guards the main loop (300 s):
  any freeze — radio deadlock, heap exhaustion, driver bug — reboots
  the unit automatically. Combined with the send-failure watchdog and
  OTA boot validation, silent death is no longer a reachable state.

## v1.10.2 — duty-cycled BLE + self-healing watchdog

v1.10.1's continuous scan still degraded the network over ~40 min in the
field (heap fragmentation starving TLS). Two structural fixes:
- BLE now scans in 3 s bursts every 30 s (same walk-up latency, ~10% of
  the radio/heap pressure), with a low-heap guard that skips bursts.
- Watchdog: 5 consecutive failed uploads → self-reboot into the
  known-good boot path (WiFi → OTA check → BLE). The monitor can never
  silently stop reporting for more than ~10 minutes, whatever the cause.

## v1.10.1 — fix: BLE scan memory leak (URGENT over v1.10.0)

v1.10.0's continuous BLE scan stored every advertisement it heard; the
results list grew until the heap was exhausted and the TLS connection to
the API died — readings silently stopped within minutes to hours. Fixed
with setMaxResults(0) (callback-only scanning, nothing stored). Do not
ship v1.10.0.

## v1.10.0 — presence-aware glow (BLE proximity)

The monitor now listens passively for Bluetooth signals from phones and
wearables. When someone carrying a device comes within a few meters, the
status glow swells to full brightness and holds for 10 minutes; with
nobody around it settles to a faint 15% idle glow — no more bright LED
lighting up a dark basement all night, and the light "greets" whoever
walks up to check it. Setup mode, connecting, and error states always
show at full brightness. Detection needs a phone/watch on the person;
firmware-only (uses the BLE radio already in the chip). Rev B will add a
$3 mmWave radar for true any-person detection through the enclosure.
Note: the app image is now 93.5% of the OTA slot — spec bigger flash on
Rev B.

## v1.9.0 — survives power outages (field finding)

The first real outage taught us the failure mode: the monitor boots back
in seconds, the router takes minutes, so the ~65 s join attempt fails and
the unit sat in setup mode FOREVER (broadcasting SmartFilter_Setup, no
data). Now a configured unit in setup mode reboots and retries the join
every 5 minutes, indefinitely, until it reconnects — unless someone is
actively using the setup portal (any page touch or AP association resets
the 5-minute clock, so reconfiguring is never interrupted). Also enables
WiFi auto-reconnect for transient drops during normal operation. Interim
recovery for a v1.8.0 unit stuck in setup mode: power-cycle it once the
router is back.

Both include the captive-portal WiFi setup and the device-secret handshake.

## Steps (Chrome or Edge on a computer — phones can't do this part)

1. Plug the board into the computer with a **data** USB cable (some charge-
   only cables won't work — if no port shows up in step 3, try another cable).
2. Open **https://espressif.github.io/esptool-js/** (Espressif's official
   web flasher).
3. Under Program: Baudrate 460800 → click **Connect** → pick the port
   (usually "CP2102 USB to UART" or "USB Serial").
4. Flash Address: **0x0** · File: choose the `.bin` → click **Program**.
5. Wait for "Leaving... Hard resetting" (~1 min), then unplug/replug the
   board.

## After flashing — the customer setup flow

1. The board broadcasts WiFi network **SmartFilter_Setup** — join it from
   your phone.
2. The setup page pops up (if not, open any web page); pick your home WiFi
   and enter its password.
3. It redirects to mysmartfilter.com/setup/device to link the monitor to
   your account.
4. Within a minute or two the device shows readings on the dashboard, and
   in the Admin fleet dashboard.

Factory reset (wipe WiFi + relink): reflash, or hold the board's BOOT
button while tapping EN, then reflash.

## v1.8.0 — stable IDs + TLS validation

- The device ID is now derived from the chip's factory MAC (`SF` + 12 hex),
  so it never changes across setups/wipes. The setup page shows it — that's
  the ID to print on the unit's QR label (**Admin → QR Labels**).
- All API and OTA traffic now validates TLS against pinned root CAs
  (Let's Encrypt + Google Trust Services) with NTP clock sync — a spoofed
  network can no longer impersonate the server or feed fake updates.

## v1.8.0 — sensor auto-zero

Drift correction learned from blower-off periods: when readings sit flat
near zero for ~10 minutes (blower off), that plateau becomes the new zero.
Makes low-cost differential sensors (XGZP-class, ~$2–3) viable for Rev B —
their offset drift self-corrects many times a day.

## v1.8.0 — field-safe OTA

- Devices check for updates on boot AND every 24 h (always-on units never
  reboot, so the daily check is what actually delivers updates).
- Anti-brick: OTA writes to the inactive flash partition (a failed download
  can't touch the running firmware), and on first boot after an update the
  new image must reach the API within ~1 min or it ROLLS ITSELF BACK to the
  previous version. Publishing happens in Admin → Firmware (1% canary →
  ramp → 100%), and only the OTA *application* updates — the bootloader is
  never touched, and browser reflash over USB always remains the fallback.

## v1.8.0 — glow-top status light (button removed)

- RGB LED (common cathode) on GPIO25/26/27 through 220 Ω each, diffused
  through the lid's thin glow window. Colors: pulsing blue = setup mode,
  amber blink = connecting, soft green = filter healthy, solid amber =
  replace soon, breathing red = replace now, fast red blink = can't reach
  the server.
- No button: pairing self-triggers when WiFi is unreachable; account
  transfer = remove the device in the app (it re-registers unclaimed);
  new filters are detected automatically from the pressure drop.
- Reversed pressure tubes (large negative readings) auto-fold positive.
- Wiring diagram: hardware/wiring-usb.svg

## v1.8.0 — reliable WiFi setup handoff (bench-test findings)

Root-caused from the first real bench test:
- The old flow tried to join home WiFi WHILE hosting the setup AP under a
  10 s deadline (routinely too short in mixed mode), dropped the phone
  mid-request (spinner timeout), and WIPED the saved credentials on
  timeout. All three fixed:
- The phone now gets an instant success page (with the Device ID and
  plain next-steps — no doomed auto-redirect), THEN the device reboots
  and joins cleanly with the AP down: two patient 30 s rounds, and
  credentials are never wiped — a failed join returns to setup mode with
  everything kept.
- Boot log now prints the firmware version.

## v1.8.0 — first successful end-to-end bench test

Verified 2026-08-15 on a real unit: captive portal → credentials saved →
joined home WiFi → registered → authenticated → live SDP810 readings
accepted by production (-0.02 Pa with hoses open, 23.9 °C).

Fixes, all of which blocked setup or corrupted data:

- **Setup could never complete on any unit.** `isConfigured()` compared the
  stored config magic against `"SF01"` while every writer stored `"SF02"`,
  so a saved configuration was never recognized — every reboot returned to
  setup mode regardless of network conditions.
- **Every authenticated call returned 401.** The server issues a 67-char
  token (`sf_` + 64 hex) but the buffer held 64, silently truncating it.
- **The setup page hung forever on "Connecting".** The portal ran a WiFi
  scan while hosting the setup AP; the scan takes the radio off-channel and
  wedges the AP data path (clients still associate and get DHCP, but TCP
  dies). The scan now runs once before the AP starts and is served cached.
- **Pressure readings were 4× too high.** The scale factor was hardcoded to
  60 (the 500Pa part) against 125Pa hardware (240). The sensor's own
  reported scale factor is now used, so either variant reads correctly.
- **Sensor faults were published as real data.** A saturated -32768 reading
  passed through the reversed-tube sign fold and became a plausible
  +136.5 Pa. Rail values are now rejected as invalid.
- Sensor init sends stop-continuous first (continuous mode survives a
  reboot, so the start command was being NACKed), and uses 0x3615
  (differential-pressure compensation) rather than 0x3603 (mass flow).
- Measurement CRCs are now validated instead of discarded.

### iPhone setup notes (worth putting in the customer guide)

- iOS routes over cellular when the setup network has no internet, so the
  page won't load. Airplane Mode (with WiFi back on) forces it back.
- After a failed attempt iOS caches "no portal here" and stops probing, so
  the page stops auto-popping. Forget This Network, then rejoin.

### Bench tip

A dead sensor looks like a firmware bug. If pressure reads exactly
±136.53 Pa (raw ±32768) or the temperature is far from room temperature,
suspect the sensor itself — swapping ours fixed it outright.

## v1.8.0 — one-tap setup handoff, adaptive sampling

- The setup success page now shows a "Finish setup" button whose link
  carries the Device ID — nothing to remember or screenshot. Wait for
  SmartFilter_Setup to disappear (phone auto-rejoins home WiFi), tap, done.
- Adaptive sampling: every 10 s while the blower runs (crisp cycle edges
  on the graph), every 60 s while idle.
