# JalDrishti | Intelligent Water Leak Detection and Network Monitoring

**Team-9: Bernoulli’s Crew | Code4Climate | Problem Statement 03**

**Theme:** Water Security & Conservation

[Live Dashboard](https://jaldrishti-gray.vercel.app)

## 1. Project Overview
![JalDrishti Dashboard](docs/images/main-dashboard.jpeg)
What if a water distribution network could identify potential leakages before they become visible?

JalDrishti is an intelligent water network monitoring system that combines hydraulic digital twin modelling, IoT-based telemetry, statistical anomaly detection and geographical visualisation to detect potential water leakages, identify probable leak locations and prioritise maintenance interventions.

The prototype models nine Bengaluru water supply zones using real-world infrastructure references and hydraulically simulated sensor observations.

<!-- ![Dashboard](docs/images/dashboard.png) -->

## 2. Problem Statement

Ageing underground water distribution networks experience significant water losses due to undetected leakages, limited sensor coverage and fluctuating consumption patterns.

The challenge is to distinguish actual leakages from legitimate demand variations, localise probable leakage zones and prioritise repairs based on estimated water loss and network impact.

## 3. Key Functionalities

| Feature | Description |
|---|---|
| Digital Twin | Simulates hydraulic behaviour across Bengaluru supply zones. |
| IoT Monitoring | Receives simulated ESP32 sensor readings through MQTT. |
| Leak Detection | Identifies persistent deviations in flow and pressure. |
| Leak Localisation | Ranks probable leakage locations using hydraulic signatures. |
| Water Loss Estimation | Estimates potential water loss and associated financial impact. |
| Service Impact | Identifies junctions experiencing insufficient pressure. |
| Repair Prioritisation | Ranks incidents according to water loss and network impact. |
| Historical Storage | Maintains sensor readings, incidents and inspection statuses. |

## 4. System Architecture

<!-- ![System Architecture](docs/images/architecture.png) -->

```mermaid
flowchart TD
    A[Bengaluru Water Datasets] --> B[Data Preprocessing]
    B --> C[Hydraulic Digital Twin]
    C --> D[Simulated Sensor Readings]
    E[ESP32 IoT Simulation] --> F[MQTT Broker]
    D --> G[Analytics Engine]
    F --> G
    G --> H[Leak Detection and Localisation]
    H --> I[Water Loss and Service Impact]
    I --> J[Inspection Prioritisation]
    J --> K[Interactive Dashboard]
    K <--> L[Express REST API]
    L <--> M[(SQLite Database)]
```

## 5. Datasets and Data Sources

JalDrishti combines publicly available Bengaluru water supply datasets with hydraulic simulations.

| Dataset | Application |
|---|---|
| BWSSB Consumption Categories | Understanding water consumption patterns. |
| BWSSB Population and Water Supply Requirements | Estimating demand and supply requirements. |
| BWSSB Water Supply System Key Figures | Infrastructure and network modelling references. |
| SUEZ Bengaluru Leakage Study | Reference values for leakage magnitudes. |
| WNTR and EPANET Simulation | Generating flow, pressure and labelled leakage scenarios. |
| SQLite Historical Records | Preserving incoming readings and detected incidents for future analysis. |

### Data Sources

- [BWSSB – OpenCity](https://data.opencity.in/dataset/bwssb-data)
- [SUEZ India – Bengaluru Leakage Study](https://events.development.asia/sites/default/files/materials/2018/10/201810-cases-study-india-non-revenue-water.pdf)
- [WNTR](https://usepa.github.io/WNTR/)
- [EPANET](https://www.epa.gov/water-research/epanet)

## 6. Project Procedure and Workflow

### Step 1 -Data Collection and Preprocessing

Bengaluru water supply datasets are collected, cleaned and standardised. Relevant consumption, population and infrastructure parameters are extracted and converted into structured CSV and JSON formats.

### Step 2 -Hydraulic Digital Twin
![Bengaluru Water Distribution Network](docs/images/map.jpeg)
A representative water distribution network is developed using Python, WNTR and EPANET to simulate water flow, pressure variations and leakage conditions.

| Network Parameter | Configuration |
|---|---:|
| Supply Zones | 9 |
| Reservoirs | 9 |
| Demand Junctions | 45 |
| Pipelines | 65 |
| Flow Sensors | 9 |
| Pressure Sensors | 27 |
| Total Virtual Sensors | 36 |
| Simulation Scenarios | 38 |
| Sampling Interval | 5 minutes |

The network represents Shivajinagar, Yelahanka, Thanisandra, Whitefield, Bellandur–Sarjapur Road, JP Nagar, Kengeri, Nagarbhavi and Dasarahalli.

![Hydraulic Digital Twin Simulation](docs/images/simulation.jpeg)

### Step 3 -IoT Integration

A four-channel ESP32 simulation is developed using Velxio. Sensor readings are transmitted through the EMQX MQTT broker and received by the dashboard using MQTT over WebSockets.

This demonstrates how connected monitoring devices can be integrated into the system.

![Velxio ESP32 IoT Simulation](docs/images/velxio.jpeg)

### Step 4 -Intelligent Leakage Detection

The analytics engine compares observed sensor readings against expected hydraulic behaviour.

| Technique | Purpose |
|---|---|
| Mass Balance | Identifies unexplained water flow. |
| Adaptive Baseline | Accounts for changing consumption patterns. |
| Median Absolute Deviation (MAD) | Estimates normal sensor variability. |
| Z-Score | Measures the magnitude of deviations. |
| CUSUM | Detects accumulated and persistent anomalies. |
| Persistence and Recovery Analysis | Distinguishes sustained leakage from temporary demand spikes. |

The fundamental flow residual is calculated as:

**Flow Residual = Observed Flow − Adjusted Expected Flow**

Persistent unexplained deviations are investigated as potential leakage events.

### Step 5 -Leakage Localisation

Observed flow and pressure deviations are compared with simulated hydraulic signatures to identify and rank probable leakage locations, including areas with incomplete sensor coverage.

### Step 6 -Water Loss and Repair Prioritisation

Potential water loss is estimated by accumulating positive flow residuals over valid time intervals.

**Estimated Water Loss = Σ (Positive Flow Residual × Time Interval)**

Repair priority is calculated using:

**Priority Score = 100 × (0.6 × Normalised Water Loss + 0.4 × Normalised Service Impact)**

This helps operators prioritise incidents with greater potential water loss and service disruption.

### Step 7 -Database and Historical Storage

A Node.js and Express.js backend connected to SQLite provides persistent storage through REST APIs.

The database maintains:

- Timestamped sensor readings
- Sensor identifiers, units and data sources
- Detected leakage incidents
- Estimated water loss and financial impact
- Inspection priorities and repair statuses

Records are stored in a consistent structure, supporting the gradual development of a historical dataset for future analysis and model refinement.

## 7. Technology Stack

| Component | Technologies |
|---|---|
| Frontend | React.js, JavaScript, Vite |
| Backend | Node.js, Express.js |
| Database | SQLite |
| Data Processing | Python, Pandas, NumPy |
| Hydraulic Simulation | WNTR, EPANET |
| IoT Simulation | ESP32, Velxio |
| Communication | MQTT, EMQX, WebSockets |
| Geographical Visualisation | Google Maps, MapLibre |
| Deployment | Vercel |

## 8. Setup and Installation

### Prerequisites

- Git
- Node.js 24
- npm
- Python for hydraulic simulation and offline analytics

### Clone the Repository

```bash
git clone https://github.com/nehabobygit/JalDrishti.git
cd JalDrishti
```

### Start the Frontend

```bash
cd app
npm ci
npm run dev
```

Open the local URL displayed in the terminal.

The bundled simulation can run independently without physical IoT devices or a backend connection.

### Start the Backend

Open a second terminal from the repository root.

```bash
cd backend
npm ci
npm start
```

Verify backend connectivity:

[http://127.0.0.1:5000/api/health](http://127.0.0.1:5000/api/health)

### Connect Frontend and Backend

Restart the frontend from the `app` directory using PowerShell.

```powershell
$env:VITE_BACKEND_URL="http://127.0.0.1:5000"
npm run dev
```

The dashboard can now store and retrieve historical records using SQLite.

## 9. Usage Instructions

1. Open the [JalDrishti Dashboard](https://jaldrishti-gray.vercel.app).
2. Select a geographical supply zone.
3. Choose a simulation scenario.
4. Press **Play** to begin monitoring.
5. Observe flow and pressure variations under **Sensor Trends**.
6. Review detected anomalies under **Leak Detection**.
7. Identify probable leakage locations under **Localisation**.
8. Examine estimated water loss under **Service Impact**.
9. Review and update maintenance priorities through **Inspection Queue**.

### Available Simulation Scenarios

| Scenario | Behaviour |
|---|---|
| Normal Supply | Regular network operation |
| Tank Refill | Scheduled additional consumption |
| Consumption Spike | Temporary increase in demand |
| Gradual Leakage | Progressively increasing water loss |
| Sudden Leakage | Abrupt leakage event |
| Pressure Sensor Outage | Incomplete sensor availability |

### Recommended Demonstration

Select **North / Yelahanka → Sudden Leakage → Play → 40 minutes**.

Observe the sensor trends, leakage evidence, probable location, estimated water loss and inspection priority. Repeat with a Consumption Spike to compare the network behaviour.

## 10. Data Availability and Limitations

The primary limitation of JalDrishti is the limited availability of continuous, standardised and labelled real-world water distribution sensor data.

Reliable leakage detection depends on sufficient historical observations covering normal consumption, seasonal variations, pressure fluctuations and verified leakage events.

To address this challenge, JalDrishti incorporates two complementary approaches:

- **Hydraulic Digital Twin:** Generates controlled, repeatable and physically informed scenarios to support development and testing under limited data availability.
- **Persistent Data Collection:** Stores incoming sensor readings and incident records in a structured SQLite database, enabling the gradual creation of a consistent historical dataset.

As more observations and verified field outcomes become available, this dataset can support improved baseline estimation, threshold calibration and future model validation.

The current prototype uses simulated hydraulic and IoT observations supported by published Bengaluru water infrastructure references. Field validation remains an important next step.

## 11. Future Scope

- Integration with physical flow and pressure sensors.
- Continuous collection of real-world municipal telemetry.
- Machine learning-based anomaly detection using verified historical data.
- Integration of acoustic leakage detection.
- Automated maintenance notifications.
- Expansion to larger water distribution networks.

## 12. Team Contributions

**Team Bernoulli’s Crew**

| Team Member | Contribution |
|---|---|
| Anshika Sharon Sonwani | Data collection, preprocessing, statistical analytics, leakage detection, localisation, water loss estimation, repair prioritisation, backend development, REST APIs and database integration. |
| Neha | Hydraulic digital twin, network modelling, WNTR and EPANET simulations, sensor placement and scenario generation. |
| Freida | Frontend development, interactive dashboard, geographical visualisation, ESP32 simulation, MQTT integration and deployment. |

---

**JalDrishti -Every Drop Accounted For.**

Developed for Code4Climate under the theme of Water Security & Conservation.
