# MySmartFilter — Launch Roadmap

**Goal:** public launch in ~3 months.
**Business model:** razor-and-blades with a freemium split — buy the monitor
and get live data free (dashboard + smart home); enroll in **Filter AutoShip**
(automatic filter shipping) to unlock the energy-savings calculation,
historical trending, and advanced HVAC diagnostics (future). No separate
subscription fee — filters are the revenue.
**Fulfillment (launch):** manual dropship from an admin order queue.

## Tier enforcement ✅

- [x] Server-side gates: history queries clamp to a 1-hour live window for
  free accounts (`sensor.getByTimeRange`), CSV export is member-only (403)
- [x] UI: Filter Health card shows a locked/upsell state for free tier;
  chart ranges beyond 1h are locked with an AutoShip hint; Export hidden
- [x] v1 API: `plan` field; energy-model outputs (filterLifePct,
  filterStatus, runtimeHours, extraEnergyCostCents) are null on free —
  HA integration degrades gracefully (live sensors work, premium unknown)
- [x] Device LED: button press replays server's filter verdict (solid =
  OK, 3 slow blinks = soon, 6 fast = replace) cached from batch responses

## Phase 0 — Production blockers ✅

- [x] Delete unauthenticated `GET /api/sensor` and `/api/debug-env`
- [x] Validate Stripe/cron env vars through `src/env.js`
- [x] Remove public `sensor.create` tRPC mutation (unauthenticated write)
- [x] `/api/device/register` token leak — device-secret handshake
  (firmware presents a self-generated secret to re-fetch its token)
- [x] Offline sweep made schedule-agnostic (works on daily Hobby cron)
- [x] Fix filter-preference resolution (device-specific → user default)

## Phase 1 — Energy-cost model ✅

The core product promise: replace the filter when the extra electricity it
burns exceeds the price of a new one.

- [x] `src/lib/energy.ts` — physics: `extraWatts = ΔP_rise × airflow / η`,
  blower runtime detected from ΔP > 5 Pa (pressure is ~0 when the blower is off)
- [x] Per-reading accrual of runtime + extra cost on ingest
- [x] Clean-filter baseline auto-captured on first blower-on reading
- [x] Energy-cost alert → email → 24 h grace → auto-order — both blower
  types: ECM accrues direct extra blower watts; PSC accrues the
  system-runtime penalty (less airflow → less capacity → compressor and all
  run longer to satisfy the thermostat)
- [x] HVAC settings UI (blower type, airflow CFM, electricity rate)
- [x] Filter Health card with cost-vs-price progress meter
- [x] "I replaced my filter" reset flow

**Deploy note:** run `npm run db:push` (or a migration) — `Device` gained
`deviceSecretHash`, `blowerType`, `airflowCfm`, `electricityRateCents`,
`baselineDeltaP`, `filterInstalledAt`, `runtimeHours`,
`extraEnergyCostCents`, `lastAccrualAt`.

## Phase 2 — Money movement ✅

- [x] Saved payment methods: checkout saves the card
  (`setup_future_usage: off_session`), `/settings/billing` adds one without a
  purchase (setup-mode Checkout), webhook stores the payment method
- [x] Off-session PaymentIntent in the auto-order cron — auto-orders charge
  the card on file; declined cards → `payment_failed` + fix-it email
- [x] Shipping address on file (auto-captured from checkout, editable at
  `/settings/billing`)
- [x] Admin role + `/admin/orders` queue: ready-to-ship list with items/SKU +
  address, mark-shipped with tracking → customer email
  (`npx tsx scripts/make-admin.ts <email>` grants access)
- [x] One-click tokenized cancel link in alert emails (`/api/alert/cancel`)

**Deploy note:** `npm run db:push` again — `User` gained billing/shipping
columns, `Order` gained tracking fields, `FilterAlert` gained `cancelToken`.
Also removed the committed `.env.production` — **rotate the Neon database
password and Stripe webhook secret**, both were in git history.

## Phase 3 — Launch surface ✅ (one founder decision open)

- [x] Landing page: hero rewritten around the energy-cost pitch, footer with
  real links (was dead `#` links + a fake subscribe form)
- [x] Terms of Service (`/terms`) + Privacy Policy (`/privacy`) — drafts,
  founder should read before launch
- [x] Rate limiting on `/api/sensor`, `/api/device/register`, `/api/v1/*`,
  `/api/alert/cancel` (in-memory per-instance — swap for Upstash at scale)
- [ ] **Founder decision:** Vercel Pro + crons back to `*/15` and hourly
- [x] `/install` customer installation guide — diagrams of the four common
  HVAC layouts, universal tap rules, safety cautions; "Installation" nav tab
- [x] Furnace make/model per device (HVAC settings card + profile list)
- [x] PWA manifest + generated icons — dashboard installs on phones
- [x] Welcome email on signup (NextAuth createUser event)
- [x] Stopped logging device tokens in the sensor route

## Phase 4 — Hardware launch checklist

Software side can spec; physical work is on the founder:

- [ ] Lock BOM: ESP32 module (pre-certified, e.g. ESP32-WROOM-32E) + Sensirion
  SDP810-500 + enclosure + tubing/ports
- [x] Firmware: device-secret handshake written (generated from hardware RNG
  on first boot, stored in EEPROM config, sent on `/api/device/register`) —
  **needs a hardware flash + test before the pilot batch**
- [x] Hardware Rev A design doc: 3×AA + TPS63031 buck-boost wiring, enclosure
  concept, magnet-primary mounting, ~$47 pilot BOM (artifact "Hardware Rev A")
- [x] Printable enclosure CAD (`hardware/enclosure/` — parametric CadQuery
  source + STLs + STEP; PETG, no supports). **Pilot decision: USB-powered
  variant** (`*-usb.stl`, plug-through wall opening, no battery bay, no
  TPS63031) — simpler, cheaper (~$8–10/unit less), matches the "plug in
  the power adapter" site copy. Battery variant + Rev B firmware stay in
  the repo for a future battery SKU. **Founder: print the USB variant and
  fit-check the dev board before the pilot run**
- [x] Battery architecture backend: `POST /api/sensor/batch` (sample locally,
  upload hourly with age-offset timestamps, exception-push on alerts),
  `Device.batteryPct` + low-battery email, cadence-aware offline detection
  (3 missed check-ins) — **prod needs 2-column ALTER before deploy**
- [x] Deep-sleep batch firmware (Rev B) — compile-verified with the real ESP32
  toolchain (RAM 14.8%, flash 77%); needs a hardware flash test before pilot
- [ ] QR label workflow: deviceId printed at flash time, QR resolves to
  `mysmartfilter.com/setup?device=<id>`
- [ ] FCC: unintentional-radiator route using the module's modular cert
- [ ] Install kit: filter-slot mounting, upstream/downstream pressure taps
- [ ] Pilot batch (~25 units) before public sale

## Smart-home bridge ✅ (software) — founder: platform accounts

- [x] OAuth2 account-linking server: consent screen (`/oauth/authorize`),
  token endpoint (auth-code + refresh grants), hashed secrets/tokens,
  `scripts/create-oauth-client.ts` to mint per-platform credentials
- [x] Normalized bridge API (`/api/bridge/devices`) with tier rules intact
- [x] Google Home cloud-to-cloud fulfillment (`/api/bridge/google` —
  SENSOR + SensorState: FilterCleanliness/FilterLifeTime)
- [x] SmartThings Schema connector (`/api/bridge/smartthings` — filterStatus,
  temperature, battery, healthCheck)
- [x] Alexa Smart Home lambda (`integrations/alexa/lambda/`) → bridge API
- [ ] **Founder:** create the three free developer accounts and paste in
  URLs/credentials — step-by-step in `docs/smart-home-bridge.md`
- [ ] Proactive state push + "Works with" certifications (during cert phase)

## Advanced HVAC diagnostics (premium tier — needs pilot data first)

- **Cycle-performance trending:** we already record temperature + blower
  state every 30 s, so each heating/cooling cycle yields "minutes to move
  the return air X degrees." Trending that per-cycle rate over months
  reveals declining capacity (dirty filter, low refrigerant, failing
  compressor) — but it MUST be weather-normalized (outdoor temp / degree
  days are the dominant confounder; naive trending false-alarms every heat
  wave). Cross-validates the PSC runtime-penalty model with measured data.
  Plan: per-cycle summary extraction server-side once pilot data exists.
- **Weather + runtime correlation (data groundwork):** SHIPPED first slice
  2026-09-16 — DeviceLocation geocoding (Census oneline → Open-Meteo zip
  fallback, self-provisioned table) + on-demand Open-Meteo hourly fetch
  powering a toggleable outdoor temp/humidity overlay on the device charts
  (hourly lines on live views, daily MAX on 7d/30d; Open-Meteo attribution
  in UI). Still to come: nightly stored pulls per grid cell (apparent temp /
  cloud cover / radiation) → join against runtime-per-day. Unlocks weather-normalized filter
  trending and the four derived diagnostics: ΔP plateau (runtime-normalized),
  runtime vs degree-days, within-run ΔP sag (coil wetness — measured at
  ~1.3 Pa on the pilot; extreme sag = icing early-warning), and pull-down
  rate (°F/hr while running = delivered capacity).
- **Google Nest sandbox integration (pilot instrument):** SDM API exposes
  indoor humidity (Humidity trait) + thermostat state. Sandbox tier = $5
  one-time, 25 users / 5 homes cap — perfect for validating the sag↔indoor-RH
  correlation on the pilot before Rev B ships its own RH chip. Commercial
  tier needs Google certification (security assessment) — NOT a launch
  dependency; revisit only if diagnostics headline demands it.
  **LIVE 2026-09-16:** founder completed Device Access registration +
  OAuth client and connected the pilot Nest — humidity samples flowing
  ~every 5 min (see docs/NEST_SANDBOX.md for the setup + gotchas).
  Next: after ~2 weeks of humid/dry contrast, correlate within-run ΔP
  sag vs indoor RH (add a NestSample read endpoint for analysis then).
- **RH chip on Rev B — PROMOTED from candidate to planned:** a ~$2 humidity
  sensor measuring the actual return-air stream (better placement than any
  wall thermostat) on every unit, no third-party OAuth, no user caps. The
  coil-wetness / latent-load science the Nest pilot validates runs fleet-wide
  on this.
  **DESIGNED 2026-11-28, revised -29:** full Rev B custom PCB in
  hardware/rev-b/ — KiCad 7 project (ESP32-WROOM-32E, USB-C power, SHT30
  RH chip, glow-LED + thermistor JST jacks, EN/BOOT buttons, flash
  header), DRC-clean, schematic netlist-verified, PCBWay gerber/BOM/CPL
  package ready to upload (fab/ORDERING.md). The SDP810 stays off-board
  (barbs-up it stands 24 mm — over the enclosure's 22 mm interior — and
  the tubes must exit the end wall): it wall-mounts with barbs through
  the existing tube holes and connects by a latching JST-PH pigtail,
  matching the pilot's proven geometry. Replaces the dev-board +
  hand-soldered loom.
- **Zoned systems (field discovery 2026-12, Fred's Heartwood unit):** the
  system has two zones with supply-side dampers, so airflow across the one
  filter changes with damper position even at constant blower output — ΔP
  readings land in distinct per-zone-state plateaus (multi-modal), like a
  heating/cooling mode split but driven by zone calls. Implications: the
  dry-window median can hop between plateaus day to day (trend line jitter
  that is NOT filter loading), and baseline/threshold logic should
  eventually cluster readings by mode (zone state) before trending. Watch
  Heartwood's daily bars for bimodality; a per-mode baseline is the same
  machinery the heating/cooling split needs — build once, cover both.
- **Acoustic anomaly detection (Rev B hardware):** ~$0.50 MEMS mic on the
  monitor. On-device feature extraction only (band energies/levels — NEVER
  raw audio off the device; privacy stance worth advertising). Learn each
  home's baseline sound signature; alert on deviation (bearing whine, belt
  squeal, rattle, short-cycling). Long-term: fleet-wide failure signatures
  = "your blower motor sounds like ones that failed within 60 days."

## First customers + connectivity (decided 2026-11-30)

- **Beachhead order:** smart-home early adopters → short-term-rental (STR)
  hosts → single-family-rental (SFR) property managers. Apartments skipped
  for now (access + connectivity friction). Incumbent to displace is the
  thermostat's filter timer ("timers guess, we measure"); Second Nature's
  wedge-free subscriptions are the AutoShip comparable (our wedge:
  install verification + real readings).
- **No-WiFi units — the decision:** Rev B stays WiFi-only; connectivity
  for rentals is solved by deployment tier, not new radios.
  1. **STR:** host WiFi exists — current product as-is.
  2. **Clustered units / buildings:** sell a kit option — monitor(s) +
     a bench-preconfigured ~$50 LTE travel router (plus repeater where
     needed). Zero engineering; works today; "plug in two boxes."
  3. **Scattered SFR without internet:** future **Rev C cellular variant**
     (LTE-M/NB-IoT, e.g. Blues Notecard class, ~$30-50 BOM adder). The
     batched-upload pipeline and outage recovery carry over; dry-window
     summaries every ~10 min fit multi-year IoT data plans.
  4. **LoRa-to-office gateway: shelved.** Only serves the clustered case
     (which cheap WiFi infra already solves), the office is miles away in
     scattered SFR portfolios, it needs a second radio + a gateway SKU,
     and OTA firmware can't fit through LoRa bandwidth (unpatchable field
     units). Revisit only if we deliberately chase large multifamily, and
     re-compare against one LTE router per building first.

## Later / ideas

- **Industrial filtration spin-off (CPG plants: Mars/General Mills/Frito-Lay
  class).** Thousands of filters per plant (AHUs, makeup air, dust
  collectors/baghouses) at 6-10 in. w.c. — today monitored by $50 Magnehelic
  dial gauges on clipboard rounds; the wireless incumbent (Rosemount DP) is
  $2-4k/point, leaving a wide middle. Plant IT/OT (Purdue model, IEC 62443)
  won't allow vendor devices on their networks → the industry-standard
  architecture is a vendor-owned parallel network: battery LoRa nodes →
  one gateway with CELLULAR backhaul, never touching plant infrastructure
  (the LoRa verdict flips here: 1 site × 1000 points amortizes the gateway,
  vs rentals' 40 sites × 1 point). Hardware delta: kPa-range sensor (the
  XGZP Rev B candidate covers it), battery + deep-sleep batch firmware
  (already compile-verified), tube-tap layout keeps electronics outside
  dusty/Class II zones. Analytics transfer: post-pulse-clean reading ==
  our dry-window discipline (bag blinding = rising post-clean baseline;
  broken bag = sudden drop). Hooks: energy (a 50k CFM AHU at +2 in. ≈
  $12-15k/yr), FSMA/GFSI filter-change audit logs, NFPA 652/654 dust
  compliance. Same razor-and-blades: filters are already bought on supply
  contracts. Frictions: 6-18 mo enterprise sales cycles, IP69K washdown
  zones, possible HazLoc cert. Park until residential launch is stable.

- 📷 Furnace-label photo identification (Claude vision reads the rating plate
  → auto-fills make/model/blower/airflow). Built once and parked by founder
  decision — restore from PR #13 history (commit b278ec4: identify-furnace
  route + photo UI in device-settings) and add `ANTHROPIC_API_KEY` in Vercel.
- HVAC troubleshooting insights (short-cycling detection from runtime patterns,
  frozen-coil signature: rising ΔP with falling supply temperature)
- Native mobile app (React Native/Expo) once PWA outgrows itself
- Distributor/3PL integration when manual dropship exceeds ~50 orders/mo
- Multi-tenant / property-manager accounts (many devices, one payer)
