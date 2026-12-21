"""Reference solution: joint lens-model and light-curve fit of the quad, H0 and its profile-likelihood interval.

Implementation 1 (the one shipped in solution/):  closed-form SIE deflection (arctan / artanh form), Newton image
solver started from the observed positions, light-curve basis from scipy's BSpline, nuisance parameters profiled
by a dense least-squares solve, scipy.optimize.least_squares for the nonlinear parameters, Brent's method on the
profile likelihood.  Reads /app/data, writes /app/results.json, /app/images.csv and /app/METHODS.md.
"""
import csv
import itertools
import json
import math
import os
import sys
import time
from pathlib import Path

import numpy as np
from scipy import integrate, optimize
from scipy.interpolate import BSpline

DATA = Path(os.environ.get("LENS_DATA", "/app/data"))
OUT = Path(os.environ.get("LENS_OUT", "/app"))
KEXT_SCALE = float(os.environ.get("LENS_KEXT_SCALE", "1"))   # 1 = as specified; the near-copy control sets 0

C_M_S = 299792458.0
MPC_M = 3.0856775814913673e22
ARCSEC = math.pi / 648000.0
DAY_S = 86400.0
LABELS = ("A", "B", "C", "D")
NAMES = ("theta_e", "q", "pa", "cx", "cy", "gamma", "gpa", "tsat", "bx", "by", "h0")
LO = np.array([0.4, 0.30, -1e9, -0.5, -0.5, 0.0, -1e9, 0.0, -0.8, -0.8, 30.0])
HI = np.array([2.5, 0.995, 1e9, 0.5, 0.5, 0.35, 1e9, 0.8, 0.8, 0.8, 150.0])


# ---------------------------------------------------------------------------------------------------------------------
def read_csv(name):
    with open(DATA / name, newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


SYS = json.loads((DATA / "system.json").read_text(encoding="utf-8"))
AST = {r["image"]: r for r in read_csv("astrometry.csv")}
LIGHT = read_csv("lens_light.csv")[0]
FLUX = {r["image"]: (float(r["ratio_to_a"]), float(r["sigma"])) for r in read_csv("flux_ratios.csv")}
LC = read_csv("light_curves.csv")


def cov_mas(sx, sy, r):
    sx, sy = float(sx) / 1000.0, float(sy) / 1000.0
    return np.array([[sx * sx, float(r) * sx * sy], [float(r) * sx * sy, sy * sy]])


def whitener(cov):
    """W with W^T W = cov^-1, so |W r|^2 = r^T cov^-1 r."""
    return np.linalg.cholesky(np.linalg.inv(cov)).T


OBS = {k: np.array([-float(AST[k]["dra_arcsec"]), float(AST[k]["ddec_arcsec"])]) for k in LABELS}   # model frame: x west, y north
WOBS = {k: whitener(cov_mas(AST[k]["sigma_dra_mas"], AST[k]["sigma_ddec_mas"], AST[k]["corr"])) for k in LABELS}
G_OBS = np.array([-float(LIGHT["dra_arcsec"]), float(LIGHT["ddec_arcsec"])])
G_W = whitener(cov_mas(LIGHT["sigma_dra_mas"], LIGHT["sigma_ddec_mas"], LIGHT["corr"]))
SAT = np.array([-SYS["satellite"]["dra_arcsec"], SYS["satellite"]["ddec_arcsec"]])
ZL, ZS, OM, KEXT = SYS["z_lens"], SYS["z_source"], SYS["cosmology"]["omega_m"], SYS["kappa_ext"] * KEXT_SCALE
SPL = SYS["light_curve_model"]
T0, H, K, LAM, TREF, DTMAX = SPL["knot_start_mjd"], SPL["knot_spacing_days"], SPL["knot_intervals"], SPL["smoothness_lambda"], SPL["trend_reference_mjd"], SPL["max_abs_delay_days"]

LC_T = np.array([float(r["mjd"]) for r in LC]); LC_M = np.array([float(r["mag"]) for r in LC]); LC_S = np.array([float(r["sigma_mag"]) for r in LC])
LC_I = np.array([LABELS.index(r["image"]) for r in LC])
KNOTS = T0 + H * np.arange(-3, K + 4)
NB = K + 3
D2 = np.zeros((NB - 2, NB))
for j in range(NB - 2): D2[j, j:j + 3] = (1.0, -2.0, 1.0)
PEN = math.sqrt(LAM) * D2


def unit(pa_deg):
    a = math.radians(pa_deg)
    return np.array([-math.sin(a), math.cos(a)]), np.array([math.cos(a), math.sin(a)])


# ---- lens model -------------------------------------------------------------------------------------------------------
def alpha(t, p):
    """Total deflection at t (model frame, arcsec)."""
    te, q, pa, cx, cy, g, gpa, ts = p[:8]
    u, v = unit(pa); d = t - np.array([cx, cy])
    x1, y1 = d @ u, d @ v
    s = math.sqrt(1.0 - q * q); w = math.sqrt(q * q * x1 * x1 + y1 * y1)
    pref = te * math.sqrt(q) / s
    a = pref * math.atan(s * x1 / w) * u + pref * math.atanh(s * y1 / w) * v
    ds = t - SAT; a = a + ts * ds / math.hypot(ds[0], ds[1])
    gu, gv = unit(gpa)
    return a + g * ((d @ gu) * gu - (d @ gv) * gv)


def psi(t, p):
    te, q, pa, cx, cy, g, gpa, ts = p[:8]
    d = t - np.array([cx, cy])
    u, v = unit(pa); x1, y1 = d @ u, d @ v
    s = math.sqrt(1.0 - q * q); w = math.sqrt(q * q * x1 * x1 + y1 * y1); pref = te * math.sqrt(q) / s
    val = x1 * pref * math.atan(s * x1 / w) + y1 * pref * math.atanh(s * y1 / w)   # isothermal: psi = d . alpha
    val += ts * math.hypot(*(t - SAT))
    gu, gv = unit(gpa)
    return val + 0.5 * g * ((d @ gu) ** 2 - (d @ gv) ** 2)


def hess(t, p, h=2e-6):
    """Hessian of psi by central differences of the analytic deflection."""
    M = np.zeros((2, 2))
    for k in range(2):
        e = np.zeros(2); e[k] = h
        M[:, k] = (alpha(t + e, p) - alpha(t - e, p)) / (2 * h)
    return 0.5 * (M + M.T)


def kappa_lens(t, p):
    te, q, pa, cx, cy = p[:5]
    u, v = unit(pa); d = t - np.array([cx, cy]); x1, y1 = d @ u, d @ v
    return te / (2.0 * math.sqrt(q * x1 * x1 + y1 * y1 / q)) + p[7] / (2.0 * math.hypot(*(t - SAT)))


def newton(t, beta, p, it=50):
    for _ in range(it):
        f = t - alpha(t, p) - beta
        if math.hypot(f[0], f[1]) < 1e-13: return t, True
        A = np.eye(2) - hess(t, p)
        try: step = np.linalg.solve(A, f)
        except np.linalg.LinAlgError: return t, False
        n = math.hypot(step[0], step[1])
        if n > 0.25: step *= 0.25 / n
        t = t - step
    f = t - alpha(t, p) - beta
    return t, math.hypot(f[0], f[1]) < 1e-10


def all_images(p):
    """Every image of the source: Newton from a polar grid of starts, duplicates and the singular centre removed."""
    beta = p[8:10]; c = np.array(p[3:5]); out = []
    for r in np.linspace(0.2, 2.4, 12) * p[0]:
        for a in np.linspace(0, 2 * math.pi, 32, endpoint=False):
            t, ok = newton(c + r * np.array([math.cos(a), math.sin(a)]), beta, p)
            if ok and math.hypot(*(t - c)) > 1e-3 and not any(math.hypot(*(t - o)) < 1e-7 for o in out): out.append(t)
    return out


def matched_images(p, starts=None):
    """The model images matched one-to-one to labels A-D by the assignment that minimises the astrometric chi^2."""
    beta = p[8:10]; c = np.array(p[3:5]); found = []
    for k in LABELS:
        for s0 in ([starts[k]] if starts else []) + [OBS[k]]:
            t, ok = newton(np.array(s0, float), beta, p, it=40)
            if ok and math.hypot(*(t - c)) > 1e-3 and not any(math.hypot(*(t - o)) < 1e-7 for o in found): found.append(t); break
    if len(found) < 4: found = all_images(p)
    if len(found) < 4: return None
    best = None
    for perm in itertools.permutations(range(len(found)), 4):
        c2 = sum(float(np.sum((WOBS[k] @ (OBS[k] - found[i])) ** 2)) for k, i in zip(LABELS, perm))
        if best is None or c2 < best[0]: best = (c2, perm)
    return {k: found[i] for k, i in zip(LABELS, best[1])}


# ---- cosmology --------------------------------------------------------------------------------------------------------
def _chi(z):
    return integrate.quad(lambda x: 1.0 / math.sqrt(OM * (1 + x) ** 3 + 1 - OM), 0.0, z, epsabs=0, epsrel=1e-12, limit=200)[0]


CHI_L, CHI_S = _chi(ZL), _chi(ZS)


def ddt_mpc(h0):
    dh = C_M_S / 1e3 / h0
    dl = dh * CHI_L / (1 + ZL); ds = dh * CHI_S / (1 + ZS); dls = dh * (CHI_S - CHI_L) / (1 + ZS)
    return (1 + ZL) * dl * ds / dls


def delay_scale(h0):
    """days per arcsec^2 of Fermat potential difference."""
    return (1 - KEXT) * ddt_mpc(h0) * MPC_M / C_M_S * ARCSEC ** 2 / DAY_S


# ---- light curves -----------------------------------------------------------------------------------------------------
def lc_system(delays, use=LABELS):
    """Design matrix (weighted) of the linear unknowns for given delays: spline coefficients, then offsets and trends of B, C, D."""
    sel = np.isin(LC_I, [LABELS.index(k) for k in use])
    t, m, s, idx = LC_T[sel], LC_M[sel], LC_S[sel], LC_I[sel]
    shift = np.array([0.0, *delays])[idx]
    ts = t - shift
    if np.any(ts < T0) or np.any(ts > T0 + K * H): return None
    B = BSpline.design_matrix(ts, KNOTS, 3).toarray()
    extra = np.zeros((len(t), 6))
    for j in (1, 2, 3):
        on = idx == j
        extra[on, j - 1] = 1.0; extra[on, j + 2] = (t[on] - TREF) / 1000.0
    X = np.hstack([B, extra]) / s[:, None]
    P = np.hstack([PEN, np.zeros((PEN.shape[0], 6))])
    return np.vstack([X, P]), np.concatenate([m / s, np.zeros(PEN.shape[0])])


def lc_fit(delays, use=LABELS):
    sysm = lc_system(delays, use)
    if sysm is None: return None
    A, b = sysm
    coef, *_ = np.linalg.lstsq(A, b, rcond=None)
    return coef, b - A @ coef


# ---- the objective ----------------------------------------------------------------------------------------------------
BIG = 1e3
N_RES = 8 + 2 + 3 + len(LC) + (NB - 2)
_state = {"starts": None}


def model(p):
    imgs = matched_images(p, _state["starts"])
    if imgs is None: return None
    beta = p[8:10]
    tau = {k: 0.5 * float((imgs[k] - beta) @ (imgs[k] - beta)) - psi(imgs[k], p) for k in LABELS}
    mu = {k: 1.0 / float(np.linalg.det(np.eye(2) - hess(imgs[k], p))) for k in LABELS}
    sc = delay_scale(p[10])
    dly = {k: sc * (tau[k] - tau["A"]) for k in LABELS}
    return imgs, tau, mu, dly


def residuals(p):
    p = np.asarray(p, float)
    m = model(p)
    if m is None: return np.full(N_RES, BIG)
    imgs, tau, mu, dly = m
    if any(abs(dly[k]) > DTMAX for k in LABELS): return np.full(N_RES, BIG)
    lc = lc_fit([dly["B"], dly["C"], dly["D"]])
    if lc is None: return np.full(N_RES, BIG)
    _state["starts"] = imgs
    r = [WOBS[k] @ (OBS[k] - imgs[k]) for k in LABELS]
    r.append(G_W @ (G_OBS - np.array(p[3:5])))
    r.append(np.array([(FLUX[k][0] - abs(mu[k] / mu["A"])) / FLUX[k][1] for k in ("B", "C", "D")]))
    r.append(lc[1])
    return np.concatenate(r)


def objective_parts(p):
    imgs, tau, mu, dly = model(p)
    ra = sum(float(np.sum((WOBS[k] @ (OBS[k] - imgs[k])) ** 2)) for k in LABELS)
    rc = float(np.sum((G_W @ (G_OBS - np.array(p[3:5]))) ** 2))
    rf = sum(((FLUX[k][0] - abs(mu[k] / mu["A"])) / FLUX[k][1]) ** 2 for k in ("B", "C", "D"))
    coef, res = lc_fit([dly["B"], dly["C"], dly["D"]])
    rl = float(res @ res)
    return {"astrometry": ra, "centroid": rc, "flux_ratios": rf, "light_curves": rl, "total": ra + rc + rf + rl}, coef


def J(p):
    r = residuals(p); return float(r @ r)


def fit(p0, free=None, xtol=1e-12):
    """least_squares over the free parameters (all by default), the others held at p0."""
    p0 = np.asarray(p0, float); free = np.arange(11) if free is None else np.asarray(free)
    def f(x):
        p = p0.copy(); p[free] = x; return residuals(p)
    x0 = np.clip(p0[free], LO[free] + 1e-9, HI[free] - 1e-9)
    r = optimize.least_squares(f, x0, jac="3-point", bounds=(LO[free], HI[free]), x_scale="jac", xtol=xtol, ftol=1e-15, gtol=1e-13, max_nfev=4000, diff_step=1e-6)
    p = p0.copy(); p[free] = r.x
    return p, float(r.fun @ r.fun)


# ---- the search -------------------------------------------------------------------------------------------------------
def delay_candidates():
    """Light curves alone: each image against A over the admissible range, then all three delays together."""
    cands = {}
    grid = np.arange(-DTMAX + 1, DTMAX, 1.0)
    for k in ("B", "C", "D"):
        j = LABELS.index(k)
        vals = []
        for d in grid:
            dl = [0.0, 0.0, 0.0]; dl[j - 1] = d
            r = lc_fit(dl, ("A", k))
            vals.append(np.inf if r is None else float(r[1] @ r[1]))
        vals = np.array(vals)
        loc = [i for i in range(1, len(grid) - 1) if vals[i] <= vals[i - 1] and vals[i] <= vals[i + 1]]
        loc.sort(key=lambda i: vals[i])
        cands[k] = [grid[i] for i in loc[:2]]
    best = None
    for combo in itertools.product(cands["B"], cands["C"], cands["D"]):
        f = lambda x: (lambda r: np.inf if r is None else float(r[1] @ r[1]))(lc_fit(list(x)))
        r = optimize.minimize(f, np.array(combo), method="Nelder-Mead", options={"xatol": 1e-4, "fatol": 1e-8, "maxiter": 4000})
        if best is None or r.fun < best[1]: best = (r.x, r.fun)
    return best


def lens_only(p):
    """Astrometry, centroid and flux ratios only (the delays are left out): residuals over the first ten parameters."""
    m = matched_images(p, _state["starts"])
    if m is None: return np.full(13, BIG)
    _state["starts"] = m
    mu = {k: 1.0 / float(np.linalg.det(np.eye(2) - hess(m[k], p))) for k in LABELS}
    r = [WOBS[k] @ (OBS[k] - m[k]) for k in LABELS] + [G_W @ (G_OBS - np.array(p[3:5]))]
    r.append(np.array([(FLUX[k][0] - abs(mu[k] / mu["A"])) / FLUX[k][1] for k in ("B", "C", "D")]))
    return np.concatenate(r)


def lens_starts():
    obs = np.array([OBS[k] for k in LABELS]); c = G_OBS
    te0 = float(np.mean(np.hypot(*(obs - c).T)))
    out = []
    for pa, gpa, q in itertools.product((0.0, 45.0, 90.0, 135.0), (0.0, 45.0, 90.0, 135.0), (0.75,)):
        p = np.array([te0, q, pa, c[0], c[1], 0.05, gpa, 0.1, c[0], c[1], 70.0])
        _state["starts"] = None
        try:
            r = optimize.least_squares(lambda x: lens_only(np.concatenate([x, [70.0]])), p[:10], jac="3-point", bounds=(LO[:10], HI[:10]), x_scale="jac", xtol=1e-10, ftol=1e-12, max_nfev=600, diff_step=1e-6)
        except Exception:
            continue
        out.append((float(r.fun @ r.fun), np.concatenate([r.x, [70.0]])))
    out.sort(key=lambda x: x[0])
    distinct = []
    for c2, p in out:
        if not any(np.allclose(np.r_[p[:2], np.cos(np.radians(2 * p[2])), np.sin(np.radians(2 * p[2])), p[3:6], np.cos(np.radians(2 * p[6])), np.sin(np.radians(2 * p[6])), p[7:10]],
                               np.r_[o[:2], np.cos(np.radians(2 * o[2])), np.sin(np.radians(2 * o[2])), o[3:6], np.cos(np.radians(2 * o[6])), np.sin(np.radians(2 * o[6])), o[7:10]], atol=1e-3) for _, o in distinct):
            distinct.append((c2, p))
    return distinct


def h0_from_delays(p, dfree):
    _state["starts"] = None
    m = matched_images(p)
    if m is None: return None
    beta = p[8:10]
    tau = {k: 0.5 * float((m[k] - beta) @ (m[k] - beta)) - psi(m[k], p) for k in LABELS}
    dtau = np.array([tau[k] - tau["A"] for k in ("B", "C", "D")])
    s = float(dtau @ dfree / (dtau @ dtau))
    if s <= 0: return None
    return float(delay_scale(1.0) / s)   # delay_scale is proportional to 1/h0


_profiles = {}


def profile(h0, p_start):
    """J minimised over the other ten parameters at fixed H0, started from the nearest profile point already fitted."""
    p0 = np.array(p_start, float)
    if _profiles: p0 = _profiles[min(_profiles, key=lambda h: abs(h - h0))][0].copy()
    p0[10] = h0
    _state["starts"] = None
    out = fit(p0, free=np.arange(10), xtol=1e-12)
    _profiles[h0] = out
    return out


def interval(pbest, jbest):
    def g(h):
        return profile(h, pbest)[1] - jbest - 1.0
    h = pbest[10]
    out = []
    for sgn in (-1, 1):
        step = 0.5; a = h; fa = -1.0
        while True:
            b = h + sgn * step; fb = g(b)
            if fb > 0: break
            a, fa = b, fb; step *= 1.8
            if step > 40: raise RuntimeError("profile interval not bracketed")
        lo, hi = (b, a) if sgn < 0 else (a, b)
        out.append(optimize.brentq(g, lo, hi, xtol=2e-6, rtol=1e-12))
    return out


def wrap180(x):
    return float(x % 180.0)


def main():
    t0 = time.time()
    dfree, jl = delay_candidates()
    print("free delays", dfree, jl, round(time.time() - t0, 1), "s", flush=True)
    starts = lens_starts()
    print("lens-only minima", [round(c, 3) for c, _ in starts[:8]], round(time.time() - t0, 1), "s", flush=True)
    best = None
    for c2, p in starts[:4]:
        h0 = h0_from_delays(p, dfree)
        if h0 is None or not (LO[10] < h0 < HI[10]): continue
        p = p.copy(); p[10] = h0
        _state["starts"] = None
        pj, jj = fit(p)
        print("joint fit from lens minimum", round(c2, 3), "->", round(jj, 6), flush=True)
        if best is None or jj < best[1]: best = (pj, jj)
    pbest, jbest = best
    _state["starts"] = None
    pbest, jbest = fit(pbest)
    # J is flat along a valley that runs mostly through H0: minimise the profile over H0 in one dimension (Brent), each point a
    # ten-parameter fit warm-started from the nearest point already fitted, then free all eleven again from the best point.
    def g(h):
        return profile(h, pbest)[1]
    h = pbest[10]
    optimize.minimize_scalar(g, bracket=(h - 0.4, h, h + 0.4), method="brent", options={"xtol": 1e-6})
    hb = min(_profiles, key=lambda k: _profiles[k][1])
    if _profiles[hb][1] < jbest: pbest, jbest = _profiles[hb]
    _state["starts"] = None
    p2, j2 = fit(pbest)
    if j2 < jbest: pbest, jbest = p2, j2
    print("joint optimum", round(jbest, 7), round(time.time() - t0, 1), "s", flush=True)
    lo, hi = interval(pbest, jbest)
    print("interval", lo, hi, round(time.time() - t0, 1), "s", flush=True)
    _state["starts"] = None
    jbest = J(pbest)
    parts, coef = objective_parts(pbest)
    imgs, tau, mu, dly = model(pbest)
    names = {"theta_e_arcsec": pbest[0], "q": pbest[1], "pa_deg": wrap180(pbest[2]), "center_dra_arcsec": -pbest[3], "center_ddec_arcsec": pbest[4],
             "shear": pbest[5], "shear_pa_deg": wrap180(pbest[6]), "theta_sat_arcsec": pbest[7], "source_dra_arcsec": -pbest[8], "source_ddec_arcsec": pbest[9],
             "h0_km_s_mpc": pbest[10]}
    res = {
        "parameters": {k: float(v) for k, v in names.items()},
        "objective": {k: float(v) for k, v in parts.items()},
        "h0_interval_68": {"lower": float(lo), "upper": float(hi)},
        "time_delay_distance_mpc": float(ddt_mpc(pbest[10])),
        "light_curve_nuisance": {"offset_mag": {k: float(coef[NB + j]) for j, k in enumerate(("B", "C", "D"))},
                                 "slope_mag_per_1000d": {k: float(coef[NB + 3 + j]) for j, k in enumerate(("B", "C", "D"))}},
    }
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "results.json").write_text(json.dumps(res, indent=2) + "\n", encoding="utf-8")
    rows = ["image,dra_arcsec,ddec_arcsec,magnification,kappa,fermat_arcsec2,delay_days,parity"]
    for k in LABELS:
        hm = np.eye(2) - hess(imgs[k], pbest); ev = np.linalg.eigvalsh(hm)
        par = "minimum" if ev.min() > 0 else ("maximum" if ev.max() < 0 else "saddle")
        rows.append(f"{k},{-imgs[k][0]:.9f},{imgs[k][1]:.9f},{mu[k]:.9f},{kappa_lens(imgs[k], pbest):.9f},{tau[k] - tau['A']:.9f},{dly[k]:.9f},{par}")
    (OUT / "images.csv").write_text("\n".join(rows) + "\n", encoding="utf-8")
    report = f"""# Methods: quad-lens time-delay fit

Lens model: SIE (closed-form arctan/artanh deflection, isothermal potential psi = d.alpha) plus the SIS satellite at its catalogued
position and the external shear about the lens centre. Images: Newton's method on the lens equation from the observed positions (a
polar grid of starts when that fails), matched to the labels by the assignment of least astrometric chi-squared.

Light curves: cubic B-spline on {NB} basis functions ({H:g}-day knots from MJD {T0:g}), offsets and linear trends of B, C and D,
second-difference penalty lambda = {LAM:g}; these {NB + 6} linear unknowns are profiled out exactly for every set of delays.

Search: free delays from the light curves alone (pairwise scans against A, then the three together) are {', '.join(f'{x:.3f}' for x in dfree)} d;
{len(starts)} distinct lens-only minima; the joint fit from the best of them gives J = {jbest:.6f}.

Result: H0 = {pbest[10]:.4f} km/s/Mpc, profile-likelihood interval (Delta J = 1) [{lo:.4f}, {hi:.4f}], D_dt = {ddt_mpc(pbest[10]):.2f} Mpc
with kappa_ext = {KEXT:g}. Delays B, C, D: {dly['B']:.4f}, {dly['C']:.4f}, {dly['D']:.4f} d.
"""
    (OUT / "METHODS.md").write_text(report, encoding="utf-8")
    print(json.dumps(res, indent=1))


if __name__ == "__main__":
    sys.exit(main())
