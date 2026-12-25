#include <WiFi.h>
#include <WebServer.h>
#include <DNSServer.h>
#include <HTTPClient.h>
#include <HTTPUpdate.h>
#include <WiFiClientSecure.h>
#include <ArduinoJson.h>
#include <EEPROM.h>
#include <Wire.h>
#include <time.h>
#include <Update.h>
#include "ca_bundle.h"

// Firmware version — overridden by FIRMWARE_VERSION build flag in platformio.ini
#ifndef FIRMWARE_VERSION
  #define FIRMWARE_VERSION "1.0.0"
#endif

// EEPROM storage structure
struct Config {
  char magic[5];  // "SF03" + NUL. SF03 = magic widened to 5B + apiToken to 80B;
                  // an SF02 blob read into this layout is byte-shifted, so the
                  // version MUST change to force a clean wipe.
  char ssid[33];
  char password[64];
  char deviceId[17];  // 16 chars + null terminator
  char apiToken[80];  // server issues "sf_" + 64 hex = 67 chars + NUL
  char deviceSecret[65];  // self-generated, proves ownership on re-register
  bool configured;
  // Appended after SF02 shipped — layout stays SF02-compatible (older
  // firmware simply reads a shorter struct). Only the exact value 1 means
  // "OTA applied, awaiting proof of life" (uninitialized EEPROM is 0xFF).
  uint8_t otaPending;
};

// Configuration constants
const char* AP_SSID = "SmartFilter_Setup";
const char* AP_PASSWORD = "";  // Open network for easy access
#ifndef API_BASE_URL
  #define API_BASE_URL "https://mysmartfilter.com/api"
#endif
const char* API_BASE_URL_STR = API_BASE_URL;
const byte DNS_PORT = 53;
const int CONFIG_VERSION = 1;

#include <esp_task_wdt.h>

// Hardware configuration
#define SDP810_I2C_ADDRESS 0x25
#define LED_PIN 2      // Built-in LED (dev board) — mirrors "online"
#define LED_R_PIN 25   // Glow-top RGB LED (common cathode, 220 Ω per leg)
#define LED_G_PIN 26
#define LED_B_PIN 27

// ── Presence detection (BLE proximity) ───────────────────────────────────────
// Phones and wearables constantly emit BLE advertisements. A strong RSSI
// means someone is within a few meters — swell the glow to full brightness
// for PRESENCE_HOLD_MS, then settle back to a faint idle glow. Detects
// phones, not people: good enough for "it lit up when I walked over".
#ifdef ENABLE_PRESENCE
#include <NimBLEDevice.h>
static volatile unsigned long presenceUntilMs = 0;
const unsigned long PRESENCE_HOLD_MS = 10UL * 60UL * 1000UL;  // 10 minutes
const int PRESENCE_RSSI_DBM = -60;      // ≈ within 2-4 m through a pocket
const uint8_t GLOW_DIM_PCT = 15;        // idle brightness when nobody near

class PresenceScanCallbacks : public NimBLEAdvertisedDeviceCallbacks {
  void onResult(NimBLEAdvertisedDevice* d) override {
    if (d->getRSSI() >= PRESENCE_RSSI_DBM) {
      presenceUntilMs = millis() + PRESENCE_HOLD_MS;
    }
  }
};

// Duty-cycled: a 3 s passive scan every 30 s. Continuous scanning
// (v1.10.0/1.10.1) starved and fragmented the heap until TLS died —
// short bursts give the same walk-up latency at ~10% of the pressure.
const unsigned long PRESENCE_SCAN_EVERY_MS = 30UL * 1000UL;
const uint32_t PRESENCE_SCAN_SECS = 3;
static unsigned long lastPresenceScanMs = 0;

void startPresenceScan() {
  NimBLEDevice::init("");
  NimBLEScan* scan = NimBLEDevice::getScan();
  scan->setAdvertisedDeviceCallbacks(new PresenceScanCallbacks(), false);
  scan->setActiveScan(false);        // passive: listen only, radio-polite
  scan->setDuplicateFilter(false);   // repeated adverts must keep refreshing
  scan->setInterval(320);            // ~10% radio duty within a burst
  scan->setWindow(32);
  scan->setMaxResults(0);            // callback-only, never store results
  Serial.println("[presence] BLE configured (duty-cycled scan)");
}

void presenceTick() {
  if ((unsigned long)(millis() - lastPresenceScanMs) < PRESENCE_SCAN_EVERY_MS)
    return;
  NimBLEScan* scan = NimBLEDevice::getScan();
  if (scan->isScanning()) return;
  // Heap guard: TLS needs big contiguous blocks — skip a burst under pressure
  if (ESP.getFreeHeap() < 70000) {
    Serial.printf("[presence] heap low (%u), skipping scan burst\n", ESP.getFreeHeap());
    lastPresenceScanMs = millis();
    return;
  }
  lastPresenceScanMs = millis();
  scan->start(PRESENCE_SCAN_SECS, nullptr, false);
}

bool presenceNear() {
  return (long)(presenceUntilMs - millis()) > 0;
}
#else
void startPresenceScan() {}
void presenceTick() {}
bool presenceNear() { return true; }
#endif

// ── Glow-top status light ────────────────────────────────────────────────────
// The lid diffuses an RGB LED into an ambient status glow (no button):
//   pulsing blue   = setup mode (join SmartFilter_Setup from your phone)
//   amber blink    = connecting to WiFi
//   soft green     = online, filter healthy
//   solid amber    = filter due soon
//   breathing red  = replace filter now
//   fast red blink = can't reach MySmartFilter (check WiFi/internet)
enum GlowState {
  GLOW_SETUP,
  GLOW_CONNECTING,
  GLOW_OK,
  GLOW_SOON,
  GLOW_NOW,
  GLOW_ERROR,
};
static GlowState glowState = GLOW_CONNECTING;
static char lastFilterStatus[16] = "ok";

void glowSet(uint8_t r, uint8_t g, uint8_t b) {
  ledcWrite(0, r);
  ledcWrite(1, g);
  ledcWrite(2, b);
}

// Status states dim to a faint glow when nobody is nearby; setup,
// connecting, and error always show at full brightness — those are the
// states where someone needs to see the light from across the room.
void glowSetStatus(uint8_t r, uint8_t g, uint8_t b) {
#ifdef ENABLE_PRESENCE
  if (!presenceNear()) {
    glowSet((r * GLOW_DIM_PCT) / 100, (g * GLOW_DIM_PCT) / 100,
            (b * GLOW_DIM_PCT) / 100);
    return;
  }
#endif
  glowSet(r, g, b);
}

// Non-blocking update, call every loop pass. Breathing = triangle wave.
void glowTick() {
  unsigned long t = millis();
  uint8_t tri = (t / 8) % 512;            // 0..511 over ~4 s
  if (tri > 255) tri = 511 - tri;         // triangle 0..255..0
  bool blinkSlow = (t / 500) % 2 == 0;
  bool blinkFast = (t / 150) % 2 == 0;

  switch (glowState) {
    case GLOW_SETUP:      glowSet(0, 0, 40 + (tri * 3) / 4); break;
    case GLOW_CONNECTING: glowSet(blinkSlow ? 180 : 0, blinkSlow ? 90 : 0, 0); break;
    case GLOW_OK:         glowSetStatus(0, 60, 4); break;           // calm green
    case GLOW_SOON:       glowSetStatus(200, 90, 0); break;         // amber
    case GLOW_NOW:        glowSetStatus(40 + (tri * 6) / 8, 0, 0); break; // breathing red
    case GLOW_ERROR:      glowSet(blinkFast ? 220 : 0, 0, 0); break;
  }
}

void glowFromFilterStatus() {
  if (strcmp(lastFilterStatus, "replace_now") == 0) glowState = GLOW_NOW;
  else if (strcmp(lastFilterStatus, "replace_soon") == 0) glowState = GLOW_SOON;
  else glowState = GLOW_OK;
}

// Global objects
WebServer server(80);
DNSServer dnsServer;
Config config;
WiFiClientSecure apiClient;  // TLS with pinned root CAs for all API calls
bool wifiConnected = false;
bool lastSendOk = false;
// Self-healing: whatever wedges the network (heap fragmentation, radio
// coexistence, router weirdness), a reboot restores the known-good boot
// path. Never let the monitor silently stop reporting.
uint8_t consecutiveSendFailures = 0;
const uint8_t MAX_SEND_FAILURES = 5;
// Sensor-fault visibility: a mute sensor (loose wire, dead part) must never
// look like a dead device. After N invalid reads we heartbeat the server
// with status "error" (dashboard shows online + sensor fault), blink the
// onboard LED, and retry sensor init — which self-heals a flaky connection.
uint8_t consecutiveInvalidReads = 0;
bool sensorFault = false;
// Why the last read failed — reported in the fault heartbeat so bus
// corruption (wiring/EMI), a mute sensor, and a dead sensor are
// distinguishable from the dashboard: "error-crc" / "error-nack" / "error-temp"
char lastSensorFail[8] = "nack";
unsigned long lastSensorReinitMs = 0;
unsigned long lastFaultHeartbeatMs = 0;
const uint8_t SENSOR_FAULT_AFTER_READS = 3;
const unsigned long SENSOR_REINIT_EVERY_MS = 30UL * 1000UL;
const unsigned long FAULT_HEARTBEAT_EVERY_MS = 60UL * 1000UL;
// Auto-recovery from setup mode: a CONFIGURED unit only sits in setup mode
// because a join failed (e.g. it rebooted after a power outage while the
// router was still down). Reboot-and-retry every few minutes, unless someone
// is actively using the setup portal.
unsigned long lastPortalActivityMs = 0;
const unsigned long SETUP_RETRY_MS = 5UL * 60UL * 1000UL;
unsigned long lastReading = 0;
// Adaptive sampling: granular while the blower runs (cycle edges matter for
// the runtime graph), relaxed while it's off (nothing is changing).
const unsigned long ACTIVE_INTERVAL_MS = 10000;  // blower on — every 10 s
const unsigned long IDLE_INTERVAL_MS = 60000;    // blower off — every 60 s
unsigned long readingInterval = ACTIVE_INTERVAL_MS;  // start eager

// ── Oversampling (loss-in-weight-feeder style) ──────────────────────────────
// The sensor already runs in continuous "average till read" mode, so every
// read returns the mean of its internal 0.5 ms samples since the previous
// read. We layer robust statistics on top: sub-sample once a second (each
// sub-read = a clean 1 s average), and at publish time send the MEDIAN of
// the window — immune to single-sample spikes and blower-transition
// contamination — plus the standard deviation. The std doubles as a
// turbulence index that tracks airflow (fluctuation power scales with
// dynamic pressure), giving a free relative-flow signal per reading.
const unsigned long SUBSAMPLE_MS = 1000;
const uint8_t SAMPLE_BUF_MAX = 64;  // 60 s idle window at 1 Hz fits
float samplePBuf[SAMPLE_BUF_MAX];
float sampleTBuf[SAMPLE_BUF_MAX];
uint8_t sampleN = 0;
unsigned long lastSubsample = 0;

// Sensor data structure
struct SensorData {
  float pressure;
  float temperature;
  bool valid;
};

// Aggregated publish payload: median pressure + spread over the window
struct AggregatedData {
  float pressure;     // median of window sub-samples
  float pressureStd;  // std dev of window sub-samples
  float temperature;  // mean temperature
  uint8_t samples;
};

// ── Batched uploads (v1.12.0) ───────────────────────────────────────────────
// One HTTPS request per reading was ~6 req/min while the blower ran — the
// dominant serverless-compute cost at fleet scale. Readings are still
// aggregated on the same cadence (identical data resolution in the cloud);
// they just ride together in one POST /sensor/batch flush per minute. Each
// carries ageSeconds so the server reconstructs exact timestamps — charts
// are unchanged. A failed flush KEEPS the buffer (those readings retry on
// the next flush), so brief network blips lose nothing.
struct BatchedReading {
  float pressure;
  float pressureStd;
  float temperature;
  unsigned long takenAtMs;
};
const uint8_t BATCH_BUF_MAX = 30;              // ~5 min active / 30 min idle backlog
const unsigned long FLUSH_INTERVAL_MS = 60000; // one request per minute
BatchedReading batchBuf[BATCH_BUF_MAX];
uint8_t batchN = 0;
unsigned long lastFlushMs = 0;
bool firstFlushDone = false;  // first reading after boot flushes immediately

static AggregatedData aggregateWindow() {
  AggregatedData a = {0, 0, 0, sampleN};
  if (sampleN == 0) return a;
  // median via insertion sort on a copy (n <= 64)
  float sorted[SAMPLE_BUF_MAX];
  memcpy(sorted, samplePBuf, sampleN * sizeof(float));
  for (uint8_t i = 1; i < sampleN; i++) {
    float v = sorted[i];
    int8_t j = i - 1;
    while (j >= 0 && sorted[j] > v) { sorted[j + 1] = sorted[j]; j--; }
    sorted[j + 1] = v;
  }
  a.pressure = (sampleN % 2)
                   ? sorted[sampleN / 2]
                   : 0.5f * (sorted[sampleN / 2 - 1] + sorted[sampleN / 2]);
  float mean = 0, tMean = 0;
  for (uint8_t i = 0; i < sampleN; i++) { mean += samplePBuf[i]; tMean += sampleTBuf[i]; }
  mean /= sampleN; tMean /= sampleN;
  float var = 0;
  for (uint8_t i = 0; i < sampleN; i++) {
    float d = samplePBuf[i] - mean;
    var += d * d;
  }
  a.pressureStd = (sampleN > 1) ? sqrtf(var / (sampleN - 1)) : 0.0f;
  a.temperature = tMean;
  return a;
}

// ── Sensor auto-zero ─────────────────────────────────────────────────────────
// Cheap MEMS differential sensors drift a few Pa; the blower being OFF is a
// free zero reference (true ΔP ≈ 0). When readings sit dead-flat near the
// current zero for a full window (~10 min at 30 s cadence), that plateau IS
// zero — adopt it. Dual guard: stability (blower-on air is turbulent) and
// proximity (a genuine steady pressure far from zero is never adopted).
static float azZeroOffset = 0.0f;
static const int AZ_WINDOW = 20;
static const float AZ_STABILITY_PA = 2.0f;   // max spread of an "off" plateau
static const float AZ_MAX_DRIFT_PA = 15.0f;  // max believable drift step
static float azBuf[AZ_WINDOW];
static int azCount = 0, azIdx = 0;

float applyAutoZero(float raw) {
  azBuf[azIdx] = raw;
  azIdx = (azIdx + 1) % AZ_WINDOW;
  if (azCount < AZ_WINDOW) azCount++;

  if (azCount == AZ_WINDOW) {
    float mn = azBuf[0], mx = azBuf[0], sum = 0;
    for (int i = 0; i < AZ_WINDOW; i++) {
      mn = min(mn, azBuf[i]);
      mx = max(mx, azBuf[i]);
      sum += azBuf[i];
    }
    float mean = sum / AZ_WINDOW;
    if ((mx - mn) < AZ_STABILITY_PA && fabsf(mean - azZeroOffset) < AZ_MAX_DRIFT_PA) {
      azZeroOffset = mean;
    }
  }
  return raw - azZeroOffset;
}

// HTML for captive portal
const char SETUP_HTML[] PROGMEM = R"rawliteral(
<!DOCTYPE html>
<html>
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Smart Filter Setup</title>
    <style>
        /* Nordic Arch (light) — mirrors the site + email palette. Served
           offline from the monitor, so system fonts only. */
        body {
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            margin: 0;
            padding: 20px;
            background: #faf8f5;
            color: #1c1b18;
            min-height: 100vh;
        }
        .container {
            max-width: 400px;
            margin: 0 auto;
            background: #ffffff;
            padding: 28px;
            border-radius: 24px;
            border: 1px solid #eeebe4;
        }
        .brand {
            color: #3e8a72;
            font-size: 12px;
            font-weight: 600;
            letter-spacing: 1.2px;
            text-transform: uppercase;
            margin: 0 0 6px 0;
        }
        h1 {
            color: #1c1b18;
            margin: 0 0 8px 0;
            font-size: 28px;
            font-weight: 400;
            font-family: Georgia, 'Times New Roman', serif;
        }
        .subtitle {
            color: #55524a;
            margin: 0 0 24px 0;
            font-size: 14px;
        }
        .status {
            background: #e7efe9;
            border-left: 4px solid #3e8a72;
            padding: 12px;
            margin-bottom: 20px;
            border-radius: 10px;
        }
        input[type="text"], input[type="password"] {
            width: 100%;
            padding: 12px 14px;
            margin: 8px 0;
            border: 2px solid #eeebe4;
            border-radius: 12px;
            font-size: 16px;
            background: #faf8f5;
            color: #1c1b18;
            transition: border-color 0.3s;
            box-sizing: border-box;
        }
        input:focus {
            outline: none;
            border-color: #3e8a72;
            background: #ffffff;
        }
        label {
            display: block;
            margin-top: 15px;
            color: #55524a;
            font-weight: 600;
            font-size: 13px;
            letter-spacing: 0.3px;
        }
        button {
            width: 100%;
            padding: 14px;
            margin-top: 20px;
            background: #3e8a72;
            color: #ffffff;
            border: none;
            border-radius: 9999px;
            font-size: 16px;
            font-weight: 600;
            cursor: pointer;
            transition: background 0.2s;
        }
        button:hover {
            background: #2e6c59;
        }
        button:disabled {
            opacity: 0.5;
            cursor: not-allowed;
        }
        .device-id {
            background: #faf8f5;
            border: 1px solid #eeebe4;
            padding: 10px;
            border-radius: 8px;
            font-family: ui-monospace, Menlo, monospace;
            margin: 8px 0 2px 0;
            word-break: break-all;
            color: #1c1b18;
        }
        .step {
            background: #faf3ec;
            border: 1px solid #e8cdb4;
            color: #55524a;
            padding: 14px;
            border-radius: 12px;
            margin: 20px 0;
            font-size: 14px;
        }
        .step strong { color: #b9652f; }
        .spinner {
            display: none;
            width: 20px;
            height: 20px;
            border: 3px solid #eeebe4;
            border-top: 3px solid #3e8a72;
            border-radius: 50%;
            animation: spin 1s linear infinite;
            margin: 20px auto;
        }
        @keyframes spin {
            0% { transform: rotate(0deg); }
            100% { transform: rotate(360deg); }
        }
        .error {
            color: #dc2626;
            font-size: 14px;
            margin-top: 5px;
        }
        .success {
            color: #3e8a72;
            font-size: 14px;
            margin-top: 5px;
        }
        #networks {
            margin: 10px 0;
        }
        .network-item {
            padding: 11px 14px;
            margin: 6px 0;
            border: 2px solid #eeebe4;
            border-radius: 12px;
            cursor: pointer;
            background: #ffffff;
            transition: all 0.2s;
        }
        .network-item:hover {
            border-color: #3e8a72;
            background: #e7efe9;
        }
        .signal-strength {
            float: right;
            color: #8a867c;
        }
    </style>
</head>
<body>
    <div class="container">
        <p class="brand">MySmartFilter</p>
        <h1>Monitor setup</h1>
        <p class="subtitle">Connect your smart filter monitor to WiFi</p>
        
        <div class="status">
            <strong>Device ID:</strong>
            <div class="device-id" id="deviceId">Generating...</div>
        </div>

        <form id="setupForm">
            <label>WiFi Network</label>
            <div id="networks">
                <div style="text-align: center; padding: 20px;">
                    <div class="spinner" style="display: block;"></div>
                    <p>Scanning for networks...</p>
                </div>
            </div>
            <input type="text" id="ssid" name="ssid" placeholder="Or enter network name manually" required>
            
            <label>WiFi Password</label>
            <input type="password" id="password" name="password" placeholder="Enter WiFi password" required>
            
            <div class="step">
                <strong>Next Step:</strong> After connecting to WiFi, you'll be redirected to mysmartfilter.com to complete setup and link this device to your account.
            </div>
            
            <button type="submit" id="submitBtn">Connect to WiFi</button>
            <div id="message"></div>
        </form>
    </div>

    <script>
        // The device ID is owned by the firmware (derived from the chip's
        // factory MAC) — fetch it so the label QR and the account link match
        let deviceId = '';
        fetch('/deviceinfo')
            .then(r => r.json())
            .then(d => {
                deviceId = d.deviceId;
                document.getElementById('deviceId').textContent = deviceId;
            })
            .catch(() => {
                document.getElementById('deviceId').textContent = 'unavailable';
            });

        // Scan for WiFi networks
        function scanNetworks() {
            fetch('/scan')
                .then(response => response.json())
                .then(data => {
                    const networksDiv = document.getElementById('networks');
                    if (data.networks && data.networks.length > 0) {
                        networksDiv.innerHTML = '<p style="margin: 5px 0; color: #666;">Available networks (click to select):</p>';
                        data.networks.forEach(network => {
                            const div = document.createElement('div');
                            div.className = 'network-item';
                            div.innerHTML = `
                                <strong>${network.ssid}</strong>
                                <span class="signal-strength">${network.rssi} dBm</span>
                            `;
                            div.onclick = () => {
                                document.getElementById('ssid').value = network.ssid;
                                // Highlight selected
                                document.querySelectorAll('.network-item').forEach(item => {
                                    item.style.borderColor = '#e5e7eb';
                                });
                                div.style.borderColor = '#3b82f6';
                            };
                            networksDiv.appendChild(div);
                        });
                    } else {
                        networksDiv.innerHTML = '<p style="color: #666;">No networks found. Enter manually.</p>';
                    }
                })
                .catch(error => {
                    console.error('Error scanning:', error);
                    document.getElementById('networks').innerHTML = '<p style="color: #ef4444;">Failed to scan networks</p>';
                });
        }

        // Scan on load
        setTimeout(scanNetworks, 1000);

        // Handle form submission
        document.getElementById('setupForm').addEventListener('submit', function(e) {
            e.preventDefault();
            
            const btn = document.getElementById('submitBtn');
            const msg = document.getElementById('message');
            
            btn.disabled = true;
            btn.textContent = 'Connecting...';
            msg.innerHTML = '<div class="spinner" style="display: block;"></div>';
            
            const formData = new FormData();
            formData.append('ssid', document.getElementById('ssid').value);
            formData.append('password', document.getElementById('password').value);
            formData.append('deviceId', deviceId);
            
            fetch('/configure', {
                method: 'POST',
                body: formData
            })
            .then(response => response.json())
            .then(data => {
                if (data.success) {
                    const id = data.deviceId || deviceId;
                    // The link carries the device ID — nothing to remember or
                    // screenshot. The tap happens AFTER the phone falls back to
                    // home WiFi (this page stays loaded through the switch).
                    msg.innerHTML = `
                      <p class="success">✓ Saved! The monitor is connecting to your WiFi now.</p>
                      <div class="step" style="margin-top:12px;">
                        <strong>One more tap:</strong> wait ~30 seconds for the
                        SmartFilter_Setup network to disappear (your phone
                        reconnects to your home WiFi by itself), then tap:
                        <a href="https://www.mysmartfilter.com/setup/device?device=${id}"
                           style="display:block;text-align:center;margin:14px 0 8px;padding:14px;
                                  background:linear-gradient(135deg,#667eea 0%,#764ba2 100%);
                                  color:white;border-radius:8px;font-weight:600;
                                  text-decoration:none;">
                          Finish setup on MySmartFilter →
                        </a>
                        <span style="font-size:12px;color:#666;">Your Device ID
                        (<span style="font-family:monospace;">${id}</span>) is
                        already in the link — no need to write it down. If the
                        SmartFilter_Setup network reappears instead, the WiFi
                        password didn't work: join it again and retry.</span>
                      </div>`;
                    btn.style.display = 'none';
                } else {
                    msg.innerHTML = `<p class="error">✗ ${data.message || 'Connection failed. Please try again.'}</p>`;
                    btn.disabled = false;
                    btn.textContent = 'Connect to WiFi';
                }
            })
            .catch(error => {
                msg.innerHTML = '<p class="error">✗ An error occurred. Please try again.</p>';
                btn.disabled = false;
                btn.textContent = 'Connect to WiFi';
            });
        });
    </script>
</body>
</html>
)rawliteral";

// Forward declarations
void ensureDeviceId();
void syncClock();
void validateOtaBoot();
void startSetupMode();
void handleRoot();
void handleScan();
void handleConfigure();
void checkOTAUpdate();
void startNormalOperation();
bool connectToWiFi();
void registerDevice();
void updateDeviceStatus();
bool sendSensorBatch();
void sendStatusHeartbeat(const char* status);
void initializeSDP810();
SensorData readSDP810();
void loadConfig();
void ensureDeviceSecret();
void saveConfig();
void clearConfig();
bool isConfigured();
void factoryReset();

// Scan results are cached before the AP starts: WiFi.scanNetworks() flips
// the radio into STA mode and goes off-channel mid-scan, which drops or
// wedges soft-AP clients — the AP keeps beaconing but DHCP/TCP go dead.
// Scanning with no AP up (and no clients) is safe.
String cachedScanJson = "{\"networks\":[]}";

static String buildScanJson(int n) {
  String json = "{\"networks\":[";
  for (int i = 0; i < n; i++) {
    if (i > 0) json += ",";
    json += "{";
    json += "\"ssid\":\"" + WiFi.SSID(i) + "\",";
    json += "\"rssi\":" + String(WiFi.RSSI(i)) + ",";
    json += "\"encrypted\":" + String(WiFi.encryptionType(i) != WIFI_AUTH_OPEN);
    json += "}";
  }
  json += "]}";
  return json;
}

void setup() {
  Serial.begin(115200);
  Serial.println("\n\nSmart Filter WiFi Manager Starting...");
  Serial.printf("Firmware: %s\n", FIRMWARE_VERSION);
  
  // Initialize EEPROM
  EEPROM.begin(sizeof(Config));
  loadConfig();
  ensureDeviceId();

  // TLS: only trust our pinned root CAs for API calls
  apiClient.setCACert(CA_BUNDLE);

  // Initialize I2C for sensor
  Wire.begin(21, 22);
  
  // Setup LED for status indication
  // Hardware dead-man timer: if the main loop freezes for any reason
  // (radio deadlock, heap exhaustion, driver bug), the chip reboots itself.
  // 300 s leaves room for the slowest OTA download; a hang recovers in
  // minutes instead of waiting for a human. OTA downloads are safe to
  // interrupt — they write to the inactive slot.
  esp_task_wdt_init(300, true);
  esp_task_wdt_add(NULL);

  pinMode(LED_PIN, OUTPUT);
  // Glow-top RGB: 5 kHz PWM, 8-bit, one channel per color leg
  ledcSetup(0, 5000, 8); ledcAttachPin(LED_R_PIN, 0);
  ledcSetup(1, 5000, 8); ledcAttachPin(LED_G_PIN, 1);
  ledcSetup(2, 5000, 8); ledcAttachPin(LED_B_PIN, 2);
  glowSet(0, 0, 0);
  
  // Check if already configured
  if (isConfigured()) {
    Serial.println("Configuration found. Connecting to WiFi...");
    if (connectToWiFi()) {
      Serial.println("Connected to WiFi. Starting normal operation.");
      initializeSDP810();
      startNormalOperation();
    } else {
      Serial.println("Failed to connect to WiFi. Starting setup mode...");
      startSetupMode();
    }
  } else {
    Serial.println("No configuration found. Starting setup mode...");
    startSetupMode();
  }
}

void loop() {
  esp_task_wdt_reset();  // feed the hardware dead-man timer
  glowTick();
  // No glow LED needed to see a sensor fault: the onboard blue LED blinks
  // fast (~5 Hz) while the sensor is mute, steady otherwise per send state
  if (sensorFault) digitalWrite(LED_PIN, (millis() / 100) % 2);

  if (WiFi.getMode() == WIFI_AP) {
    glowState = GLOW_SETUP;
    // Handle DNS and web server in AP mode
    dnsServer.processNextRequest();
    server.handleClient();

    // Auto-recover after a power outage: the router usually comes back
    // minutes after we do. If we have saved credentials and nobody has
    // touched the setup portal lately, reboot and retry the join — forever.
    if (isConfigured() &&
        (unsigned long)(millis() - lastPortalActivityMs) >= SETUP_RETRY_MS) {
      Serial.println("[setup] configured but offline — rebooting to retry WiFi join");
      delay(200);
      ESP.restart();
    }
  } else if (wifiConnected) {
    presenceTick();  // duty-cycled BLE proximity bursts

    // Sub-sample once a second. Each read returns the sensor's internal
    // average since the previous read (continuous averaging mode), so these
    // are already low-noise 1 s means — the window statistics below reject
    // whatever noise survives.
    if (millis() - lastSubsample >= SUBSAMPLE_MS) {
      lastSubsample = millis();
      SensorData data = readSDP810();

      if (!data.valid) {
        if (consecutiveInvalidReads < 255) consecutiveInvalidReads++;
        if (!sensorFault && consecutiveInvalidReads >= SENSOR_FAULT_AFTER_READS) {
          sensorFault = true;
          Serial.printf("[sensor-fault] entering fault mode (reason: %s)\n", lastSensorFail);
          {
            char st[16];
            snprintf(st, sizeof(st), "error-%s", lastSensorFail);
            sendStatusHeartbeat(st);
          }
          lastFaultHeartbeatMs = millis();
        }
        if (sensorFault) {
          if ((unsigned long)(millis() - lastSensorReinitMs) >= SENSOR_REINIT_EVERY_MS) {
            lastSensorReinitMs = millis();
            Serial.println("[sensor-fault] attempting sensor re-init");
            initializeSDP810();
          }
          if ((unsigned long)(millis() - lastFaultHeartbeatMs) >= FAULT_HEARTBEAT_EVERY_MS) {
            lastFaultHeartbeatMs = millis();
            char st[16];
            snprintf(st, sizeof(st), "error-%s", lastSensorFail);
            sendStatusHeartbeat(st);
          }
          readingInterval = 10000;  // probe often while faulted
        }
      } else {
        if (sensorFault) {
          Serial.println("[sensor-fault] sensor recovered");
          sensorFault = false;
          sendStatusHeartbeat("active");
        }
        consecutiveInvalidReads = 0;
        if (sampleN < SAMPLE_BUF_MAX) {
          samplePBuf[sampleN] = data.pressure;
          sampleTBuf[sampleN] = data.temperature;
          sampleN++;
        }
      }
    }

    // Aggregate the window into one reading on the adaptive cadence and
    // buffer it — network happens at flush time, not here
    if (millis() - lastReading >= readingInterval && sampleN > 0) {
      AggregatedData agg = aggregateWindow();
      sampleN = 0;  // fresh window for the next interval
      // Blower running (ΔP above the on-threshold) → aggregate granularly so
      // the graph shows crisp cycle edges; idle → back off
      readingInterval =
          (agg.pressure >= 5.0f) ? ACTIVE_INTERVAL_MS : IDLE_INTERVAL_MS;

      if (batchN >= BATCH_BUF_MAX) {  // overflow: drop the oldest reading
        memmove(&batchBuf[0], &batchBuf[1],
                (BATCH_BUF_MAX - 1) * sizeof(BatchedReading));
        batchN = BATCH_BUF_MAX - 1;
      }
      batchBuf[batchN].pressure = agg.pressure;
      batchBuf[batchN].pressureStd = agg.pressureStd;
      batchBuf[batchN].temperature = agg.temperature;
      batchBuf[batchN].takenAtMs = millis();
      batchN++;
      Serial.printf("Reading: %.2f Pa (median of %u, std %.2f), %.2f °C — buffered %u\n",
                    agg.pressure, agg.samples, agg.pressureStd, agg.temperature, batchN);

      lastReading = millis();
    }

    // Flush the batch once a minute (immediately for the first reading after
    // boot so the dashboard sees the unit online right away)
    if (batchN > 0 &&
        (!firstFlushDone ||
         (unsigned long)(millis() - lastFlushMs) >= FLUSH_INTERVAL_MS)) {
      if (sendSensorBatch()) {
        Serial.printf("✓ Batch of %u sent (heap %u)\n", batchN, ESP.getFreeHeap());
        firstFlushDone = true;
        batchN = 0;
        consecutiveSendFailures = 0;
        lastSendOk = true;
        digitalWrite(LED_PIN, HIGH);   // onboard LED mirrors "online"
        glowFromFilterStatus();        // glow shows the server's verdict
      } else {
        Serial.println("✗ Batch flush failed — readings kept for retry");
        lastSendOk = false;
        digitalWrite(LED_PIN, LOW);
        glowState = GLOW_ERROR;
        if (++consecutiveSendFailures >= MAX_SEND_FAILURES) {
          Serial.println("[watchdog] repeated send failures — rebooting to recover");
          delay(200);
          ESP.restart();
        }
      }
      lastFlushMs = millis();
    }
    
    // Always-on units rarely reboot — re-check for updates daily
    static unsigned long lastOtaCheck = millis();
    if ((unsigned long)(millis() - lastOtaCheck) >= 24UL * 3600UL * 1000UL) {
      lastOtaCheck = millis();
      checkOTAUpdate();
    }

    // Check WiFi connection
    if (WiFi.status() != WL_CONNECTED) {
      Serial.println("WiFi disconnected. Attempting to reconnect...");
      wifiConnected = connectToWiFi();
    }
  }
}

void startSetupMode() {
  // Scan for networks BEFORE hosting the AP (see cachedScanJson comment).
  WiFi.mode(WIFI_AP_STA);
  Serial.println("[setup] pre-AP WiFi scan starting");
  int n = WiFi.scanNetworks();
  Serial.printf("[setup] pre-AP scan done: %d networks\n", n);
  cachedScanJson = buildScanJson(n);
  WiFi.scanDelete();

  // Back to pure AP before serving. Leaving the STA interface up (AP_STA)
  // lets association and DHCP succeed while TCP never reaches the server —
  // a silent failure that looks exactly like a dead web server.
  WiFi.mode(WIFI_AP);
  delay(100);

  // Trace AP client joins/leaves so a silent data-path failure is visible
  // on serial even when no HTTP arrives
  WiFi.onEvent([](WiFiEvent_t event, WiFiEventInfo_t info) {
    if (event == ARDUINO_EVENT_WIFI_AP_STACONNECTED) {
      Serial.println("[ap] client associated");
      lastPortalActivityMs = millis();
    } else if (event == ARDUINO_EVENT_WIFI_AP_STADISCONNECTED) {
      Serial.println("[ap] client disconnected");
    } else if (event == ARDUINO_EVENT_WIFI_AP_STAIPASSIGNED) {
      Serial.println("[ap] client got DHCP lease");
    }
  });

  // Create AP
  WiFi.softAP(AP_SSID, AP_PASSWORD);

  IPAddress IP = WiFi.softAPIP();
  Serial.print("AP IP address: ");
  Serial.println(IP);
  
  // Setup DNS server to redirect all requests to our captive portal
  dnsServer.start(DNS_PORT, "*", IP);
  
  // Setup web server routes
  server.on("/", handleRoot);
  server.on("/scan", handleScan);
  server.on("/configure", HTTP_POST, handleConfigure);
  server.on("/deviceinfo", []() {
    lastPortalActivityMs = millis();
    Serial.println("[http] GET /deviceinfo");
    server.sendHeader("Access-Control-Allow-Origin", "*");
    server.send(200, "application/json",
                String("{\"deviceId\":\"") + config.deviceId + "\"}");
  });
  server.onNotFound(handleRoot);  // Redirect all 404 to root
  
  lastPortalActivityMs = millis();  // fresh grace window on AP start
  server.begin();
  Serial.println("Setup server started");
  Serial.println("Connect to WiFi network: " + String(AP_SSID));
  Serial.println("Open browser to: http://192.168.4.1");
}

void handleRoot() {
  lastPortalActivityMs = millis();
  Serial.printf("[http] %s %s -> root page\n",
                server.method() == HTTP_POST ? "POST" : "GET",
                server.uri().c_str());
  server.send(200, "text/html", SETUP_HTML);
}

void handleScan() {
  lastPortalActivityMs = millis();
  // Never scan while the AP has clients — serve the pre-AP cache
  Serial.println("[http] GET /scan (cached)");
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.send(200, "application/json", cachedScanJson);
}

void handleConfigure() {
  Serial.println("[http] POST /configure");
  String ssid = server.arg("ssid");
  String password = server.arg("password");

  Serial.println("Received configuration:");
  Serial.println("SSID: " + ssid);
  Serial.println("Device ID: " + String(config.deviceId));

  // Save configuration — deviceId is firmware-owned (MAC-derived), never
  // taken from the client
  ssid.toCharArray(config.ssid, sizeof(config.ssid));
  password.toCharArray(config.password, sizeof(config.password));
  strcpy(config.magic, "SF03");
  config.configured = true;
  
  saveConfig();

  // Respond to the phone FIRST, while the AP link is still solid — joining
  // the home network while hosting the AP drops clients mid-request (the
  // old flow's "spinner timeout"). The actual join happens after reboot,
  // with the AP down and a patient window. Credentials are NEVER wiped on
  // a failed join — the device just returns to setup mode with them kept.
  String response = String("{\"success\":true,\"deviceId\":\"") +
                    config.deviceId + "\"}";
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.send(200, "application/json", response);
  Serial.println("Config saved — rebooting to join the home network");
  delay(1500);  // let the response flush to the phone
  ESP.restart();
}

/**
 * checkOTAUpdate()
 *
 * Calls /api/ota/check with the current firmware version.
 * If the server reports a newer version, downloads and flashes the binary
 * using the ESP32 HTTPUpdate library, then reboots.
 *
 * This runs once on boot, after WiFi connects.
 */
void checkOTAUpdate() {
  if (WiFi.status() != WL_CONNECTED) return;
  if (strlen(config.apiToken) == 0) {
    Serial.println("[OTA] No API token — skipping OTA check");
    return;
  }

  Serial.printf("[OTA] Checking for update (current: %s)...\n", FIRMWARE_VERSION);

  HTTPClient http;
  String url = String(API_BASE_URL_STR) + "/ota/check?version=" + FIRMWARE_VERSION;

  http.begin(apiClient, url);
  http.addHeader("Authorization", "Bearer " + String(config.apiToken));

  int httpCode = http.GET();

  if (httpCode != 200) {
    Serial.printf("[OTA] Check failed — HTTP %d\n", httpCode);
    http.end();
    return;
  }

  String payload = http.getString();
  http.end();

  DynamicJsonDocument doc(512);
  DeserializationError err = deserializeJson(doc, payload);
  if (err) {
    Serial.println("[OTA] Failed to parse OTA check response");
    return;
  }

  bool hasUpdate = doc["hasUpdate"] | false;
  if (!hasUpdate) {
    Serial.println("[OTA] Firmware is up to date");
    return;
  }

  String newVersion = doc["version"].as<String>();
  String binaryUrl  = doc["binaryUrl"].as<String>();
  Serial.printf("[OTA] Update available: %s -> %s\n", FIRMWARE_VERSION, newVersion.c_str());
  Serial.printf("[OTA] Downloading from: %s\n", binaryUrl.c_str());

  // Arm the boot-validation flag BEFORE flashing: if the new image can't
  // prove it works (reach the API) on first boot, it rolls itself back.
  config.otaPending = 1;
  saveConfig();

  // Validate the OTA download against the same pinned roots as API calls —
  // an unauthenticated firmware swap is the worst-case compromise
  WiFiClientSecure client;
  client.setCACert(CA_BUNDLE);

  // Progress callback
  httpUpdate.onProgress([](int cur, int total) {
    Serial.printf("[OTA] Progress: %d / %d bytes (%.0f%%)\r",
                  cur, total, total > 0 ? (100.0f * cur / total) : 0.0f);
  });

  t_httpUpdate_return ret = httpUpdate.update(client, binaryUrl);

  switch (ret) {
    case HTTP_UPDATE_FAILED:
      Serial.printf("[OTA] Update FAILED — error %d: %s\n",
                    httpUpdate.getLastError(),
                    httpUpdate.getLastErrorString().c_str());
      // Nothing was flashed — disarm the boot-validation flag
      config.otaPending = 0;
      saveConfig();
      break;
    case HTTP_UPDATE_NO_UPDATES:
      Serial.println("[OTA] Server says no update needed (unexpected)");
      break;
    case HTTP_UPDATE_OK:
      // HTTPUpdate calls ESP.restart() automatically after flashing,
      // but be explicit just in case.
      Serial.println("[OTA] Update OK — restarting...");
      delay(500);
      ESP.restart();
      break;
  }
}

/**
 * validateOtaBoot()
 *
 * First boot after an OTA flash: the new image must prove it can reach the
 * API over pinned TLS. Three failed attempts → automatic rollback to the
 * previous firmware (still intact in the other partition). This is the
 * anti-brick guarantee: a bad update reverts itself in the field.
 */
void validateOtaBoot() {
  if (config.otaPending != 1) return;

  Serial.println("[OTA] First boot after update — validating...");
  for (int attempt = 1; attempt <= 3; attempt++) {
    HTTPClient http;
    String url = String(API_BASE_URL_STR) + "/health";
    http.begin(apiClient, url);
    int code = http.GET();
    http.end();
    if (code == 200) {
      Serial.println("[OTA] Validation OK — update accepted");
      config.otaPending = 0;
      saveConfig();
      return;
    }
    Serial.printf("[OTA] Validation attempt %d failed (HTTP %d)\n", attempt, code);
    delay(20000);
  }

  Serial.println("[OTA] Validation FAILED — rolling back to previous firmware");
  config.otaPending = 0;
  saveConfig();
  if (Update.canRollBack()) {
    Update.rollBack();
    ESP.restart();
  } else {
    Serial.println("[OTA] Rollback unavailable — continuing on current image");
  }
}

void startNormalOperation() {
  wifiConnected = true;
  // If this boot is the first after an OTA, prove the image works or revert
  validateOtaBoot();
  // Register device with backend (obtains/refreshes API token)
  registerDevice();
  // Check for OTA firmware update on every boot
  checkOTAUpdate();
  // BLE proximity only runs alongside normal operation — never during the
  // setup portal, where the radio needs to be a stable AP
  startPresenceScan();
}

bool connectToWiFi() {
  if (strlen(config.ssid) == 0) {
    return false;
  }

  glowState = GLOW_CONNECTING;
  WiFi.mode(WIFI_STA);

  // Two patient rounds (30 s each) — first joins after a fresh config
  // save deserve real time, and a router mid-reboot deserves a second try
  for (int round = 0; round < 2 && WiFi.status() != WL_CONNECTED; round++) {
    if (round > 0) {
      Serial.println("\nRetrying WiFi connection...");
      WiFi.disconnect(true);
      delay(1000);
    }
    WiFi.begin(config.ssid, config.password);
    int attempts = 0;
    while (WiFi.status() != WL_CONNECTED && attempts < 60) {
      delay(500);
      Serial.print(".");
      attempts++;
    }
  }
  
  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("\nConnected to WiFi");
    Serial.print("IP address: ");
    Serial.println(WiFi.localIP());
    WiFi.setAutoReconnect(true);  // heal short blips without a full rejoin
    WiFi.persistent(false);       // we manage credentials ourselves
    syncClock();  // TLS cert validation needs a correct clock
    return true;
  }

  Serial.println("\nFailed to connect to WiFi");
  return false;
}

void registerDevice() {
  if (WiFi.status() != WL_CONNECTED) return;
  
  Serial.println("Registering device with backend...");
  
  HTTPClient http;
  String url = String(API_BASE_URL_STR) + "/device/register";
  
  http.begin(apiClient, url);
  http.addHeader("Content-Type", "application/json");
  
  ensureDeviceSecret();

  DynamicJsonDocument doc(384);
  doc["deviceId"] = config.deviceId;
  doc["deviceSecret"] = config.deviceSecret;
  doc["type"] = "SmartFilter";
  doc["firmware"] = FIRMWARE_VERSION;
  
  String jsonString;
  serializeJson(doc, jsonString);
  
  Serial.println("Registering with deviceId: " + String(config.deviceId));
  
  int httpResponseCode = http.POST(jsonString);
  
  if (httpResponseCode == 200) {
    String response = http.getString();
    Serial.println("Registration response: " + response);
    
    DynamicJsonDocument responseDoc(512);
    DeserializationError error = deserializeJson(responseDoc, response);
    
    if (error) {
      Serial.println("Failed to parse registration response");
    } else if (responseDoc.containsKey("token")) {
      String token = responseDoc["token"].as<String>();
      token.toCharArray(config.apiToken, sizeof(config.apiToken));
      saveConfig();
      Serial.println("Device registered successfully with token: " + token.substring(0, 10) + "...");
      
      // Update device status to show it's online
      updateDeviceStatus();
    }
  } else {
    Serial.printf("Failed to register device. HTTP code: %d\n", httpResponseCode);
    if (httpResponseCode > 0) {
      String response = http.getString();
      Serial.println("Error response: " + response);
    }
  }
  
  http.end();
}

void updateDeviceStatus() {
  if (WiFi.status() != WL_CONNECTED || strlen(config.apiToken) == 0) return;
  
  HTTPClient http;
  String url = String(API_BASE_URL_STR) + "/device/status";
  
  http.begin(apiClient, url);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("Authorization", "Bearer " + String(config.apiToken));
  
  DynamicJsonDocument doc(256);
  doc["status"] = "active";
  doc["firmware"] = FIRMWARE_VERSION;
  
  String jsonString;
  serializeJson(doc, jsonString);
  
  int httpResponseCode = http.PUT(jsonString);
  
  if (httpResponseCode == 200) {
    Serial.println("Device status updated");
  } else {
    Serial.printf("Failed to update device status. HTTP code: %d\n", httpResponseCode);
  }
  
  http.end();
}

bool sendSensorBatch() {
  if (WiFi.status() != WL_CONNECTED) return false;

  // Check if we have an API token
  if (strlen(config.apiToken) == 0) {
    Serial.println("No API token available. Attempting to register device...");
    registerDevice();
    if (strlen(config.apiToken) == 0) {
      Serial.println("Failed to obtain API token");
      return false;
    }
  }

  HTTPClient http;
  String url = String(API_BASE_URL_STR) + "/sensor/batch";

  http.begin(apiClient, url);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("Authorization", "Bearer " + String(config.apiToken));

  // ~90 bytes per reading; 30-reading worst case fits comfortably in 4 KB
  DynamicJsonDocument doc(4096);
  JsonArray arr = doc.createNestedArray("readings");
  unsigned long nowMs = millis();
  for (uint8_t i = 0; i < batchN; i++) {
    JsonObject o = arr.createNestedObject();
    o["pressure"] = batchBuf[i].pressure;        // window median
    o["temperature"] = batchBuf[i].temperature;  // window mean
    o["pressureStd"] = batchBuf[i].pressureStd;  // spread — turbulence index
    // Unsigned subtraction is millis()-rollover-safe
    o["ageSeconds"] = (nowMs - batchBuf[i].takenAtMs) / 1000;
  }

  String jsonString;
  serializeJson(doc, jsonString);

  Serial.printf("Sending batch of %u (%u bytes)\n", batchN, jsonString.length());

  int httpResponseCode = http.POST(jsonString);
  bool success = (httpResponseCode == 200);

  if (success) {
    // The server replies with its filter verdict — cache it for the glow
    DynamicJsonDocument resp(256);
    if (deserializeJson(resp, http.getString()) == DeserializationError::Ok &&
        resp["filterStatus"].is<const char*>()) {
      strlcpy(lastFilterStatus, resp["filterStatus"].as<const char*>(),
              sizeof(lastFilterStatus));
    }
  } else {
    Serial.printf("Failed to send data. HTTP code: %d\n", httpResponseCode);
    if (httpResponseCode == 401) {
      Serial.println("Authentication failed. Token may be invalid.");
      // Clear token to force re-registration on next attempt
      memset(config.apiToken, 0, sizeof(config.apiToken));
      saveConfig();
    }
  }

  http.end();
  return success;
}

// PUT /api/device/status — bumps lastSeen and sets the device status so a
// sensor fault shows as "online + error" instead of a fake offline.
void sendStatusHeartbeat(const char* status) {
  if (WiFi.status() != WL_CONNECTED || strlen(config.apiToken) == 0) return;
  HTTPClient http;
  http.begin(apiClient, String(API_BASE_URL_STR) + "/device/status");
  http.addHeader("Content-Type", "application/json");
  http.addHeader("Authorization", "Bearer " + String(config.apiToken));
  String body = String("{\"status\":\"") + status + "\",\"firmware\":\"" +
                FIRMWARE_VERSION + "\"}";
  int code = http.PUT(body);
  Serial.printf("[heartbeat] status=%s -> HTTP %d\n", status, code);
  http.end();
}

void initializeSDP810() {
  // The sensor keeps measuring across an ESP32 reboot (continuous mode ends
  // only on command or power loss), and a start command sent while it is
  // already running is NACKed — which left it streaming a saturated 0x8000.
  // Always stop first so init is idempotent.
  Wire.beginTransmission(SDP810_I2C_ADDRESS);
  Wire.write(0x3F);
  Wire.write(0xF9);  // stop continuous measurement
  Wire.endTransmission();
  delay(25);         // datasheet 3.2: soft reset / mode change ~2ms, 25ms tPU

  // 0x3615 = continuous, DIFFERENTIAL PRESSURE temperature compensation,
  // averaged until read. The previous 0x3603 selects MASS FLOW compensation,
  // which is the wrong compensation model for measuring filter dP.
  Wire.beginTransmission(SDP810_I2C_ADDRESS);
  Wire.write(0x36);
  Wire.write(0x15);
  int error = Wire.endTransmission();

  if (error == 0) {
    Serial.println("SDP810 sensor initialized successfully");
  } else {
    Serial.printf("Failed to initialize SDP810 sensor (I2C error %d)\n", error);
  }

  delay(100);
}

// SDP8xx scale factors (datasheet 6.5.1): 125Pa part = 240 Pa-1,
// 500Pa part = 60 Pa-1. The sensor also reports its own scale factor in
// bytes 7-8 of every measurement frame, which we prefer; this is only the
// fallback if that word is unreadable.
#ifndef SDP_SCALE_FACTOR_DEFAULT
  #define SDP_SCALE_FACTOR_DEFAULT 240   // SDP810-125Pa
#endif
#ifndef DEBUG_SENSOR_RAW
  #define DEBUG_SENSOR_RAW 0
#endif

// CRC-8, polynomial 0x31, init 0xFF (datasheet 6.4)
static bool sdpCrcOk(const uint8_t* twoBytes, uint8_t expected) {
  uint8_t crc = 0xFF;
  for (int i = 0; i < 2; i++) {
    crc ^= twoBytes[i];
    for (int bit = 0; bit < 8; bit++) {
      crc = (crc & 0x80) ? (uint8_t)((crc << 1) ^ 0x31) : (uint8_t)(crc << 1);
    }
  }
  return crc == expected;
}

SensorData readSDP810() {
  SensorData data = {0, 0, false};

#ifdef SKIP_SENSOR
  // Bench-test mode: plausible fake data (blower cycles ~15 min on/off)
  bool blowerOn = (millis() / 900000UL) % 2 == 0;
  float noise = (esp_random() % 100) / 50.0 - 1.0;
  data.pressure = blowerOn ? 38.0 + noise * 2.5 : 0.4 + noise * 0.3;
  data.temperature = 21.0 + noise;
  data.valid = true;
  return data;
#endif

  Wire.requestFrom(SDP810_I2C_ADDRESS, 9);

  if (Wire.available() >= 9) {
    // Read all 9 bytes explicitly. NEVER inline these as
    // (Wire.read() << 8) | Wire.read() — operand evaluation order is
    // unspecified in C++, so the MSB/LSB can silently swap.
    uint8_t b[9];
    for (int i = 0; i < 9; i++) b[i] = Wire.read();

    // Each 2-byte word is followed by a CRC-8 (poly 0x31, init 0xFF).
    // Validating it is the only way to tell corrupted-bus garbage apart
    // from a genuinely odd reading.
    bool crcOk = sdpCrcOk(&b[0], b[2]) && sdpCrcOk(&b[3], b[5]) &&
                 sdpCrcOk(&b[6], b[8]);
    if (!crcOk) {
      Serial.printf("[sdp] CRC FAIL raw=%02X %02X %02X | %02X %02X %02X | %02X %02X %02X\n",
                    b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8]);
      strlcpy(lastSensorFail, "crc", sizeof(lastSensorFail));
      data.valid = false;
      return data;
    }

    int16_t pressureRaw = (int16_t)((b[0] << 8) | b[1]);
    int16_t temperatureRaw = (int16_t)((b[3] << 8) | b[4]);
    // The sensor reports its own scale factor — trust it over a hardcoded
    // constant so a 125Pa and a 500Pa part both read correctly.
    int16_t scaleFactor = (int16_t)((b[6] << 8) | b[7]);
    if (scaleFactor <= 0) scaleFactor = SDP_SCALE_FACTOR_DEFAULT;

    if (DEBUG_SENSOR_RAW) {
      Serial.printf("[sdp] raw dp=%d temp=%d scale=%d\n",
                    pressureRaw, temperatureRaw, scaleFactor);
    }

    // A rail value has two meanings: a dead sensor (rails constantly,
    // nonsense temperature) or a HEALTHY sensor pushed past its range —
    // e.g. a 125 Pa part on a system whose blower-on ΔP exceeds ~136 Pa.
    // The old code discarded both, which blacked out entire blower cycles
    // and looked exactly like a wiring fault (field lesson, 2026-08-21).
    // Now: CRC-valid rail with a sane temperature publishes as a PEGGED
    // reading at the range limit; nonsense temperature still rejects.
    if (pressureRaw == -32768 || pressureRaw == 32767) {
      float tC = temperatureRaw / 200.0f;
      if (tC < -40 || tC > 85) {
        Serial.printf("[sdp] rail dp=%d with bad temp %.1f — dead sensor\n",
                      pressureRaw, tC);
        strlcpy(lastSensorFail, "temp", sizeof(lastSensorFail));
        data.valid = false;
        return data;
      }
      data.pressure = 32767.0f / (float)scaleFactor;  // pegged: "at least this"
      data.temperature = tC;
      data.valid = true;
      Serial.printf("[sdp] OVER-RANGE: dp railed at %d, publishing pegged %.1f Pa\n",
                    pressureRaw, data.pressure);
      return data;
    }

    data.pressure = applyAutoZero((float)pressureRaw / (float)scaleFactor);
    // Reversed tubes read as large negative pressure — honor the install
    // guide's "either tube can be A or B" by folding the sign over. Small
    // negative noise near zero is left alone.
    if (data.pressure < -5.0f) data.pressure = -data.pressure;
    data.temperature = temperatureRaw / 200.0;
    data.valid = true;
    
    // Sanity check
    if (data.temperature < -40 || data.temperature > 85) {
      strlcpy(lastSensorFail, "temp", sizeof(lastSensorFail));
      data.valid = false;
    }
  } else {
    strlcpy(lastSensorFail, "nack", sizeof(lastSensorFail));
  }

  return data;
}

void loadConfig() {
  EEPROM.get(0, config);

  // Check if config is valid (SF01 layouts lack the secret — start fresh)
  if (strcmp(config.magic, "SF03") != 0) {
    clearConfig();
    strncpy(config.magic, "SF03", sizeof(config.magic));
  }
}

// Stable device ID derived from the chip's factory MAC address: the same
// board always produces the same ID, so a QR label printed at flash time
// stays correct for the life of the unit.
void ensureDeviceId() {
  if (config.deviceId[0] != '\0') return;
  uint64_t mac = ESP.getEfuseMac();
  snprintf(config.deviceId, sizeof(config.deviceId), "SF%012llX",
           (unsigned long long)(mac & 0xFFFFFFFFFFFFULL));
  saveConfig();
  Serial.println("Device ID: " + String(config.deviceId));
}

// TLS certificate validation needs a correct clock — sync via NTP once
// after WiFi connects (fast; retries are cheap).
void syncClock() {
  configTime(0, 0, "pool.ntp.org", "time.google.com");
  Serial.print("Syncing clock");
  time_t now = time(nullptr);
  int tries = 0;
  while (now < 1700000000 && tries < 30) {  // wait for a sane date
    delay(500);
    Serial.print(".");
    now = time(nullptr);
    tries++;
  }
  Serial.println(now >= 1700000000 ? " done" : " FAILED (TLS may not work)");
}

// Generate the device secret from the hardware RNG on first use.
// The server stores only a hash; presenting the same secret later is how
// this device re-fetches its API token after a wipe or WiFi change.
void ensureDeviceSecret() {
  if (config.deviceSecret[0] != '\0') return;
  const char* hex = "0123456789abcdef";
  for (int i = 0; i < 64; i++) {
    config.deviceSecret[i] = hex[esp_random() & 0x0F];
  }
  config.deviceSecret[64] = '\0';
  saveConfig();
  Serial.println("Generated device secret");
}

void saveConfig() {
  EEPROM.put(0, config);
  EEPROM.commit();
}

void clearConfig() {
  memset(&config, 0, sizeof(config));
  saveConfig();
}

bool isConfigured() {
  return strcmp(config.magic, "SF03") == 0 && config.configured;
}

// Factory reset function (call from serial monitor or button press)
void factoryReset() {
  Serial.println("Performing factory reset...");
  clearConfig();
  ESP.restart();
}
