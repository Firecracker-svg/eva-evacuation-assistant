// ==============================================================================
// E.V.A — Evacuation Vigilance Assistant
// MODULE 1: Dual-Room IR Gate Counter + Dual RFID Assembly Area + Dual I2C LCD
// Firebase Realtime Database via Firebase ESP Client (Mobizt)
// ==============================================================================
//
// PIN ASSIGNMENTS
// ─────────────────────────────────────────────────────────────────────────────
// IR Sensors (Active-LOW, 3.3V power)
//   Room 1 LOWER  → GPIO 32   Room 1 UPPER  → GPIO 33
//   Room 2 LOWER  → GPIO 25   Room 2 UPPER  → GPIO 26
//
// RFID (MFRC522) — shared SPI bus, 3.3V ONLY
//   SCK→18  MISO→19  MOSI→23
//   NORTH gate: SS→5    shared RST→16
//   SOUTH gate: SS→17
//
// I2C LCDs (16×2, blue backlight)
//   SDA→21  SCL→22
//   LCD 1 (building count) : I2C address 0x27  (default, no jumper change)
//   LCD 2 (assembly count) : I2C address 0x26  (bridge A0 jumper on PCF8574)
//
// LIBRARIES REQUIRED (install via Arduino Library Manager)
//   • Firebase ESP Client  (by Mobizt)
//   • MFRC522               (by GithubCommunity)
//   • LiquidCrystal I2C     (by Frank de Brabander)
//   • Preferences           (built-in ESP32)
// ==============================================================================

#include <Arduino.h>
#include <WiFi.h>
#include <SPI.h>
#include <MFRC522.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <Preferences.h>
#define FIREBASE_DISABLE_SD_FILE
#define FIREBASE_DISABLE_SPIFFS_FILE
#define FIREBASE_DISABLE_LITTLEFS_FILE
#define FIREBASE_DISABLE_OTA

#include <Firebase_ESP_Client.h>
#include "addons/TokenHelper.h"
#include "addons/RTDBHelper.h"
#include "secrets.h"          // ← copy secrets.example.h → secrets.h and fill in

// ── IR Pins ────────────────────────────────────────────────────────────────
#define PIN_R1_LOWER  32
#define PIN_R1_UPPER  33
#define PIN_R2_LOWER  25
#define PIN_R2_UPPER  26

// ── RFID Pins ───────────────────────────────────────────────────────────────
#define SS_NORTH   5
#define SS_SOUTH  17
#define RST_RFID  16

// ── LCD Addresses ──────────────────────────────────────────────────────────
#define LCD1_ADDR  0x27   // Building count LCD  (no jumper change needed)
#define LCD2_ADDR  0x26   // Assembly area LCD   (bridge A0 on PCF8574 board)

// ── Timing ─────────────────────────────────────────────────────────────────
#define SEQ_TIMEOUT_MS    1500   // ms window between first and second beam
#define DEBOUNCE_LOCK_MS  1500   // ms both beams must be clear after a count
#define RFID_COOLDOWN_MS  3000   // ignore same UID again within this window
#define HEARTBEAT_MS     15000   // Firebase heartbeat interval
#define FB_PUSH_MIN_MS    2000   // minimum gap between Firebase writes

// ── Objects ─────────────────────────────────────────────────────────────────
MFRC522 rfidNorth(SS_NORTH, RST_RFID);
MFRC522 rfidSouth(SS_SOUTH, RST_RFID);

LiquidCrystal_I2C lcd1(LCD1_ADDR, 16, 2);
LiquidCrystal_I2C lcd2(LCD2_ADDR, 16, 2);

Preferences prefs;

FirebaseData   fbdo;
FirebaseAuth   auth;
FirebaseConfig fbConfig;

// ── State ───────────────────────────────────────────────────────────────────
int  room1Net = 0, room2Net = 0;
int  room1Entries = 0, room1Exits = 0;
int  room2Entries = 0, room2Exits = 0;
int  assemblyNorth = 0, assemblySouth = 0;

// IR state machines  (0=idle  1=lower-first→entering  2=upper-first→exiting)
int  r1Seq = 0, r2Seq = 0;
unsigned long r1Timer = 0, r2Timer = 0;
unsigned long r1LockUntil = 0, r2LockUntil = 0;

// Firebase / network
bool   fbReady = false;
unsigned long lastHeartbeat = 0;
unsigned long lastFbPush    = 0;
bool   pendingFbPush = false;

// RFID de-dupe: store up to 32 UIDs seen this evacuation session
#define MAX_ASSEMBLY_UIDS 32
String assemblyUIDs[MAX_ASSEMBLY_UIDS];
int    assemblyUIDCount = 0;

// Last RFID scan for Firebase
String lastRfidUID  = "";
String lastRfidGate = "";

// Reset flag from Firebase
bool fbResetPending = false;

// ── Helpers ─────────────────────────────────────────────────────────────────
int insideTotal() {
  return max(0, room1Net) + max(0, room2Net);
}

bool uidSeenInAssembly(const String& uid) {
  for (int i = 0; i < assemblyUIDCount; i++)
    if (assemblyUIDs[i] == uid) return true;
  return false;
}

void addUIDToAssembly(const String& uid) {
  if (assemblyUIDCount < MAX_ASSEMBLY_UIDS)
    assemblyUIDs[assemblyUIDCount++] = uid;
}

void clearAssemblyUIDs() {
  assemblyUIDCount = 0;
  memset(assemblyUIDs, 0, sizeof(assemblyUIDs));
}

// ── Persistent storage ──────────────────────────────────────────────────────
void loadCounts() {
  prefs.begin("eva_m1", false);
  room1Net     = prefs.getInt("r1net",  0);
  room2Net     = prefs.getInt("r2net",  0);
  room1Entries = prefs.getInt("r1en",   0);
  room1Exits   = prefs.getInt("r1ex",   0);
  room2Entries = prefs.getInt("r2en",   0);
  room2Exits   = prefs.getInt("r2ex",   0);
  assemblyNorth = prefs.getInt("aN",    0);
  assemblySouth = prefs.getInt("aS",    0);
  prefs.end();
}

void saveCounts() {
  prefs.begin("eva_m1", false);
  prefs.putInt("r1net", room1Net);
  prefs.putInt("r2net", room2Net);
  prefs.putInt("r1en",  room1Entries);
  prefs.putInt("r1ex",  room1Exits);
  prefs.putInt("r2en",  room2Entries);
  prefs.putInt("r2ex",  room2Exits);
  prefs.putInt("aN",    assemblyNorth);
  prefs.putInt("aS",    assemblySouth);
  prefs.end();
}

void resetAllCounts() {
  room1Net = room2Net = 0;
  room1Entries = room1Exits = 0;
  room2Entries = room2Exits = 0;
  assemblyNorth = assemblySouth = 0;
  clearAssemblyUIDs();
  lastRfidUID  = "";
  lastRfidGate = "";
  saveCounts();
  Serial.println("[RESET] All counts cleared.");
}

// ── LCD Display ─────────────────────────────────────────────────────────────
void updateLCDs() {
  int inside = insideTotal();

  // LCD 1 — Building occupancy
  lcd1.setCursor(0, 0);
  lcd1.print("INSIDE BUILDING:");
  lcd1.setCursor(0, 1);
  lcd1.print("     ");
  lcd1.print(inside);
  lcd1.print("  PERSONS  ");

  // LCD 2 — Assembly area
  int total = assemblyNorth + assemblySouth;
  lcd2.setCursor(0, 0);
  lcd2.print("ASSEMBLY:");
  lcd2.print(total);
  lcd2.print("       ");
  lcd2.setCursor(0, 1);
  lcd2.print("N:");
  lcd2.print(assemblyNorth);
  lcd2.print(" S:");
  lcd2.print(assemblySouth);
  lcd2.print("       ");
}

// ── Firebase push (non-blocking queue) ──────────────────────────────────────
void scheduleFbPush() {
  pendingFbPush = true;
}

void doFbPush() {
  if (!fbReady || !Firebase.ready()) return;
  unsigned long now = millis();
  if (now - lastFbPush < FB_PUSH_MIN_MS) return;
  lastFbPush = now;
  pendingFbPush = false;

  String ts = String(now);   // use millis as lightweight timestamp

  // Room 1
  FirebaseJson r1;
  r1.set("entries",   room1Entries);
  r1.set("exits",     room1Exits);
  r1.set("net",       room1Net);
  r1.set("updatedAt", ts);
  Firebase.RTDB.setJSON(&fbdo, "/building/rooms/room1", &r1);

  // Room 2
  FirebaseJson r2;
  r2.set("entries",   room2Entries);
  r2.set("exits",     room2Exits);
  r2.set("net",       room2Net);
  r2.set("updatedAt", ts);
  Firebase.RTDB.setJSON(&fbdo, "/building/rooms/room2", &r2);

  // Totals
  Firebase.RTDB.setInt(&fbdo, "/building/insideTotal", insideTotal());

  // Assembly
  FirebaseJson asm_;
  asm_.set("north/count",  assemblyNorth);
  asm_.set("south/count",  assemblySouth);
  asm_.set("total",        assemblyNorth + assemblySouth);
  Firebase.RTDB.setJSON(&fbdo, "/assembly", &asm_);

  // Module heartbeat
  FirebaseJson hb;
  hb.set("online",   true);
  hb.set("lastSeen", ts);
  hb.set("ip",       WiFi.localIP().toString());
  Firebase.RTDB.setJSON(&fbdo, "/modules/module1", &hb);

  Serial.printf("[FB] Push: R1=%d R2=%d inside=%d assembly N=%d S=%d\n",
                room1Net, room2Net, insideTotal(), assemblyNorth, assemblySouth);
}

void doHeartbeat() {
  if (!fbReady || !Firebase.ready()) return;
  unsigned long now = millis();
  FirebaseJson hb;
  hb.set("online",   true);
  hb.set("lastSeen", String(now));
  hb.set("ip",       WiFi.localIP().toString());
  Firebase.RTDB.setJSON(&fbdo, "/modules/module1", &hb);
  lastHeartbeat = now;
}

// ── Firebase listener — check /system/reset flag ────────────────────────────
void checkFbReset() {
  if (!fbReady || !Firebase.ready()) return;
  if (Firebase.RTDB.getBool(&fbdo, "/system/reset")) {
    bool val = fbdo.boolData();
    if (val) {
      resetAllCounts();
      scheduleFbPush();
      Firebase.RTDB.setBool(&fbdo, "/system/reset", false);
      // push an alert
      FirebaseJson al;
      al.set("type",      "reset");
      al.set("message",   "System reset by admin");
      al.set("timestamp", String(millis()));
      Firebase.RTDB.pushJSON(&fbdo, "/alerts", &al);
    }
  }
}

// ── RFID helpers ────────────────────────────────────────────────────────────
struct RfidCooldown { String uid; unsigned long until; };
RfidCooldown cooldowns[8];
int cooldownCount = 0;

bool isInCooldown(const String& uid) {
  unsigned long now = millis();
  for (int i = 0; i < cooldownCount; i++) {
    if (cooldowns[i].uid == uid && now < cooldowns[i].until) return true;
  }
  return false;
}

void addCooldown(const String& uid) {
  unsigned long exp = millis() + RFID_COOLDOWN_MS;
  for (int i = 0; i < cooldownCount; i++) {
    if (cooldowns[i].uid == uid) { cooldowns[i].until = exp; return; }
  }
  if (cooldownCount < 8) {
    cooldowns[cooldownCount++] = { uid, exp };
  }
}

String readUID(MFRC522& r) {
  if (!r.PICC_IsNewCardPresent()) return "";
  if (!r.PICC_ReadCardSerial())   return "";
  String uid = "";
  for (byte i = 0; i < r.uid.size; i++) {
    if (r.uid.uidByte[i] < 0x10) uid += "0";
    uid += String(r.uid.uidByte[i], HEX);
    if (i < r.uid.size - 1) uid += ":";
  }
  uid.toUpperCase();
  r.PICC_HaltA();
  r.PCD_StopCrypto1();
  return uid;
}

void handleRfidTap(const String& uid, const String& gate) {
  if (isInCooldown(uid)) return;
  addCooldown(uid);

  if (gate == "north") assemblyNorth++;
  else                 assemblySouth++;

  // Look up name in Firebase /people/{uid}
  String name = "Unknown";
  if (fbReady && Firebase.RTDB.getString(&fbdo, "/people/" + uid + "/name")) {
    name = fbdo.stringData();
  }

  // Record in /assembly/people/{uid}
  FirebaseJson person;
  person.set("name",      name);
  person.set("gate",      gate);
  person.set("timestamp", String(millis()));
  Firebase.RTDB.setJSON(&fbdo, "/assembly/people/" + uid, &person);

  // Alert
  FirebaseJson al;
  al.set("type",      "rfid");
  al.set("message",   name + " reached assembly area (" + gate + " gate)");
  al.set("timestamp", String(millis()));
  Firebase.RTDB.pushJSON(&fbdo, "/alerts", &al);

  lastRfidUID  = uid;
  lastRfidGate = gate;
  saveCounts();
  scheduleFbPush();

  Serial.printf("[RFID] %s via %s gate  → %s\n", uid.c_str(), gate.c_str(), name.c_str());
}

// ── IR processing (non-blocking state machines) ──────────────────────────────
void processRoom1() {
  // Skip during debounce lock
  if (millis() < r1LockUntil) return;

  bool lower = (digitalRead(PIN_R1_LOWER) == LOW);
  bool upper = (digitalRead(PIN_R1_UPPER) == LOW);

  if (r1Seq == 0) {
    if (lower && !upper) { r1Seq = 1; r1Timer = millis(); }
    else if (upper && !lower) { r1Seq = 2; r1Timer = millis(); }
  }
  else if (r1Seq == 1) {         // lower first → waiting for upper = ENTRY
    if (upper) {
      room1Net++; room1Entries++;
      r1Seq = 0;
      r1LockUntil = millis() + DEBOUNCE_LOCK_MS;
      saveCounts(); scheduleFbPush();
      Serial.printf("[IR] Room1 ENTRY  net=%d\n", room1Net);
    } else if (millis() - r1Timer > SEQ_TIMEOUT_MS) r1Seq = 0;
  }
  else if (r1Seq == 2) {         // upper first → waiting for lower = EXIT
    if (lower) {
      if (room1Net > 0) { room1Net--; room1Exits++; }
      r1Seq = 0;
      r1LockUntil = millis() + DEBOUNCE_LOCK_MS;
      saveCounts(); scheduleFbPush();
      Serial.printf("[IR] Room1 EXIT   net=%d\n", room1Net);
    } else if (millis() - r1Timer > SEQ_TIMEOUT_MS) r1Seq = 0;
  }
}

void processRoom2() {
  if (millis() < r2LockUntil) return;

  bool lower = (digitalRead(PIN_R2_LOWER) == LOW);
  bool upper = (digitalRead(PIN_R2_UPPER) == LOW);

  if (r2Seq == 0) {
    if (lower && !upper) { r2Seq = 1; r2Timer = millis(); }
    else if (upper && !lower) { r2Seq = 2; r2Timer = millis(); }
  }
  else if (r2Seq == 1) {
    if (upper) {
      room2Net++; room2Entries++;
      r2Seq = 0;
      r2LockUntil = millis() + DEBOUNCE_LOCK_MS;
      saveCounts(); scheduleFbPush();
      Serial.printf("[IR] Room2 ENTRY  net=%d\n", room2Net);
    } else if (millis() - r2Timer > SEQ_TIMEOUT_MS) r2Seq = 0;
  }
  else if (r2Seq == 2) {
    if (lower) {
      if (room2Net > 0) { room2Net--; room2Exits++; }
      r2Seq = 0;
      r2LockUntil = millis() + DEBOUNCE_LOCK_MS;
      saveCounts(); scheduleFbPush();
      Serial.printf("[IR] Room2 EXIT   net=%d\n", room2Net);
    } else if (millis() - r2Timer > SEQ_TIMEOUT_MS) r2Seq = 0;
  }
}

// ── Setup ────────────────────────────────────────────────────────────────────
void setup() {
  Serial.begin(115200);
  Serial.println("\n[EVA] Module 1 booting...");

  // IR pins
  pinMode(PIN_R1_LOWER, INPUT_PULLUP);
  pinMode(PIN_R1_UPPER, INPUT_PULLUP);
  pinMode(PIN_R2_LOWER, INPUT_PULLUP);
  pinMode(PIN_R2_UPPER, INPUT_PULLUP);

  // Load saved counts
  loadCounts();
  Serial.printf("[NVS] Loaded: R1=%d R2=%d assemblyN=%d assemblyS=%d\n",
                room1Net, room2Net, assemblyNorth, assemblySouth);

  // LCDs
  Wire.begin(21, 22);
  lcd1.init(); lcd1.backlight(); lcd1.clear();
  lcd1.setCursor(0, 0); lcd1.print("E.V.A MODULE 1");
  lcd1.setCursor(0, 1); lcd1.print("Initializing...");
  lcd2.init(); lcd2.backlight(); lcd2.clear();
  lcd2.setCursor(0, 0); lcd2.print("ASSEMBLY AREA");
  lcd2.setCursor(0, 1); lcd2.print("Waiting...");

  // SPI + RFID
  SPI.begin();
  rfidNorth.PCD_Init();
  rfidSouth.PCD_Init();
  Serial.println("[RFID] North & South readers initialized.");

  // Wi-Fi
  Serial.printf("[WiFi] Connecting to %s", WIFI_SSID);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  unsigned long wStart = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - wStart < 15000) {
    delay(300); Serial.print(".");
  }
  if (WiFi.status() == WL_CONNECTED) {
    Serial.printf("\n[WiFi] Connected. IP: %s\n", WiFi.localIP().toString().c_str());
  } else {
    Serial.println("\n[WiFi] FAILED — running offline. Counts still work.");
  }

  // Firebase
  if (WiFi.status() == WL_CONNECTED) {
    fbConfig.api_key           = FIREBASE_API_KEY;
    fbConfig.database_url      = FIREBASE_DATABASE_URL;
    auth.user.email            = FIREBASE_USER_EMAIL;
    auth.user.password         = FIREBASE_USER_PASSWORD;
    fbConfig.token_status_callback = tokenStatusCallback;

    Firebase.begin(&fbConfig, &auth);
    Firebase.reconnectWiFi(true);
    fbReady = true;
    Serial.println("[Firebase] Initialized. Waiting for token...");
  }

  updateLCDs();
}

// ── Loop ─────────────────────────────────────────────────────────────────────
void loop() {
  // 1. IR counting — MUST be first, non-blocking
  processRoom1();
  processRoom2();

  // 2. RFID scans
  String uid;
  uid = readUID(rfidNorth);
  if (uid.length() > 0) handleRfidTap(uid, "north");
  uid = readUID(rfidSouth);
  if (uid.length() > 0) handleRfidTap(uid, "south");

  // 3. LCD refresh (~every 500 ms)
  static unsigned long lastLcd = 0;
  if (millis() - lastLcd > 500) {
    lastLcd = millis();
    updateLCDs();
  }

  // 4. Firebase queue flush
  if (pendingFbPush) doFbPush();

  // 5. Heartbeat
  if (millis() - lastHeartbeat > HEARTBEAT_MS) doHeartbeat();

  // 6. Check reset command (~every 5 s)
  static unsigned long lastResetCheck = 0;
  if (millis() - lastResetCheck > 5000) {
    lastResetCheck = millis();
    checkFbReset();
  }

  // small yield — do NOT use delay() in main loop
  yield();
}
