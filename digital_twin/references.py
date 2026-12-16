"""Load the supplied water references without replacing source observations."""

import csv
from collections import defaultdict
from dataclasses import asdict, dataclass
from decimal import Decimal, InvalidOperation
from hashlib import sha256
from pathlib import Path


REFERENCE_CSV = Path(__file__).with_name("data") / "Bengaluru_Water.csv"
FIELDS = ("dataset", "source_row", "year", "category", "metric", "value", "unit", "note", "source_url", "pdf_url")
CATALOG = {
    "requirements": "https://data.opencity.in/dataset/bwssb-data/resource/dbb852ab-1440-49f0-835a-bdcad29b7643",
    "consumption": "https://data.opencity.in/dataset/bwssb-data",
    "system": "https://data.opencity.in/dataset/bwssb-data/resource/c2147e00-7350-4a96-a511-2b4d8a99af5a",
    "case_study": "https://events.development.asia/materials/20181005/cases-study-india-non-revenue-water",
}
CONSUMPTION_CATEGORIES = ("Domestic", "Non Domestic", "Partial Non Domestic", "Industries, BIAL, and others")
UNITS = {
    "requirements": {"population": {"million people"}, **dict.fromkeys(
        ("demand", "supply", "shortfall_reported"), {"MLD", "TMC"}), "shortfall_calculated": {"MLD"}},
    "consumption": {"connections": {"count"}, "consumption": {"ML"}, "water_accounted": {"%"},
                    "monetary_demand": {"lakh"}, "revenue_share": {"%"}, "revenue_yield": {"lakh/ML"},
                    "non_revenue_water": {"%"}},
    "system": {**dict.fromkeys(("house_connections", "ground_reservoirs", "overhead_tanks", "booster_stations",
                                "public_taps", "tanker_lorries"), {"count"}),
               "cauvery_supply": {"MLD"}, "served_population": {"million people"}, "area": {"km2"},
               "pipeline_length": {"km"}, "diameter_min": {"mm"}, "diameter_max": {"mm"},
               "ground_capacity": {"ML"}, "overhead_capacity": {"ML"}, "monthly_supply": {"ML/month"},
               "per_capita_consumption": {"L/person/day"}, "average_cost": {"INR/kL"}},
    "case_study": {"rectified": {"count"}, "measured": {"count"}, "mean_rate": {"L/h", "L/s"},
                   "volume_per_interval": {"L/5min"}},
}
SECONDS_PER_DAY = 86400
ML_PER_TMC = Decimal("28316.846592")


def flow_lps(value, unit):
    """Convert a rate or explicitly timed volume to litres per second."""
    if unit == "MLD":
        return value * 1_000_000 / SECONDS_PER_DAY
    seconds = {"L/h": 3600, "L/s": 1, "L/5min": 300}
    if unit not in seconds:
        raise ValueError(f"No time basis for converting {unit} to L/s")
    return value / seconds[unit]


@dataclass(frozen=True)
class Observation:
    csv_line: int
    source_row: int
    dataset: str
    year: int | None
    category: str
    metric: str
    value: Decimal
    unit: str
    note: str
    source_url: str
    pdf_url: str

    @property
    def key(self):
        return self.dataset, self.category, self.metric, self.unit, self.year

    @property
    def basis(self):
        if self.metric == "shortfall_calculated":
            return "derived_from_source_rows"
        if self.dataset == "case_study":
            return "case_study_water_savings"
        if self.year is None:
            return "undated_reference"
        if self.dataset == "requirements" and self.year >= 2031:
            return "planning_projection"
        return "dated_reference_observation_status_unverified"

    def document(self):
        return {**asdict(self), "value": str(self.value), "basis": self.basis,
                "catalog_url": CATALOG[self.dataset]}


@dataclass(frozen=True)
class WaterReferences:
    filename: str
    sha256: str
    observations: tuple[Observation, ...]

    def matching(self, dataset, category, metric, unit, year=None):
        return tuple(row for row in self.observations if row.key == (dataset, category, metric, unit, year))

    def require(self, dataset, category, metric, unit, year=None):
        rows = self.matching(dataset, category, metric, unit, year)
        if not rows:
            raise ValueError(f"Missing reference for {dataset}/{category}/{metric} [{unit}], year {year}")
        if len({row.value for row in rows}) != 1:
            raise ValueError(f"Conflicting values for {dataset}/{category}/{metric}: CSV lines "
                             + ", ".join(str(row.csv_line) for row in rows))
        return rows[0]

    def audit(self):
        issues = []

        def report(code, message, rows):
            issues.append({"code": code, "message": message, "csv_lines": [row.csv_line for row in rows]})

        groups = defaultdict(list)
        for row in self.observations:
            groups[row.key].append(row)
        for group in groups.values():
            if len({row.value for row in group}) > 1:
                report("conflicting_values", "Conflicting same-unit observations retained", group)
            elif len(group) > 1:
                report("repeated_observation", "Identical values retain all source rows", group)

        for dataset in CATALOG:
            rows = [row for row in self.observations if row.dataset == dataset]
            if not rows:
                report("missing_section", f"Missing {dataset} section", [])
                continue
            undated = [row for row in rows if row.year is None]
            if undated:
                report("year_unspecified", f"{dataset} has no dated reporting period for these rows", undated)
            unlinked = [row for row in rows if not row.source_url and not row.pdf_url]
            if unlinked:
                report("source_link_unsupplied", f"{dataset} has catalog attribution but no supplied per-row link", unlinked)

        years = sorted({row.year for row in self.observations if row.dataset == "requirements"})
        for year in years:
            for metric in ("demand", "supply", "shortfall_reported"):
                daily = self.matching("requirements", "Bengaluru", metric, "MLD", year)
                annual = self.matching("requirements", "Bengaluru", metric, "TMC", year)
                if len(daily) == len(annual) == 1:
                    implied = daily[0].value * 365 / ML_PER_TMC
                    if abs(implied - annual[0].value) > max(Decimal("0.1"), implied / 100):
                        report("annual_basis_mismatch", f"{year} {metric}: {daily[0].value} MLD implies "
                               f"{implied:.3f} TMC per 365 days; source gives {annual[0].value} TMC", daily + annual)
            fields = [self.matching("requirements", "Bengaluru", metric, "MLD", year)
                      for metric in ("demand", "supply", "shortfall_reported", "shortfall_calculated")]
            if all(len(rows) == 1 for rows in fields):
                demand, supply, reported, calculated = (rows[0] for rows in fields)
                difference = demand.value - supply.value
                if difference != reported.value or difference != calculated.value:
                    report("shortfall_mismatch", f"{year}: demand minus supply is {difference} MLD, "
                           f"reported {reported.value} MLD, supplied derived value {calculated.value} MLD",
                           (demand, supply, reported, calculated))

        for metric, unit in (("consumption", "ML"), ("water_accounted", "%"), ("monetary_demand", "lakh")):
            fields = [self.matching("consumption", category, metric, unit)
                      for category in (*CONSUMPTION_CATEGORIES, "Sanitary Connections", "Total")]
            if all(len(rows) == 1 for rows in fields):
                *parts, total = (rows[0] for rows in fields)
                subtotal = sum(row.value for row in parts)
                if subtotal != total.value:
                    report("category_total_mismatch", f"{metric}: categories sum to {subtotal} {unit}; "
                           f"reported total is {total.value} {unit}", (*parts, total))

        case_categories = sorted({row.category for row in self.observations if row.dataset == "case_study"})
        for category in case_categories:
            hourly = self.matching("case_study", category, "mean_rate", "L/h")
            equivalents = [self.matching("case_study", category, "mean_rate", "L/s"),
                           self.matching("case_study", category, "volume_per_interval", "L/5min")]
            if len(hourly) == 1:
                for alternate in equivalents:
                    if len(alternate) == 1 and abs(flow_lps(hourly[0].value, "L/h") -
                                                   flow_lps(alternate[0].value, alternate[0].unit)) > Decimal("0.000002"):
                        report("leak_unit_mismatch", f"Rate and converted rate disagree for {category}", hourly + alternate)
        return issues

    def document(self):
        return {"filename": self.filename, "sha256": self.sha256, "row_count": len(self.observations),
                "catalog": CATALOG, "issues": self.audit(), "observations": [row.document() for row in self.observations]}


def load_references(path=REFERENCE_CSV):
    path = Path(path)
    raw = path.read_bytes()
    reader = csv.DictReader(raw.decode("utf-8-sig").splitlines(keepends=True), strict=True)
    if reader.fieldnames is None or len(reader.fieldnames) != len(FIELDS) or set(reader.fieldnames) != set(FIELDS):
        raise ValueError(f"Unexpected reference CSV header in {path.name}")
    observations = []
    for values in reader:
        line = reader.line_num
        if None in values or any(values[field] is None for field in FIELDS):
            raise ValueError(f"CSV line {line}: wrong number of columns")
        values = {key: value.strip() for key, value in values.items()}
        dataset, category, metric, unit = (values[field] for field in ("dataset", "category", "metric", "unit"))
        if not category or unit not in UNITS.get(dataset, {}).get(metric, set()):
            raise ValueError(f"CSV line {line}: invalid category, metric or unit ({dataset}/{metric}/{unit})")
        try:
            value = Decimal(values["value"])
            source_row = int(values["source_row"])
            year = int(values["year"]) if values["year"] else None
        except (ValueError, InvalidOperation) as error:
            raise ValueError(f"CSV line {line}: missing or invalid value, source row or year") from error
        if (not value.is_finite() or value < 0 or source_row < 1 or (year is not None and not 1900 <= year <= 2200)
                or (dataset == "requirements" and year is None) or (unit == "%" and value > 100)
                or (unit == "count" and value != value.to_integral_value())):
            raise ValueError(f"CSV line {line}: value, year or source row is outside the valid range")
        observations.append(Observation(line, source_row, dataset, year, category, metric, value, unit,
                                        values["note"], values["source_url"], values["pdf_url"]))
    if not observations:
        raise ValueError("Reference CSV has no observations")
    return WaterReferences(path.name, sha256(raw).hexdigest(), tuple(observations))
