// ==============================================================================
// E.V.A — Evacuation Vigilance Assistant
// ESP32 Node 2: Flame & ADXL345 Seismic Node + Respective Buzzers + 8-Bit RGB Strip
// ==============================================================================
// Hardware Wiring:
// Hazard Sensors:
//   - Flame Sensor DO: GPIO 35 (Active-LOW digital flame alert)
//   - Flame Sensor AO: GPIO 34 (Analog IR radiation level, ADC1)
//   - ADXL345 3-Axis Digital Accelerometer (Earthquake / Seismic Detection):
//       * VCC  -> 3.3V
//       * GND  -> GND
//       * CS   -> 3.3V (Selects I2C mode)
//       * SDO  -> GND (Sets I2C address to 0x53)
//       * SDA  -> ESP32 GPIO 21 (Default I2C SDA)
//       * SCL  -> ESP32 GPIO 22 (Default I2C SCL)
//       * INT1 -> ESP32 GPIO 27 (Optional hardware activity interrupt)
// Actuators & Indicators:
//   - Fire Buzzer: GPIO 13 (Dedicated Active Buzzer / Relay for Fire)
//   - Earthquake Buzzer: GPIO 12 (Dedicated Active Buzzer / Relay for Earthquake)
//   - 8-Bit RGB Strip (WS2812B NeoPixel): DIN -> GPIO 14 (8 Addressable LEDs)
//   - Manual Push Button: GPIO 4 (INPUT_PULLUP to GND)
//   - Automated Speaker Trigger: GPIO 2 (Trigger line for DFPlayer / ISD1820)
// ==============================================================================

#include <WiFi.h>
#include <WebServer.h>
#include <Wire.h>
#include <Adafruit_NeoPixel.h>

const char* ssid = "YOUR_WIFI_SSID";
const char* password = "YOUR_WIFI_PASSWORD";

// Pin Definitions
const int PIN_FLAME_DO = 35;
const int PIN_FLAME_AO = 34;
const int PIN_ADXL_SDA = 21;
const int PIN_ADXL_SCL = 22;
const int PIN_ADXL_INT = 27;
const int PIN_FIRE_BUZZER = 13;
const int PIN_QUAKE_BUZZER = 12;
const int PIN_RGB_STRIP = 14;
const int PIN_MANUAL_BTN = 4;
const int PIN_SPEAKER_TRIG = 2;

#define ADXL345_ADDR 0x53
#define NUM_LEDS 8

Adafruit_NeoPixel strip(NUM_LEDS, PIN_RGB_STRIP, NEO_GRB + NEO_KHZ800);

// Alarm States
bool flameDetected = false;
int flameAnalogVal = 120;
bool quakeDetected = false;
float ax = 0.0, ay = 0.0, az = 1.0;
float quakeGForce = 0.02; // Dynamic deviation above 1.0g baseline
bool manualBuzzer = false;
bool webFireActive = false;
bool webQuakeActive = false;

unsigned long lastQuakeTriggerTime = 0;
unsigned long lastSerialTelemetry = 0;
uint16_t animStep = 0;

WebServer server(80);

// Initialize ADXL345 via Wire I2C registers
bool initADXL345() {
  Wire.begin(PIN_ADXL_SDA, PIN_ADXL_SCL);
  Wire.setClock(100000);

  // Check device ID (Register 0x00 should return 0xE5)
  Wire.beginTransmission(ADXL345_ADDR);
  Wire.write(0x00);
  if (Wire.endTransmission() != 0) return false;

  Wire.requestFrom(ADXL345_ADDR, 1);
  if (Wire.available()) {
    byte devId = Wire.read();
    if (devId != 0xE5) {
      Serial.print("ADXL345 ID mismatch: 0x");
      Serial.println(devId, HEX);
    }
  }

  // Set DATA_FORMAT (0x31) to Full Resolution, +/- 4g (0x09) or +/- 16g
  Wire.beginTransmission(ADXL345_ADDR);
  Wire.write(0x31);
  Wire.write(0x08); // Full resolution, +/- 2g (3.9 mg / LSB)
  Wire.endTransmission();

  // Set BW_RATE (0x2C) to 100 Hz output data rate (0x0A)
  Wire.beginTransmission(ADXL345_ADDR);
  Wire.write(0x2C);
  Wire.write(0x0A);
  Wire.endTransmission();

  // Set POWER_CTL (0x2D) to Measurement Mode (0x08)
  Wire.beginTransmission(ADXL345_ADDR);
  Wire.write(0x2D);
  Wire.write(0x08);
  Wire.endTransmission();

  return true;
}

// Read X, Y, Z raw acceleration from ADXL345
bool readADXL345(float &outX, float &outY, float &outZ) {
  Wire.beginTransmission(ADXL345_ADDR);
  Wire.write(0x32); // Register 0x32 (DATAX0)
  if (Wire.endTransmission(false) != 0) return false;

  Wire.requestFrom(ADXL345_ADDR, 6);
  if (Wire.available() == 6) {
    int16_t xRaw = Wire.read() | (Wire.read() << 8);
    int16_t yRaw = Wire.read() | (Wire.read() << 8);
    int16_t zRaw = Wire.read() | (Wire.read() << 8);

    // Each LSB = 3.9mg (0.0039g) in full-resolution mode
    outX = xRaw * 0.0039f;
    outY = yRaw * 0.0039f;
    outZ = zRaw * 0.0039f;
    return true;
  }
  return false;
}

// 8-Bit RGB Strip Animations
void updateRgbStrip() {
  animStep++;

  if (flameDetected && quakeDetected) {
    // DUAL EMERGENCY: High-intensity alternating Red & Yellow strobe
    bool alt = (animStep % 4 < 2);
    for (int i = 0; i < NUM_LEDS; i++) {
      strip.setPixelColor(i, alt ? strip.Color(255, 0, 0) : strip.Color(255, 180, 0));
    }
  } else if (flameDetected) {
    // FIRE EMERGENCY: Blazing fire flame flicker & strobe
    for (int i = 0; i < NUM_LEDS; i++) {
      strip.setPixelColor(i, strip.Color(random(140, 255), random(10, 80), 0));
    }
  } else if (quakeDetected) {
    // EARTHQUAKE ALERT: Seismic wave moving along the 8 LEDs
    int head = (animStep / 2) % NUM_LEDS;
    for (int i = 0; i < NUM_LEDS; i++) {
      if (i == head || i == (head + 1) % NUM_LEDS) {
        strip.setPixelColor(i, strip.Color(255, 190, 0));
      } else {
        strip.setPixelColor(i, strip.Color(50, 35, 0));
      }
    }
  } else if (manualBuzzer) {
    // MANUAL ALARM: Pulsing warning amber
    int b = 90 + abs(int((animStep % 30) - 15) * 8);
    for (int i = 0; i < NUM_LEDS; i++) {
      strip.setPixelColor(i, strip.Color(b, b * 0.6, 0));
    }
  } else {
    // NOMINAL: Gentle breathing emerald green across 8 LEDs
    int breath = 30 + abs(int((animStep % 40) - 20) * 4);
    for (int i = 0; i < NUM_LEDS; i++) {
      strip.setPixelColor(i, strip.Color(0, breath, breath * 0.3));
    }
  }

  strip.show();
}

void handleStatus() {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.sendHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  server.sendHeader("Access-Control-Allow-Headers", "Content-Type");

  String rgbMode = "nominal";
  if (flameDetected && quakeDetected) rgbMode = "dual";
  else if (flameDetected) rgbMode = "fire";
  else if (quakeDetected) rgbMode = "quake";
  else if (manualBuzzer) rgbMode = "manual";

  String json = "{";
  json += "\"board\":\"esp32_hazard\",";
  json += "\"sensor\":\"adxl345\",";
  json += "\"rssi\":" + String(WiFi.RSSI()) + ",";
  json += "\"flame\":" + String(flameDetected ? "true" : "false") + ",";
  json += "\"flameAnalog\":" + String(flameAnalogVal) + ",";
  json += "\"quake\":" + String(quakeDetected ? "true" : "false") + ",";
  json += "\"quakeGForce\":" + String(quakeGForce, 2) + ",";
  json += "\"adxl\":{";
  json += "\"x\":" + String(ax, 2) + ",";
  json += "\"y\":" + String(ay, 2) + ",";
  json += "\"z\":" + String(az, 2);
  json += "},";
  json += "\"fireBuzzer\":" + String((flameDetected || manualBuzzer) ? "true" : "false") + ",";
  json += "\"quakeBuzzer\":" + String((quakeDetected || manualBuzzer) ? "true" : "false") + ",";
  json += "\"rgbMode\":\"" + rgbMode + "\"";
  json += "}";

  server.send(200, "application/json", json);
}

void handleAlarmCmd() {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  if (server.hasArg("type")) {
    String type = server.arg("type");
    if (type == "fire") webFireActive = true;
    else if (type == "quake") webQuakeActive = true;
    else if (type == "manual") manualBuzzer = true;
    else if (type == "clear") {
      webFireActive = false;
      webQuakeActive = false;
      manualBuzzer = false;
    }
  }
  server.send(200, "application/json", "{\"ok\":true}");
}

void setup() {
  Serial.begin(115200);

  // Sensor Inputs
  pinMode(PIN_FLAME_DO, INPUT);
  pinMode(PIN_ADXL_INT, INPUT);
  pinMode(PIN_MANUAL_BTN, INPUT_PULLUP);

  // Output Actuators
  pinMode(PIN_FIRE_BUZZER, OUTPUT);
  pinMode(PIN_QUAKE_BUZZER, OUTPUT);
  pinMode(PIN_SPEAKER_TRIG, OUTPUT);
  digitalWrite(PIN_FIRE_BUZZER, LOW);
  digitalWrite(PIN_QUAKE_BUZZER, LOW);
  digitalWrite(PIN_SPEAKER_TRIG, LOW);

  // Initialize ADXL345
  if (initADXL345()) {
    Serial.println("ADXL345 3-Axis Accelerometer Initialized (I2C 0x53).");
  } else {
    Serial.println("Warning: ADXL345 not detected at I2C 0x53. Check SDA/SCL wiring.");
  }

  // Initialize 8-Bit NeoPixel Strip
  strip.begin();
  strip.setBrightness(180);
  strip.show();

  // Connect Wi-Fi
  WiFi.begin(ssid, password);
  unsigned long startWait = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - startWait < 8000) {
    delay(200);
  }

  Serial.println();
  Serial.print("ESP32 Hazard Node Online. IP: ");
  Serial.println(WiFi.localIP());

  server.on("/status", handleStatus);
  server.on("/alarm", handleAlarmCmd);
  server.begin();
}

void loop() {
  server.handleClient();

  // 1. Read Flame Sensor (Active-LOW on DO or high on AO)
  flameAnalogVal = analogRead(PIN_FLAME_AO);
  bool flameDo = (digitalRead(PIN_FLAME_DO) == LOW);
  flameDetected = flameDo || (flameAnalogVal > 2200) || webFireActive;

  // 2. Read ADXL345 3-Axis Accelerometer for Seismic Activity
  float curX, curY, curZ;
  if (readADXL345(curX, curY, curZ)) {
    ax = curX; ay = curY; az = curZ;
    // Calculate total 3-axis vector magnitude
    float vectorMag = sqrt(ax * ax + ay * ay + az * az);
    // Dynamic seismic acceleration (deviation from 1.0g static Earth gravity)
    float dynamicDev = fabs(vectorMag - 1.0f);

    // Seismic threshold trigger: > 0.35g deviation indicates noticeable seismic vibration / shaking
    if (dynamicDev > 0.35f) {
      lastQuakeTriggerTime = millis();
      quakeGForce = dynamicDev;
    }
  }

  // Keep earthquake alarm latching for 2.5 seconds after vibration is detected
  quakeDetected = (millis() - lastQuakeTriggerTime < 2500) || webQuakeActive;
  if (!quakeDetected) {
    quakeGForce = 0.02f;
  }

  // 3. Read Physical Manual Buzzer Button
  if (digitalRead(PIN_MANUAL_BTN) == LOW) {
    manualBuzzer = true;
  }

  // 4. Drive Respective Buzzers
  // Fire Buzzer sounds on Flame OR Manual Alarm
  bool soundFireBuzzer = flameDetected || manualBuzzer;
  digitalWrite(PIN_FIRE_BUZZER, soundFireBuzzer ? HIGH : LOW);

  // Earthquake Buzzer sounds on Seismic Vibration OR Manual Alarm
  bool soundQuakeBuzzer = quakeDetected || manualBuzzer;
  digitalWrite(PIN_QUAKE_BUZZER, soundQuakeBuzzer ? HIGH : LOW);

  // Automated voice speaker trigger
  digitalWrite(PIN_SPEAKER_TRIG, (flameDetected || quakeDetected) ? HIGH : LOW);

  // 5. Animate 8-Bit RGB Strip
  updateRgbStrip();

  // 6. Serial JSON Stream for Web Serial USB dashboard link
  if (millis() - lastSerialTelemetry > 400) {
    lastSerialTelemetry = millis();
    String rgbMode = "nominal";
    if (flameDetected && quakeDetected) rgbMode = "dual";
    else if (flameDetected) rgbMode = "fire";
    else if (quakeDetected) rgbMode = "quake";
    else if (manualBuzzer) rgbMode = "manual";

    Serial.print("{\"board\":\"esp32_hazard\",\"sensor\":\"adxl345\",\"flame\":");
    Serial.print(flameDetected ? "true" : "false");
    Serial.print(",\"flameAnalog\":"); Serial.print(flameAnalogVal);
    Serial.print(",\"quake\":"); Serial.print(quakeDetected ? "true" : "false");
    Serial.print(",\"quakeGForce\":"); Serial.print(quakeGForce, 2);
    Serial.print(",\"ax\":"); Serial.print(ax, 2);
    Serial.print(",\"ay\":"); Serial.print(ay, 2);
    Serial.print(",\"az\":"); Serial.print(az, 2);
    Serial.print(",\"fireBuzzer\":"); Serial.print(soundFireBuzzer ? "true" : "false");
    Serial.print(",\"quakeBuzzer\":"); Serial.print(soundQuakeBuzzer ? "true" : "false");
    Serial.print(",\"rgbMode\":\""); Serial.print(rgbMode);
    Serial.println("\"}");
  }

  delay(40);
}
