# JalDrishti | Intelligent Water Leak Detection and Network Monitoring

**Bernoulli’s Crew** · Code4Climate · Problem Statement **03** · Water Security & Conservation

A sudden rise in water use could mean a leak or a tank filling up. JalDrishti checks how long the change lasts, identifies a likely inspection zone and estimates how much water may be lost.

**[Open JalDrishti on Vercel](https://jaldrishti-gray.vercel.app)**

<!-- Replace the line below with ![JalDrishti dashboard](docs/images/dashboard.png) -->
> **Dashboard preview** — Add the final dashboard screenshot here.

<details>
<summary><strong>Problem Statement 03 · Read the full challenge</strong></summary>

**Intelligent Water Leak Detection and Network Monitoring**

Significant volumes of treated water are lost as non-revenue water across ageing underground distribution networks, where sparse sensor coverage and fluctuating demand make slow background leaks difficult to distinguish from legitimate usage shifts. Left undetected, persistent pressure drops and subsurface seepage waste scarce water, escalate pumping energy costs, and heighten contamination risks when pipe pressure falls.

Develop an intelligent solution that detects anomalous flow, pressure, or acoustic patterns across a water distribution network, localizes probable leak zones despite incomplete sensor coverage, and prioritizes repair interventions based on estimated water loss and network impact. Your approach may combine hydraulic simulation, mass-balance analytics, time-series anomaly detection, or spatial network modeling to distinguish true leaks from normal demand spikes and support proactive, low-loss water management.

</details>

## Try the dashboard

Select **North / Yelahanka → Sudden Leakage**, press **Play** and advance to **40 min**. Open **Sensor Trends** for North, then **Leak Detection → Localisation → Service Impact → Inspection Queue**. Compare the alert with a **Consumption Spike** in the same zone.

| Scenario | What to watch |
|---|---|
| Normal supply / tank refill | Expected use and scheduled extra demand |
| Consumption spike | A short rise that returns towards normal |
| Sudden / gradual leak | An abrupt jump or a slow increase in unexplained flow |
| Pressure sensor outage | A missing reading and its effect on available evidence |

![Representative Bengaluru network showing a suspected leak in North / Yelahanka](docs/images/network-map.webp)

*The nine-zone map shows simulated links. Actual underground routes have not been verified.*

## How it works

![JalDrishti architecture showing both input paths, browser analytics, optional storage and offline evaluation](docs/images/architecture.png)

1. **Digital twin · Neha** — Python, WNTR and EPANET simulate 9 reservoirs, 45 demand junctions and 65 pipes. The dashboard replays `example_runs.json` with 9 flow meters and 27 pressure sensors sampled every five minutes.
2. **IoT and dashboard · Freida** — A separate four-channel ESP32 simulation in Velxio sends readings over MQTT. React receives them through WebSockets. Vite builds the app, with Google Maps and a local MapLibre fallback.
3. **Analytics · Anshika** — JavaScript compares readings with expected demand, checks for persistent excess flow and ranks possible locations using hydraulic signatures. Operators see estimated loss and inspection priority.
4. **Optional local storage** — Node.js and Express expose seven REST endpoints. SQLite stores readings, incidents and repair status, so an operator can reopen an incident after a refresh.

<details>
<summary><strong>Velxio ESP32 circuit and data flow</strong></summary>

![Velxio four-channel signal path through ESP32, MQTT or serial, and validation](docs/images/velxio.png)

*Signal path only. The circuit screenshot goes below.*
<!-- ![Velxio ESP32 circuit](docs/images/velxio-circuit.png) -->

</details>

## What triggers an alert?

- **Residual** = observed flow − adjusted expected flow. A positive value means more water entered the zone than expected.
- **MAD** (median absolute deviation) helps estimate normal variability. **Z-score** = residual ÷ estimated standard deviation.
- **CUSUM** accumulates repeated deviations. The basic rule is `C = max(0, previous C + Z − k)`, where `k` allows for normal variation. Persistence and recovery checks help distinguish leaks from brief spikes.
- **Estimated loss** = sum of positive flow residuals × seconds per valid interval. At the historical ₹28/kL reference, 176.4 L corresponds to **₹4.94** in indicative cost.
- **Inspection score** = `100 × (0.6 × normalized loss + 0.4 × normalized impact)`. Impact considers junctions below 12 m of pressure head. This score ranks inspections.

## Run locally

Use **Node.js 24** and npm. The bundled replay works without Python, a device or the backend.

```powershell
git clone https://github.com/nehabobygit/JalDrishti.git
cd JalDrishti/app
npm ci
npm run dev
```

Open the local URL printed by Vite.

<details>
<summary><strong>Enable SQLite incident history · optional</strong></summary>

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

</details>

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
