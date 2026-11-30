// ==============================================================================
// E.V.A — Evacuation Vigilance Assistant
// MODULE 2: Flame Sensor + ADXL345 Seismic + DFPlayer Mini + 3× WS2812 Strips
//           + 2 Active Buzzers  — Firebase Realtime Database
// ==============================================================================
//
// PIN ASSIGNMENTS
// ─────────────────────────────────────────────────────────────────────────────
// Sensors
//   Flame sensor DO (active-LOW)  → GPIO 34   (3.3V power)
//   ADXL345  SDA → GPIO 21   SCL → GPIO 22    (I2C, CS tied to 3V3 → addr 0x53)
//
// Buzzers (active buzzers, drive HIGH to sound)
//   Fire buzzer      → GPIO 25
//   Earthquake buzzer→ GPIO 26
//
// WS2812B LED strips (5V power, 330 Ω series on data, brightness≈60)
//   Strip 1 (fire status)       → GPIO 27   8 LEDs
//   Strip 2 (earthquake status) → GPIO 14   8 LEDs
//   Strip 3 (overall status)    → GPIO 13   8 LEDs
//
// DFPlayer Mini  (UART2, 1 kΩ on DFPlayer RX line)
//   ESP32 TX2 → GPIO 17   ESP32 RX2 → GPIO 16
//   SD card:  0001.mp3 = "Attention, evacuate immediately"
//             0002.mp3 = "All clear"
//
// LIBRARIES REQUIRED (Arduino Library Manager)
//   • Firebase ESP Client  (by Mobizt)
//   • Adafruit NeoPixel
//   • DFRobotDFPlayerMini
// ==============================================================================

#include <Arduino.h>
#include <WiFi.h>
#include <Wire.h>
#include <Adafruit_NeoPixel.h>
#include <DFRobotDFPlayerMini.h>
#include <HardwareSerial.h>
#define FIREBASE_DISABLE_SD_FILE
#define FIREBASE_DISABLE_SPIFFS_FILE
#define FIREBASE_DISABLE_LITTLEFS_FILE
#define FIREBASE_DISABLE_OTA

#include <Firebase_ESP_Client.h>
#include "addons/TokenHelper.h"
#include "addons/RTDBHelper.h"
#include "secrets.h"

// ── Pins ─────────────────────────────────────────────────────────────────────
#define PIN_FLAME_DO      34
#define PIN_BUZZER_FIRE   25
#define PIN_BUZZER_QUAKE  26
#define PIN_STRIP1        27   // fire strip
#define PIN_STRIP2        14   // quake strip
#define PIN_STRIP3        13   // overall strip
#define DFPLAYER_TX       17   // ESP32 → DFPlayer RX (via 1 kΩ)
#define DFPLAYER_RX       16

// ── Constants ────────────────────────────────────────────────────────────────
#define NUM_LEDS               8
#define STRIP_BRIGHTNESS       60     // safe current level (≈ 60/255)
#define ADXL345_ADDR        0x53
#define QUAKE_THRESHOLD_G    0.35f   // deviation from 1 g that triggers alert
#define QUAKE_LATCH_MS       3000    // keep alarm active this long after vibration
#define EVAC_AUDIO_REPEAT_MS 10000   // repeat track 1 every 10 s during evacuation
#define HEARTBEAT_MS         15000
#define FLAME_DEBOUNCE_MS     800    // flame must be LOW for this long before alerting

// ── Objects ──────────────────────────────────────────────────────────────────
Adafruit_NeoPixel strip1(NUM_LEDS, PIN_STRIP1, NEO_GRB + NEO_KHZ800);
Adafruit_NeoPixel strip2(NUM_LEDS, PIN_STRIP2, NEO_GRB + NEO_KHZ800);
Adafruit_NeoPixel strip3(NUM_LEDS, PIN_STRIP3, NEO_GRB + NEO_KHZ800);

HardwareSerial dfSerial(2);   // UART2
DFRobotDFPlayerMini dfPlayer;

FirebaseData   fbdo, fbdoListen;
FirebaseAuth   auth;
FirebaseConfig fbConfig;

// ── State ────────────────────────────────────────────────────────────────────
bool flameDetected   = false;
bool quakeDetected   = false;
bool evacuationActive = false;
bool fbReady          = false;

// ADXL345 calibration offset (subtracted from raw readings)
float calOffsetX = 0, calOffsetY = 0, calOffsetZ = 0;
float ax = 0, ay = 0, az = 1.0f;
float quakeGForce = 0;
unsigned long quakeLatchUntil = 0;

// Flame debounce
unsigned long flameFirstLow = 0;
bool flamePinWasLow = false;

// Firebase
unsigned long lastHeartbeat    = 0;
unsigned long lastFbPush       = 0;
bool pendingFbPush             = false;
bool prevFlame = false, prevQuake = false, prevEvac = false;

// DFPlayer
unsigned long lastEvacAudio = 0;
bool dfReady = false;

// Animation
uint16_t animStep = 0;

// ── ADXL345 (I2C, raw register access) ──────────────────────────────────────
bool adxlInit() {
  Wire.begin(21, 22);
  Wire.setClock(100000);
  Wire.beginTransmission(ADXL345_ADDR);
  Wire.write(0x00);
  if (Wire.endTransmission() != 0) return false;
  Wire.requestFrom(ADXL345_ADDR, (uint8_t)1);
  if (!Wire.available()) return false;
  if (Wire.read() != 0xE5) Serial.println("[ADXL] ID mismatch (continuing)");

  // DATA_FORMAT: full resolution ±2g
  Wire.beginTransmission(ADXL345_ADDR); Wire.write(0x31); Wire.write(0x08); Wire.endTransmission();
  // BW_RATE: 100 Hz
  Wire.beginTransmission(ADXL345_ADDR); Wire.write(0x2C); Wire.write(0x0A); Wire.endTransmission();
  // POWER_CTL: measure
  Wire.beginTransmission(ADXL345_ADDR); Wire.write(0x2D); Wire.write(0x08); Wire.endTransmission();
  return true;
}

bool adxlRead(float& ox, float& oy, float& oz) {
  Wire.beginTransmission(ADXL345_ADDR);
  Wire.write(0x32);
  if (Wire.endTransmission(false) != 0) return false;
  Wire.requestFrom(ADXL345_ADDR, (uint8_t)6);
  if (Wire.available() < 6) return false;
  int16_t xr = Wire.read() | (Wire.read() << 8);
  int16_t yr = Wire.read() | (Wire.read() << 8);
  int16_t zr = Wire.read() | (Wire.read() << 8);
  ox = xr * 0.0039f - calOffsetX;
  oy = yr * 0.0039f - calOffsetY;
  oz = zr * 0.0039f - calOffsetZ;
  return true;
}

// Calibrate: average 50 readings at rest, store offsets
void adxlCalibrate() {
  Serial.println("[ADXL] Calibrating — keep still for 1 s...");
  float sx = 0, sy = 0, sz = 0;
  int n = 50;
  for (int i = 0; i < n; i++) {
    float tx, ty, tz;
    if (adxlRead(tx, ty, tz)) { sx += tx; sy += ty; sz += tz; }
    delay(20);
  }
  calOffsetX = sx / n;
  calOffsetY = sy / n;
  calOffsetZ = (sz / n) - 1.0f;   // remove 1 g gravity from Z
  Serial.printf("[ADXL] Offsets: X=%.3f Y=%.3f Z=%.3f\n", calOffsetX, calOffsetY, calOffsetZ);
}

// ── LED strip helpers ────────────────────────────────────────────────────────
void stripsOff() {
  strip1.clear(); strip1.show();
  strip2.clear(); strip2.show();
  strip3.clear(); strip3.show();
}

void updateStrips() {
  animStep++;

  // Strip 1 — fire
  if (flameDetected) {
    // orange/red flicker
    for (int i = 0; i < NUM_LEDS; i++)
      strip1.setPixelColor(i, strip1.Color(random(140,255), random(10,70), 0));
  } else {
    // dim green breathing
    int b = 20 + abs(int((animStep % 40)-20)*2);
    for (int i = 0; i < NUM_LEDS; i++) strip1.setPixelColor(i, strip1.Color(0, b, 0));
  }
  strip1.show();

  // Strip 2 — earthquake
  if (quakeDetected) {
    int head = (animStep / 2) % NUM_LEDS;
    for (int i = 0; i < NUM_LEDS; i++) {
      bool lit = (i == head || i == (head+1) % NUM_LEDS);
      strip2.setPixelColor(i, lit ? strip2.Color(255,170,0) : strip2.Color(30,20,0));
    }
  } else {
    int b = 20 + abs(int((animStep % 40)-20)*2);
    for (int i = 0; i < NUM_LEDS; i++) strip2.setPixelColor(i, strip2.Color(0, b, 0));
  }
  strip2.show();

  // Strip 3 — overall: green=safe, flashing red=evacuate
  if (evacuationActive) {
    bool on = (animStep % 6) < 3;
    uint32_t col = on ? strip3.Color(255, 0, 0) : strip3.Color(0, 0, 0);
    for (int i = 0; i < NUM_LEDS; i++) strip3.setPixelColor(i, col);
  } else {
    for (int i = 0; i < NUM_LEDS; i++) strip3.setPixelColor(i, strip3.Color(0, 60, 0));
  }
  strip3.show();
}

// ── Buzzers ──────────────────────────────────────────────────────────────────
void updateBuzzers() {
  // Fire buzzer: fast 200 ms beep pattern
  static unsigned long lastFireToggle = 0;
  static bool fireBeepOn = false;
  if (flameDetected || (evacuationActive && flameDetected)) {
    if (millis() - lastFireToggle > 200) {
      fireBeepOn = !fireBeepOn;
      digitalWrite(PIN_BUZZER_FIRE, fireBeepOn ? HIGH : LOW);
      lastFireToggle = millis();
    }
  } else {
    digitalWrite(PIN_BUZZER_FIRE, LOW);
    fireBeepOn = false;
  }

  // Earthquake buzzer: slow 500 ms pulse
  static unsigned long lastQuakeToggle = 0;
  static bool quakeBeepOn = false;
  if (quakeDetected) {
    if (millis() - lastQuakeToggle > 500) {
      quakeBeepOn = !quakeBeepOn;
      digitalWrite(PIN_BUZZER_QUAKE, quakeBeepOn ? HIGH : LOW);
      lastQuakeToggle = millis();
    }
  } else {
    digitalWrite(PIN_BUZZER_QUAKE, LOW);
    quakeBeepOn = false;
  }
}

// ── DFPlayer audio ───────────────────────────────────────────────────────────
void handleAudio() {
  if (!dfReady) return;
  if (evacuationActive) {
    if (millis() - lastEvacAudio > EVAC_AUDIO_REPEAT_MS) {
      dfPlayer.play(1);   // 0001.mp3 — "Attention, evacuate immediately"
      lastEvacAudio = millis();
      Serial.println("[DFP] Playing track 1 (evacuate)");
    }
  }
}

// ── Firebase push ─────────────────────────────────────────────────────────────
void scheduleFbPush() { pendingFbPush = true; }

void doFbPush() {
  if (!fbReady || !Firebase.ready()) return;
  if (millis() - lastFbPush < 2000) return;
  lastFbPush = millis();
  pendingFbPush = false;

  String ts = String(millis());

  // Fire hazard
  FirebaseJson fire;
  fire.set("detected",   flameDetected);
  fire.set("updatedAt",  ts);
  Firebase.RTDB.setJSON(&fbdo, "/hazards/fire", &fire);

  // Earthquake hazard
  FirebaseJson quake;
  quake.set("detected",   quakeDetected);
  quake.set("x",          ax);
  quake.set("y",          ay);
  quake.set("z",          az);
  quake.set("magnitude",  quakeGForce);
  quake.set("updatedAt",  ts);
  Firebase.RTDB.setJSON(&fbdo, "/hazards/earthquake", &quake);

  // Evacuation
  if (flameDetected || quakeDetected) {
    if (!evacuationActive) {
      evacuationActive = true;
      FirebaseJson evac;
      evac.set("active",    true);
      evac.set("reason",    flameDetected ? "fire" : "earthquake");
      evac.set("startedAt", ts);
      Firebase.RTDB.setJSON(&fbdo, "/system/evacuation", &evac);
      // Alert
      FirebaseJson al;
      al.set("type",      flameDetected ? "fire" : "earthquake");
      al.set("message",   flameDetected ? "FIRE DETECTED — evacuate immediately!" : "EARTHQUAKE detected — evacuate!");
      al.set("timestamp", ts);
      Firebase.RTDB.pushJSON(&fbdo, "/alerts", &al);
    }
  }

  // Module heartbeat
  FirebaseJson hb;
  hb.set("online",   true);
  hb.set("lastSeen", ts);
  hb.set("ip",       WiFi.localIP().toString());
  Firebase.RTDB.setJSON(&fbdo, "/modules/module2", &hb);

  Serial.printf("[FB] Push: flame=%d quake=%d evac=%d\n", flameDetected, quakeDetected, evacuationActive);
}

// ── Listen for drill/clear commands from website ──────────────────────────────
void checkFbCommands() {
  if (!fbReady || !Firebase.ready()) return;

  // /system/evacuation/active
  if (Firebase.RTDB.getBool(&fbdoListen, "/system/evacuation/active")) {
    bool webEvac = fbdoListen.boolData();
    if (webEvac && !evacuationActive) {
      evacuationActive = true;
      lastEvacAudio = 0;   // play immediately
      Serial.println("[FB] Drill started from website!");
    } else if (!webEvac && evacuationActive && !flameDetected && !quakeDetected) {
      evacuationActive = false;
      if (dfReady) dfPlayer.play(2);  // 0002.mp3 — "All clear"
      Serial.println("[FB] Evacuation cleared from website. Playing 'all clear'.");
    }
  }
}

// ── Setup ─────────────────────────────────────────────────────────────────────
void setup() {
  Serial.begin(115200);
  Serial.println("\n[EVA] Module 2 booting...");

  pinMode(PIN_FLAME_DO,     INPUT);
  pinMode(PIN_BUZZER_FIRE,  OUTPUT); digitalWrite(PIN_BUZZER_FIRE,  LOW);
  pinMode(PIN_BUZZER_QUAKE, OUTPUT); digitalWrite(PIN_BUZZER_QUAKE, LOW);

  // NeoPixel strips
  strip1.begin(); strip1.setBrightness(STRIP_BRIGHTNESS); strip1.show();
  strip2.begin(); strip2.setBrightness(STRIP_BRIGHTNESS); strip2.show();
  strip3.begin(); strip3.setBrightness(STRIP_BRIGHTNESS); strip3.show();

  // ADXL345
  if (adxlInit()) {
    Serial.println("[ADXL] OK at 0x53");
    adxlCalibrate();
  } else {
    Serial.println("[ADXL] Not found — check wiring");
  }

  // DFPlayer Mini on UART2
  dfSerial.begin(9600, SERIAL_8N1, DFPLAYER_RX, DFPLAYER_TX);
  delay(500);
  if (dfPlayer.begin(dfSerial)) {
    dfPlayer.volume(25);  // 0–30
    dfReady = true;
    Serial.println("[DFP] DFPlayer Mini ready.");
  } else {
    Serial.println("[DFP] DFPlayer not found — check wiring/SD card.");
  }

  // Wi-Fi
  Serial.printf("[WiFi] Connecting to %s", WIFI_SSID);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  unsigned long ws = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - ws < 15000) {
    delay(300); Serial.print(".");
  }
  if (WiFi.status() == WL_CONNECTED) {
    Serial.printf("\n[WiFi] IP: %s\n", WiFi.localIP().toString().c_str());
  }

  // Firebase
  if (WiFi.status() == WL_CONNECTED) {
    fbConfig.api_key            = FIREBASE_API_KEY;
    fbConfig.database_url       = FIREBASE_DATABASE_URL;
    auth.user.email             = FIREBASE_USER_EMAIL;
    auth.user.password          = FIREBASE_USER_PASSWORD;
    fbConfig.token_status_callback = tokenStatusCallback;
    Firebase.begin(&fbConfig, &auth);
    Firebase.reconnectWiFi(true);
    fbReady = true;
    Serial.println("[Firebase] Initialized.");
  }
}

// ── Loop ──────────────────────────────────────────────────────────────────────
void loop() {
  // 1. Flame sensor — debounced active-LOW
  bool flamePinLow = (digitalRead(PIN_FLAME_DO) == LOW);
  if (flamePinLow) {
    if (!flamePinWasLow) { flameFirstLow = millis(); flamePinWasLow = true; }
    if (millis() - flameFirstLow > FLAME_DEBOUNCE_MS && !flameDetected) {
      flameDetected = true;
      scheduleFbPush();
      Serial.println("[FLAME] DETECTED");
    }
  } else {
    if (flamePinWasLow) { flamePinWasLow = false; }
    if (flameDetected) {
      flameDetected = false;
      if (!quakeDetected) evacuationActive = false;
      scheduleFbPush();
      Serial.println("[FLAME] cleared");
    }
  }

  // 2. ADXL345
  static unsigned long lastAdxl = 0;
  if (millis() - lastAdxl > 100) {
    lastAdxl = millis();
    if (adxlRead(ax, ay, az)) {
      float mag = sqrt(ax*ax + ay*ay + az*az);
      float dev = fabs(mag - 1.0f);
      quakeGForce = dev;
      if (dev > QUAKE_THRESHOLD_G) {
        quakeLatchUntil = millis() + QUAKE_LATCH_MS;
        if (!quakeDetected) {
          quakeDetected = true;
          scheduleFbPush();
          Serial.printf("[QUAKE] Dev=%.3fg\n", dev);
        }
      }
    }
    if (quakeDetected && millis() > quakeLatchUntil) {
      quakeDetected = false;
      quakeGForce = 0;
      if (!flameDetected) evacuationActive = false;
      scheduleFbPush();
      Serial.println("[QUAKE] cleared");
    }
  }

  // 3. Update evacuation flag
  if ((flameDetected || quakeDetected) && !evacuationActive) {
    evacuationActive = true;
  }

  // 4. Buzzers
  updateBuzzers();

  // 5. LED strips (~every 80 ms)
  static unsigned long lastStrip = 0;
  if (millis() - lastStrip > 80) {
    lastStrip = millis();
    updateStrips();
  }

  // 6. DFPlayer audio
  handleAudio();

  // 7. Firebase push
  if (pendingFbPush) doFbPush();

  // 8. Firebase heartbeat
  if (millis() - lastHeartbeat > HEARTBEAT_MS) {
    doHeartbeat();
    lastHeartbeat = millis();
  }

  // 9. Check commands from website (~every 3 s)
  static unsigned long lastCmd = 0;
  if (millis() - lastCmd > 3000) {
    lastCmd = millis();
    checkFbCommands();
  }

  yield();
}

void doHeartbeat() {
  if (!fbReady || !Firebase.ready()) return;
  FirebaseJson hb;
  hb.set("online",   true);
  hb.set("lastSeen", String(millis()));
  hb.set("ip",       WiFi.localIP().toString());
  Firebase.RTDB.setJSON(&fbdo, "/modules/module2", &hb);
}
