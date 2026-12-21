"""Offline verifier.  Reads /app/results.json, /app/images.csv and /app/METHODS.md, applies the file rules of section 5 of
lens_spec.md and compares every reported number with tests/reference.json (the global minimum of the objective, computed by a
second implementation from the public data).  Two values are also checked against the submission itself: the time-delay distance
against the submitted H0, and each delay against the submitted Fermat potential difference.  METHODS.md is only checked for presence."""

import csv
import io
import json
import math
import os
import re
import stat
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent
REF = json.loads((ROOT / "reference.json").read_text(encoding="utf-8"))
APP = Path(os.environ.get("LENS_APP", "/app"))
MAX_BYTES = 1048576
NUM_RE = re.compile(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?")
LABELS = ("A", "B", "C", "D")
PARAMS = ("theta_e_arcsec", "q", "pa_deg", "center_dra_arcsec", "center_ddec_arcsec", "shear", "shear_pa_deg", "theta_sat_arcsec",
          "source_dra_arcsec", "source_ddec_arcsec", "h0_km_s_mpc")
PARTS = ("total", "astrometry", "centroid", "flux_ratios", "light_curves")
HEADER = "image,dra_arcsec,ddec_arcsec,magnification,kappa,fermat_arcsec2,delay_days,parity"
PARITIES = ("minimum", "saddle", "maximum")

# Absolute-error allowances (authoring/evidence/implementation_comparison.json gives each one's ratio to the difference of the two
# implementations, and authoring/evidence/local_runs.json the controls each one rejects).
TOL = {
    "theta_e_arcsec": None, "q": None, "pa_deg": None, "center_dra_arcsec": None, "center_ddec_arcsec": None, "shear": None,
    "shear_pa_deg": None, "theta_sat_arcsec": None, "source_dra_arcsec": None, "source_ddec_arcsec": None, "h0_km_s_mpc": None,
    "objective.total": None, "objective.astrometry": None, "objective.centroid": None, "objective.flux_ratios": None,
    "objective.light_curves": None, "interval": None, "ddt_mpc": None, "offset_mag": None, "slope_mag_per_1000d": None,
    "position_arcsec": None, "magnification_rel": None, "kappa": None, "fermat_rel": None, "delay_days": None,
    "ddt_self_rel": 1e-6, "delay_self_days": 1e-4,
}
TOL.update(json.loads((ROOT / "tolerances.json").read_text(encoding="utf-8")))

SYSTEM = {"z_lens": 0.512, "z_source": 2.071, "omega_m": 0.315, "kappa_ext": 0.041, "c_m_s": 299792458.0, "mpc_m": 3.0856775814913673e22, "day_s": 86400.0}


# ---- file rules -------------------------------------------------------------------------------------------------------
def read_text(name):
    path = APP / name
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except OSError as e:
        pytest.fail(f"{path} cannot be opened as a regular file: {e.strerror}", pytrace=False)
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode): pytest.fail(f"{path} is not a regular file", pytrace=False)
        if st.st_size >= MAX_BYTES: pytest.fail(f"{path} is {st.st_size} bytes; it must be smaller than {MAX_BYTES}", pytrace=False)
        data = b""
        while True:
            chunk = os.read(fd, 65536)
            if not chunk: break
            data += chunk
            if len(data) >= MAX_BYTES: pytest.fail(f"{path} is too large", pytrace=False)
    finally:
        os.close(fd)
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        pytest.fail(f"{path} is not UTF-8", pytrace=False)


def _pairs(pairs):
    keys = [k for k, _ in pairs]
    if len(keys) != len(set(keys)): raise ValueError("a key occurs more than once: " + ", ".join(sorted({k for k in keys if keys.count(k) > 1})))
    return dict(pairs)


def _no_constant(name):
    raise ValueError(f"{name} is not a finite number")


def _shape(obj, spec, where):
    if isinstance(spec, dict):
        if not isinstance(obj, dict): raise ValueError(f"{where} must be an object")
        if set(obj) != set(spec): raise ValueError(f"{where} must have exactly the keys {sorted(spec)}; it has {sorted(obj)}")
        for k, s in spec.items(): _shape(obj[k], s, f"{where}.{k}")
    else:
        if isinstance(obj, bool) or not isinstance(obj, (int, float)) or not math.isfinite(obj): raise ValueError(f"{where} must be a finite number")


SHAPE = {"parameters": {k: None for k in PARAMS}, "objective": {k: None for k in PARTS}, "h0_interval_68": {"lower": None, "upper": None},
         "time_delay_distance_mpc": None, "light_curve_nuisance": {"offset_mag": {"B": None, "C": None, "D": None}, "slope_mag_per_1000d": {"B": None, "C": None, "D": None}}}


_cache = {}


def results():
    if "results" not in _cache:
        text = read_text("results.json")
        try:
            obj = json.loads(text, object_pairs_hook=_pairs, parse_constant=_no_constant)
            _shape(obj, SHAPE, "results.json")
        except ValueError as e:
            _cache["results"] = e
        else:
            _cache["results"] = obj
    if isinstance(_cache["results"], Exception): pytest.fail(f"/app/results.json breaks the file rules: {_cache['results']}", pytrace=False)
    return _cache["results"]


def images():
    if "images" not in _cache:
        try:
            _cache["images"] = _parse_images(read_text("images.csv"))
        except ValueError as e:
            _cache["images"] = e
    if isinstance(_cache["images"], Exception): pytest.fail(f"/app/images.csv breaks the file rules: {_cache['images']}", pytrace=False)
    return _cache["images"]


def _parse_images(text):
    lines = text.split("\n")
    if lines and lines[-1] == "": lines = lines[:-1]
    lines = [ln[:-1] if ln.endswith("\r") else ln for ln in lines]
    if not lines or lines[0] != HEADER: raise ValueError("the header must be exactly " + HEADER)
    if len(lines) != 5: raise ValueError(f"there must be exactly four data rows; there are {len(lines) - 1}")
    out = {}
    for ln in lines[1:]:
        cells = next(csv.reader(io.StringIO(ln)))
        if len(cells) != 8: raise ValueError(f"row '{ln}' must have 8 cells")
        lab = cells[0]
        if lab not in LABELS or lab in out: raise ValueError(f"row label '{lab}' is not one of A-D or is repeated")
        nums = []
        for cell in cells[1:7]:
            if not NUM_RE.fullmatch(cell): raise ValueError(f"'{cell}' in row {lab} is not a plain number")
            v = float(cell)
            if not math.isfinite(v): raise ValueError(f"'{cell}' in row {lab} is not finite")
            nums.append(v)
        if cells[7] not in PARITIES: raise ValueError(f"parity '{cells[7]}' in row {lab} must be minimum, saddle or maximum")
        out[lab] = {"dra_arcsec": nums[0], "ddec_arcsec": nums[1], "magnification": nums[2], "kappa": nums[3], "fermat_arcsec2": nums[4], "delay_days": nums[5], "parity": cells[7]}
    return out


def close(name, got, want, tol):
    assert abs(got - want) <= tol, f"{name} = {got!r} is not within the allowance of the reference value"


def angle_diff(a, b):
    return abs((a - b + 90.0) % 180.0 - 90.0)


def ddt_mpc(h0):
    """D_dt of the flat LambdaCDM model by composite Simpson integration (stdlib only)."""
    om = SYSTEM["omega_m"]
    def chi(a, b, n=20000):
        h = (b - a) / n; s = 0.0
        for i in range(n + 1):
            z = a + i * h; w = 1 if i in (0, n) else (4 if i % 2 else 2)
            s += w / math.sqrt(om * (1 + z) ** 3 + 1 - om)
        return s * h / 3
    zl, zs = SYSTEM["z_lens"], SYSTEM["z_source"]
    dh = SYSTEM["c_m_s"] / 1000.0 / h0
    xl, xls = chi(0.0, zl), chi(zl, zs)
    return (1 + zl) * (dh * xl / (1 + zl)) * (dh * (xl + xls) / (1 + zs)) / (dh * xls / (1 + zs))


# ---- file rules -------------------------------------------------------------------------------------------------------
def test_results_json_follows_the_file_rules():
    results()


def test_images_csv_follows_the_file_rules():
    images()


def test_methods_file_is_present():
    text = read_text("METHODS.md")
    assert len(text.encode("utf-8")) >= 200, "/app/METHODS.md must be at least 200 bytes"


# ---- the parameters ---------------------------------------------------------------------------------------------------
def _parameter(name):
    got, want = results()["parameters"][name], REF["parameters"][name]
    if name.endswith("pa_deg"):
        assert 0.0 <= got < 180.0, f"{name} must be in [0, 180)"
        assert angle_diff(got, want) <= TOL[name], f"{name} = {got!r} is not within the allowance of the reference value"
    else:
        close(name, got, want, TOL[name])


def _objective(part):
    close("objective." + part, results()["objective"][part], REF["objective"][part], TOL["objective." + part])


def _interval(end):
    close("h0_interval_68." + end, results()["h0_interval_68"][end], REF["h0_interval_68"][end], TOL["interval"])


# one test function per graded number, so that every check has its own name in the report
for _n in PARAMS:
    globals()["test_parameter_" + _n] = (lambda n: lambda: _parameter(n))(_n)
for _n in PARTS:
    globals()["test_objective_" + _n] = (lambda n: lambda: _objective(n))(_n)
for _n in ("lower", "upper"):
    globals()["test_h0_interval_" + _n] = (lambda n: lambda: _interval(n))(_n)


def test_time_delay_distance():
    close("time_delay_distance_mpc", results()["time_delay_distance_mpc"], REF["time_delay_distance_mpc"], TOL["ddt_mpc"])


def test_light_curve_offsets():
    got = results()["light_curve_nuisance"]["offset_mag"]
    for k in ("B", "C", "D"): close("offset_mag." + k, got[k], REF["light_curve_nuisance"]["offset_mag"][k], TOL["offset_mag"])


def test_light_curve_trends():
    got = results()["light_curve_nuisance"]["slope_mag_per_1000d"]
    for k in ("B", "C", "D"): close("slope_mag_per_1000d." + k, got[k], REF["light_curve_nuisance"]["slope_mag_per_1000d"][k], TOL["slope_mag_per_1000d"])


# ---- the images -------------------------------------------------------------------------------------------------------
def test_image_positions():
    got = images()
    for k in LABELS:
        d = math.hypot(got[k]["dra_arcsec"] - REF["images"][k]["dra_arcsec"], got[k]["ddec_arcsec"] - REF["images"][k]["ddec_arcsec"])
        assert d <= TOL["position_arcsec"], f"image {k} is not within the allowance of the reference position"


def test_magnifications():
    got = images()
    for k in LABELS:
        want = REF["images"][k]["magnification"]
        assert abs(got[k]["magnification"] - want) <= TOL["magnification_rel"] * abs(want), f"magnification of {k} is not within the allowance"


def test_convergences():
    for k in LABELS: close(f"kappa of {k}", images()[k]["kappa"], REF["images"][k]["kappa"], TOL["kappa"])


def test_fermat_potentials():
    got = images()
    assert got["A"]["fermat_arcsec2"] == 0.0, "fermat_arcsec2 of A must be 0"
    for k in ("B", "C", "D"):
        want = REF["images"][k]["fermat_arcsec2"]
        assert abs(got[k]["fermat_arcsec2"] - want) <= TOL["fermat_rel"] * abs(want), f"fermat_arcsec2 of {k} is not within the allowance"


def test_delays():
    got = images()
    assert got["A"]["delay_days"] == 0.0, "delay_days of A must be 0"
    for k in LABELS: close(f"delay_days of {k}", got[k]["delay_days"], REF["images"][k]["delay_days"], TOL["delay_days"])


def test_parities():
    got = images()
    for k in LABELS: assert got[k]["parity"] == REF["images"][k]["parity"], f"parity of {k} is wrong"


# ---- consistency with the submission itself ----------------------------------------------------------------------------
def test_time_delay_distance_matches_the_submitted_h0():
    r = results()
    want = ddt_mpc(r["parameters"]["h0_km_s_mpc"])
    assert abs(r["time_delay_distance_mpc"] - want) <= TOL["ddt_self_rel"] * want, "time_delay_distance_mpc is not D_dt of the submitted H0"


def test_delays_match_the_submitted_fermat_potentials():
    r = results(); got = images()
    scale = (1 - SYSTEM["kappa_ext"]) * r["time_delay_distance_mpc"] * SYSTEM["mpc_m"] / SYSTEM["c_m_s"] * (math.pi / 648000.0) ** 2 / SYSTEM["day_s"]
    for k in LABELS:
        assert abs(got[k]["delay_days"] - scale * got[k]["fermat_arcsec2"]) <= TOL["delay_self_days"], f"delay_days of {k} does not follow from its fermat_arcsec2"
