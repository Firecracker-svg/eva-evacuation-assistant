# E.V.A — SETUP.md
# Complete Beginner Setup Guide (numbered, click-by-click)

---

## PART 1 — FIREBASE CONSOLE (do this first, in a web browser)

### Step 1 — Create a Firebase project
1. Go to **https://console.firebase.google.com**
2. Click **"Add project"**
3. Enter a name, e.g. `eva-evacuation`
4. **Disable** Google Analytics (you don't need it)
5. Click **Create project** → then **Continue**

### Step 2 — Enable Realtime Database
1. In the left sidebar, click **Build** → **Realtime Database**
2. Click **Create Database**
3. Choose your nearest region (e.g. `us-central1` or `asia-southeast1`)
4. For **Security rules**, choose **"Start in test mode"** (we'll replace them later)
5. Click **Enable**

### Step 3 — Enable Email/Password Authentication
1. In the left sidebar, click **Build** → **Authentication**
2. Click **Get started** → then **Sign-in method** tab
3. Click **Email/Password** → toggle **Enable** → **Save**

### Step 4 — Create the three user accounts
1. Still in **Authentication**, click the **Users** tab
2. Click **Add user** → Email: `module1@eva.local` → Password: `ChangeMe_Module1!` → **Add user**
3. Repeat: `module2@eva.local` → `ChangeMe_Module2!`
4. Repeat: `admin@eva.local` → choose a strong password (you'll use this in the website)

### Step 5 — Paste the security rules
1. In **Realtime Database**, click the **Rules** tab
2. Delete everything in the editor
3. Open `firebase-rules.json` from this folder, copy **all** of it
4. Paste into the Firebase Console rules editor
5. Click **Publish**

### Step 6 — Get your web configuration
1. Click the **⚙ gear icon** (top-left near "Project Overview") → **Project settings**
2. Scroll down to **"Your apps"** → click the **`</>`** (Web) icon
3. App nickname: `eva-web` → **Register app** (no Firebase Hosting needed)
4. Copy the `firebaseConfig` object (the block with apiKey, authDomain, etc.)
5. In this folder, copy `firebase-config.example.js` → rename it to `firebase-config.js`
6. Open `firebase-config.js` and paste your values:

```js
window.EVA_FIREBASE_CONFIG = {
  apiKey:            "AIzaSy...",          // ← paste here
  authDomain:        "your-project.firebaseapp.com",
  databaseURL:       "https://your-project-default-rtdb.firebaseio.com",
  projectId:         "your-project-id",
  storageBucket:     "your-project.appspot.com",
  messagingSenderId: "000000000000",
  appId:             "1:000000000:web:xxx"
};
```

---

## PART 2 — ARDUINO IDE (upload the ESP32 firmware)

### Step 7 — Install Arduino IDE
1. Download from **https://www.arduino.cc/en/software** (version 2.x)
2. Install and open it

### Step 8 — Add the ESP32 board package
1. Click **File** → **Preferences**
2. In **"Additional boards manager URLs"** paste:
   `https://raw.githubusercontent.com/espressif/arduino-esp32/gh-pages/package_esp32_index.json`
3. Click **OK**
4. Click **Tools** → **Board** → **Boards Manager**
5. Search `esp32` → find **"esp32 by Espressif Systems"** → click **Install** (this takes a few minutes)

### Step 9 — Install required libraries (Library Manager)
Click **Tools** → **Manage Libraries**, search and install each:

| Library name to search | Author |
|------------------------|--------|
| `Firebase ESP Client`  | Mobizt |
| `MFRC522`              | GithubCommunity |
| `LiquidCrystal I2C`    | Frank de Brabander |
| `Adafruit NeoPixel`    | Adafruit |
| `DFRobotDFPlayerMini`  | DFRobot |

### Step 10 — Run the I2C scanner first
1. Open **File** → **Open** → navigate to `firmware/i2c_scanner/i2c_scanner.ino`
2. Plug in **ESP32 #1** (Module 1 board) via USB
3. Click **Tools** → **Board** → **ESP32 Arduino** → **ESP32 Dev Module**
4. Click **Tools** → **Port** → select the COM port that appeared
5. Click **Upload** (right arrow ▶)
6. After upload, click **Tools** → **Serial Monitor** → set baud to **115200**
7. Press the **RESET** button on the ESP32
8. You should see the I2C addresses of your LCDs printed
9. **Write down** both addresses. If only one LCD shows (0x27), you need to bridge the A0 pad on the second LCD's PCF8574 chip (see note below)

> **A0 jumper note:** On the small PCF8574 backpack soldered to the rear of the LCD,
> look for three solder pads labelled **A0, A1, A2**.
> Put a small blob of solder across the **A0 pads** only.
> This changes address from **0x27 → 0x26**.
> If your LCDs already show different addresses, no change needed.

### Step 11 — Fill in secrets for Module 1
1. Navigate to `firmware/module1_gate_counter/`
2. Copy `secrets.example.h` → rename to `secrets.h`
3. Open `secrets.h` and fill in:
   - `WIFI_SSID` — your Wi-Fi network name
   - `WIFI_PASSWORD` — your Wi-Fi password
   - `FIREBASE_API_KEY` — from Firebase Project Settings (the Web API Key)
   - `FIREBASE_DATABASE_URL` — from Realtime Database (looks like `https://xxx-default-rtdb.firebaseio.com`)
   - `FIREBASE_USER_EMAIL` — `module1@eva.local`
   - `FIREBASE_USER_PASSWORD` — `ChangeMe_Module1!`

### Step 12 — Upload Module 1
1. Open `firmware/module1_gate_counter/module1_gate_counter.ino`
2. ESP32 #1 still connected via USB
3. Board: **ESP32 Dev Module** · Port: same COM port as before
4. Click **Upload**
5. Open **Serial Monitor** (115200 baud) → press **RESET** on the board
6. You should see: `[WiFi] Connected. IP: 192.168.x.x` and `[Firebase] Initialized.`
7. Test by blocking and unblocking a room IR sensor — watch the Serial Monitor print `[IR] Room1 ENTRY`

### Step 13 — Fill in secrets for Module 2 and upload
1. Copy `firmware/module2_hazard/secrets.example.h` → `secrets.h`
2. Fill in the same Wi-Fi and Firebase keys, but use:
   - `FIREBASE_USER_EMAIL` = `module2@eva.local`
   - `FIREBASE_USER_PASSWORD` = `ChangeMe_Module2!`
3. Open `firmware/module2_hazard/module2_hazard.ino`
4. Plug in **ESP32 #2** (Module 2 board)
5. Change **Port** to the new COM port
6. Click **Upload** → verify Serial Monitor shows `[Firebase] Initialized.`

### Step 14 — Put audio files on the SD card
1. Format an SD card as **FAT32**
2. Create a folder named `01` in the root (some DFPlayer versions require numbered folders)
   - Or just put files in the root — the firmware uses `play(1)` and `play(2)` which plays
     the first and second file in alphabetical order
3. Add two MP3 files:
   - `0001.mp3` — record yourself saying: *"Attention. Please evacuate the building immediately."*
   - `0002.mp3` — record: *"All clear. The building is safe."*
4. Free text-to-speech: use **https://ttsmp3.com** or Google Translate TTS
5. Insert SD card into DFPlayer Mini

---

## PART 3 — GITHUB

### Step 15 — Create a GitHub repository
1. Go to **https://github.com** → click **New repository**
2. Name: `eva-evacuation-assistant`
3. Set to **Public** (required for free Vercel)
4. Click **Create repository**

### Step 16 — Push the code
Open a terminal (PowerShell or Command Prompt) in this folder:

```powershell
cd "C:\Users\laram\OneDrive\Documents\eva-evacuation-assistant"
git init
git add .
git commit -m "Initial commit — E.V.A evacuation assistant with Firebase"
git branch -M main
git remote add origin https://github.com/YOUR_USERNAME/eva-evacuation-assistant.git
git push -u origin main
```

> **Important:** `firebase-config.js` and `secrets.h` are in `.gitignore` and will NOT be uploaded.
> Your Firebase keys and Wi-Fi password stay private.

---

## PART 4 — VERCEL DEPLOYMENT

### Step 17 — Import to Vercel
1. Go to **https://vercel.com** → sign in with GitHub
2. Click **New Project** → find `eva-evacuation-assistant` → click **Import**
3. Framework preset: **Other** (it's plain HTML, no build step)
4. Click **Deploy**

### Step 18 — Add environment variables (optional, for future build tooling)
> For this plain HTML project, the Firebase config is in `firebase-config.js` which you don't
> commit. If you later switch to Vite or Next.js, add these in Vercel → Settings → Environment Variables:

| Variable name | Value |
|---------------|-------|
| `VITE_FIREBASE_API_KEY` | your API key |
| `VITE_FIREBASE_DATABASE_URL` | your database URL |
| `VITE_FIREBASE_PROJECT_ID` | your project ID |
| `VITE_FIREBASE_APP_ID` | your app ID |

### Step 19 — Make firebase-config.js available in production
Since `firebase-config.js` is gitignored, you have two options:

**Option A (easiest for school project):**  
After deployment, use Vercel's **File System Override** or add it as an environment file.
Actually the simplest: temporarily un-gitignore it, push once, then re-gitignore it.

**Option B (proper way):**  
Use Vercel's Build & Development Settings to run a build command that generates
`firebase-config.js` from environment variables. Create a `build.sh`:
```sh
echo "window.EVA_FIREBASE_CONFIG={apiKey:'$VITE_FIREBASE_API_KEY',databaseURL:'$VITE_FIREBASE_DATABASE_URL',projectId:'$VITE_FIREBASE_PROJECT_ID',appId:'$VITE_FIREBASE_APP_ID'};" > firebase-config.js
```
Set Build Command: `bash build.sh`, Output Directory: `.`

---

## PART 5 — TESTING

### Test checklist — Module 1
- [ ] Serial Monitor shows "WiFi Connected" and an IP address
- [ ] Serial Monitor shows "Firebase Initialized"
- [ ] Block Room 1 LOWER beam → then UPPER beam → see `[IR] Room1 ENTRY net=1`
- [ ] Block Room 1 UPPER beam → then LOWER beam → see `[IR] Room1 EXIT net=0`
- [ ] Tap RFID card at NORTH reader → see `[RFID] xx:xx:xx via north gate`
- [ ] Firebase Console → Realtime Database → see `/building/rooms/room1` updating live
- [ ] LCD 1 shows updated building count
- [ ] LCD 2 shows updated assembly count

### Test checklist — Module 2
- [ ] Serial Monitor shows "ADXL345 OK at 0x53" and calibration offsets
- [ ] Serial Monitor shows "DFPlayer Mini ready"
- [ ] Hold a flame 10 cm from flame sensor → see `[FLAME] DETECTED`
- [ ] Fire buzzer sounds (200 ms beep pattern)
- [ ] Strip 1 flickers red
- [ ] Strip 3 flashes red (evacuate)
- [ ] DFPlayer plays track 1 (evacuation message)
- [ ] Firebase Console → `/hazards/fire/detected` = true
- [ ] Shake the board → see `[QUAKE] Dev=0.xxxg`
- [ ] Earthquake buzzer pulses, Strip 2 amber wave

### Test checklist — Website
- [ ] Open `index.html` locally (or the Vercel URL) — existing sim still works
- [ ] Copy `firebase-config.example.js` → `firebase-config.js`, fill keys
- [ ] Reload page → see "CONNECTED" badge in Firebase panel
- [ ] Tap RFID card in hardware → watch Assembly counter update on website in < 2 seconds
- [ ] Press "Run Demo Scenario" button → watch dashboard animate with fake fire data
- [ ] Press "Start Drill" → Module 2 Serial Monitor shows "Drill started from website!"

---

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| LCD shows nothing | Check I2C address in sketch matches scanner output. Check SDA=21 SCL=22. |
| RFID not reading | Check 3.3V power (NOT 5V). Check SS and RST pins. |
| Firebase "auth error" | Double-check email/password in secrets.h match Firebase Auth users exactly. |
| Firebase "permission denied" | Re-paste the rules from `firebase-rules.json` in the Firebase Console. |
| DFPlayer not playing | Check 1 kΩ resistor on DFPlayer RX. SD card formatted FAT32. Files named 0001.mp3. |
| LED strips wrong colors | Check 330 Ω series resistor on data line. Check 5V power supply, shared GND. |
| Vercel shows blank page | Check browser console (F12) for errors. Make sure `firebase-config.js` exists. |
