// E.V.A - Arduino Uno: Flame Detection + Manual Buzzer + Automated Speaker Trigger
// Connect via USB to Chrome/Edge Web Serial (9600 baud)
const int FLAME_DO_PIN = 2;     // Flame sensor digital out (LOW when flame detected)
const int FLAME_AO_PIN = A0;    // Flame sensor analog out
const int MANUAL_BTN_PIN = 3;   // Manual alarm push button (to GND)
const int BUZZER_PIN = 8;       // Active buzzer / relay
const int VOICE_TRIG_PIN = 9;   // Trigger pin for DFPlayer / ISD1820 speaker module

bool webManualBuzzer = false;
bool webRemoteEmergency = false;
unsigned long lastSend = 0;

void setup() {
  Serial.begin(9600);
  pinMode(FLAME_DO_PIN, INPUT);
  pinMode(MANUAL_BTN_PIN, INPUT_PULLUP);
  pinMode(BUZZER_PIN, OUTPUT);
  pinMode(VOICE_TRIG_PIN, OUTPUT);
  digitalWrite(BUZZER_PIN, LOW);
  digitalWrite(VOICE_TRIG_PIN, LOW);
}

void loop() {
  if (Serial.available()) {
    String cmd = Serial.readStringUntil('\n');
    cmd.trim();
    if (cmd == "BUZZER:ON") webManualBuzzer = true;
    else if (cmd == "BUZZER:OFF") webManualBuzzer = false;
    else if (cmd == "ALARM:ON") webRemoteEmergency = true;
    else if (cmd == "ALARM:CLEAR") { webManualBuzzer = false; webRemoteEmergency = false; }
  }

  bool flameDigital = (digitalRead(FLAME_DO_PIN) == LOW);
  int flameAnalog = analogRead(FLAME_AO_PIN);
  bool flameDetected = flameDigital || (flameAnalog > 600);
  bool physicalBtn = (digitalRead(MANUAL_BTN_PIN) == LOW);

  bool soundBuzzer = flameDetected || physicalBtn || webManualBuzzer || webRemoteEmergency;
  digitalWrite(BUZZER_PIN, soundBuzzer ? HIGH : LOW);
  digitalWrite(VOICE_TRIG_PIN, (flameDetected || webRemoteEmergency) ? HIGH : LOW);

  if (millis() - lastSend > 500) {
    lastSend = millis();
    Serial.print("{\"board\":\"uno\",\"flame\":");
    Serial.print(flameDetected ? "true" : "false");
    Serial.print(",\"analog\":");
    Serial.print(flameAnalog);
    Serial.print(",\"manualBuzzer\":");
    Serial.print(physicalBtn ? "true" : "false");
    Serial.println("}");
  }
}
