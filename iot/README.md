# JalDrishti IoT walkthrough

Open **Workspace → Sensor trends → Live ESP32 (simulated)**. If another source is selected, use the selector at the bottom. The Test pipeline is a schematic for four simulated inputs. Digital Twin mode uses a separate 36-channel city model. Pipeline GPS needs a geographically matched prediction. A, B and C have no assigned city coordinates.

## Demonstrate the controls

Connect each virtual potentiometer's VCC to 3V3 and GND to GND. Connect the centre SIG pin according to the table. Run esp32_simulation.ino as sketch.ino in Velxio with the ESP32 DevKit V1 and PubSubClient. Open the serial monitor at 115200 baud. Wait for MQTT connected and check that steps increase.

| Knob | ESP32 input | Simulated range | Normal | Leak exercise |
|---|---|---|---|---|
| Q0 | GPIO 34 | 0–20 L/s | 10 | 15 |
| P1 / A | GPIO 35 | 0–40 m | 30 | 29 |
| P2 / B | GPIO 32 | 0–40 m | 30 | 20 |
| P3 / C | GPIO 33 | 0–40 m | 30 | 28 |

Start with normal values for several samples. Turn Q0 alone to see inlet motion change. Set P2 to 20 m and adjust the other pressure inputs as shown. Watch the charts and wait for several new steps. The detector may initially request review. Check the reported test location and estimated loss. Return all four inputs to normal to demonstrate recovery. ESP32 demo replays a prepared example without contacting Velxio.

## What the terms mean

- IoT means a networked device sends readings to an application.
- Velxio runs the simulated ESP32 microcontroller. A potentiometer is an adjustable voltage source here. It stands in for a sensor.
- GPIO is a board pin. The ADC converts its analogue voltage into a 12-bit number from 0 to 4095. The sketch divides by 4095 and multiplies by the channel maximum. The display percentage uses the rounded reported value.
- L/s means litres per second. Pressure head in metres represents the equivalent height of a water column. Gauge height shows pressure head. Q0 alone controls the illustrated motion. Flow speed on the screen is qualitative. The inputs are independent and the knobs do not solve hydraulic equations.
- Serial Monitor shows local diagnostic text. Baud is its communication rate. JSON is the packet format. Run identifies a simulated board session and step orders the samples.
- MQTT delivers messages by topic. The broker relays readings between the simulated board and browser. The public topic is for simulated data only. Anyone with access can publish to it.
- The baseline is the expected healthy reading. A residual is the difference from that expectation. Persistent excess inlet flow with a local pressure drop gives a crew a reason to investigate. Demand changes and faulty sensors can also cause anomalies.
- The loss estimate integrates suspected excess flow over time. For example, 5 L/s over 14 seconds gives 70 L. This is an estimate, not a measured leak volume.

## Where the connection lives

1. iot/esp32_simulation.ino samples each input roughly every two seconds, prints JSON and publishes through Wi-Fi to broker.emqx.io on port 1883.
2. app/src/features/monitor/telemetryCore.js defines the shared topic, validates packets and rejects duplicate or older steps in the same run.
3. app/src/features/monitor/useTelemetry.js subscribes over secure WebSocket on port 8084. It holds 60 samples and clears the current reading after 12 seconds of silence.
4. app/src/Workspace.jsx connects the stream to features/analyticsEngine.js, the sensor panel and the schematic. features/monitor/KnobReadings.jsx shows pins and values. Pipeline.jsx shows flow, pressure and the suspect point.

## If a knob appears stuck

Compare the same run and step in Serial Monitor and the dashboard. Expand How to read these channels for the run ID. A changing step with a fixed serial value points to the knob, wiring or sketch. If serial changes but the page doesn't, check MQTT connected, the topic, the source selector and whether another board is publishing. Waiting or Signal lost means no current reading. Zero is valid. A missing channel reads Offline. Reduced motion settings can suppress movement while numbers still update.
