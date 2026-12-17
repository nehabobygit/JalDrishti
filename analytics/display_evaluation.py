"""Compact terminal evaluation report & two-version comparison for JalDrishti."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
from typing import Any


REPO_EVAL_FALLBACK = Path(__file__).parent / "evaluation/phase2-d82affa03f950fc8/evaluation_metrics.json"


def _private_results_root() -> Path:
    local_app_data = os.environ.get("LOCALAPPDATA")
    if local_app_data:
        return Path(local_app_data) / "JalDrishti" / "PrivateEvaluator" / "phase2-63132f188d33d5cc" / "results"
    return Path.home() / "AppData" / "Local" / "JalDrishti" / "PrivateEvaluator" / "phase2-63132f188d33d5cc" / "results"


def _default_comparison_paths() -> tuple[Path, Path]:
    root = _private_results_root()
    return (
        root / "v1" / "evaluation_metrics.json",
        root / "v3" / "evaluation_metrics.json",
    )


def _fmt_pct(val: Any) -> str:
    return f"{float(val):.2%}" if isinstance(val, (int, float)) else "unavailable"


def _fmt_pct_100(val: Any) -> str:
    return f"{float(val):.2f}%" if isinstance(val, (int, float)) else "unavailable"


def _fmt_num(val: Any, unit: str = "") -> str:
    if isinstance(val, (int, float)):
        return f"{float(val):.2f}{unit}"
    return "unavailable"


def _load_report(path: Path) -> dict[str, Any]:
    with path.open(encoding="utf-8") as handle:
        return json.load(handle)


def _extract_column(label: str, data: dict[str, Any]) -> dict[str, str]:
    det = data.get("combined_detector") or {}
    bm = det.get("binary_metrics") or {}
    cm = det.get("confusion_matrix") or {}
    abst = det.get("abstention_summary") or {}
    tm = det.get("timing_metrics") or {}
    lm = det.get("localisation_metrics") or {}
    om = det.get("outage_metrics") or {}
    wl = det.get("water_loss_metrics") or {}

    tp = int(cm.get("tp", 0))
    tn = int(cm.get("tn", 0))
    fp = int(cm.get("fp", 0))
    fn = int(cm.get("fn", 0))
    total = int(det.get("total_runs") or (tp + tn + fp + fn))
    leaks = tp + fn
    timely = tm.get("in_window_detected_count")
    zone_ok = lm.get("zone_correct_count")
    dec_cov = (
        _fmt_pct_100(abst.get("decided_coverage_pct"))
        if abst.get("decided_coverage_pct") is not None
        else _fmt_pct((total - int((det.get("status_counts") or {}).get("review_needed", 0))) / total if total else None)
    )
    loc_cond = _fmt_pct(lm.get("conditional_zone_accuracy"))
    loc_e2e = f"{zone_ok}/{leaks}" if zone_ok is not None else "unavailable"

    return {
        "Version": label,
        "Dataset / Bundle": f"{data.get('blind_dataset_id', 'n/a')} ({data.get('bundle_id', 'n/a')})",
        "Runs (Leaks/Ctrl)": f"{total} ({leaks}L / {total - leaks}C)",
        "Accuracy": _fmt_pct(bm.get("accuracy")),
        "Precision": _fmt_pct(bm.get("precision")),
        "Recall": _fmt_pct(bm.get("recall")),
        "F1 Score": _fmt_pct(bm.get("f1")),
        "Specificity": _fmt_pct(bm.get("specificity")),
        "False Positive Rate": _fmt_pct(bm.get("false_positive_rate")),
        "False Negative Rate": _fmt_pct(bm.get("false_negative_rate")),
        "Confusion Matrix": f"TP={tp}, TN={tn}, FP={fp}, FN={fn}",
        "Decision Coverage": dec_cov,
        "Timely Detection": f"{timely}/{leaks}" if timely is not None else "unavailable",
        "Localization (Zone)": f"{loc_cond} ({loc_e2e} e2e)" if zone_ok is not None else loc_cond,
        "Sensor Outage Recall": _fmt_pct(om.get("recall")),
        "Water Loss MAE": _fmt_num(wl.get("end_to_end_leak_volume_mae_l"), " L"),
        "Water Loss RMSE": _fmt_num(wl.get("end_to_end_leak_volume_rmse_l"), " L"),
    }


def print_single_report(data: dict[str, Any], label: str | None = None) -> None:
    detector = data["combined_detector"]
    metrics = detector["binary_metrics"]
    cm = detector["confusion_matrix"]
    abst = detector.get("abstention_summary") or {}
    loc = detector.get("localisation_metrics") or {}
    timing = detector.get("timing_metrics") or {}
    outage = detector["outage_metrics"]
    water = detector["water_loss_metrics"]
    leaks = cm["tp"] + cm["fn"]

    title = f"JALDRISHTI BLIND EVALUATION ({label})" if label else "JALDRISHTI BLIND EVALUATION"
    print(f"\n========== {title} ==========")
    print(f"Dataset / Bundle     : {data.get('blind_dataset_id', 'n/a')} ({data.get('bundle_id', 'n/a')})")
    print("Total Test Scenarios :", detector["total_runs"])
    print("Actual Leaks         :", leaks)
    print("Non-Leak Scenarios   :", cm["tn"] + cm["fp"])

    print("\n--- Classification Metrics ---")
    print(f"Accuracy             : {_fmt_pct(metrics.get('accuracy'))}")
    print(f"Precision            : {_fmt_pct(metrics.get('precision'))}")
    print(f"Recall               : {_fmt_pct(metrics.get('recall'))}")
    print(f"F1 Score             : {_fmt_pct(metrics.get('f1'))}")
    print(f"Specificity          : {_fmt_pct(metrics.get('specificity'))}")
    print(f"False Positive Rate  : {_fmt_pct(metrics.get('false_positive_rate'))}")
    print(f"False Negative Rate  : {_fmt_pct(metrics.get('false_negative_rate'))}")
    print(f"Decision Coverage    : {_fmt_pct_100(abst.get('decided_coverage_pct'))}")
    timely = timing.get("in_window_detected_count")
    print(f"Timely Detection     : {timely}/{leaks}" if timely is not None else "Timely Detection     : unavailable")
    print(f"Localization Acc     : {_fmt_pct(loc.get('conditional_zone_accuracy'))} ({loc.get('zone_correct_count', 0)}/{leaks} e2e)")

    print("\n--- Confusion Matrix ---")
    print("                  Predicted Leak    Predicted Normal")
    print(f"Actual Leak             {cm['tp']}                 {cm['fn']}")
    print(f"Actual Normal           {cm['fp']}                 {cm['tn']}")

    print("\n--- Sensor Outage & Water Loss ---")
    print(f"Outage Precision     : {_fmt_pct(outage.get('precision'))}")
    print(f"Outage Recall        : {_fmt_pct(outage.get('recall'))}")
    print(f"Water Loss MAE       : {_fmt_num(water.get('end_to_end_leak_volume_mae_l'), ' L')}")
    print(f"Water Loss RMSE      : {_fmt_num(water.get('end_to_end_leak_volume_rmse_l'), ' L')}")
    print("=================================================\n")


def print_comparison(entries: list[tuple[str, Path]]) -> None:
    cols = [_extract_column(label, _load_report(path)) for label, path in entries]
    metric_keys = [
        "Runs (Leaks/Ctrl)",
        "Accuracy",
        "Precision",
        "Recall",
        "F1 Score",
        "Specificity",
        "False Positive Rate",
        "False Negative Rate",
        "Confusion Matrix",
        "Decision Coverage",
        "Timely Detection",
        "Localization (Zone)",
        "Sensor Outage Recall",
        "Water Loss MAE",
        "Water Loss RMSE",
    ]
    label_w = max(len("Metric"), *(len(k) for k in metric_keys))
    col_widths = [max(len(c["Version"]), *(len(c[k]) for k in metric_keys)) for c in cols]

    header = " | ".join(["Metric".ljust(label_w)] + [c["Version"].ljust(w) for c, w in zip(cols, col_widths)])
    sep = "-+-".join(["-" * label_w] + ["-" * w for w in col_widths])

    dataset_info = cols[0]["Dataset / Bundle"]
    print("\n================ JALDRISHTI EVALUATION COMPARISON ================")
    print(f"Dataset / Bundle: {dataset_info}\n")
    print(header)
    print(sep)
    for k in metric_keys:
        print(" | ".join([k.ljust(label_w)] + [c[k].ljust(w) for c, w in zip(cols, col_widths)]))
    print("==================================================================")
    print("Legend:")
    print("  Version 1 - Original Detector        : Frozen blind evaluation (pre-improvement baseline).")
    print("  Version 2 - Final Improved Detector  : Finalized detector (V3 implementation), evaluated")
    print("                                         retrospectively on phase2-63132f188d33d5cc after V1/V2 development.\n")


def main() -> None:
    parser = argparse.ArgumentParser(description="Display JalDrishti two-version evaluation comparison.")
    parser.add_argument("--metrics", type=Path, default=None, help="Path to a single evaluation_metrics.json file.")
    parser.add_argument("--v1", type=Path, default=None, help="Path to Version 1 (Original Detector) evaluation_metrics.json.")
    parser.add_argument("--v2", type=Path, default=None, help="Optional intermediate evaluation_metrics.json (if explicitly requested).")
    parser.add_argument("--final", "--v3", dest="final", type=Path, default=None, help="Path to Version 2 (Final Improved Detector) evaluation_metrics.json.")
    args = parser.parse_args()

    if args.metrics:
        print_single_report(_load_report(args.metrics))
        return

    if args.v1 or args.v2 or args.final:
        comp: list[tuple[str, Path]] = []
        if args.v1:
            comp.append(("Version 1 - Original", args.v1))
        if args.v2:
            comp.append(("Experimental V2 (blind)", args.v2))
        if args.final:
            comp.append(("Version 2 - Final Improved (Retrospective)", args.final))
        if len(comp) == 1:
            print_single_report(_load_report(comp[0][1]), label=comp[0][0])
        else:
            print_comparison(comp)
        return

    v1_default, final_default = _default_comparison_paths()
    if v1_default.exists() and final_default.exists():
        print_comparison([
            ("Version 1 - Original (Blind)", v1_default),
            ("Version 2 - Final Improved (Retrospective)", final_default),
        ])
        return

    if REPO_EVAL_FALLBACK.exists():
        print_single_report(_load_report(REPO_EVAL_FALLBACK))
        return

    raise FileNotFoundError(
        f"Expected evaluation files not found at {v1_default} and {final_default}."
    )


if __name__ == "__main__":
    main()
