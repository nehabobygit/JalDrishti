# JalDrishti Analytics — BWSSB Preprocessing & Validation

Offline preprocessing, cleaning, consistency validation, and summary generation for the three BWSSB (Bengaluru Water Supply and Sewerage Board) reference datasets.

## Scope & Constraints

- **Geographic scope**: All three datasets reflect city-wide BWSSB operations (`570 sq. kms`, ~`8.5–11M` population), **not** Kengeri Satellite Town specifically.
- **Aggregate NRW is not physical leakage**: Reported `49.25%` Non-Revenue Water (`20,796 ML`) combines physical losses with commercial/billing losses, metering inaccuracies, and unbilled authorized supply (such as `7,477` free public taps).
- **No fabricated telemetry**: These datasets contain no 5-minute `Q0` flow or `P1–P3` pressure head sensor readings and must not be used to synthesize time-series telemetry or drive leak detection directly.
- **No silent corrections**: Source values are preserved alongside calculated counterparts, with mathematical discrepancies flagged in `data/processed/validation_report.csv`.

## Directory Layout

- `data/raw/` — Unmodified source CSVs (`BWSSB Consumption Categories.csv`, `BWSSB Population and Water Supply Requirements.csv`, `BWSSB Water Supply System Key Figures.csv`)
- `data/processed/` — Cleaned datasets, validation report, and summary JSON
- `analytics/preprocessing.py` — Parsing, calculation, and validation pipeline
- `analytics/tests/test_preprocessing.py` — Automated `unittest` validation suite

## Setup & Execution

```sh
python -m venv .venv
# Windows PowerShell: .venv\Scripts\Activate.ps1
# POSIX: source .venv/bin/activate
pip install -r analytics/requirements.txt

# Run preprocessing and regenerate data/processed/
python -m analytics.preprocessing

# Run automated validation tests
python -m unittest discover -s analytics/tests -v
```

## Generated Outputs (`data/processed/`)

| File | Description |
|---|---|
| `consumption_cleaned.csv` | Category-level connections, accounted consumption (ML), revenue demand, and reported vs. calculated percentage flags |
| `demand_supply_cleaned.csv` | Historical (`2011`, `2021`) vs. projected (`2031–2051`) demand, supply, shortfalls (MLD & TMC), and LPCD calculations |
| `infrastructure_cleaned.csv` | Parsed key figures with preserved original units, split storage counts/capacities, diameter range (`100–1800 mm`), and Digital Twin suitability notes |
| `validation_report.csv` | 37 automated internal and cross-dataset consistency checks (`PASS` / `FLAGGED`) |
| `bwssb_summary.json` | Consolidated metrics, inspection notes, flagged discrepancies, and Digital Twin usage boundaries |
