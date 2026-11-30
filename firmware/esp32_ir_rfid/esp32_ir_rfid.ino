// E.V.A - ESP32 Wi-Fi Module: 4x Room IR Counters + 2x MFRC522 RFID (Safe Assembly Area)
#include <WiFi.h>
#include <WebServer.h>
#include <SPI.h>
#include <MFRC522.h>

const char* ssid = "YOUR_WIFI_SSID";
const char* password = "YOUR_WIFI_PASSWORD";

// 4x IR Sensor pins for Office Rooms 1, 2, 3, 4
const int IR_PINS[4] = {32, 33, 34, 35};
int roomCounts[4] = {0, 0, 0, 0};
bool lastIrState[4] = {HIGH, HIGH, HIGH, HIGH};

// 2x RFID MFRC522 Readers at Safe Assembly Area
#define SS_1 5
#define RST_1 22
#define SS_2 15
#define RST_2 21
MFRC522 rfid1(SS_1, RST_1);
MFRC522 rfid2(SS_2, RST_2);

String lastRfidUid = "";
int lastReader = 0;
WebServer server(80);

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

void handleStatus() {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  String json = "{";
  json += "\"board\":\"esp32\",";
  json += "\"rssi\":" + String(WiFi.RSSI()) + ",";
  json += "\"rooms\":[" + String(roomCounts[0]) + "," + String(roomCounts[1]) + "," + String(roomCounts[2]) + "," + String(roomCounts[3]) + "],";
  json += "\"lastRfid\":\"" + lastRfidUid + "\",";
  json += "\"lastReader\":" + String(lastReader);
  json += "}";
  server.send(200, "application/json", json);
}

void setup() {
  Serial.begin(115200);
  for (int i = 0; i < 4; i++) pinMode(IR_PINS[i], INPUT);
  SPI.begin();
  rfid1.PCD_Init();
  rfid2.PCD_Init();

  WiFi.begin(ssid, password);
  while (WiFi.status() != WL_CONNECTED) delay(300);
  Serial.println(WiFi.localIP());

  server.on("/status", handleStatus);
  server.begin();
}

void loop() {
  server.handleClient();

  for (int i = 0; i < 4; i++) {
    bool state = digitalRead(IR_PINS[i]);
    if (lastIrState[i] == HIGH && state == LOW) {
      roomCounts[i]++;
      delay(250);
    }
    lastIrState[i] = state;
  }

  String u1 = readUid(rfid1);
  if (u1 != "") { lastRfidUid = u1; lastReader = 1; }

  String u2 = readUid(rfid2);
  if (u2 != "") { lastRfidUid = u2; lastReader = 2; }
}
