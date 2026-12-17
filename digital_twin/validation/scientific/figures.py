"""Generate the scientific report figures from the same rows as the CSVs."""

from statistics import median

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt

from .hydraulic_checks import delivered


COLORS = {"WNTR": "#007b81", "EPANET 2.2": "#ae4e2e"}


def save(fig, output, name):
    fig.savefig(output / name, dpi=170, facecolor="white")
    plt.close(fig)


def plot(output, comparisons, sweep):
    fig, axes = plt.subplots(1, 2, figsize=(10, 4.5), layout="constrained")
    rows = [row for row in comparisons if row["test"] == "Hazen-Williams head loss"
            and row["case"] == "Bengaluru healthy"]
    for engine, color in COLORS.items():
        series = [row for row in rows if row["engine"] == engine]
        axes[0].scatter([row["expected"] for row in series], [row["actual"] for row in series], s=19,
                        color=color, alpha=.65, label=engine)
    endpoints = [min(row["expected"] for row in rows), max(row["expected"] for row in rows)]
    axes[0].plot(endpoints, endpoints, "--", color="#384657", lw=1)
    for setter in (axes[0].set_xscale, axes[0].set_yscale):
        setter("symlog", linthresh=.001)
    axes[0].set(xlabel="Hazen–Williams calculation (m)", ylabel="Solver endpoint head difference (m)",
                title="Pipe energy balance")
    axes[0].legend()
    pressures = [x / 10 for x in range(-20, 261)]
    axes[1].plot(pressures, [delivered(1, p, 0, 16, .5) for p in pressures], lw=1.7, color="#384657",
                 label="Analytical demand")
    for engine, color in COLORS.items():
        series = [row for row in comparisons if row["test"] == "PDD fixture delivered demand" and row["engine"] == engine
                  and "diagnostic" not in row["case"]]
        axes[1].scatter([float(row["case"].split()[2]) for row in series], [row["actual"] for row in series],
                        color=color, s=24, alpha=.7, label=engine)
    axes[1].set(xlabel="Target gauge pressure head (m)", ylabel="Delivered demand (L/s)",
                title="Pressure-dependent demand")
    axes[1].legend()
    for axis in axes:
        axis.grid(alpha=.18)
    save(fig, output, "hydraulic_equations.png")

    fig, axes = plt.subplots(2, 3, figsize=(12, 7), layout="constrained")
    panels = [
        ("local diameter", "Local pipe diameter (m)", "min_pressure_m", "Minimum network head (m)"),
        ("pipe roughness", "Hazen–Williams C", "min_pressure_m", "Minimum network head (m)"),
        ("demand multiplier", "Demand multiplier", "supply_lps", "Net supply (L/s)"),
        ("reservoir head offset", "Uniform reservoir head change (m)", "min_pressure_m", "Minimum network head (m)"),
        ("relative leak opening", "Opening area / major reference area", "leak_lps", "Physical leak discharge (L/s)"),
    ]
    for axis, (factor, x_label, key, y_label) in zip(axes.flat, panels):
        for engine, color in COLORS.items():
            rows = [row for row in sweep if row["test"] == "solver convergence" and row["factor"] == factor
                    and row["engine"] == engine and row["status"] == "PASS"]
            style = "o-" if engine == "WNTR" else "x--"
            axis.plot([row["level"] for row in rows], [row[key] for row in rows], style, markersize=5,
                      color=color, alpha=.8, label=engine)
        axis.set(xlabel=x_label, ylabel=y_label)
        axis.grid(alpha=.18)
    axes[0, 0].legend()
    noise_axis = axes.flat[-1]
    noise_colors = [
        ("best single feeder sample", "Single feeder", "#315e9b"),
        ("best single pressure sample", "Single gauge", "#ae4e2e"),
        ("known-template flow window", "Flow window", "#644786"),
        ("known-template flow and pressure window", "Flow + pressure window", "#007b81"),
    ]
    levels = [.5, 1, 2]
    for method, label, color in noise_colors:
        power = [
            100 * median(row["expected"] for row in sweep if row["case"] == method and row["level"] == level
                         and row["template_profile"] in {"minor_joint", "minor_service"})
            for level in levels
        ]
        noise_axis.plot(levels, power, "o-", markersize=4, color=color, label=label)
    noise_axis.set(xlabel="Noise standard deviation multiplier", ylabel="Median minor-leak power (%)",
                   title="Fixed-template Gaussian model")
    noise_axis.set_ylim(bottom=0)
    noise_axis.grid(alpha=.18)
    noise_axis.legend(fontsize=8)
    save(fig, output, "sensitivity_response.png")
