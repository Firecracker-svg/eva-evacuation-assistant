// E.V.A - Arduino Nano: Earthquake / Seismic Detection Node
// Uses SW-420 vibration sensor on D2 + analog level on A0
const int VIB_DO_PIN = 2;
const int VIB_AO_PIN = A0;
const int LED_PIN = 13;

unsigned long lastSend = 0;

void setup() {
  Serial.begin(9600);
  pinMode(VIB_DO_PIN, INPUT);
  pinMode(LED_PIN, OUTPUT);
}

void loop() {
  int vibDigital = digitalRead(VIB_DO_PIN);
  int vibAnalog = analogRead(VIB_AO_PIN);
  float gForce = 0.02 + (vibAnalog / 1023.0) * 2.5;
  bool quakeDetected = (vibDigital == HIGH) || (gForce >= 0.85);

  digitalWrite(LED_PIN, quakeDetected ? HIGH : LOW);

  if (millis() - lastSend > 350) {
    lastSend = millis();
    Serial.print("{\"board\":\"nano\",\"quake\":");
    Serial.print(quakeDetected ? "true" : "false");
    Serial.print(",\"gForce\":");
    Serial.print(gForce, 2);
    Serial.println("}");
  }
}
