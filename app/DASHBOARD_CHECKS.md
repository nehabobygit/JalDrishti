# JalDrishti dashboard verification

Run from the repository root with app dependencies installed.

```powershell
node app/src/features/__tests__/integration.test.mjs
node app/src/features/__tests__/dashboard.test.mjs
npm.cmd --prefix app run build
```

## Checked on 16 December 2026

- Both suites passed (12 tests). The production build passed with a chunk size warning.
- All eight registered panels rendered with normal and offline citywide inputs. This checks the rendered components, not every button.
- The loaded digital twin has 9 zones, 54 nodes, 65 modelled pipes and 36 sensor channels. Its 38 examples and 12 blind runs produced 650 cumulative analysis windows. Of those, 626 returned Normal, 22 Review needed and 2 Suspected leak. These are overlapping windows. Accuracy requires independent ground truth.
- A controlled disturbance added to the healthy reference produced an NE prediction, red highlight colour, matching network links and 1,440 L estimated loss. This checks the data used for highlighting. It does not validate a real leak.
- Chrome displayed Standard and Classic maps. Switching from Live ESP32 to citywide normal supply showed 36/36 channels and central flow of 2.04 L/s. Play advanced both charts to minute 20, pause stopped them and restart reset to zero. Narrow and desktop layouts were inspected. Browser console errors and phone-sized interaction remain unchecked.
- A captured ESP32 serial frame decoded through both replay and MQTT paths. An isolated non-retained simulated packet passed through the public broker from MQTT TCP to secure WebSocket. The board topic received no fresh messages during 22-second and 60-second checks.

## Live follow-up

After the simulator started, MQTT steps 10 through 12 and Chrome step 46 showed the same values. Flow was 9.37 L/s and pressure heads were 0.00, 1.25 and 40.00 m. Chrome advanced to step 50 with 4/4 channels receiving. The live four-channel stream requires a matching healthy reference for leak analysis.

## Repeatable live check

Open the existing Velxio ESP32 circuit with iot/esp32_simulation.ino and start it. Select 115200 baud. In the workspace choose Sensor trends and Live ESP32. Compare the same step in serial and the dashboard. Turn GPIO 34 for flow and 35, 32 and 33 for the three pressure channels one at a time. Confirm Receiving and 4/4, then stop the board and confirm current values and alerts clear after the timeout. Use only simulated data on this public broker.

For citywide results choose Citywide normal supply or a specific twin scenario. The four knobs have no assigned citywide location.

## Four-channel reference and local test

The built-in healthy_baseline.csv contains nominal demo setpoints of 10 L/s and 30 m per sensor. These are synthetic. Live ESP32 reached step 383 with four readings. The original knob positions triggered a provisional A alert against the demo reference. The knobs were not adjusted.

Chrome replayed ESP32 demo from step 0 to 11. The first five samples were healthy. At step 5 the inlet rose to 15 L/s and pressure heads changed to 29, 20 and 28 m. The engine flagged test zone B (P2) and estimated 70 L over seven two-second intervals. A, B and C have no assigned Bengaluru location.
