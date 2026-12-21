"""The verifier's allowances, from the curvature of J at the maximum, and the comparison of the two implementations.

Each graded number gets one tenth of its standard error at the maximum: the eleven parameters' covariance is the inverse of JacᵀJac of
the whitened residuals (Gauss-Newton), and a derived number's standard error is propagated through its gradient. J itself is graded to
0.01 (the change of J one tenth of a standard error away), the interval ends to 0.04 km/s/Mpc (a hundredth of the H0 standard error,
because the ends are well determined: J crosses them with a steep slope). Writes tests/tolerances.json and
authoring/evidence/implementation_comparison.json.

    python3 authoring/provenance/tolerances.py SOLUTION_OUTPUT_DIR      (results.json and images.csv of an oracle run)
"""
import csv
import json
import math
import os
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
os.environ.setdefault("LENS_DATA", str(ROOT / "environment" / "data")); os.environ.setdefault("LENS_OUT", "/tmp/lens-tol-scratch")
sys.path.insert(0, str(ROOT / "solution"))
import lensfit as L   # noqa: E402  (its functions evaluate the model; the numbers compared below come from both implementations' output files)

REF = json.loads((ROOT / "tests" / "reference.json").read_text())
SOL_DIR = Path(sys.argv[1])
SOL = json.loads((SOL_DIR / "results.json").read_text())
SOL_IMG = {r["image"]: r for r in csv.DictReader(open(SOL_DIR / "images.csv"))}
P = REF["parameters"]
p0 = np.array([P["theta_e_arcsec"], P["q"], P["pa_deg"], -P["center_dra_arcsec"], P["center_ddec_arcsec"], P["shear"], P["shear_pa_deg"],
               P["theta_sat_arcsec"], -P["source_dra_arcsec"], P["source_ddec_arcsec"], P["h0_km_s_mpc"]])
STEP = np.array([1e-5, 1e-5, 1e-3, 1e-5, 1e-5, 1e-5, 1e-3, 1e-5, 1e-5, 1e-5, 1e-3])


def jac(f, p):
    cols = []
    for k in range(len(p)):
        e = np.zeros(len(p)); e[k] = STEP[k]
        L._state["starts"] = None; fp = np.atleast_1d(f(p + e))
        L._state["starts"] = None; fm = np.atleast_1d(f(p - e))
        cols.append((fp - fm) / (2 * STEP[k]))
    return np.array(cols).T


L._state["starts"] = None
Jr = jac(L.residuals, p0)
C = np.linalg.inv(Jr.T @ Jr)
sig = np.sqrt(np.diag(C))


def derived(p):
    L._state["starts"] = None
    imgs, tau, mu, dly = L.model(p)
    parts, coef = L.objective_parts(p)
    out = [L.ddt_mpc(p[10])]
    out += [parts[k] for k in ("astrometry", "centroid", "flux_ratios", "light_curves")]
    out += [coef[L.NB + j] for j in range(3)] + [coef[L.NB + 3 + j] for j in range(3)]
    for k in L.LABELS:
        out += [-imgs[k][0], imgs[k][1], mu[k], L.kappa_lens(imgs[k], p), tau[k] - tau["A"], dly[k]]
    return np.array(out)


G = jac(derived, p0)
var = np.einsum("ij,jk,ik->i", G, C, G)
# the light-curve offsets and trends are linear unknowns: add their own variance at fixed delays (the profiled least-squares problem)
L._state["starts"] = None
_, _, _, dly0 = L.model(p0)
A, _ = L.lc_system([dly0["B"], dly0["C"], dly0["D"]])
cond = np.diag(np.linalg.inv(A.T @ A))[L.NB:L.NB + 6]
var[5:11] += cond
sd = np.sqrt(var)
names = ["ddt"] + ["astrometry", "centroid", "flux_ratios", "light_curves"] + ["off_" + k for k in "BCD"] + ["slope_" + k for k in "BCD"]
for k in L.LABELS: names += [f"{k}_{x}" for x in ("dra", "ddec", "mu", "kappa", "fermat", "delay")]
S = dict(zip(names, sd))
mu_ref = {k: REF["images"][k]["magnification"] for k in L.LABELS}


def nice(x):
    """Round an allowance down to two significant figures."""
    e = math.floor(math.log10(x)); return float("%.3g" % (math.floor(x / 10 ** (e - 1)) * 10 ** (e - 1)))


pnames = ["theta_e_arcsec", "q", "pa_deg", "center_dra_arcsec", "center_ddec_arcsec", "shear", "shear_pa_deg", "theta_sat_arcsec", "source_dra_arcsec", "source_ddec_arcsec", "h0_km_s_mpc"]
tol = {n: nice(sig[i] / 10) for i, n in enumerate(pnames)}
tol.update({"objective.total": 0.01, "interval": 0.04, "ddt_mpc": nice(S["ddt"] / 10)})
for k in ("astrometry", "centroid", "flux_ratios", "light_curves"): tol["objective." + k] = nice(S[k] / 10)
tol["offset_mag"] = nice(min(S["off_" + k] for k in "BCD") / 10)
tol["slope_mag_per_1000d"] = nice(min(S["slope_" + k] for k in "BCD") / 10)
tol["position_arcsec"] = nice(min(math.hypot(S[k + "_dra"], S[k + "_ddec"]) for k in L.LABELS) / 10)
tol["magnification_rel"] = nice(min(S[k + "_mu"] / abs(mu_ref[k]) for k in L.LABELS) / 10)
tol["kappa"] = nice(min(S[k + "_kappa"] for k in L.LABELS) / 10)
tol["fermat_rel"] = nice(min(S[k + "_fermat"] / abs(REF["images"][k]["fermat_arcsec2"]) for k in "BCD") / 10)   # the potentials scale together along the H0 valley
tol["delay_days"] = nice(min(S[k + "_delay"] for k in "BCD") / 10)
tol["ddt_self_rel"] = 1e-6; tol["delay_self_days"] = 1e-4
(ROOT / "tests" / "tolerances.json").write_text(json.dumps(tol, indent=2) + "\n")

# the two implementations, in units of each allowance
diff = {}
def add(name, a, b, t, angle=False):
    d = abs((a - b + 90) % 180 - 90) if angle else abs(a - b)
    diff[name] = {"solution": a, "reference": b, "difference": d, "allowance": t, "allowance_over_difference": (t / d) if d > 0 else None}
for n in pnames: add("parameters." + n, SOL["parameters"][n], P[n], tol[n], n.endswith("pa_deg"))
for k in ("total", "astrometry", "centroid", "flux_ratios", "light_curves"): add("objective." + k, SOL["objective"][k], REF["objective"][k], tol["objective." + k])
for e in ("lower", "upper"): add("h0_interval_68." + e, SOL["h0_interval_68"][e], REF["h0_interval_68"][e], tol["interval"])
add("time_delay_distance_mpc", SOL["time_delay_distance_mpc"], REF["time_delay_distance_mpc"], tol["ddt_mpc"])
for k in "BCD":
    add("offset_mag." + k, SOL["light_curve_nuisance"]["offset_mag"][k], REF["light_curve_nuisance"]["offset_mag"][k], tol["offset_mag"])
    add("slope_mag_per_1000d." + k, SOL["light_curve_nuisance"]["slope_mag_per_1000d"][k], REF["light_curve_nuisance"]["slope_mag_per_1000d"][k], tol["slope_mag_per_1000d"])
for k in L.LABELS:
    s, r = SOL_IMG[k], REF["images"][k]
    add(f"images.{k}.position_arcsec", 0.0, math.hypot(float(s["dra_arcsec"]) - r["dra_arcsec"], float(s["ddec_arcsec"]) - r["ddec_arcsec"]), tol["position_arcsec"])
    add(f"images.{k}.magnification_rel", float(s["magnification"]) / r["magnification"], 1.0, tol["magnification_rel"])
    add(f"images.{k}.kappa", float(s["kappa"]), r["kappa"], tol["kappa"])
    if k != "A": add(f"images.{k}.fermat_rel", float(s["fermat_arcsec2"]) / r["fermat_arcsec2"], 1.0, tol["fermat_rel"])
    if k != "A": add(f"images.{k}.delay_days", float(s["delay_days"]), r["delay_days"], tol["delay_days"])
ratios = [v["allowance_over_difference"] for v in diff.values() if v["allowance_over_difference"]]
worst = min(diff, key=lambda k: diff[k]["allowance_over_difference"] or float("inf"))
out = {"note": "solution/ (implementation 1) against tests/reference.json (implementation 2, authoring/provenance/build_reference.py). Each allowance is one tenth of the "
               "quantity's standard error at the maximum (Gauss-Newton covariance of the eleven parameters, propagated), except J (0.01) and the interval ends (0.04).",
       "standard_errors": {**{n: float(sig[i]) for i, n in enumerate(pnames)}, **{k: float(v) for k, v in S.items()}},
       "smallest_allowance_over_difference": min(ratios), "smallest_ratio_belongs_to": worst, "comparison": diff}
(ROOT / "authoring" / "evidence" / "implementation_comparison.json").write_text(json.dumps(out, indent=2, default=float) + "\n")
print(json.dumps({"sigma_h0": float(sig[10]), "tolerances": tol, "smallest_ratio": min(ratios), "at": worst}, indent=1))
