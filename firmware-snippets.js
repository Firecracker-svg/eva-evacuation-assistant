window.EVA_FIRMWARE = {
  esp1: `// ==============================================================================
// E.V.A — ESP32 Node 1: Dual-Room Bidirectional IR Occupancy + Safe Assembly Dual RFID
// ==============================================================================
// Sensor Layout:
// Room 1:
//   R1-LOWER (Room 1, lower) -> GPIO 32
//   R1-UPPER (Room 1, upper) -> GPIO 33
// Room 2:
//   R2-LOWER (Room 2, lower) -> GPIO 25
//   R2-UPPER (Room 2, upper) -> GPIO 26
// Safe Assembly Area (2x MFRC522 RFID):
//   SPI Shared: SCK 18, MISO 19, MOSI 23
//   RFID #1 (North Gate): SS 5,  RST 22
//   RFID #2 (South Gate): SS 15, RST 21
// ==============================================================================

#include <WiFi.h>
#include <WebServer.h>
#include <SPI.h>
#include <MFRC522.h>

const char* ssid = "YOUR_WIFI_SSID";
const char* password = "YOUR_WIFI_PASSWORD";

const int PIN_R1_LOWER = 32;
const int PIN_R1_UPPER = 33;
const int PIN_R2_LOWER = 25;
const int PIN_R2_UPPER = 26;

#define SS_1  5
#define RST_1 22
#define SS_2  15
#define RST_2 21

MFRC522 rfid1(SS_1, RST_1);
MFRC522 rfid2(SS_2, RST_2);

int room1Count = 2;
int room2Count = 2;
int r1Sequence = 0; unsigned long r1Timer = 0;
int r2Sequence = 0; unsigned long r2Timer = 0;
const unsigned long SEQ_TIMEOUT_MS = 1800;

String lastRfidUid = "";
int lastReaderId = 0;
unsigned long lastSerialTelemetry = 0;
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

void processRoom1() {
  bool lower = (digitalRead(PIN_R1_LOWER) == LOW);
  bool upper = (digitalRead(PIN_R1_UPPER) == LOW);
  if (r1Sequence == 0) {
    if (lower && !upper) { r1Sequence = 1; r1Timer = millis(); }
    else if (upper && !lower) { r1Sequence = 2; r1Timer = millis(); }
  } else if (r1Sequence == 1) {
    if (upper) { room1Count++; r1Sequence = 0; delay(250); }
    else if (millis() - r1Timer > SEQ_TIMEOUT_MS) r1Sequence = 0;
  } else if (r1Sequence == 2) {
    if (lower) { if (room1Count > 0) room1Count--; r1Sequence = 0; delay(250); }
    else if (millis() - r1Timer > SEQ_TIMEOUT_MS) r1Sequence = 0;
  }
}

void processRoom2() {
  bool lower = (digitalRead(PIN_R2_LOWER) == LOW);
  bool upper = (digitalRead(PIN_R2_UPPER) == LOW);
  if (r2Sequence == 0) {
    if (lower && !upper) { r2Sequence = 1; r2Timer = millis(); }
    else if (upper && !lower) { r2Sequence = 2; r2Timer = millis(); }
  } else if (r2Sequence == 1) {
    if (upper) { room2Count++; r2Sequence = 0; delay(250); }
    else if (millis() - r2Timer > SEQ_TIMEOUT_MS) r2Sequence = 0;
  } else if (r2Sequence == 2) {
    if (lower) { if (room2Count > 0) room2Count--; r2Sequence = 0; delay(250); }
    else if (millis() - r2Timer > SEQ_TIMEOUT_MS) r2Sequence = 0;
  }
}

void handleStatus() {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  bool r1_l = (digitalRead(PIN_R1_LOWER) == LOW);
  bool r1_u = (digitalRead(PIN_R1_UPPER) == LOW);
  bool r2_l = (digitalRead(PIN_R2_LOWER) == LOW);
  bool r2_u = (digitalRead(PIN_R2_UPPER) == LOW);

  String json = "{";
  json += "\\"board\\":\\"esp32_occupancy\\",";
  json += "\\"rssi\\":" + String(WiFi.RSSI()) + ",";
  json += "\\"rooms\\":[" + String(room1Count) + "," + String(room2Count) + "],";
  json += "\\"sensors\\":{";
  json += "\\"r1_lower\\":" + String(r1_l ? 1 : 0) + ",";
  json += "\\"r1_upper\\":" + String(r1_u ? 1 : 0) + ",";
  json += "\\"r2_lower\\":" + String(r2_l ? 1 : 0) + ",";
  json += "\\"r2_upper\\":" + String(r2_u ? 1 : 0);
  json += "},";
  json += "\\"lastRfid\\":\\"" + lastRfidUid + "\\",";
  json += "\\"lastReader\\":" + String(lastReaderId);
  json += "}";
  server.send(200, "application/json", json);
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_R1_LOWER, INPUT_PULLUP);
  pinMode(PIN_R1_UPPER, INPUT_PULLUP);
  pinMode(PIN_R2_LOWER, INPUT_PULLUP);
  pinMode(PIN_R2_UPPER, INPUT_PULLUP);

  SPI.begin();
  rfid1.PCD_Init();
  rfid2.PCD_Init();

  WiFi.begin(ssid, password);
  while (WiFi.status() != WL_CONNECTED) delay(250);
  Serial.print("ESP32 Occupancy Node Online: "); Serial.println(WiFi.localIP());

  server.on("/status", handleStatus);
  server.begin();
}

void loop() {
  server.handleClient();
  processRoom1();
  processRoom2();

  String u1 = readUid(rfid1);
  if (u1 != "") { lastRfidUid = u1; lastReaderId = 1; }
  String u2 = readUid(rfid2);
  if (u2 != "") { lastRfidUid = u2; lastReaderId = 2; }

  if (millis() - lastSerialTelemetry > 500) {
    lastSerialTelemetry = millis();
    bool r1_l = (digitalRead(PIN_R1_LOWER) == LOW);
    bool r1_u = (digitalRead(PIN_R1_UPPER) == LOW);
    bool r2_l = (digitalRead(PIN_R2_LOWER) == LOW);
    bool r2_u = (digitalRead(PIN_R2_UPPER) == LOW);
    Serial.print("{\\"board\\":\\"esp32_occupancy\\",\\"rooms\\":[");
    Serial.print(room1Count); Serial.print(","); Serial.print(room2Count);
    Serial.print("],\\"sensors\\\":{\\"r1_lower\\":"); Serial.print(r1_l ? 1 : 0);
    Serial.print(",\\"r1_upper\\":"); Serial.print(r1_u ? 1 : 0);
    Serial.print(",\\"r2_lower\\":"); Serial.print(r2_l ? 1 : 0);
    Serial.print(",\\"r2_upper\\":"); Serial.print(r2_u ? 1 : 0);
    Serial.print("},\\"lastRfid\\\":\\\""); Serial.print(lastRfidUid);
    Serial.print("\\\",\\"lastReader\\\":"); Serial.print(lastReaderId);
    Serial.println("}");
  }
}`,

  esp2: `// ==============================================================================
// E.V.A — ESP32 Node 2: Flame & ADXL345 Seismic Node + Respective Buzzers + 8-Bit RGB Strip
// ==============================================================================
// Sensor Layout:
//   Flame Sensor: DO -> GPIO 35, AO -> GPIO 34
//   ADXL345 3-Axis Accelerometer:
//     SDA -> GPIO 21, SCL -> GPIO 22, CS -> 3.3V, SDO -> GND (I2C 0x53)
// Actuators & Indicators:
//   Fire Buzzer: GPIO 13 (Dedicated Fire Alarm Buzzer)
//   Earthquake Buzzer: GPIO 12 (Dedicated Earthquake Buzzer)
//   8-Bit RGB Strip: WS2812B DIN -> GPIO 14 (8 Addressable LEDs)
//   Manual Push Button: GPIO 4 (INPUT_PULLUP)
//   Speaker Voice Trigger: GPIO 2
// ==============================================================================

#include <WiFi.h>
#include <WebServer.h>
#include <Wire.h>
#include <Adafruit_NeoPixel.h>

const char* ssid = "YOUR_WIFI_SSID";
const char* password = "YOUR_WIFI_PASSWORD";

const int PIN_FLAME_DO = 35;
const int PIN_FLAME_AO = 34;
const int PIN_ADXL_SDA = 21;
const int PIN_ADXL_SCL = 22;
const int PIN_FIRE_BUZZER = 13;
const int PIN_QUAKE_BUZZER = 12;
const int PIN_RGB_STRIP = 14;
const int PIN_MANUAL_BTN = 4;
const int PIN_SPEAKER_TRIG = 2;

#define ADXL345_ADDR 0x53
#define NUM_LEDS 8
Adafruit_NeoPixel strip(NUM_LEDS, PIN_RGB_STRIP, NEO_GRB + NEO_KHZ800);

bool flameDetected = false;
int flameAnalogVal = 120;
bool quakeDetected = false;
float ax = 0.0, ay = 0.0, az = 1.0;
float quakeGForce = 0.02;
bool manualBuzzer = false;
unsigned long lastQuakeTime = 0;
unsigned long lastSerialTelemetry = 0;
uint16_t animStep = 0;

WebServer server(80);

bool initADXL345() {
  Wire.begin(PIN_ADXL_SDA, PIN_ADXL_SCL);
  Wire.beginTransmission(ADXL345_ADDR);
  Wire.write(0x2D); Wire.write(0x08); // Measurement mode
  if (Wire.endTransmission() != 0) return false;
  Wire.beginTransmission(ADXL345_ADDR);
  Wire.write(0x31); Wire.write(0x08); // Full resolution +/- 2g
  Wire.endTransmission();
  return true;
}

bool readADXL345(float &outX, float &outY, float &outZ) {
  Wire.beginTransmission(ADXL345_ADDR);
  Wire.write(0x32);
  if (Wire.endTransmission(false) != 0) return false;
  Wire.requestFrom(ADXL345_ADDR, 6);
  if (Wire.available() == 6) {
    int16_t xRaw = Wire.read() | (Wire.read() << 8);
    int16_t yRaw = Wire.read() | (Wire.read() << 8);
    int16_t zRaw = Wire.read() | (Wire.read() << 8);
    outX = xRaw * 0.0039f; outY = yRaw * 0.0039f; outZ = zRaw * 0.0039f;
    return true;
  }
  return false;
}

void updateRgbStrip() {
  animStep++;
  if (flameDetected && quakeDetected) {
    bool alt = (animStep % 4 < 2);
    for (int i = 0; i < NUM_LEDS; i++) strip.setPixelColor(i, alt ? strip.Color(255, 0, 0) : strip.Color(255, 180, 0));
  } else if (flameDetected) {
    for (int i = 0; i < NUM_LEDS; i++) strip.setPixelColor(i, strip.Color(random(140, 255), random(10, 80), 0));
  } else if (quakeDetected) {
    int head = (animStep / 2) % NUM_LEDS;
    for (int i = 0; i < NUM_LEDS; i++) {
      strip.setPixelColor(i, (i == head) ? strip.Color(255, 190, 0) : strip.Color(50, 35, 0));
    }
  } else if (manualBuzzer) {
    int b = 90 + abs(int((animStep % 30) - 15) * 8);
    for (int i = 0; i < NUM_LEDS; i++) strip.setPixelColor(i, strip.Color(b, b * 0.6, 0));
  } else {
    int breath = 30 + abs(int((animStep % 40) - 20) * 4);
    for (int i = 0; i < NUM_LEDS; i++) strip.setPixelColor(i, strip.Color(0, breath, breath * 0.3));
  }
  strip.show();
}

void handleStatus() {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  String rgbMode = "nominal";
  if (flameDetected && quakeDetected) rgbMode = "dual";
  else if (flameDetected) rgbMode = "fire";
  else if (quakeDetected) rgbMode = "quake";
  else if (manualBuzzer) rgbMode = "manual";

  String json = "{";
  json += "\\"board\\":\\"esp32_hazard\\",";
  json += "\\"sensor\\":\\"adxl345\\",";
  json += "\\"rssi\\":" + String(WiFi.RSSI()) + ",";
  json += "\\"flame\\":" + String(flameDetected ? "true" : "false") + ",";
  json += "\\"flameAnalog\\":" + String(flameAnalogVal) + ",";
  json += "\\"quake\\":" + String(quakeDetected ? "true" : "false") + ",";
  json += "\\"quakeGForce\\":" + String(quakeGForce, 2) + ",";
  json += "\\"adxl\\":{\\"x\\":" + String(ax, 2) + ",\\"y\\":" + String(ay, 2) + ",\\"z\\":" + String(az, 2) + "},";
  json += "\\"fireBuzzer\\":" + String((flameDetected || manualBuzzer) ? "true" : "false") + ",";
  json += "\\"quakeBuzzer\\":" + String((quakeDetected || manualBuzzer) ? "true" : "false") + ",";
  json += "\\"rgbMode\\":\\"" + rgbMode + "\\"";
  json += "}";
  server.send(200, "application/json", json);
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_FLAME_DO, INPUT);
  pinMode(PIN_MANUAL_BTN, INPUT_PULLUP);
  pinMode(PIN_FIRE_BUZZER, OUTPUT);
  pinMode(PIN_QUAKE_BUZZER, OUTPUT);
  pinMode(PIN_SPEAKER_TRIG, OUTPUT);

  initADXL345();
  strip.begin();
  strip.setBrightness(180);
  strip.show();

  WiFi.begin(ssid, password);
  while (WiFi.status() != WL_CONNECTED) delay(250);
  Serial.print("ESP32 Hazard Node Online: "); Serial.println(WiFi.localIP());

  server.on("/status", handleStatus);
  server.begin();
}

void loop() {
  server.handleClient();

  flameAnalogVal = analogRead(PIN_FLAME_AO);
  flameDetected = (digitalRead(PIN_FLAME_DO) == LOW) || (flameAnalogVal > 2200);

  float curX, curY, curZ;
  if (readADXL345(curX, curY, curZ)) {
    ax = curX; ay = curY; az = curZ;
    float mag = sqrt(ax * ax + ay * ay + az * az);
    float dev = fabs(mag - 1.0f);
    if (dev > 0.35f) {
      lastQuakeTime = millis();
      quakeGForce = dev;
    }
  }
  quakeDetected = (millis() - lastQuakeTime < 2500);
  if (!quakeDetected) quakeGForce = 0.02f;

  if (digitalRead(PIN_MANUAL_BTN) == LOW) manualBuzzer = true;

  bool soundFire = flameDetected || manualBuzzer;
  bool soundQuake = quakeDetected || manualBuzzer;
  digitalWrite(PIN_FIRE_BUZZER, soundFire ? HIGH : LOW);
  digitalWrite(PIN_QUAKE_BUZZER, soundQuake ? HIGH : LOW);
  digitalWrite(PIN_SPEAKER_TRIG, (flameDetected || quakeDetected) ? HIGH : LOW);

  updateRgbStrip();

  if (millis() - lastSerialTelemetry > 400) {
    lastSerialTelemetry = millis();
    Serial.print("{\\"board\\":\\"esp32_hazard\\",\\"sensor\\":\\"adxl345\\",\\"flame\\":");
    Serial.print(flameDetected ? "true" : "false");
    Serial.print(",\\"flameAnalog\\":"); Serial.print(flameAnalogVal);
    Serial.print(",\\"quake\\":"); Serial.print(quakeDetected ? "true" : "false");
    Serial.print(",\\"quakeGForce\\":"); Serial.print(quakeGForce, 2);
    Serial.print(",\\"ax\\":"); Serial.print(ax, 2);
    Serial.print(",\\"ay\\":"); Serial.print(ay, 2);
    Serial.print(",\\"az\\":"); Serial.print(az, 2);
    Serial.print(",\\"fireBuzzer\\":"); Serial.print(soundFire ? "true" : "false");
    Serial.print(",\\"quakeBuzzer\\":"); Serial.print(soundQuakeBuzzer ? "true" : "false");
    Serial.print(",\\"rgbMode\\\":\\\""); Serial.print(flameDetected ? "fire" : (quakeDetected ? "quake" : "nominal"));
    Serial.println("\\\"}");
  }
  delay(40);
}`
};
