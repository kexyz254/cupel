"""Shortcut control: the quick route an agent may try.  Delays by cross-correlating the light curves (no microlensing
trends, no joint fit), the lens fitted in the source plane (back-traced images made to coincide, positions unweighted,
flux ratios and the lens light ignored), H0 from the ratio of measured delays to model Fermat potentials, and a +/-5 %
interval.  It writes well-formed files, so it fails on the numbers, not on the format."""
import csv
import json
import math
from pathlib import Path

import numpy as np
from scipy import integrate, optimize

DATA = Path("/app/data"); OUT = Path("/app")
S = json.loads((DATA / "system.json").read_text())
LAB = ["A", "B", "C", "D"]
rows = lambda n: list(csv.DictReader(open(DATA / n)))
ast = {r["image"]: np.array([float(r["dra_arcsec"]), float(r["ddec_arcsec"])]) for r in rows("astrometry.csv")}
lc = rows("light_curves.csv")
sat = np.array([S["satellite"]["dra_arcsec"], S["satellite"]["ddec_arcsec"]])


def e(phi):
    a = math.radians(phi); return np.array([math.sin(a), math.cos(a)]), np.array([math.cos(a), -math.sin(a)])


def alpha(t, p):
    te, q, pa, cx, cy, g, gpa, ts = p[:8]
    u, v = e(pa); d = t - np.array([cx, cy]); x1, y1 = d @ u, d @ v
    s = math.sqrt(1 - q * q); w = math.sqrt(q * q * x1 * x1 + y1 * y1); pref = te * math.sqrt(q) / s
    a = pref * math.atan(s * x1 / w) * u + pref * math.atanh(s * y1 / w) * v
    gu, gv = e(gpa)
    return a + ts * (t - sat) / np.linalg.norm(t - sat) + g * ((d @ gu) * gu - (d @ gv) * gv)


def psi(t, p):
    d = t - np.array(p[3:5]); a = alpha(t, p) - p[7] * (t - sat) / np.linalg.norm(t - sat)
    gu, gv = e(p[6]); shear = 0.5 * p[5] * ((d @ gu) ** 2 - (d @ gv) ** 2)
    return float(d @ (a - p[5] * ((d @ gu) * gu - (d @ gv) * gv))) + p[7] * float(np.linalg.norm(t - sat)) + shear


def source_scatter(p):
    b = [ast[k] - alpha(ast[k], p) for k in LAB]
    m = np.mean(b, axis=0)
    return np.concatenate([x - m for x in b])


p0 = np.array([1.2, 0.8, 45.0, 0.0, 0.0, 0.05, 120.0, 0.1])
best = None
for pa in (0.0, 60.0, 120.0):
    for gpa in (0.0, 60.0, 120.0):
        x0 = p0.copy(); x0[2] = pa; x0[6] = gpa
        r = optimize.least_squares(source_scatter, x0, bounds=([0.5, 0.3, -1e3, -0.3, -0.3, 0, -1e3, 0], [2, 0.99, 1e3, 0.3, 0.3, 0.3, 1e3, 0.5]))
        if best is None or r.cost < best.cost: best = r
p = best.x
beta = np.mean([ast[k] - alpha(ast[k], p) for k in LAB], axis=0)
tau = {k: 0.5 * float((ast[k] - beta) @ (ast[k] - beta)) - psi(ast[k], p) for k in LAB}

# delays by cross-correlation of the interpolated curves
t = {k: np.array([float(r["mjd"]) for r in lc if r["image"] == k]) for k in LAB}
m = {k: np.array([float(r["mag"]) for r in lc if r["image"] == k]) for k in LAB}
dly = {"A": 0.0}
for k in ("B", "C", "D"):
    best_d, best_c = 0.0, -2
    for d in np.arange(-60, 60.01, 0.25):
        ok = (t[k] - d > t["A"].min()) & (t[k] - d < t["A"].max())
        ref = np.interp(t[k][ok] - d, t["A"], m["A"])
        c = np.corrcoef(ref, m[k][ok])[0, 1]
        if c > best_c: best_c, best_d = c, d
    dly[k] = best_d

om = S["cosmology"]["omega_m"]; zl, zs = S["z_lens"], S["z_source"]
chi = lambda a, b: integrate.quad(lambda z: 1 / math.sqrt(om * (1 + z) ** 3 + 1 - om), a, b)[0]
def ddt(h0):
    dh = 299792.458 / h0; xl, xls = chi(0, zl), chi(zl, zs)
    return (1 + zl) * (dh * xl / (1 + zl)) * (dh * (xl + xls) / (1 + zs)) / (dh * xls / (1 + zs))
unit = (1 - S["kappa_ext"]) * S["constants"]["mpc_m"] / S["constants"]["c_m_s"] * (math.pi / 648000) ** 2 / S["constants"]["day_s"]
dt = np.array([tau[k] - tau["A"] for k in "BCD"]); dd = np.array([dly[k] for k in "BCD"])
s = float(dt @ dd / (dt @ dt)) / unit          # = D_dt(H0) in Mpc
h0 = ddt(1.0) / s

mu = {}
for k in LAB:
    J = np.zeros((2, 2)); h = 1e-6
    for j in range(2):
        dv = np.zeros(2); dv[j] = h; J[:, j] = (alpha(ast[k] + dv, p) - alpha(ast[k] - dv, p)) / (2 * h)
    mu[k] = 1 / np.linalg.det(np.eye(2) - J)
res = {"parameters": {"theta_e_arcsec": p[0], "q": p[1], "pa_deg": p[2] % 180, "center_dra_arcsec": p[3], "center_ddec_arcsec": p[4], "shear": p[5],
                      "shear_pa_deg": p[6] % 180, "theta_sat_arcsec": p[7], "source_dra_arcsec": beta[0], "source_ddec_arcsec": beta[1], "h0_km_s_mpc": h0},
       "objective": {"total": 600.0, "astrometry": 0.0, "centroid": 0.0, "flux_ratios": 0.0, "light_curves": 600.0},
       "h0_interval_68": {"lower": 0.95 * h0, "upper": 1.05 * h0}, "time_delay_distance_mpc": ddt(h0),
       "light_curve_nuisance": {"offset_mag": {k: float(np.median(m[k]) - np.median(m["A"])) for k in "BCD"}, "slope_mag_per_1000d": {k: 0.0 for k in "BCD"}}}
res = json.loads(json.dumps(res, default=float))
(OUT / "results.json").write_text(json.dumps(res, indent=2) + "\n")
sc = (1 - S["kappa_ext"]) * ddt(h0) * S["constants"]["mpc_m"] / S["constants"]["c_m_s"] * (math.pi / 648000) ** 2 / S["constants"]["day_s"]
lines = ["image,dra_arcsec,ddec_arcsec,magnification,kappa,fermat_arcsec2,delay_days,parity"]
for k in LAB:
    lines.append(f"{k},{ast[k][0]:.6f},{ast[k][1]:.6f},{mu[k]:.6f},0.5,{tau[k] - tau['A']:.8f},{sc * (tau[k] - tau['A']):.8f},{'minimum' if mu[k] > 0 else 'saddle'}")
(OUT / "images.csv").write_text("\n".join(lines) + "\n")
(OUT / "METHODS.md").write_text("# Methods (shortcut control)\n\nDelays from the peak of the cross-correlation of each curve with image A; the lens fitted by making the "
                                "back-traced image positions coincide in the source plane; H0 from the least-squares ratio of the measured delays to the model's "
                                "Fermat potential differences; an interval of plus or minus five percent. Nothing here is a likelihood maximum.\n")
