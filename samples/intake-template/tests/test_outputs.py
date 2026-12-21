"""Template verifier: file rules for /app/result.json, presence of /app/METHODS.md, and each value against tests/reference.json within a
hidden allowance."""
import json, math, os, stat
from pathlib import Path
import pytest
REF = json.loads((Path(__file__).parent / "reference.json").read_text())
TOL = {"half_life_s": 0.05, "initial_rate_cps": 0.5, "background_cps": 0.02}   # hidden: never stated in the instruction


def read(name):
    try: fd = os.open(f"/app/{name}", os.O_RDONLY | os.O_NOFOLLOW)
    except OSError: pytest.fail(f"/app/{name} is missing or not a regular file", pytrace=False)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode): pytest.fail(f"/app/{name} is not a regular file", pytrace=False)
        data = os.read(fd, 1048577)
    finally: os.close(fd)
    if len(data) > 1048576: pytest.fail(f"/app/{name} is too large", pytrace=False)
    return data.decode("utf-8")


def result():
    def pairs(p):
        if len({k for k, _ in p}) != len(p): raise ValueError("repeated key")
        return dict(p)
    try: r = json.loads(read("result.json"), object_pairs_hook=pairs, parse_constant=lambda c: (_ for _ in ()).throw(ValueError(c)))
    except ValueError as e: pytest.fail(f"/app/result.json breaks the file rules: {e}", pytrace=False)
    if not isinstance(r, dict) or set(r) != set(TOL) or any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) for v in r.values()):
        pytest.fail("/app/result.json must have exactly half_life_s, initial_rate_cps and background_cps as finite numbers", pytrace=False)
    return r


def test_result_follows_the_file_rules():
    result()


def test_methods_file_is_present():
    assert len(read("METHODS.md").encode()) >= 200


def check(key):
    assert abs(result()[key] - REF[key]) <= TOL[key], f"{key} is not within the allowance of the maximum-likelihood value"


def test_half_life():
    check("half_life_s")


def test_initial_rate():
    check("initial_rate_cps")


def test_background():
    check("background_cps")
