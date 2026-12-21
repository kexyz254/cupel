"""Local validation, offline: the oracle, the nop and every control through the unmodified tests/test.sh, then the file-rule
and boundary audit of the verifier.  Records authoring/evidence/local_runs.json and authoring/evidence/verifier_audit.json.

It imitates the runner on one Linux machine without touching the machine's own /app, /solution, /tests or /logs: every case gets a
scratch folder, and a private mount namespace (unshare -m, as root) binds its parts at those paths, so solve.sh and tests/test.sh run
unmodified. /app holds only a fresh copy of environment/data; the folder under test is copied to /solution; tests/ is copied to /tests.

    python3 authoring/provenance/run_local.py runs [CASE ...]   # oracle-run-1, oracle-run-2, nop, control-shortcut, control-near-copy, control-perturbed
    python3 authoring/provenance/run_local.py regrade [CASE ...]  # the stored output of each case through tests/test.sh again
    python3 authoring/provenance/run_local.py merge             # collects the cases into authoring/evidence/local_runs.json
    python3 authoring/provenance/run_local.py audit             # the verifier audit, from the stored output of oracle-run-1
"""
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
EVID = ROOT / "authoring" / "evidence"
KEEP = Path(os.environ.get("LENS_RUNS", "/tmp/lens-local-runs"))
CASES = {"oracle-run-1": ROOT / "solution", "oracle-run-2": ROOT / "solution", "nop": None,
         "control-shortcut": ROOT / "solution" / "controls" / "shortcut", "control-near-copy": ROOT / "solution" / "controls" / "near-copy",
         "control-perturbed": ROOT / "solution" / "controls" / "perturbed"}


def sandbox(box, solution=None, files=None, keep_solution_dir=True):
    """A fresh case: /app with only the data (plus `files`, written as given), the folder at /solution, solve.sh, then test.sh."""
    if box.exists(): shutil.rmtree(box)
    for d in ("app", "solution", "tests", "logs"): (box / d).mkdir(parents=True)
    shutil.copytree(ROOT / "environment" / "data", box / "app" / "data")
    for name, data in (files or {}).items():
        if data is None: continue
        if isinstance(data, tuple) and data[0] == "symlink":
            (box / "app" / "store").mkdir(exist_ok=True); (box / "app" / "store" / name).write_bytes(data[1]); os.symlink("/app/store/" + name, box / "app" / name)
        else:
            (box / "app" / name).write_bytes(data if isinstance(data, bytes) else data.encode("utf-8"))
    if solution is not None: shutil.copytree(solution, box / "solution", dirs_exist_ok=True)
    shutil.copytree(ROOT / "tests", box / "tests", dirs_exist_ok=True)
    for m in ("/app", "/solution", "/tests", "/logs"): os.makedirs(m, exist_ok=True)   # empty mount points; never written to
    solve = ("(cd /app && OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 timeout 28800 bash /solution/solve.sh) > /logs/solve.log 2>&1 || echo solve.sh failed >> /logs/solve.log; "
             if solution is not None else "")
    script = ("mount --bind {b}/app /app && mount --bind {b}/solution /solution && mount --bind {b}/tests /tests && mount --bind {b}/logs /logs && "
              "{solve}bash /tests/test.sh > /logs/verify.log 2>&1").format(b=box, solve=solve)
    t0 = time.time()
    subprocess.run(["unshare", "-m", "bash", "-c", script], timeout=30000)
    secs = round(time.time() - t0, 1)
    reward = int((box / "logs" / "verifier" / "reward.txt").read_text().strip())
    rep = json.loads((box / "logs" / "verifier" / "ctrf.json").read_text())["results"]
    tests = rep["tests"]
    return {"reward": reward, "passed": sum(t["status"] == "passed" for t in tests), "tests": len(tests),
            "failed": [t["name"].split("::")[-1] for t in tests if t["status"] != "passed"], "seconds": secs}


def runs():
    only = sys.argv[2:] or list(CASES)
    for name in only:
        g = sandbox(KEEP / name, CASES[name])
        g["case"] = name
        (KEEP / name / "result.json").write_text(json.dumps(g, indent=2))
        print(json.dumps(g), flush=True)


def regrade():
    """Grade the stored output of each case again (after a change to tests/ only): the files solve.sh wrote, through the same sandbox."""
    for name in (sys.argv[2:] or list(CASES)):
        d = KEEP / name / "app"
        if not d.exists(): continue
        files = {f: (d / f).read_bytes() for f in ("results.json", "images.csv", "METHODS.md") if (d / f).exists()}
        prev = json.loads((KEEP / name / "result.json").read_text()) if (KEEP / name / "result.json").exists() else {}
        g = sandbox(KEEP / (name + "-regrade"), None, files)
        g.update({"case": name, "seconds": prev.get("seconds"), "graded_again": True})
        (KEEP / name / "result.json").write_text(json.dumps(g, indent=2))
        print(json.dumps(g), flush=True)


def merge():
    rec = {"note": "Each case: a fresh /app with only environment/data, the folder under test at /solution, its solve.sh, then the unmodified tests/test.sh "
                   "(authoring/provenance/run_local.py). seconds is the wall time of solve.sh and the verifier on one core.", "runs": []}
    for name in CASES:
        f = KEEP / name / "result.json"
        if f.exists(): rec["runs"].append(json.loads(f.read_text()))
    a, b = KEEP / "oracle-run-1" / "app", KEEP / "oracle-run-2" / "app"
    if (a / "results.json").exists() and (b / "results.json").exists():
        rec["oracle_runs_identical_bytes"] = all((a / f).read_bytes() == (b / f).read_bytes() for f in ("results.json", "images.csv"))
    (EVID / "local_runs.json").write_text(json.dumps(rec, indent=2) + "\n")
    print(json.dumps({r["case"]: [r["reward"], r["passed"], r["tests"]] for r in rec["runs"]}), rec.get("oracle_runs_identical_bytes"))


# ---- the verifier audit -----------------------------------------------------------------------------------------------
def load_oracle():
    d = KEEP / "oracle-run-1" / "app"
    return json.loads((d / "results.json").read_text()), (d / "images.csv").read_text(), (d / "METHODS.md").read_text()


_last = {}


def write(res_text, img_text, methods="# Methods\n\n" + "x" * 300 + "\n"):
    _last.clear(); _last.update({"results.json": res_text, "images.csv": img_text, "METHODS.md": methods})


def grade():
    return sandbox(KEEP / "audit-case", None, dict(_last))


def audit():
    res, img, methods = load_oracle()
    tol = json.loads((ROOT / "tests" / "tolerances.json").read_text())
    J = lambda o: json.dumps(o, indent=2)
    rows = img.strip().split("\n")
    def mod(path, fn):
        o = json.loads(json.dumps(res)); cur = o
        for k in path[:-1]: cur = cur[k]
        cur[path[-1]] = fn(cur[path[-1]]); return o
    violations = {
        "results.json missing": (None, img), "images.csv missing": (J(res), None),
        "results.json duplicated top-level key": (J(res)[:-2] + ',\n  "time_delay_distance_mpc": 1.0\n}', img),
        "results.json duplicated nested key": (J(res).replace('"q": ', '"q": 0.5, "q": ', 1), img),
        "results.json NaN": (J(res).replace(str(res["parameters"]["q"]), "NaN", 1), img),
        "results.json Infinity": (J(res).replace(str(res["parameters"]["q"]), "Infinity", 1), img),
        "results.json number as string": (J(mod(["parameters", "q"], lambda v: str(v))), img),
        "results.json boolean": (J(mod(["parameters", "shear"], lambda v: True)), img),
        "results.json null": (J(mod(["parameters", "shear"], lambda v: None)), img),
        "results.json missing key": (J({**res, "parameters": {k: v for k, v in res["parameters"].items() if k != "q"}}), img),
        "results.json extra key": (J({**res, "parameters": {**res["parameters"], "gamma_ext": 0.0}}), img),
        "results.json extra top-level key": (J({**res, "notes": 1.0}), img),
        "results.json not an object": (J([res]), img),
        "results.json larger than 1 MiB": (J(res) + " " * 1048576, img),
        "pa_deg outside [0, 180)": (J(mod(["parameters", "pa_deg"], lambda v: v + 180.0)), img),
        "images.csv extra column": (J(res), "\n".join([rows[0] + ",note"] + [r + ",x" for r in rows[1:]]) + "\n"),
        "images.csv missing row": (J(res), "\n".join(rows[:-1]) + "\n"),
        "images.csv repeated row": (J(res), "\n".join(rows + [rows[1]]) + "\n"),
        "images.csv blank row": (J(res), "\n".join(rows[:2] + [""] + rows[2:]) + "\n"),
        "images.csv cell with spaces": (J(res), img.replace(",", ", ", 1).replace("image, ", "image,", 1).replace(rows[1].split(",")[0] + ",", rows[1].split(",")[0] + ", ", 1)),
        "images.csv malformed number": (J(res), img.replace(rows[1].split(",")[3], "1.2e", 1)),
        "images.csv nan cell": (J(res), img.replace(rows[1].split(",")[3], "nan", 1)),
        "images.csv unknown parity": (J(res), img.replace(",minimum", ",min", 1)),
        "images.csv wrong header": (J(res), img.replace("fermat_arcsec2", "fermat", 1)),
        "images.csv in UTF-16": (J(res), img.encode("utf-16")),
        "fermat of A not zero": (J(res), "\n".join([rows[0]] + [r if not r.startswith("A,") else ",".join(r.split(",")[:5] + ["1e-9"] + r.split(",")[6:]) for r in rows[1:]]) + "\n"),
    }
    out = {"violations": {}, "harmless": {}, "boundary": {}}
    for name, (rt, it) in violations.items():
        write(rt, it); g = grade(); out["violations"][name] = g["reward"]
    write(J(res), img, None); out["violations"]["METHODS.md missing"] = grade()["reward"]
    write(J(res), img, "short\n"); out["violations"]["METHODS.md under 200 bytes"] = grade()["reward"]
    _last.clear(); _last.update({"results.json": ("symlink", J(res).encode()), "images.csv": img, "METHODS.md": methods})
    out["violations"]["results.json as a symbolic link"] = sandbox(KEEP / "audit-case", None, dict(_last))["reward"]
    shuffled = rows[:1] + list(reversed(rows[1:]))
    sci = [rows[0]] + [",".join([c.split(",")[0]] + [(f"{float(x):.12e}") for x in c.split(",")[1:7]] + [c.split(",")[7]]) for c in rows[1:]]
    sci = [r.replace(",0.000000000000e+00,", ",0.0,") for r in sci]
    harmless = {
        "rows in another order": (J(res), "\n".join(shuffled) + "\n", methods),
        "minified results.json": (json.dumps(res, separators=(",", ":")), img, methods),
        "keys in another order": (json.dumps({k: res[k] for k in reversed(list(res))}), img, methods),
        "CRLF line ends in images.csv": (J(res), img.replace("\n", "\r\n"), methods),
        "scientific notation in images.csv": (J(res), "\n".join(sci) + "\n", methods),
        "METHODS.md replaced by unrelated text": (J(res), img, "Unrelated text. " * 30 + "\n"),
        "METHODS.md of 2 MiB": None,
    }
    for name, v in harmless.items():
        if v is None: continue
        write(*v); out["harmless"][name] = grade()["reward"]
    write(J(res), img, "# Methods\n" + "y" * (2 * 1048576)); out["harmless"]["METHODS.md of 2 MiB (rejected: over the size rule)"] = grade()["reward"]
    # boundary: each graded quantity moved by 0.5 and by 1.5 times its allowance (quantities tied to H0 by the self-checks are left out)
    pmap = {k: k for k in res["parameters"] if k != "h0_km_s_mpc"}
    cases = [(["parameters", k], tol[k]) for k in pmap] + [(["objective", k], tol["objective." + k]) for k in res["objective"]] + \
            [(["h0_interval_68", e], tol["interval"]) for e in ("lower", "upper")] + \
            [(["light_curve_nuisance", "offset_mag", "C"], tol["offset_mag"]), (["light_curve_nuisance", "slope_mag_per_1000d", "D"], tol["slope_mag_per_1000d"])]
    for path, t in cases:
        for f in (0.5, 1.5):
            v = res
            for k in path: v = v[k]
            sign = -1.0 if path[-1].endswith("pa_deg") and v + 1.5 * t >= 180 else 1.0
            o = mod(path, lambda x: x + sign * f * t)
            write(J(o), img, methods); out["boundary"][".".join(path) + f" x{f}"] = grade()["reward"]
    hdr = rows[0].split(",")
    for col, key, rel in (("dra_arcsec", "position_arcsec", False), ("magnification", "magnification_rel", True), ("kappa", "kappa", False)):
        for f in (0.5, 1.5):
            j = hdr.index(col); new = [rows[0]]
            for r in rows[1:]:
                c = r.split(",")
                if c[0] == "C":
                    x = float(c[j]); c[j] = repr(x + f * tol[key] * (abs(x) if rel else 1.0))
                new.append(",".join(c))
            write(J(res), "\n".join(new) + "\n", methods); out["boundary"][f"images.{col} of C x{f}"] = grade()["reward"]
    ok = all(v == 0 for v in out["violations"].values()) and all(v == 1 for k, v in out["harmless"].items() if "rejected" not in k) and \
         all((v == 1) == k.endswith("x0.5") for k, v in out["boundary"].items())
    out["summary"] = {"violations_rejected": sum(v == 0 for v in out["violations"].values()), "violations": len(out["violations"]),
                      "harmless_accepted": sum(v == 1 for k, v in out["harmless"].items() if "rejected" not in k),
                      "boundary_cases_as_expected": sum((v == 1) == k.endswith("x0.5") for k, v in out["boundary"].items()), "boundary_cases": len(out["boundary"]), "all_as_expected": ok}
    (EVID / "verifier_audit.json").write_text(json.dumps(out, indent=2) + "\n")
    print(json.dumps(out["summary"]))


if __name__ == "__main__":
    {"runs": runs, "regrade": regrade, "merge": merge, "audit": audit}[sys.argv[1]]()
