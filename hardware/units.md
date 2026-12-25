# Built units — roster

Every physical monitor, its device ID, and what's inside. Device ID =
`SF` + efuse MAC (byte-reversed vs the colon notation flash tools print).

| # | Device ID | Build | Board | Firmware at build | Notes |
|---|---|---|---|---|---|
| 1 | SF4453DF470968 | Rev A (pilot) | DOIT DevKit, micro-USB | up through v1.12.0 OTA | On the founder's HVAC since 2026-08. Loom solder + 500 Pa sensor swap pending. |
| 2 | SFC0CB7DBD2A58 | Rev A (proto) | USB-C clone DevKit, CP2102, esptool MAC 58:2a:bd:7d:cb:c0 | v1.12.0 (flashed 2026-12-25) | First soldered-loom unit. Glow LED not wired at first build. Reflash to v1.12.1 for the Nordic setup portal. |

Add a row per unit as it's built: the device ID shows on the setup
portal, and the QR label encodes
`https://www.mysmartfilter.com/setup/device?device=<ID>`.
