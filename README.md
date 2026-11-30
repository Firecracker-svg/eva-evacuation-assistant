# E.V.A — Evacuation Vigilance Assistant

> Dual-ESP32 building safety system with real-time Firebase dashboard.  
> School project · v2.5

## What it does

| Module | Hardware | Sends to Firebase |
|--------|----------|-------------------|
| **Module 1** | 4× IR proximity sensors (2 rooms) + 2× MFRC522 RFID readers + 2× I2C LCD | Room counts, assembly area arrivals |
| **Module 2** | Flame sensor + ADXL345 seismic + 3× WS2812 strips + 2 buzzers + DFPlayer | Fire alert, earthquake alert, evacuation status |
| **Website** | Firebase Web SDK, reads in real-time | Live dashboard, admin controls, RFID registry |

## Repository layout

```
eva-evacuation-assistant/
├── index.html                   ← Dashboard (DO NOT EDIT DIRECTLY)
├── styles.css
├── app.js                       ← Existing sim engine + Firebase event bridge
├── firebase-integration.js      ← Firebase listeners & admin UI (NEW)
├── firebase-config.example.js   ← Template — copy to firebase-config.js
├── firebase-config.js           ← Your real keys (in .gitignore)
├── firebase-rules.json          ← Paste into Firebase Console → Rules
├── audio.js
├── pdf-report.js
├── firmware-snippets.js
└── firmware/
    ├── module1_gate_counter/
    │   ├── module1_gate_counter.ino
    │   ├── secrets.example.h    ← Template
    │   └── secrets.h            ← Your real keys (in .gitignore)
    ├── module2_hazard/
    │   ├── module2_hazard.ino
    │   ├── secrets.example.h
    │   └── secrets.h
    └── i2c_scanner/
        └── i2c_scanner.ino      ← Run first to find LCD addresses
```

## Quick start

See **[SETUP.md](SETUP.md)** for full numbered beginner instructions.

## Wiring summary

### Module 1 — ESP32 #1

| Component | Signal | ESP32 GPIO |
|-----------|--------|-----------|
| IR Room 1 LOWER | OUT (active-LOW) | 32 |
| IR Room 1 UPPER | OUT (active-LOW) | 33 |
| IR Room 2 LOWER | OUT (active-LOW) | 25 |
| IR Room 2 UPPER | OUT (active-LOW) | 26 |
| All IR sensors | VCC | 3V3 |
| RFID NORTH SS | SS | 5 |
| RFID SOUTH SS | SS | 17 |
| Both RFID RST (shared) | RST | 16 |
| RFID SCK | | 18 |
| RFID MISO | | 19 |
| RFID MOSI | | 23 |
| Both RFID VCC | | 3V3 only! |
| LCD 1 & 2 SDA | | 21 |
| LCD 1 & 2 SCL | | 22 |

### Module 2 — ESP32 #2

| Component | Signal | ESP32 GPIO |
|-----------|--------|-----------|
| Flame sensor DO | active-LOW digital | 34 |
| ADXL345 SDA | | 21 |
| ADXL345 SCL | | 22 |
| Fire buzzer | + | 25 |
| Earthquake buzzer | + | 26 |
| WS2812 Strip 1 (fire) | DIN | 27 |
| WS2812 Strip 2 (quake) | DIN | 14 |
| WS2812 Strip 3 (overall) | DIN | 13 |
| DFPlayer RX (via 1kΩ) | TX2 | 17 |
| DFPlayer TX | RX2 | 16 |

**Power:** LED strips + DFPlayer from separate 5V; share GND. RC522 = 3.3V ONLY.  
**Data lines:** 330 Ω series resistor on each WS2812 data line. Brightness = 60/255.

## License

MIT — school project, free to use and modify.
