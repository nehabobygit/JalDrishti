"""Render the supplementary friction comparisons as standalone PNGs."""

from collections import Counter

import matplotlib

matplotlib.use("Agg")

import matplotlib.pyplot as plt
import numpy as np


CASES = {"healthy": "Healthy", "minor_service": "Minor service leak", "major": "Major leak"}
MATERIALS = {"published_C": "H–W", "plastic": "Plastic", "steel": "Steel", "cast_iron": "Cast iron"}
COLORS = {"plastic": "#126d78", "steel": "#92611b", "cast_iron": "#922c5b"}


def save(fig, path):
    fig.savefig(path, dpi=180, facecolor="white")
    plt.close(fig)


def plot(output, reynolds, comparisons):
    counts = Counter((row["case"], row["material_assumption"], row["regime"]) for row in reynolds)
    fig, axes = plt.subplots(1, 3, figsize=(11, 4.3), sharey=True, layout="constrained")
    for case, ax in zip(CASES, axes):
        base = np.zeros(len(MATERIALS))
        for flow_regime, color in (("laminar", "#9ed3d8"), ("transitional", "#527f9e"), ("turbulent", "#264363")):
            values = [counts[case, material, flow_regime] for material in MATERIALS]
            ax.bar(MATERIALS.values(), values, bottom=base, label=flow_regime.capitalize(), color=color)
            for index, value in enumerate(values):
                if value:
                    ax.text(index, base[index] + value / 2, str(value), ha="center", va="center",
                            color="#16304a" if flow_regime == "laminar" else "white", fontsize=8)
            base += values
        ax.set_title(CASES[case])
        ax.tick_params(axis="x", labelsize=8)
    axes[0].set_ylabel("Pipe-step count out of 845")
    axes[-1].legend(loc="lower center", bbox_to_anchor=(0.5, -0.24), ncol=3, fontsize=8, frameon=False)
    fig.suptitle("Flow regimes across 65 pipes and 13 steps")
    save(fig, output / "darcy_reynolds_regimes.png")

    fig, axes = plt.subplots(1, 3, figsize=(12, 4.4), layout="constrained")
    for ax, metric, xlabel in zip(
            axes, ("junction pressure head", "signed pipe flow", "one-hour leak volume"),
            ("Pressure head (m)", "Signed pipe flow (L/s)", "One-hour leak volume (L)")):
        positions = list(CASES) if metric != "one-hour leak volume" else list(CASES)[1:]
        for offset, material in enumerate(COLORS, start=-1):
            for index, case in enumerate(positions):
                values = [row["dw_minus_hw"] for row in comparisons if
                          (row["case"], row["material_assumption"], row["metric"]) == (case, material, metric)]
                q_min, q_median, q_max = np.percentile(values, [0, 50, 100])
                y = index + 0.2 * offset
                ax.hlines(y, q_min, q_max, color=COLORS[material], linewidth=1.8)
                ax.scatter(q_median, y, label=MATERIALS[material] if index == 0 else None,
                           color=COLORS[material], s=21, zorder=3)
        ax.set_yticks(range(len(positions)), [CASES[case] for case in positions])
        ax.set_ylim(len(positions) - 0.55, -0.45)
        ax.axvline(0, color="#697884", linewidth=0.8, linestyle="--", zorder=0)
        ax.set_xlabel(xlabel)
        ax.grid(axis="x", alpha=0.2)
    axes[-1].legend(loc="lower center", bbox_to_anchor=(0.5, -0.24), ncol=3, fontsize=8, frameon=False)
    fig.suptitle("Darcy–Weisbach minus Hazen–Williams · median and full range")
    save(fig, output / "darcy_model_differences.png")
