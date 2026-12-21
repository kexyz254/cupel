"""Second implementation of the template's answer: Newton's method on the Poisson log-likelihood with an analytic gradient and
Hessian (no shared code with solution/fit.py). Writes tests/reference.json."""
import csv, json, math
from pathlib import Path
import numpy as np
ROOT = Path(__file__).resolve().parents[2]
rows = list(csv.DictReader(open(ROOT / "environment" / "data" / "counts.csv")))
t = np.array([float(r["t_start_s"]) for r in rows]); dt = np.array([float(r["live_window_s"]) for r in rows]); n = np.array([float(r["counts"]) for r in rows])
TAU, L2 = 2.0e-4, math.log(2)
def parts(p):
    th, a0, b = p; e = np.exp(-L2 * (t + dt / 2) / th); r = a0 * e + b
    m = dt * r / (1 + r * TAU); dm_dr = dt / (1 + r * TAU) ** 2; d2m_dr2 = -2 * dt * TAU / (1 + r * TAU) ** 3
    dr = np.stack([a0 * e * L2 * (t + dt / 2) / th ** 2, e, np.ones_like(e)])
    return m, dm_dr, d2m_dr2, dr, e
p = np.array([400.0, 900.0, 6.0])
for _ in range(100):
    m, d1, d2, dr, e = parts(p); w = 1 - n / m
    g = (w * d1) @ dr.T
    H = (dr * (w * d2 + n / m ** 2 * d1 ** 2)) @ dr.T
    step = np.linalg.solve(H, g); p = p - step
    if np.max(np.abs(step / p)) < 1e-14: break
ref = {"half_life_s": p[0], "initial_rate_cps": p[1], "background_cps": p[2]}
(ROOT / "tests" / "reference.json").write_text(json.dumps(ref, indent=2) + "\n")
print(ref)
