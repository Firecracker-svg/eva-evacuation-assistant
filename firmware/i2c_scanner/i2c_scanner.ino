// ==============================================================================
// E.V.A — I2C Address Scanner
// Upload this sketch first to find the I2C addresses of your LCD modules.
// Open Serial Monitor at 115200 baud after uploading.
//
// Wiring: SDA → GPIO 21   SCL → GPIO 22
// ==============================================================================

#include <Wire.h>

void setup() {
  Serial.begin(115200);
  while (!Serial);
  Serial.println("\n========================================");
  Serial.println("  E.V.A I2C Address Scanner");
  Serial.println("========================================");
  Serial.println("SDA = GPIO 21   SCL = GPIO 22");
  Serial.println("Scanning...\n");

  Wire.begin(21, 22);

  int found = 0;
  for (uint8_t addr = 1; addr < 127; addr++) {
    Wire.beginTransmission(addr);
    uint8_t err = Wire.endTransmission();
    if (err == 0) {
      Serial.printf("  ✓ Device found at 0x%02X", addr);
      // Known device labels
      if (addr == 0x27) Serial.print("  ← PCF8574 (LCD default address)");
      if (addr == 0x26) Serial.print("  ← PCF8574 (LCD address with A0 bridged)");
      if (addr == 0x3C || addr == 0x3D) Serial.print("  ← OLED / SSD1306");
      if (addr == 0x53) Serial.print("  ← ADXL345 accelerometer");
      if (addr == 0x68) Serial.print("  ← MPU-6050 / DS3231");
      Serial.println();
      found++;
    }
    delay(5);
  }

  if (found == 0) {
    Serial.println("  ✗ No I2C devices found.");
    Serial.println("  → Check wiring: SDA→GPIO21  SCL→GPIO22  3.3V power.");
  } else {
    Serial.printf("\n  Total devices found: %d\n", found);
  }

  Serial.println("\nExpected for E.V.A Module 1:");
  Serial.println("  LCD 1 (building count) → 0x27  (default, no jumper change)");
  Serial.println("  LCD 2 (assembly count) → 0x26  (bridge A0 jumper on the PCF8574 chip)");
  Serial.println("\nTo change LCD 2 address to 0x26:");
  Serial.println("  On the small PCF8574 breakout soldered to the LCD back,");
  Serial.println("  look for three solder pads labelled A0, A1, A2.");
  Serial.println("  Put a solder bridge (blob) across the A0 pads only.");
  Serial.println("  This pulls A0 LOW and changes the address from 0x27 to 0x26.");
  Serial.println("========================================\n");
}

void loop() {
  // nothing — only runs once in setup
}
