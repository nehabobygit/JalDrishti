# JalDrishti | Intelligent Water Leak Detection and Network Monitoring

**Team-9: Bernoulli’s Crew** · Code4Climate · Problem Statement **03** · Water Security & Conservation

## Project overview and description

JalDrishti is a browser-based prototype for monitoring a simulated water distribution network across nine Bengaluru zones. It helps operators decide which zones to inspect first.

A sudden rise in water use could mean a leak or a tank filling up. JalDrishti checks how long the change lasts, identifies a likely inspection zone and estimates how much water may be lost.

**[Open JalDrishti on Vercel](https://jaldrishti-gray.vercel.app)**

<!-- Dashboard preview ![JalDrishti dashboard](docs/images/dashboard.png) -->

<details>
<summary><strong>Problem Statement 03 · Read the full challenge</strong></summary>

**Intelligent Water Leak Detection and Network Monitoring**

Significant volumes of treated water are lost as non-revenue water across ageing underground distribution networks, where sparse sensor coverage and fluctuating demand make slow background leaks difficult to distinguish from legitimate usage shifts. Left undetected, persistent pressure drops and subsurface seepage waste scarce water, escalate pumping energy costs, and heighten contamination risks when pipe pressure falls.

Develop an intelligent solution that detects anomalous flow, pressure, or acoustic patterns across a water distribution network, localizes probable leak zones despite incomplete sensor coverage, and prioritizes repair interventions based on estimated water loss and network impact. Your approach may combine hydraulic simulation, mass-balance analytics, time-series anomaly detection, or spatial network modeling to distinguish true leaks from normal demand spikes and support proactive, low-loss water management.

</details>

## Key functionalities

| Feature | What the operator can do |
|---|---|
| Network monitoring | View nine zones on a map and inspect flow and pressure trends. |
| Scenario replay | Compare normal supply, tank refills, demand spikes, leaks and sensor outages. |
| Leak detection | Check whether unexpected flow persists across multiple readings. |
| Leak localisation | Review likely inspection areas using the available sensor evidence. |
| Repair prioritisation | Compare estimated water loss, indicative cost and service impact. |
| Incident history | Track inspection status across sessions when the optional backend is enabled. |

## Project workflow

1. **Prepare the Bengaluru data.** Clean published BWSSB statistics in `analytics/preprocessing.py`. Use consumption and supply figures as background for the model. Published non-revenue water figures include several types of loss, so they cannot identify individual leaks.
2. **Simulate the network.** Model reservoirs, junctions and pipes with WNTR and EPANET. Generate scenarios with known demand changes, leak events and sensor outages.
3. **Load the readings.** The dashboard replays five-minute samples from `example_runs.json`. A separate Velxio simulation demonstrates how ESP32 readings can reach the browser through MQTT over WebSockets.
4. **Calculate unexpected flow.** In `app/src/features/analyticsEngine.js`, subtract adjusted expected demand from observed inflow. Scale the difference using an estimate of normal variability.
5. **Check for persistence.** Accumulate deviations over time and check whether flow recovers. A short spike that subsides provides weaker evidence of leakage than a sustained excess.
6. **Rank possible locations.** Compare the available readings with simulated hydraulic signatures. Use the closest matches to narrow the inspection area when sensor coverage is incomplete.
7. **Estimate consequences.** Accumulate excess volume over valid intervals and count low-pressure junctions. Combine loss and service impact to rank the inspection queue.
8. **Review and record incidents.** Inspect the evidence behind each candidate and update its status. The optional SQLite backend saves this history.
9. **Evaluate offline.** Freeze predictions before comparing them with simulated event labels. Report missed leaks, false alarms and runs without a decision separately.

### Architecture and team contributions

<!-- ![JalDrishti architecture showing both input paths, browser analytics, optional storage and offline evaluation](docs/images/architecture.png) -->

1. **Digital twin · Neha** - Python, WNTR and EPANET simulate 9 reservoirs, 45 demand junctions and 65 pipes. The dashboard replays `example_runs.json` with 9 flow meters and 27 pressure sensors sampled every five minutes.
2. **IoT and dashboard · Freida** - A separate four-channel ESP32 simulation in Velxio sends readings over MQTT. React receives them through WebSockets. Vite builds the app, with Google Maps and a local MapLibre fallback.
3. **Analytics · Anshika** - JavaScript compares readings with expected demand, checks for persistent excess flow and ranks possible locations using hydraulic signatures. Operators see estimated loss and inspection priority.
4. **Optional local storage** - Node.js and Express expose seven REST endpoints. SQLite stores readings, incidents and repair status, so an operator can reopen an incident after a refresh.

<!-- Velxio diagrams
![ESP32 signal path](docs/images/velxio.png)
![Circuit](docs/images/velxio-circuit.png)
-->

### Detection and prioritisation calculations

- **Residual** = observed flow − adjusted expected flow. A positive value means more water entered the zone than expected.
- **MAD** (median absolute deviation) helps estimate normal variability. **Z-score** = residual ÷ estimated standard deviation.
- **CUSUM** accumulates repeated deviations. The basic rule is `C = max(0, previous C + Z − k)`, where `k` allows for normal variation. Persistence and recovery checks help distinguish leaks from brief spikes.
- **Estimated loss** = sum of positive flow residuals × seconds per valid interval. For example, a constant excess of 0.588 L/s over one five-minute interval gives 0.588 × 300 = 176.4 L. At the historical ₹28/kL reference, 176.4 L corresponds to **₹4.94** in indicative cost.
- **Inspection score** = `100 × (0.6 × normalized loss + 0.4 × normalized impact)`. Impact considers junctions below 12 m of pressure head. This score ranks inspections.

## Setup and installation instructions

### 1. Install prerequisites

Install Git and open PowerShell.

Use **Node.js 24** and npm. The bundled replay works without Python, a device or the backend.

### 2. Clone the repository and install frontend dependencies

```powershell
git clone https://github.com/nehabobygit/JalDrishti.git
cd JalDrishti/app
npm ci
```

### 3. Start the dashboard

```powershell
npm run dev
```

Open the local URL printed by Vite. Confirm that the dashboard loads and you can select a zone. Keep this terminal running.

### 4. Enable SQLite incident history (optional)

In a second PowerShell terminal, from the repository root, run

```powershell
cd backend
npm ci
npm start
```

Check [API health](http://127.0.0.1:5000/api/health). Stop the frontend with Ctrl+C, then restart it from the `app` folder.

```powershell
$env:VITE_BACKEND_URL="http://127.0.0.1:5000"
npm run dev
```

Open **Inspection Queue → Incident History**. Change an incident to **Under Inspection** and refresh to verify persistence. See [backend setup](backend/README.md).

## Usage instructions

Open the [hosted dashboard](https://jaldrishti-gray.vercel.app) or your local Vite URL. Use the bundled replay for this walkthrough.

1. Select **North / Yelahanka** and choose **Sudden Leakage**.
2. Press **Play** and advance to **40 min** of simulated time.
3. Open **Sensor Trends** for North. Compare the flow change with the pressure readings over the same intervals.
4. In **Leak Detection**, check whether the excess flow persists. Open **Localisation** to see which area the system suggests inspecting.
5. In **Service Impact**, check how many junctions fall below the pressure threshold. Review the estimated loss and priority in **Inspection Queue**.
6. Switch to **Consumption Spike** and repeat the replay for the same zone and duration. Compare how quickly flow returns to the expected range and whether the alert changes.

### Other scenarios to explore

| Scenario | What to watch |
|---|---|
| Normal supply / tank refill | Expected use and scheduled extra demand |
| Consumption spike | A short rise that returns towards normal |
| Sudden / gradual leak | An abrupt jump or a slow increase in unexplained flow |
| Pressure sensor outage | A missing reading and its effect on available evidence |

<!-- ![Representative Bengaluru network showing a suspected leak in North / Yelahanka](docs/images/network-map.webp) -->

*The nine-zone map shows simulated links. Actual underground routes have not been verified.*

## Evidence and limitations

On 13 simulated runs, the final detector caught **2 of 9 leaks**, raised **0 false alarms across 4 controls** and reached a decision in **12 of 13 runs**. Accuracy was **46.15%** and recall was **22.22%**. This was a retrospective evaluation on previously reviewed scenarios. Decision coverage rose from 15.38% to 92.31%, while recall stayed unchanged.

Short, low-flow leaks can be obscured by sensor noise. Locations are inspection candidates, and excess flow can include unexpected demand. Detection runs while the browser is open. The Vercel frontend requires a separately hosted API for shared storage.

## Data and references

| Source | What it contributes |
|---|---|
| [BWSSB via OpenCity](https://data.opencity.in/dataset/bwssb-data) | Published consumption, population, supply and infrastructure statistics for Bengaluru. Non-revenue water includes commercial losses as well as physical leaks. |
| [SUEZ India · Asia Water Forum 2018](https://events.development.asia/sites/default/files/materials/2018/10/201810-cases-study-india-non-revenue-water.pdf) | Published field leakage averages used as magnitude references. |
| [WNTR](https://usepa.github.io/WNTR/) and [EPANET](https://www.epa.gov/water-research/epanet) | Our simulated network, hydraulic readings, leak events and evaluation labels. Velxio inputs are also simulated. No live BWSSB feed is used. |
| [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) · [OpenFreeMap](https://openfreemap.org/) · [OpenMapTiles](https://openmaptiles.org/) | Geographic map context. |
