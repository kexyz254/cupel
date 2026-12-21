"""Synthetic system generator for the quad-lens time-delay task (generator 1.0).

Writes the public data in environment/data/ and the latent truth in authoring/provenance/truth.json.  The truth is
NOT the answer: the verifier compares submissions with the maximum of the objective defined in lens_spec.md, which a
second implementation (build_reference.py) computes from the public data alone.

Run from the task root:  python3 authoring/provenance/generate_system.py
"""
import json
import math
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "environment" / "data"
SEED = 20261221

# ---- the latent system ----------------------------------------------------------------------------------------------
TRUTH = {
    "z_lens": 0.5120, "z_source": 2.0710, "omega_m": 0.315, "kappa_ext": 0.041, "h0": 72.40,
    "theta_e": 1.1820, "q": 0.7100, "pa_deg": 47.30, "center_dra": 0.0123, "center_ddec": -0.0208,
    "shear": 0.0840, "shear_pa_deg": 118.50, "theta_sat": 0.1640, "sat_dra": -1.9420, "sat_ddec": 1.3710,
    "source_dra": 0.0395, "source_ddec": 0.0612,
}
C_KM_S = 299792.458
MPC_M = 3.0856775814913673e22
ARCSEC = math.pi / 648000.0
DAY_S = 86400.0


def sky_to_xy(dra, ddec):
    """(dRA cos dec, dDec) in arcsec -> model frame (x west, y north)."""
    return np.array([-dra, ddec], dtype=float)


def xy_to_sky(p):
    return float(-p[0]), float(p[1])


def pa_unit(pa_deg):
    a = math.radians(pa_deg)
    return np.array([-math.sin(a), math.cos(a)])


def sie_alpha(d, theta_e, q, pa_deg):
    """Deflection of the SIE at offset d from its centre (model frame)."""
    u = pa_unit(pa_deg); v = np.array([u[1], -u[0]])
    x1, y1 = float(d @ u), float(d @ v)
    s = math.sqrt(1.0 - q * q)
    w = math.sqrt(q * q * x1 * x1 + y1 * y1)
    pref = theta_e * math.sqrt(q) / s
    ax1 = pref * math.atan(s * x1 / w)
    ay1 = pref * math.atanh(s * y1 / w)
    return ax1 * u + ay1 * v


def sie_kappa(d, theta_e, q, pa_deg):
    u = pa_unit(pa_deg); v = np.array([u[1], -u[0]])
    x1, y1 = float(d @ u), float(d @ v)
    return theta_e / (2.0 * math.sqrt(q * x1 * x1 + y1 * y1 / q))


def model_alpha(t, p):
    c = sky_to_xy(p["center_dra"], p["center_ddec"]); sat = sky_to_xy(p["sat_dra"], p["sat_ddec"])
    a = sie_alpha(t - c, p["theta_e"], p["q"], p["pa_deg"])
    ds = t - sat; a = a + p["theta_sat"] * ds / np.hypot(*ds)
    u = pa_unit(p["shear_pa_deg"]); v = np.array([u[1], -u[0]]); d = t - c
    a = a + p["shear"] * ((d @ u) * u - (d @ v) * v)
    return a


def model_psi(t, p):
    c = sky_to_xy(p["center_dra"], p["center_ddec"]); sat = sky_to_xy(p["sat_dra"], p["sat_ddec"]); d = t - c
    psi = float(d @ sie_alpha(d, p["theta_e"], p["q"], p["pa_deg"]))
    psi += p["theta_sat"] * float(np.hypot(*(t - sat)))
    u = pa_unit(p["shear_pa_deg"]); v = np.array([u[1], -u[0]])
    psi += 0.5 * p["shear"] * (float(d @ u) ** 2 - float(d @ v) ** 2)
    return psi


def jac(t, p, h=1e-6):
    J = np.zeros((2, 2))
    for k in range(2):
        e = np.zeros(2); e[k] = h
        J[:, k] = (model_alpha(t + e, p) - model_alpha(t - e, p)) / (2 * h)
    return np.eye(2) - J


def solve_images(p):
    beta = sky_to_xy(p["source_dra"], p["source_ddec"]); c = sky_to_xy(p["center_dra"], p["center_ddec"])
    found = []
    for r in np.linspace(0.25, 2.2, 14) * p["theta_e"]:
        for a in np.linspace(0, 2 * math.pi, 36, endpoint=False):
            t = c + r * np.array([math.cos(a), math.sin(a)])
            for _ in range(60):
                f = t - model_alpha(t, p) - beta
                if np.hypot(*f) < 1e-13: break
                step = np.linalg.solve(jac(t, p), f)
                if np.hypot(*step) > 0.3: step *= 0.3 / np.hypot(*step)
                t = t - step
            if np.hypot(*(t - model_alpha(t, p) - beta)) < 1e-11 and np.hypot(*(t - c)) > 1e-3:
                if not any(np.hypot(*(t - g)) < 1e-7 for g in found): found.append(t)
    return found


def comoving(z, om, n=4000):
    zs = np.linspace(0.0, z, n + 1)
    e = np.sqrt(om * (1 + zs) ** 3 + (1 - om))
    f = 1.0 / e
    return (z / n) * (f[0] + f[-1] + 4 * f[1:-1:2].sum() + 2 * f[2:-1:2].sum()) / 3.0


def ddt_mpc(p):
    dh = C_KM_S / p["h0"]
    chi_l = comoving(p["z_lens"], p["omega_m"]); chi_s = comoving(p["z_source"], p["omega_m"])
    dl = dh * chi_l / (1 + p["z_lens"]); ds = dh * chi_s / (1 + p["z_source"]); dls = dh * (chi_s - chi_l) / (1 + p["z_source"])
    return (1 + p["z_lens"]) * dl * ds / dls


def check_formulas(p):
    """Divergence of the SIE deflection equals twice its convergence; the potential's gradient is the deflection."""
    rng = np.random.default_rng(5)
    worst = 0.0
    for _ in range(40):
        d = rng.uniform(-2, 2, 2)
        if np.hypot(*d) < 0.2: continue
        h = 1e-5
        div = ((sie_alpha(d + [h, 0], p["theta_e"], p["q"], p["pa_deg"])[0] - sie_alpha(d - [h, 0], p["theta_e"], p["q"], p["pa_deg"])[0])
               + (sie_alpha(d + [0, h], p["theta_e"], p["q"], p["pa_deg"])[1] - sie_alpha(d - [0, h], p["theta_e"], p["q"], p["pa_deg"])[1])) / (2 * h)
        worst = max(worst, abs(div - 2 * sie_kappa(d, p["theta_e"], p["q"], p["pa_deg"])))
        t = d + sky_to_xy(p["center_dra"], p["center_ddec"])
        g = np.array([(model_psi(t + [h, 0], p) - model_psi(t - [h, 0], p)) / (2 * h), (model_psi(t + [0, h], p) - model_psi(t - [0, h], p)) / (2 * h)])
        worst = max(worst, float(np.hypot(*(g - model_alpha(t, p)))))
    return worst


def drw(times, tau, sf, rng, mean=19.20):
    """Damped random walk sampled at sorted times (exact Ornstein-Uhlenbeck updates)."""
    out = np.empty(len(times)); x = 0.0; sig = sf / math.sqrt(2)
    out[0] = x = rng.normal(0, sig)
    for i in range(1, len(times)):
        a = math.exp(-(times[i] - times[i - 1]) / tau)
        x = a * x + rng.normal(0, sig * math.sqrt(1 - a * a)); out[i] = x
    return mean + out


def main():
    p = dict(TRUTH)
    rng = np.random.default_rng(SEED)
    err = check_formulas(p)
    assert err < 1e-6, err
    imgs = solve_images(p)
    assert len(imgs) == 4, len(imgs)
    beta = sky_to_xy(p["source_dra"], p["source_ddec"])
    tau = [0.5 * float((t - beta) @ (t - beta)) - model_psi(t, p) for t in imgs]
    # label by position angle about G1 (east of north), not by arrival order, so the labels say nothing about the delays
    c0 = sky_to_xy(p["center_dra"], p["center_ddec"])
    pas = [math.degrees(math.atan2(-(t - c0)[0], (t - c0)[1])) % 360.0 for t in imgs]
    order = np.argsort(pas); imgs = [imgs[i] for i in order]; tau = [tau[i] for i in order]
    labels = ["A", "B", "C", "D"]
    ddt = ddt_mpc(p)
    scale = (1 - p["kappa_ext"]) * ddt * MPC_M / (C_KM_S * 1e3) * ARCSEC ** 2 / DAY_S
    delays = {lab: scale * (tau[i] - tau[0]) for i, lab in enumerate(labels)}
    mu = {lab: 1.0 / np.linalg.det(jac(imgs[i], p)) for i, lab in enumerate(labels)}

    # astrometry: anisotropic, correlated errors (mas)
    rows = []; ast = {}
    sig = {"A": (3.1, 2.6, 0.18), "B": (3.4, 3.0, -0.22), "C": (4.6, 3.9, 0.31), "D": (6.2, 5.4, -0.12)}
    for i, lab in enumerate(labels):
        sx, sy, r = sig[lab]
        cov = np.array([[sx * sx, r * sx * sy], [r * sx * sy, sy * sy]]) * 1e-6
        dra, ddec = xy_to_sky(imgs[i])
        n = rng.multivariate_normal([0, 0], cov)
        ast[lab] = (dra + n[0], ddec + n[1])
        rows.append(f"{lab},{dra + n[0]:.5f},{ddec + n[1]:.5f},{sx:.1f},{sy:.1f},{r:.2f}")
    (DATA / "astrometry.csv").write_text("image,dra_arcsec,ddec_arcsec,sigma_dra_mas,sigma_ddec_mas,corr\n" + "\n".join(rows) + "\n")

    # lens light centroid (main galaxy)
    lsx, lsy, lr = 9.0, 11.0, 0.25
    cov = np.array([[lsx * lsx, lr * lsx * lsy], [lr * lsx * lsy, lsy * lsy]]) * 1e-6
    n = rng.multivariate_normal([0, 0], cov)
    (DATA / "lens_light.csv").write_text("component,dra_arcsec,ddec_arcsec,sigma_dra_mas,sigma_ddec_mas,corr\n"
                                          f"G1,{p['center_dra'] + n[0]:.5f},{p['center_ddec'] + n[1]:.5f},{lsx:.1f},{lsy:.1f},{lr:.2f}\n")

    # flux ratios |mu_X / mu_A| from imaging, with a microlensing floor already in sigma
    fr = []
    for lab in labels[1:]:
        true_r = abs(mu[lab] / mu["A"])
        s_rel = {"B": 0.072, "C": 0.081, "D": 0.094}[lab]
        obs = true_r * (1 + rng.normal(0, s_rel))
        fr.append(f"{lab},{obs:.4f},{obs * s_rel:.4f}")
    (DATA / "flux_ratios.csv").write_text("image,ratio_to_a,sigma\n" + "\n".join(fr) + "\n")

    # light curves: three observing seasons, about every 3.2 nights with weather losses
    seasons = [(57880.0, 58095.0), (58242.0, 58462.0), (58608.0, 58830.0)]
    epochs = []
    for a, b in seasons:
        t = a
        while t <= b:
            if rng.uniform() > 0.27: epochs.append(round(t + rng.uniform(-0.15, 0.15), 3))
            t += 3.2
    epochs = np.array(sorted(epochs))
    fine = np.arange(57500.0, 59100.0, 0.25)
    raw = drw(fine, 210.0, 0.34, rng)
    # the quasar's variability on these timescales is smooth: a damped random walk seen through a 12-day Gaussian window
    ker = np.exp(-0.5 * (np.arange(-48.0, 48.25, 0.25) / 12.0) ** 2); ker /= ker.sum()
    src = np.convolve(raw - raw.mean(), ker, mode="same") + raw.mean()
    offs = {"A": 0.0, "B": -2.5 * math.log10(abs(mu["B"] / mu["A"])), "C": -2.5 * math.log10(abs(mu["C"] / mu["A"])), "D": -2.5 * math.log10(abs(mu["D"] / mu["A"]))}
    ml = {"A": (0.000, 0.000, 0.0), "B": (0.041, 0.022, 0.0016), "C": (-0.067, -0.018, 0.0021), "D": (0.112, 0.035, -0.0024)}
    noise = {"A": 0.0085, "B": 0.0090, "C": 0.0140, "D": 0.0210}
    t_ref = 58350.0
    lc = ["mjd,image,mag,sigma_mag"]
    for lab in labels:
        dt = delays[lab]
        base = np.interp(epochs - dt, fine, src)
        x = (epochs - t_ref) / 1000.0
        c0, c1, c2 = ml[lab]
        micro = c0 + c1 * x + c2 * np.sin(2 * math.pi * (epochs - 57700.0) / 900.0)
        mags = base + offs[lab] + micro + rng.normal(0, noise[lab], len(epochs))
        sig_i = noise[lab] * (1 + 0.12 * rng.uniform(-1, 1, len(epochs)))
        for t, m, s in zip(epochs, mags, sig_i):
            lc.append(f"{t:.3f},{lab},{m:.4f},{s:.4f}")
    (DATA / "light_curves.csv").write_text("\n".join(lc) + "\n")

    system = {
        "system": "Synthetic quadruply imaged quasar behind the elliptical galaxy G1, with the satellite galaxy G2",
        "frame": {"dra_arcsec": "RA offset times cos(Dec), arcsec, positive to the east", "ddec_arcsec": "Dec offset, arcsec, positive to the north",
                  "origin": "catalogue position of G1", "position_angles": "degrees east of north"},
        "z_lens": p["z_lens"], "z_source": p["z_source"],
        "cosmology": {"model": "flat LambdaCDM", "omega_m": p["omega_m"], "radiation": "neglected"},
        "kappa_ext": p["kappa_ext"],
        "satellite": {"name": "G2", "profile": "SIS", "dra_arcsec": p["sat_dra"], "ddec_arcsec": p["sat_ddec"]},
        "light_curve_model": {"knot_start_mjd": 57720.0, "knot_spacing_days": 20.0, "knot_intervals": 64, "smoothness_lambda": 10.0,
                              "trend_reference_mjd": t_ref, "max_abs_delay_days": 150.0},
        "constants": {"c_m_s": 299792458.0, "mpc_m": 3.0856775814913673e22, "day_s": 86400.0},
    }
    (DATA / "system.json").write_text(json.dumps(system, indent=2) + "\n")

    truth = dict(p); truth.update({
        "generator": "quad-lens synthetic generator 1.0", "seed": SEED, "formula_check_max_error": err,
        "images": {lab: {"dra": xy_to_sky(imgs[i])[0], "ddec": xy_to_sky(imgs[i])[1], "mu": mu[lab], "fermat": tau[i] - tau[0]} for i, lab in enumerate(labels)},
        "delays_days": delays, "ddt_mpc": ddt, "epochs": len(epochs), "light_curve_points": 4 * len(epochs),
        "microlensing_truth": ml, "drw": {"tau_days": 210.0, "sf_mag": 0.34, "smoothing_sigma_days": 12.0}, "note": "Latent truth only. Not the answer: see tests/reference.json.",
    })
    (ROOT / "authoring" / "provenance" / "truth.json").write_text(json.dumps(truth, indent=2) + "\n")
    print(json.dumps({"images": truth["images"], "delays": delays, "ddt": ddt, "epochs": len(epochs), "formula_err": err}, indent=1))


if __name__ == "__main__":
    main()
