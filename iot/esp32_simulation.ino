// JalDrishti | Velxio ESP32 DevKit V1 | simulated data only
#include <WiFi.h>
#include <PubSubClient.h>
#include <esp_system.h>

const int FLOW_PIN = 34, PRESSURE_A = 35, PRESSURE_B = 32, PRESSURE_C = 33;
const char *topic = "jaldrishti/demo/2316d346bcf644a993dc/readings";
WiFiClient wifi;
PubSubClient mqtt(wifi);
char runId[18];
unsigned long step = 0, lastAttempt = 0, lastSample = 0;
bool attempted = false;

float reading(int pin, float range) {
  return analogRead(pin) * range / 4095.0f;
}

void setup() {
  Serial.begin(115200);
  analogReadResolution(12);
  pinMode(FLOW_PIN, INPUT);
  pinMode(PRESSURE_A, INPUT);
  pinMode(PRESSURE_B, INPUT);
  pinMode(PRESSURE_C, INPUT);
  WiFi.mode(WIFI_STA);
  WiFi.begin("Velxio-GUEST");
  snprintf(runId, sizeof(runId), "r%08lx%08lx", (unsigned long)esp_random(), (unsigned long)esp_random());
  mqtt.setServer("broker.emqx.io", 1883);
  mqtt.setSocketTimeout(4);
}

void loop() {
  if (WiFi.status() == WL_CONNECTED && !mqtt.connected() &&
      (!attempted || millis() - lastAttempt >= 10000)) {
    attempted = true;
    lastAttempt = millis();
    if (mqtt.connect(runId)) Serial.println("MQTT connected");
    else Serial.printf("MQTT retry, state %d\n", mqtt.state());
  }
  mqtt.loop();
  if (millis() - lastSample >= 2000) {
    lastSample = millis();
    char packet[160];
    snprintf(packet, sizeof(packet),
      R"({"run":"%s","step":%lu,"flow_lps":%.2f,"head_m":[%.2f,%.2f,%.2f]})",
      runId, step++, reading(FLOW_PIN, 20), reading(PRESSURE_A, 40),
      reading(PRESSURE_B, 40), reading(PRESSURE_C, 40));
    Serial.println(packet);
    if (mqtt.connected() && !mqtt.publish(topic, packet, false)) mqtt.disconnect();
    if (WiFi.status() != WL_CONNECTED) Serial.println("WiFi connecting");
  }
  delay(20);
}
