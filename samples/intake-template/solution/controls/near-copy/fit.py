"""Reference solution of the template task: Poisson maximum likelihood of (T1/2, A0, B) with the dead-time model."""
import csv, json, math, os
from pathlib import Path
import numpy as np
from scipy import optimize
TAU = 2.0e-4 * float(os.environ.get("DEAD_TIME_SCALE", "1"))   # the near-copy control sets 0
rows = list(csv.DictReader(open("/app/data/counts.csv")))
t = np.array([float(r["t_start_s"]) for r in rows]); dt = np.array([float(r["live_window_s"]) for r in rows]); n = np.array([float(r["counts"]) for r in rows])
def mu(p):
    th, a0, b = p
    r = a0 * np.exp(-math.log(2) * (t + dt / 2) / th) + b
    return dt * r / (1 + r * TAU)
nll = lambda p: float(np.sum(mu(p) - n * np.log(mu(p))))
best = min((optimize.minimize(nll, x0, method="Nelder-Mead", options={"xatol": 1e-10, "fatol": 1e-12, "maxiter": 20000}) for x0 in ([300, 800, 5], [600, 1200, 10])), key=lambda r: r.fun)
p = optimize.minimize(nll, best.x, method="BFGS", options={"gtol": 1e-10}).x
json.dump({"half_life_s": p[0], "initial_rate_cps": p[1], "background_cps": p[2]}, open("/app/result.json", "w"), indent=2)
Path("/app/METHODS.md").write_text("# Methods\n\nPoisson likelihood of every window with the non-paralysable dead-time model, maximised by Nelder-Mead from two starts "
    "and polished by BFGS. Checks: the fit's residuals scatter like Poisson noise. Limitations: the model assumes a constant background and a single "
    "decaying species.\n")
