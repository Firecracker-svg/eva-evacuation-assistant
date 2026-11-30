// ==============================================================================
// E.V.A — Evacuation Vigilance Assistant
// ESP32 Node 1: Dual-Room Bidirectional IR Occupancy + Safe Assembly Dual RFID
// ==============================================================================
// Hardware Wiring:
// Room 1 IR Sensors:
//   - R1-LOWER (Tape: R1-LOWER): OUT -> ESP32 GPIO 32 (Lower beam)
//   - R1-UPPER (Tape: R1-UPPER): OUT -> ESP32 GPIO 33 (Upper beam)
// Room 2 IR Sensors:
//   - R2-LOWER (Tape: R2-LOWER): OUT -> ESP32 GPIO 25 (Lower beam)
//   - R2-UPPER (Tape: R2-UPPER): OUT -> ESP32 GPIO 26 (Upper beam)
// Safe Assembly Area RFID Readers (2x MFRC522):
//   - Shared SPI: SCK -> GPIO 18, MISO -> GPIO 19, MOSI -> GPIO 23
//   - RFID #1 (North Gate): SDA/SS -> GPIO 5,  RST -> GPIO 22
//   - RFID #2 (South Gate): SDA/SS -> GPIO 15, RST -> GPIO 21
// ==============================================================================

#include <WiFi.h>
#include <WebServer.h>
#include <SPI.h>
#include <MFRC522.h>

// Wi-Fi Credentials
const char* ssid = "YOUR_WIFI_SSID";
const char* password = "YOUR_WIFI_PASSWORD";

// IR Sensor Pins (Active-LOW proximity beam modules)
const int PIN_R1_LOWER = 32;
const int PIN_R1_UPPER = 33;
const int PIN_R2_LOWER = 25;
const int PIN_R2_UPPER = 26;

// RFID Reader Pins
#define SS_1  5
#define RST_1 22
#define SS_2  15
#define RST_2 21

MFRC522 rfid1(SS_1, RST_1);
MFRC522 rfid2(SS_2, RST_2);

// Room Occupancy Tracking
int room1Count = 2; // Default initial occupants
int room2Count = 2;

// Bidirectional State Machine for Room 1
// 0: Idle, 1: Lower triggered first (Entering), 2: Upper triggered first (Exiting)
int r1Sequence = 0;
unsigned long r1Timer = 0;

// Bidirectional State Machine for Room 2
int r2Sequence = 0;
unsigned long r2Timer = 0;

const unsigned long SEQ_TIMEOUT_MS = 1800; // Time window to break second beam

String lastRfidUid = "";
int lastReaderId = 0;
unsigned long lastSerialTelemetry = 0;

WebServer server(80);

// Helper to read UID from MFRC522
String readUid(MFRC522 &reader) {
  if (!reader.PICC_IsNewCardPresent() || !reader.PICC_ReadCardSerial()) return "";
  String uid = "";
  for (byte i = 0; i < reader.uid.size; i++) {
    if (reader.uid.uidByte[i] < 0x10) uid += "0";
    uid += String(reader.uid.uidByte[i], HEX);
    if (i < reader.uid.size - 1) uid += ":";
  }
  uid.toUpperCase();
  reader.PICC_HaltA();
  reader.PCD_StopCrypto1();
  return uid;
}

void processRoom1() {
  bool lower = (digitalRead(PIN_R1_LOWER) == LOW);
  bool upper = (digitalRead(PIN_R1_UPPER) == LOW);

  if (r1Sequence == 0) {
    if (lower && !upper) {
      r1Sequence = 1; // Lower first -> entering
      r1Timer = millis();
    } else if (upper && !lower) {
      r1Sequence = 2; // Upper first -> exiting
      r1Timer = millis();
    }
  } else if (r1Sequence == 1) { // Waiting for upper to confirm entry
    if (upper) {
      room1Count++;
      r1Sequence = 0;
      delay(250); // debounce
    } else if (millis() - r1Timer > SEQ_TIMEOUT_MS) {
      r1Sequence = 0; // timed out
    }
  } else if (r1Sequence == 2) { // Waiting for lower to confirm exit
    if (lower) {
      if (room1Count > 0) room1Count--;
      r1Sequence = 0;
      delay(250); // debounce
    } else if (millis() - r1Timer > SEQ_TIMEOUT_MS) {
      r1Sequence = 0; // timed out
    }
  }
}

void processRoom2() {
  bool lower = (digitalRead(PIN_R2_LOWER) == LOW);
  bool upper = (digitalRead(PIN_R2_UPPER) == LOW);

  if (r2Sequence == 0) {
    if (lower && !upper) {
      r2Sequence = 1; // Lower first -> entering
      r2Timer = millis();
    } else if (upper && !lower) {
      r2Sequence = 2; // Upper first -> exiting
      r2Timer = millis();
    }
  } else if (r2Sequence == 1) { // Waiting for upper
    if (upper) {
      room2Count++;
      r2Sequence = 0;
      delay(250);
    } else if (millis() - r2Timer > SEQ_TIMEOUT_MS) {
      r2Sequence = 0;
    }
  } else if (r2Sequence == 2) { // Waiting for lower
    if (lower) {
      if (room2Count > 0) room2Count--;
      r2Sequence = 0;
      delay(250);
    } else if (millis() - r2Timer > SEQ_TIMEOUT_MS) {
      r2Sequence = 0;
    }
  }
}

void handleStatus() {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.sendHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  server.sendHeader("Access-Control-Allow-Headers", "Content-Type");

  bool r1_l = (digitalRead(PIN_R1_LOWER) == LOW);
  bool r1_u = (digitalRead(PIN_R1_UPPER) == LOW);
  bool r2_l = (digitalRead(PIN_R2_LOWER) == LOW);
  bool r2_u = (digitalRead(PIN_R2_UPPER) == LOW);

  String json = "{";
  json += "\"board\":\"esp32_occupancy\",";
  json += "\"rssi\":" + String(WiFi.RSSI()) + ",";
  json += "\"rooms\":[" + String(room1Count) + "," + String(room2Count) + "],";
  json += "\"sensors\":{";
  json += "\"r1_lower\":" + String(r1_l ? 1 : 0) + ",";
  json += "\"r1_upper\":" + String(r1_u ? 1 : 0) + ",";
  json += "\"r2_lower\":" + String(r2_l ? 1 : 0) + ",";
  json += "\"r2_upper\":" + String(r2_u ? 1 : 0);
  json += "},";
  json += "\"lastRfid\":\"" + lastRfidUid + "\",";
  json += "\"lastReader\":" + String(lastReaderId);
  json += "}";

  server.send(200, "application/json", json);
}

void setup() {
  Serial.begin(115200);

  // Setup IR Sensor Inputs
  pinMode(PIN_R1_LOWER, INPUT_PULLUP);
  pinMode(PIN_R1_UPPER, INPUT_PULLUP);
  pinMode(PIN_R2_LOWER, INPUT_PULLUP);
  pinMode(PIN_R2_UPPER, INPUT_PULLUP);

  // Setup SPI & Dual RFID Readers
  SPI.begin();
  rfid1.PCD_Init();
  rfid2.PCD_Init();

  // Connect Wi-Fi
  WiFi.begin(ssid, password);
  unsigned long startWait = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - startWait < 8000) {
    delay(200);
  }

  Serial.println();
  Serial.print("ESP32 Occupancy Node Online. IP: ");
  Serial.println(WiFi.localIP());

  server.on("/status", handleStatus);
  server.begin();
}

void loop() {
  server.handleClient();

  // Process directional entry/exit beam state machines
  processRoom1();
  processRoom2();

  // Check RFID Reader #1 (North Gate)
  String u1 = readUid(rfid1);
  if (u1 != "") {
    lastRfidUid = u1;
    lastReaderId = 1;
    Serial.println("{\"event\":\"rfid\",\"reader\":1,\"uid\":\"" + u1 + "\"}");
  }

  // Check RFID Reader #2 (South Gate)
  String u2 = readUid(rfid2);
  if (u2 != "") {
    lastRfidUid = u2;
    lastReaderId = 2;
    Serial.println("{\"event\":\"rfid\",\"reader\":2,\"uid\":\"" + u2 + "\"}");
  }

  // Stream telemetry to USB Serial for Web Serial dashboard compatibility
  if (millis() - lastSerialTelemetry > 500) {
    lastSerialTelemetry = millis();
    bool r1_l = (digitalRead(PIN_R1_LOWER) == LOW);
    bool r1_u = (digitalRead(PIN_R1_UPPER) == LOW);
    bool r2_l = (digitalRead(PIN_R2_LOWER) == LOW);
    bool r2_u = (digitalRead(PIN_R2_UPPER) == LOW);

    Serial.print("{\"board\":\"esp32_occupancy\",\"rooms\":[");
    Serial.print(room1Count); Serial.print(","); Serial.print(room2Count);
    Serial.print("],\"sensors\":{\"r1_lower\":"); Serial.print(r1_l ? 1 : 0);
    Serial.print(",\"r1_upper\":"); Serial.print(r1_u ? 1 : 0);
    Serial.print(",\"r2_lower\":"); Serial.print(r2_l ? 1 : 0);
    Serial.print(",\"r2_upper\":"); Serial.print(r2_u ? 1 : 0);
    Serial.print("},\"lastRfid\":\""); Serial.print(lastRfidUid);
    Serial.print("\",\"lastReader\":"); Serial.print(lastReaderId);
    Serial.println("}");
  }
}
