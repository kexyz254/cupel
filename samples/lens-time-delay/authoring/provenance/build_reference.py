"""Second implementation: builds tests/reference.json from the public data alone.

It shares no code with solution/: the SIE deflection is the complex hypergeometric series of the elliptical power law at
slope 1 (instead of the arctan/artanh form), the Hessian a five-point stencil, the images come from a triangle-mapping
search polished by Newton steps, the light-curve basis is a hand-written Cox-de Boor recursion, the profiled linear
problem is solved through its normal equations by Cholesky, the comoving distances by 400-node Gauss-Legendre
quadrature, the lens is fitted in ellipticity and shear components (e1, e2, g1, g2) with MINPACK Levenberg-Marquardt,
and the profile-likelihood interval by bisection.  The labels are matched by the Hungarian assignment.

Run from the task root:  python3 authoring/provenance/build_reference.py   (about 15 minutes on one core)
"""
import csv
import json
import math
import sys
from pathlib import Path

import numpy as np
from scipy import linalg, optimize

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "environment" / "data"
OUTF = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "tests" / "reference.json"

LAB = ["A", "B", "C", "D"]
rows = lambda n: list(csv.DictReader(open(DATA / n, newline="", encoding="utf-8")))
S = json.loads((DATA / "system.json").read_text(encoding="utf-8"))
ast = {r["image"]: r for r in rows("astrometry.csv")}
g1row = rows("lens_light.csv")[0]
flux = {r["image"]: (float(r["ratio_to_a"]), float(r["sigma"])) for r in rows("flux_ratios.csv")}
lcr = rows("light_curves.csv")


def covm(sx, sy, r):
    sx, sy = float(sx) * 1e-3, float(sy) * 1e-3
    return np.array([[sx * sx, float(r) * sx * sy], [float(r) * sx * sy, sy * sy]])


# model frame: x = -dRA cos(dec) (west), y = dDec (north)
OB = np.array([[-float(ast[k]["dra_arcsec"]), float(ast[k]["ddec_arcsec"])] for k in LAB])
CI = [np.linalg.inv(covm(ast[k]["sigma_dra_mas"], ast[k]["sigma_ddec_mas"], ast[k]["corr"])) for k in LAB]
GO = np.array([-float(g1row["dra_arcsec"]), float(g1row["ddec_arcsec"])])
GI = np.linalg.inv(covm(g1row["sigma_dra_mas"], g1row["sigma_ddec_mas"], g1row["corr"]))
SATP = np.array([-S["satellite"]["dra_arcsec"], S["satellite"]["ddec_arcsec"]])
cst = S["constants"]; lm = S["light_curve_model"]
zl, zs, om, kext = S["z_lens"], S["z_source"], S["cosmology"]["omega_m"], S["kappa_ext"]

# ---- cosmology: Gauss-Legendre ---------------------------------------------------------------------------------------
GLX, GLW = np.polynomial.legendre.leggauss(400)


def comov(a, b):
    z = 0.5 * (b - a) * GLX + 0.5 * (b + a)
    return 0.5 * (b - a) * float(np.sum(GLW / np.sqrt(om * (1 + z) ** 3 + (1 - om))))


XL, XLS = comov(0, zl), comov(zl, zs)
XS = XL + XLS


def ddt(h0):
    dh = cst["c_m_s"] / 1000.0 / h0
    return (1 + zl) * (dh * XL / (1 + zl)) * (dh * XS / (1 + zs)) / (dh * XLS / (1 + zs))


def dscale(h0):
    return (1 - kext) * ddt(h0) * cst["mpc_m"] / cst["c_m_s"] * (math.pi / 648000.0) ** 2 / cst["day_s"]


# ---- lens: parameters r = (te, e1, e2, cx, cy, g1, g2, ts, bx, by, h0) in the model frame ------------------------------
def ell(r):
    e = math.hypot(r[1], r[2]); q = (1 - e) / (1 + e); phi = 0.5 * math.atan2(r[2], r[1])   # phi: major axis from +x
    return q, phi


def sie_complex(dx, dy, te, q, phi):
    """Tessore & Metcalf (2015) series for slope t = 1, rotated into the major-axis frame and back."""
    c, s = math.cos(phi), math.sin(phi)
    x = c * dx + s * dy; y = -s * dx + c * dy
    b = te * math.sqrt(q)
    zz = complex(q * x, y); R = abs(zz); eip = zz / R
    f = (1 - q) / (1 + q); w = -f * eip * eip
    tot = 0j; term = 1 + 0j
    for n in range(60):
        tot += term / (2 * n + 1); term *= w
        if abs(term) < 1e-19: break
    a = 2 * b / (1 + q) * eip * tot
    ax, ay = a.real, a.imag
    return np.array([c * ax - s * ay, s * ax + c * ay])


def defl(t, r):
    q, phi = ell(r); d = t - r[3:5]
    a = sie_complex(d[0], d[1], r[0], q, phi)
    ds = t - SATP; a = a + r[7] * ds / math.hypot(*ds)
    g1, g2 = r[5], r[6]
    return a + np.array([g1 * d[0] + g2 * d[1], g2 * d[0] - g1 * d[1]])


def pot(t, r):
    q, phi = ell(r); d = t - r[3:5]
    val = float(d @ sie_complex(d[0], d[1], r[0], q, phi))     # degree-one homogeneous: psi = d . alpha
    val += r[7] * math.hypot(*(t - SATP))
    g1, g2 = r[5], r[6]
    return val + 0.5 * g1 * (d[0] ** 2 - d[1] ** 2) + g2 * d[0] * d[1]


def hes(t, r, h=4e-4):
    M = np.zeros((2, 2))
    for k in range(2):
        e = np.zeros(2); e[k] = h
        M[:, k] = (-defl(t + 2 * e, r) + 8 * defl(t + e, r) - 8 * defl(t - e, r) + defl(t - 2 * e, r)) / (12 * h)
    return 0.5 * (M + M.T)


def polish(t, beta, r):
    for _ in range(80):
        f = t - defl(t, r) - beta
        if math.hypot(*f) < 1e-13: return t
        st = np.linalg.solve(np.eye(2) - hes(t, r), f)
        n = math.hypot(*st)
        if n > 0.2: st *= 0.2 / n
        t = t - st
    f = t - defl(t, r) - beta
    return t if math.hypot(*f) < 1e-10 else None


def triangle_images(r):
    """All images: map a polar mesh through the lens equation and keep the triangles whose image contains the source."""
    beta = r[8:10]; c = r[3:5]
    rad = np.linspace(0.08, 3.0, 150) * r[0]; ang = np.linspace(0, 2 * math.pi, 361)
    P = np.array([[c + rr * np.array([math.cos(a), math.sin(a)]) for a in ang] for rr in rad])
    Q = np.array([[P[i, j] - defl(P[i, j], r) for j in range(len(ang))] for i in range(len(rad))])
    cands = []
    for i in range(len(rad) - 1):
        for j in range(len(ang) - 1):
            for tri in (((i, j), (i + 1, j), (i, j + 1)), ((i + 1, j + 1), (i, j + 1), (i + 1, j))):
                a, b, cc = (Q[k] for k in tri)
                m = np.array([b - a, cc - a]).T
                try: l = np.linalg.solve(m, beta - a)
                except np.linalg.LinAlgError: continue
                if l[0] >= -1e-9 and l[1] >= -1e-9 and l[0] + l[1] <= 1 + 1e-9:
                    pa, pb, pc = (P[k] for k in tri)
                    cands.append(pa + l[0] * (pb - pa) + l[1] * (pc - pa))
    out = []
    for t0 in cands:
        t = polish(np.array(t0), beta, r)
        if t is not None and math.hypot(*(t - c)) > 1e-3 and not any(math.hypot(*(t - o)) < 1e-7 for o in out): out.append(t)
    return out


TRACK = {"imgs": None}


def images(r):
    beta = r[8:10]; c = r[3:5]
    seeds = list(TRACK["imgs"]) if TRACK["imgs"] is not None else []
    out = []
    for t0 in seeds + list(OB):
        if len(out) == 4: break
        t = polish(np.array(t0, float), beta, r)
        if t is not None and math.hypot(*(t - c)) > 1e-3 and not any(math.hypot(*(t - o)) < 1e-7 for o in out): out.append(t)
    if len(out) < 4: out = triangle_images(r)
    if len(out) < 4: return None
    cost = np.array([[float((OB[i] - t) @ CI[i] @ (OB[i] - t)) for t in out] for i in range(4)])
    rowi, coli = optimize.linear_sum_assignment(cost)
    return [out[coli[list(rowi).index(i)]] for i in range(4)]


# ---- light curves: Cox-de Boor ----------------------------------------------------------------------------------------
T0, H, K, LAMB, TREF, DMAX = lm["knot_start_mjd"], lm["knot_spacing_days"], lm["knot_intervals"], lm["smoothness_lambda"], lm["trend_reference_mjd"], lm["max_abs_delay_days"]
KN = T0 + H * np.arange(-3, K + 4)
NBAS = K + 3
LT = np.array([float(x["mjd"]) for x in lcr]); LM = np.array([float(x["mag"]) for x in lcr]); LS = np.array([float(x["sigma_mag"]) for x in lcr])
LI = np.array([LAB.index(x["image"]) for x in lcr])


def basis(x):
    """Cubic B-spline basis on the knots KN (degree raised from piecewise constants)."""
    n0 = len(KN) - 1
    Bm = ((KN[None, :-1] <= x[:, None]) & (x[:, None] < KN[None, 1:])).astype(float)
    for d in range(1, 4):
        nb = n0 - d
        left = (x[:, None] - KN[None, :nb]) / (KN[None, d:d + nb] - KN[None, :nb])
        right = (KN[None, d + 1:d + 1 + nb] - x[:, None]) / (KN[None, d + 1:d + 1 + nb] - KN[None, 1:1 + nb])
        Bm = left * Bm[:, :nb] + right * Bm[:, 1:nb + 1]
    return Bm


DD = np.diff(np.eye(NBAS), n=2, axis=0)
PENM = LAMB * (DD.T @ DD)


def lc_profile(dl, use=(0, 1, 2, 3)):
    sel = np.isin(LI, use)
    t, m, s, ii = LT[sel], LM[sel], LS[sel], LI[sel]
    sh = np.array([0.0, dl[0], dl[1], dl[2]])[ii]
    x = t - sh
    if x.min() < T0 or x.max() > T0 + K * H: return None
    Bm = basis(x)
    E = np.zeros((len(t), 6))
    for j in (1, 2, 3):
        E[ii == j, j - 1] = 1.0; E[ii == j, j + 2] = (t[ii == j] - TREF) / 1000.0
    keep = [j - 1 for j in (1, 2, 3) if j in use] + [j + 2 for j in (1, 2, 3) if j in use]   # nuisance columns of the images used
    X = np.hstack([Bm, E[:, keep]]); wgt = 1.0 / s ** 2
    N = X.T @ (X * wgt[:, None]); N[:NBAS, :NBAS] += PENM
    rhs = X.T @ (m * wgt)
    cf = linalg.cho_solve(linalg.cho_factor(N), rhs)
    res = (m - X @ cf) / s
    pen = math.sqrt(LAMB) * (DD @ cf[:NBAS])
    return cf, np.concatenate([res, pen])


# ---- objective --------------------------------------------------------------------------------------------------------
NRES = 8 + 2 + 3 + len(lcr) + NBAS - 2


def evaluate(r):
    im = images(r)
    if im is None: return None
    beta = r[8:10]
    tau = [0.5 * float((t - beta) @ (t - beta)) - pot(t, r) for t in im]
    mu = [1.0 / float(np.linalg.det(np.eye(2) - hes(t, r))) for t in im]
    sc = dscale(r[10])
    dl = [sc * (tau[i] - tau[0]) for i in range(4)]
    return im, tau, mu, dl


def resid(r):
    r = np.asarray(r, float)
    if not (0.3 < r[0] < 2.5 and math.hypot(r[1], r[2]) < 0.55 and 30 < r[10] < 150 and r[7] >= 0): return np.full(NRES, 1e3)
    ev = evaluate(r)
    if ev is None: return np.full(NRES, 1e3)
    im, tau, mu, dl = ev
    if max(abs(x) for x in dl) > DMAX: return np.full(NRES, 1e3)
    lc = lc_profile(dl[1:])
    if lc is None: return np.full(NRES, 1e3)
    TRACK["imgs"] = im
    out = []
    for i in range(4):
        Lc = np.linalg.cholesky(CI[i]); out.append(Lc.T @ (OB[i] - im[i]))
    out.append(np.linalg.cholesky(GI).T @ (GO - r[3:5]))
    out.append(np.array([(flux[LAB[i]][0] - abs(mu[i] / mu[0])) / flux[LAB[i]][1] for i in (1, 2, 3)]))
    out.append(lc[1])
    return np.concatenate(out)


def jtot(r):
    v = resid(r); return float(v @ v)


def lm_fit(r0, free=None):
    r0 = np.asarray(r0, float); free = np.arange(11) if free is None else np.asarray(free)
    def f(x):
        r = r0.copy(); r[free] = x; return resid(r)
    sol = optimize.least_squares(f, r0[free], method="lm", x_scale="jac", xtol=1e-13, ftol=1e-15, gtol=1e-15, max_nfev=20000, diff_step=3e-7)
    r = r0.copy(); r[free] = sol.x
    # Levenberg-Marquardt again from there with a larger difference step, to be sure the minimum is a minimum
    TRACK["imgs"] = None
    sol = optimize.least_squares(f, r[free], method="lm", x_scale="jac", xtol=1e-14, ftol=1e-15, gtol=1e-15, max_nfev=20000, diff_step=1e-6)
    r = r0.copy(); r[free] = sol.x
    return r, float(sol.fun @ sol.fun)


# ---- search -----------------------------------------------------------------------------------------------------------
def free_delays():
    """The light curves alone: a coarse grid over all three delays (3-day steps near each pairwise optimum), then Powell."""
    pair = {}
    for j in (1, 2, 3):
        best = None
        for d in np.arange(-DMAX + 2, DMAX - 1, 2.0):
            dl = [0.0, 0.0, 0.0]; dl[j - 1] = d
            p = lc_profile(dl, (0, j))
            if p is None: continue
            v = float(p[1] @ p[1])
            if best is None or v < best[1]: best = (d, v)
        pair[j] = best[0]
    f = lambda x: (lambda p: 1e12 if p is None else float(p[1] @ p[1]))(lc_profile(list(x)))
    grid = [np.array([pair[1] + a, pair[2] + b, pair[3] + c]) for a in (-3, 0, 3) for b in (-3, 0, 3) for c in (-3, 0, 3)]
    start = min(grid, key=f)
    sol = optimize.minimize(f, start, method="Powell", options={"xtol": 1e-8, "ftol": 1e-12, "maxiter": 20000})
    return sol.x


def lens_res(r):
    im = images(r)
    if im is None: return np.full(13, 1e3)
    TRACK["imgs"] = im
    mu = [1.0 / float(np.linalg.det(np.eye(2) - hes(t, r))) for t in im]
    out = [np.linalg.cholesky(CI[i]).T @ (OB[i] - im[i]) for i in range(4)] + [np.linalg.cholesky(GI).T @ (GO - r[3:5])]
    out.append(np.array([(flux[LAB[i]][0] - abs(mu[i] / mu[0])) / flux[LAB[i]][1] for i in (1, 2, 3)]))
    return np.concatenate(out)


def lens_minima():
    rng = np.random.default_rng(7)
    te0 = float(np.mean(np.hypot(*(OB - GO).T)))
    found = []
    for k in range(40):
        r = np.array([te0 * rng.uniform(0.9, 1.1), rng.uniform(-0.3, 0.3), rng.uniform(-0.3, 0.3), GO[0], GO[1], rng.uniform(-0.1, 0.1), rng.uniform(-0.1, 0.1),
                      rng.uniform(0.0, 0.3), GO[0] + rng.uniform(-0.1, 0.1), GO[1] + rng.uniform(-0.1, 0.1), 70.0])
        TRACK["imgs"] = None
        try:
            sol = optimize.least_squares(lambda x: lens_res(np.r_[x, 70.0]), r[:10], method="lm", x_scale="jac", xtol=1e-11, ftol=1e-13, max_nfev=3000, diff_step=1e-6)
        except Exception:
            continue
        c2 = float(sol.fun @ sol.fun)
        if c2 < 1e5: found.append((c2, np.r_[sol.x, 70.0]))
    found.sort(key=lambda x: x[0])
    uniq = []
    for c2, r in found:
        if not any(np.allclose(r[:10], o[:10], atol=2e-3) for _, o in uniq): uniq.append((c2, r))
    return uniq


def h0_guess(r, dfree):
    TRACK["imgs"] = None
    ev = evaluate(np.r_[r[:10], 70.0])
    if ev is None: return None
    im, tau, mu, dl = ev
    dt = np.array([tau[i] - tau[0] for i in (1, 2, 3)])
    s = float(dt @ dfree / (dt @ dt))
    return dscale(1.0) / s if s > 0 else None


PROF = {}


def prof(h0, r):
    r = np.array(r, float)
    if PROF:
        near = min(PROF, key=lambda h: abs(h - h0)); r = PROF[near][0].copy()
    r[10] = h0
    TRACK["imgs"] = None
    rr, jj = lm_fit(r, free=np.arange(10))
    PROF[h0] = (rr, jj)
    return jj


def bisect_edge(r, jmin, sgn):
    h = r[10]; step = 0.5
    a = h
    while True:
        b = h + sgn * step
        if prof(b, r) - jmin - 1 > 0: break
        a = b; step *= 2
    lo, hi = sorted((a, b))
    flo = prof(lo, r) - jmin - 1
    for _ in range(60):
        mid = 0.5 * (lo + hi); fm = prof(mid, r) - jmin - 1
        if (fm > 0) == (flo > 0): lo, flo = mid, fm
        else: hi = mid
        if hi - lo < 2e-7: break
    return 0.5 * (lo + hi)


def to_named(r):
    q, phi = ell(r)
    pa = (math.degrees(phi) - 90.0) % 180.0
    g = math.hypot(r[5], r[6]); gphi = 0.5 * math.atan2(r[6], r[5]); gpa = (math.degrees(gphi) - 90.0) % 180.0
    return {"theta_e_arcsec": r[0], "q": q, "pa_deg": pa, "center_dra_arcsec": -r[3], "center_ddec_arcsec": r[4], "shear": g, "shear_pa_deg": gpa,
            "theta_sat_arcsec": r[7], "source_dra_arcsec": -r[8], "source_ddec_arcsec": r[9], "h0_km_s_mpc": r[10]}


def main():
    dfree = free_delays()
    print("free delays", dfree, flush=True)
    mins = lens_minima()
    print("lens minima", [round(c, 4) for c, _ in mins[:6]], flush=True)
    best = None
    for c2, r in mins[:5]:
        h0 = h0_guess(r, dfree)
        if h0 is None or not 30 < h0 < 150: continue
        r = r.copy(); r[10] = h0
        TRACK["imgs"] = None
        rr, jj = lm_fit(r)
        print("joint", round(c2, 4), "->", round(jj, 7), flush=True)
        if best is None or jj < best[1]: best = (rr, jj)
    r, jmin = best
    TRACK["imgs"] = None
    r, jmin = lm_fit(r)
    # the flat valley: golden-section search of the profile over H0 (warm-started fits), then all eleven free again
    gr = (math.sqrt(5) - 1) / 2; a, b = r[10] - 0.5, r[10] + 0.5
    c1, c2 = b - gr * (b - a), a + gr * (b - a); f1, f2 = prof(c1, r), prof(c2, r)
    while b - a > 2e-6:
        if f1 < f2: b, c2, f2 = c2, c1, f1; c1 = b - gr * (b - a); f1 = prof(c1, r)
        else: a, c1, f1 = c1, c2, f2; c2 = a + gr * (b - a); f2 = prof(c2, r)
    hb = min(PROF, key=lambda k: PROF[k][1])
    if PROF[hb][1] < jmin: r, jmin = PROF[hb][0].copy(), PROF[hb][1]
    TRACK["imgs"] = None
    r2, j2 = lm_fit(r)
    if j2 < jmin: r, jmin = r2, j2
    lo = bisect_edge(r, jmin, -1); hi = bisect_edge(r, jmin, +1)
    TRACK["imgs"] = None
    jmin = jtot(r)
    im, tau, mu, dl = evaluate(r)
    lc = lc_profile(dl[1:])
    cf = lc[0]
    v = resid(r)
    parts = {"astrometry": float(v[:8] @ v[:8]), "centroid": float(v[8:10] @ v[8:10]), "flux_ratios": float(v[10:13] @ v[10:13]), "light_curves": float(v[13:] @ v[13:])}
    parts["total"] = sum(parts.values())
    imgs = {}
    for i, k in enumerate(LAB):
        hm = np.eye(2) - hes(im[i], r); ev = np.linalg.eigvalsh(hm)
        q, phi = ell(r); c, s = math.cos(phi), math.sin(phi); d = im[i] - r[3:5]
        x = c * d[0] + s * d[1]; y = -s * d[0] + c * d[1]
        kap = r[0] * math.sqrt(q) / (2 * math.sqrt(q * q * x * x + y * y)) + r[7] / (2 * math.hypot(*(im[i] - SATP)))
        imgs[k] = {"dra_arcsec": -im[i][0], "ddec_arcsec": im[i][1], "magnification": mu[i], "kappa": kap, "fermat_arcsec2": tau[i] - tau[0], "delay_days": dl[i],
                   "parity": "minimum" if ev.min() > 0 else ("maximum" if ev.max() < 0 else "saddle")}
    ref = {"parameters": to_named(r), "objective": parts, "h0_interval_68": {"lower": lo, "upper": hi}, "time_delay_distance_mpc": ddt(r[10]),
           "light_curve_nuisance": {"offset_mag": {k: float(cf[NBAS + j]) for j, k in enumerate("BCD")}, "slope_mag_per_1000d": {k: float(cf[NBAS + 3 + j]) for j, k in enumerate("BCD")}},
           "images": imgs, "free_delays_days": {k: float(dfree[j]) for j, k in enumerate("BCD")},
           "built_by": "authoring/provenance/build_reference.py (second implementation)"}
    OUTF.write_text(json.dumps(ref, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"parameters": ref["parameters"], "objective": parts, "interval": [lo, hi]}, indent=1))


if __name__ == "__main__":
    main()
