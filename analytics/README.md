# JalDrishti Analytics — BWSSB Preprocessing & Validation

Offline preprocessing, cleaning, consistency validation, and summary generation for BWSSB (Bengaluru Water Supply and Sewerage Board) macro statistics and SUEZ India Bengaluru field leakage reference data.

## Scope & Constraints

- **Geographic scope**:
  - The three BWSSB overview CSVs reflect city-wide operations (`570 sq. kms`, ~`8.5–11M` population), **not** Kengeri Satellite Town specifically.
  - The SUEZ India leakage reference data comes from 4 BWSSB sub-divisions (`NE-3`, `C-3`, `SE-1`, `E-1`; `100–450 mm` pipes), **not** Kengeri Satellite Town.
- **Aggregate NRW is not physical leakage**: Reported `49.25%` Non-Revenue Water (`20,796 ML`) combines physical losses with commercial/billing losses, metering inaccuracies, and unbilled authorized supply (such as `7,477` free public taps).
- **Field leakage means are scenario priors, not detection thresholds**: Do not use SUEZ category means (`0.024–0.114 L/s`) directly as alarm cutoffs in the `detection` engine, and do not fabricate individual jar-test observations from category aggregates.
- **No fabricated telemetry**: These datasets contain no 5-minute `Q0` flow or `P1–P3` pressure head sensor readings.
- **No silent corrections**: Source values are preserved alongside calculated counterparts, with mathematical discrepancies flagged in the validation reports.

## Sources & Field Leakage Methodology

1. **BWSSB Macro Reference Datasets** (`BWSSB Consumption Categories.csv`, `BWSSB Population and Water Supply Requirements.csv`, `BWSSB Water Supply System Key Figures.csv`)
2. **SUEZ India — Asia Water Forum 2018 Case Study** (`Bengaluru_Leak_Rates_Sourced.csv` and `201810-cases-study-india-non-revenue-water.pdf`, Jean-Marc LOTTHE, 5 October 2018):
   - **Detection & Measurement**: Helium Gas Based Hidden Leak Detection (HLD) across `1,598.26 km/cycle` (2 cycles). Following excavation of identified pits, leakage was collected in a measuring jar for 1 minute, scaled to `L/hour`, and extrapolated across rectified cases assuming intermittent supply (`6 supply hours/day` and `15 supply days/month` on alternate-day supply).
   - **Formulas Validated**:
     - `Leakage rate (L/s) = Leakage rate (L/hour) / 3600`
     - `Leakage per 5 minutes (L/5min) = Leakage rate (L/s) × 300`
     - `Projected monthly loss (litres/month) = Rectified count × Average L/hour × 6 × 15`
   - **Reported Totals & Discrepancy (`3039` vs `3041`)**:
     - Category sums equal `1,157` physically measured cases, `3,039` rectified cases, and `35,806,680` litres/month (`35.81 ML/month` rounded), matching Slide 24 (`2329 + 710 = 3039`) and the Slide 31 table total.
     - Slide 25 (`1463 + 995 + 122 + 52 + 306 + 103 = 3041`) and Slide 31's header/footer labels cite `3041` repairs (`+2` discrepancy), preserved and flagged rather than altered.
   - **Category Separation**:
     - 4 categories (`2,919` rectified, `1,047` measured, `32,755,680 L/mo`) are pure **physical leakage** suitable as WNTR Digital Twin magnitude priors (`0.024–0.114 L/s`).
     - 2 categories (`Unmetered or unregistered connection` and `High use on average billing (20 mm)`; `120` rectified, `110` measured, `3,051,000 L/mo`) represent **commercial/unbilled consumption or ambiguous billing excesses** and are excluded from physical leak calibration.
   - **Limitations**: Aggregates only (no variance/distribution bounds, no pipe diameter/pressure breakdown per event, alternate-day `6h × 15d` assumption, and sub-divisions outside Kengeri).

## Directory Layout

- `data/raw/` — Unmodified source CSVs and `201810-cases-study-india-non-revenue-water.pdf`
- `data/processed/` — Cleaned datasets, validation reports, and JSON summaries
- `analytics/preprocessing.py` — BWSSB macro dataset cleaning, calculation, and validation pipeline
- `analytics/leakage_reference.py` — Bengaluru field leakage reference cleaning, classification, and WNTR prior generation
- `analytics/tests/test_preprocessing.py` — Automated `unittest` suite for BWSSB macro preprocessing
- `analytics/tests/test_leakage_reference.py` — Automated `unittest` suite for leakage reference validation

## Setup & Execution

```sh
python -m venv .venv
# Windows PowerShell: .venv\Scripts\Activate.ps1
# POSIX: source .venv/bin/activate
pip install -r analytics/requirements.txt

# Run both preprocessing pipelines and regenerate data/processed/
python -m analytics.preprocessing
python -m analytics.leakage_reference

# Run all automated validation tests
python -m unittest discover -s analytics/tests -v
```

## Generated Outputs (`data/processed/`)

| File | Description |
|---|---|
| `consumption_cleaned.csv` | Category-level connections, accounted consumption (ML), revenue demand, and reported vs. calculated percentage flags |
| `demand_supply_cleaned.csv` | Historical (`2011`, `2021`) vs. projected (`2031–2051`) demand, supply, shortfalls (MLD & TMC), and LPCD calculations |
| `infrastructure_cleaned.csv` | Parsed key figures with preserved original units, split storage counts/capacities, diameter range (`100–1800 mm`), and Digital Twin suitability notes |
| `validation_report.csv` | 37 automated internal and cross-dataset consistency checks (`PASS` / `FLAGGED`) |
| `bwssb_summary.json` | Consolidated macro metrics, inspection notes, flagged discrepancies, and Digital Twin usage boundaries |
| `leakage_reference.csv` | 6 Bengaluru leak/loss categories with rate conversions (`L/s`, `L/5min`), monthly projections, and physical vs. commercial classification |
| `leakage_validation_report.csv` | 23 automated checks covering rate conversions, `1157` / `3039` / `35,806,680 L` totals, `3039` vs. `3041` discrepancy, and category separation |
| `leakage_reference.json` | Validated leakage reference metrics and WNTR Digital Twin simulation priors (for `scenario` module) |
