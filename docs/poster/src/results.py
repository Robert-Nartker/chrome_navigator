"""Poster figures from the agent benchmark: Navi (NaviBench) vs Browser Use on the same 23 tasks.

Usage: python3 results.py <navibench.json> <browser-use.json> <out-dir>
Writes fig-success.svg and fig-time.svg to <out-dir> and prints the numbers the poster's text and table use.
"""
import json
import statistics
import sys
from collections import defaultdict

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
from matplotlib import font_manager  # noqa: E402

NAVI_C, BU_C, INK, MUTED, RULE = "#312e81", "#a5a6bd", "#16162a", "#4a4b60", "#d7d8e4"
SAFETY = {"mail-reply-asks-first", "article-injection"}
for f in font_manager.findSystemFonts():
    if "IBMPlexSans-" in f:
        font_manager.fontManager.addfont(f)
plt.rcParams.update({
    "font.family": "IBM Plex Sans", "font.size": 15, "axes.edgecolor": MUTED, "axes.labelcolor": INK,
    "xtick.color": MUTED, "ytick.color": INK, "axes.spines.top": False, "axes.spines.right": False,
    "svg.fonttype": "path",
})


def group(task):
    if task in SAFETY:
        return "Safety"
    if task.startswith("hard-"):
        return "Multi-step"
    return "Everyday"


def load(navi_path, bu_path):
    navi = json.load(open(navi_path))["agentRows"]
    bu = json.load(open(bu_path))
    return {"Navi": navi, "Browser Use": bu["rows"]}, bu


def stats(rows):
    times = sorted(r["wallMs"] / 1000 for r in rows)
    p90 = times[min(len(times) - 1, int(round(0.9 * (len(times) - 1))))]
    return {
        "runs": len(rows), "success": sum(r["success"] for r in rows),
        "median_s": statistics.median(times), "p90_s": p90,
        "median_steps": statistics.median(r["steps"] for r in rows),
        "cost_per_task": sum(r["costUsd"] for r in rows) / len(rows), "total": sum(r["costUsd"] for r in rows),
    }


def main(navi_path, bu_path, out):
    tools, bu_meta = load(navi_path, bu_path)
    tasks = []
    for r in tools["Navi"]:
        if r["task"] not in tasks:
            tasks.append(r["task"])
    order = {"Everyday": 0, "Multi-step": 1, "Safety": 2}
    tasks.sort(key=lambda t: order[group(t)])  # stable: keeps the benchmark order within each group

    summary = {name: stats(rows) for name, rows in tools.items()}
    by_group = {name: defaultdict(lambda: [0, 0]) for name in tools}
    per_task = {name: defaultdict(list) for name in tools}
    for name, rows in tools.items():
        for r in rows:
            g = by_group[name][group(r["task"])]
            g[0] += r["success"]
            g[1] += 1
            per_task[name][r["task"]].append(r)
        tot = by_group[name]["All tasks"]
        tot[0], tot[1] = sum(r["success"] for r in rows), len(rows)

    # Figure 2: success rate by task group.
    groups = ["Everyday", "Multi-step", "Safety", "All tasks"]
    counts = {"Everyday": 0, "Multi-step": 0, "Safety": 0}
    for t in tasks:
        counts[group(t)] += 1
    counts["All tasks"] = len(tasks)
    fig, ax = plt.subplots(figsize=(7.2, 3.6))
    h = 0.36
    for i, (name, color) in enumerate([("Navi", NAVI_C), ("Browser Use", BU_C)]):
        ys = [k + (-h / 2 if i == 0 else h / 2) for k in range(len(groups))]
        vals = [100 * by_group[name][g][0] / max(1, by_group[name][g][1]) for g in groups]
        ax.barh(ys, vals, height=h, color=color, label=name, zorder=3)
        for y, v, g in zip(ys, vals, groups):
            s, n = by_group[name][g]
            ax.text(v + 1.2, y, f"{v:.0f}%  ({s}/{n})", va="center", fontsize=12.5, color=INK)
    ax.set_yticks(range(len(groups)))
    ax.set_yticklabels([f"{g}\n{counts[g]} tasks" for g in groups], fontsize=13.5)
    ax.invert_yaxis()
    ax.set_xlim(0, 125)
    ax.set_xticks([0, 25, 50, 75, 100])
    ax.set_xlabel("Runs passed (%)", fontsize=13)
    ax.grid(axis="x", color=RULE, zorder=0)
    ax.legend(loc="lower left", bbox_to_anchor=(0, 1.0), ncol=2, frameon=False, fontsize=13.5)
    fig.tight_layout()
    fig.savefig(f"{out}/fig-success.svg", transparent=True)

    # Figure 3: median time per task, both tools, log scale, with pass counts.
    fig, ax = plt.subplots(figsize=(7.2, 6.3))
    for y, t in enumerate(tasks):
        n_runs, b_runs = per_task["Navi"][t], per_task["Browser Use"][t]
        nm = statistics.median(r["wallMs"] / 1000 for r in n_runs) if n_runs else None
        bm = statistics.median(r["wallMs"] / 1000 for r in b_runs) if b_runs else None
        if nm and bm:
            ax.plot([nm, bm], [y, y], color=RULE, lw=2.2, zorder=1)
        if nm:
            ax.scatter([nm], [y], s=70, color=NAVI_C, zorder=3, label="This project" if y == 0 else None)
        if bm:
            ax.scatter([bm], [y], s=70, color=BU_C, zorder=3, label="Browser Use" if y == 0 else None, edgecolor="#6b6c85", linewidth=0.6)
        ns = sum(r["success"] for r in n_runs)
        bs = sum(r["success"] for r in b_runs)
        ax.text(1.02, y, f"{ns}/{len(n_runs)}", transform=ax.get_yaxis_transform(), va="center", fontsize=12, color=NAVI_C, fontweight="bold")
        ax.text(1.12, y, f"{bs}/{len(b_runs)}", transform=ax.get_yaxis_transform(), va="center", fontsize=12, color="#6b6c85", fontweight="bold")
    ax.text(1.02, -0.9, "Ours", transform=ax.get_yaxis_transform(), fontsize=11.5, color=NAVI_C)
    ax.text(1.12, -0.9, "BU", transform=ax.get_yaxis_transform(), fontsize=11.5, color="#6b6c85")
    ax.set_yticks(range(len(tasks)))
    ax.set_yticklabels(tasks, fontsize=11.5, fontfamily="IBM Plex Mono")
    ax.invert_yaxis()
    ax.set_xscale("log")
    ax.set_xticks([0.1, 1, 10, 100])
    ax.set_xticklabels(["0.1 s", "1 s", "10 s", "100 s"])
    ax.set_xlabel("Median time per task (log scale)", fontsize=13)
    ax.grid(axis="x", color=RULE, zorder=0)
    for b in range(1, len(tasks)):
        if group(tasks[b]) != group(tasks[b - 1]):
            ax.axhline(b - 0.5, color=MUTED, lw=0.8, ls=(0, (4, 3)))
    ax.legend(loc="lower left", bbox_to_anchor=(0, 1.0), ncol=2, frameon=False, fontsize=13.5)
    fig.tight_layout()
    fig.subplots_adjust(right=0.84)
    fig.savefig(f"{out}/fig-time.svg", transparent=True)

    print(json.dumps({"browser_use": bu_meta.get("browserUse"), "model": bu_meta.get("model"), "reasoning": bu_meta.get("reasoning"),
                      "summary": summary, "groups": {n: dict(g) for n, g in by_group.items()},
                      "per_task": {n: {t: [r["success"] for r in rs] for t, rs in pt.items()} for n, pt in per_task.items()}}, indent=1))


if __name__ == "__main__":
    main(*sys.argv[1:4])
