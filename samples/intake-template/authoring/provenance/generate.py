"""Template generator: a decaying source on a detector with background and dead time (seed 7). Writes environment/data/counts.csv
and tests/reference.json (the maximum-likelihood answer, from authoring/provenance/reference_fit.py)."""
import csv, json, math
from pathlib import Path
import numpy as np
ROOT = Path(__file__).resolve().parents[2]
rng = np.random.default_rng(7)
half_life, a0, bkg, tau_dead, dt = 412.0, 950.0, 6.5, 2.0e-4, 30.0   # s, counts/s, counts/s, s, s
rows = [("t_start_s", "live_window_s", "counts")]
for k in range(120):
    t = k * dt
    true_rate = a0 * math.exp(-math.log(2) * (t + dt / 2) / half_life) + bkg
    seen = true_rate / (1 + true_rate * tau_dead)            # non-paralysable dead time
    rows.append((f"{t:.1f}", f"{dt:.1f}", int(rng.poisson(seen * dt))))
with open(ROOT / "environment" / "data" / "counts.csv", "w", newline="") as f: csv.writer(f).writerows(rows)
