# Bengaluru water reference provenance

Audit date: 16 December 2026. [SOURCE_RECORD_AUDIT.csv](SOURCE_RECORD_AUDIT.csv) traces every normalized CSV field to its original table cell or formula. It records the value, unit, year when supplied, catalog or primary URL, model role, and separate statuses for transcription and external evidence. The direct byte comparison uses all four raw files from `origin/integration/testing` at `4f30399cc63c63d5d6ffe6e9e6ce987fbdb554d0`. SHA-256 hashes are in [validation_summary.json](validation_summary.json).

| Dataset | Combined records | Evidence and dating |
|---|---:|---|
| BWSSB Population and Water Supply Requirements | 40 | Raw integration CSV and public resource metadata. Catalog data date 25 November 2025. 2011 and 2021 are historical-year references of unknown observation status. 2031, 2041 and 2051 are planning projections. Five shortfalls are locally calculated. [OpenCity resource](https://data.opencity.in/dataset/bwssb-data/resource/dbb852ab-1440-49f0-835a-bdcad29b7643) |
| BWSSB Consumption Categories | 39 | Raw integration CSV and public resource metadata. Catalog data date 25 November 2025. The volumes and revenue figures have no reporting period. [OpenCity resource](https://data.opencity.in/dataset/bwssb-data/resource/792e5ea0-5960-4517-8ecc-f0844b0f1160) |
| BWSSB Water Supply System Key Figures | 17 | Raw integration CSV and public resource metadata, which also exposes the first figure, 1,350 MLD. Catalog data date 25 November 2025. Operational and cost figures have no observation date. [OpenCity resource](https://data.opencity.in/dataset/bwssb-data/resource/c2147e00-7350-4a96-a511-2b4d8a99af5a) |
| Bengaluru sourced leak rates | 30 | Six rows of counts and mean rates checked against Jean-Marc Lotthe’s Asia Water Forum presentation dated 5 October 2018. The 12 converted values are local calculations. The table describes one Bengaluru project area and repair program. [Event and author](https://events.development.asia/materials/20181005/cases-study-india-non-revenue-water), [primary table, slide 30](https://events.development.asia/system/files/materials/2018/10/201810-cases-study-india-non-revenue-water.pdf#page=30) |

OpenCity links to three CSV downloads on `newdata.opencity.in`. The downloads returned HTTP 403 during this audit. The internal raw copies match the normalized fields, and the public listings corroborate the table identities and metadata. The origin and original published contents of the three BWSSB files remain partially verified. Catalog update dates do not establish an observation date. The source of the four inputs is preserved without normalizing away conflicts.

## Material discrepancies

- The requirements table gives 1,450 MLD and 26.7 TMC for 2021 supply. A 365-day conversion gives about 18.69 TMC. Its 2021 shortfall of 650 MLD gives about 8.38 TMC per year, while the table prints 0.4 TMC.
- Reported MLD shortfalls for 2031, 2041 and 2051 are 1,450, 1,950 and 2,650. Subtracting each reported supply from its demand gives 830, 1,330 and 2,030 MLD. The audit keeps each set and records its derivation.
- Consumption category percentages sum to 55.27% against 50.75% reported. Monetary demand categories sum to 8,739 lakh against 8,740 lakh reported. The sanitary revenue yield is blank in the normalized data because the raw value is a dash. One trailing 100% row is unlabelled. The repeated 49.25 entries on the raw NRW row represent one normalized reference.
- The six case-study rectified counts sum to 3,039. The slide reports a 3,039 table subtotal and references 3,041 repairs in its caption and projections. The rates for physically measured subsets are used individually. Source extrapolations use six hours per supply day and 15 days per month.

## Hydraulic and reporting usage

| Value | Role |
|---|---|
| 65 L/person/day | Multiplies the assumed local population to estimate domestic daily demand. |
| 16,992 ML domestic, 1,623 ML non-domestic, 2,194 ML partial non-domestic, 618 ML industrial and other | Only their ratios enter the local demand allocation. Non-domestic uses 3,817 / 16,992 and industrial uses 618 / 16,992. |
| 8.5 million people served | Bounds the assumed local catchment and is the denominator for reporting its size. Junction demand uses the local population assumption. |
| 88, 90, 138 and 410 L/h | Size minor-service, minor-joint, moderate and major openings at an assumed 30 m reference pressure. Converted columns cross-check the rate, and measured counts of 215, 81, 714 and 37 establish a positive sample. Actual discharge depends on solved pressure. |
| 28 INR/kL | Values solver-computed physical volume. It is an undated average water-cost reference. |
| 100 and 400 L/h for billing/usage categories | Retained as source context and excluded from physical leakage profiles. |
| 49.25% NRW, citywide demand and supply, and 100–1,800 mm pipe range | Context for interpreting the simulated network. |

All geometry assumptions, local population, source-head offsets, PDD settings, simulated noise and timing parameters are listed in [HYDRAULIC_ASSUMPTIONS.md](HYDRAULIC_ASSUMPTIONS.md).
