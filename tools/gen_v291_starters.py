"""Cupel 2.9.1: three frontier starter tasks. Each gives the candidate a real agent-task bundle with planted defects (attached as a zip)
and asks for the corrected bundle. Global scenarios only. This script:
  1. builds each flawed bundle and a fixed reference bundle,
  2. certifies the answers by two independent methods,
  3. runs the fixed verifier: the reference solution must score 1 and an empty submission 0; the flawed verifier must score 1 for the
     empty submission (that is the planted defect),
  4. writes db/seed/0035_v291_frontier_starters.sql: the tasks, their hidden solutions and the attached zips.
Run: python3 tools/gen_v291_starters.py   (needs numpy and scipy for the cross-checks)"""
import base64, io, json, math, pathlib, subprocess, sys, tempfile, zipfile
from datetime import datetime, timezone
from decimal import Decimal, getcontext

ROOT = pathlib.Path(__file__).resolve().parent.parent

def zipb(files, top):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as z:
        for path in sorted(files):
            info = zipfile.ZipInfo(top + '/' + path, date_time=(2026, 11, 19, 0, 0, 0)); info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = (0o755 if path.endswith('.sh') else 0o644) << 16
            z.writestr(info, files[path])
    return buf.getvalue()

def run_verify(files, artifact_text):
    """Runs the bundle's tests/verify.py (as tests/test.sh would) against an artifact; returns the reward written."""
    with tempfile.TemporaryDirectory() as d:
        d = pathlib.Path(d)
        for p, t in files.items():
            if p.startswith('tests/'): (d / p).parent.mkdir(parents=True, exist_ok=True); (d / p).write_text(t)
        art = d / 'artifact.py'; art.write_text(artifact_text); (d / 'logs').mkdir()
        (d / 'logs' / 'reward.txt').write_text('0\n')
        subprocess.run([sys.executable, '-I', str(d / 'tests' / 'verify.py'), '--artifact', str(art), '--cases', str(d / 'tests' / 'cases.json'),
                        '--golden', str(d / 'tests' / 'golden.json'), '--logs', str(d / 'logs')], capture_output=True, text=True, timeout=300)
        return (d / 'logs' / 'reward.txt').read_text().strip()

def run_ref(code, case):
    p = subprocess.run([sys.executable, '-I', '-c', code], input=json.dumps(case), capture_output=True, text=True, timeout=60)
    assert p.returncode == 0, p.stderr
    return json.loads(p.stdout)

# a verifier that does it properly (used in every fixed reference bundle): strict JSON, exact comparison through compare(), every case,
# an argument list (no shell), a time and memory limit, reward 0 unless every case passes
GOOD_VERIFY = '''"""Runs the submitted program once per hidden case as a separate process with time and memory limits, parses its output as strict
JSON, compares it with the certified answer, and writes reward.txt: 1 only when every case passes, 0 otherwise."""
import argparse, json, resource, subprocess, sys
from pathlib import Path
WALL = 20
def limits():
    resource.setrlimit(resource.RLIMIT_CPU, (WALL, WALL)); resource.setrlimit(resource.RLIMIT_AS, (1 << 31, 1 << 31))
def strict(text):
    def pairs(ps):
        ks = [k for k, _ in ps]
        if len(ks) != len(set(ks)): raise ValueError("duplicate key")
        return dict(ps)
    def nonfinite(x): raise ValueError("non-finite number")
    return json.loads(text, object_pairs_hook=pairs, parse_constant=nonfinite)
%(COMPARE)s
def main():
    a = argparse.ArgumentParser()
    for k in ("--artifact", "--cases", "--golden", "--logs"): a.add_argument(k, required=True)
    args = a.parse_args(); logs = Path(args.logs)
    cases = json.loads(Path(args.cases).read_text()); golden = json.loads(Path(args.golden).read_text())
    ok = len(cases) == len(golden) and len(cases) > 0
    for i, (case, want) in enumerate(zip(cases, golden), 1):
        try:
            p = subprocess.run([sys.executable, "-I", args.artifact], input=json.dumps(case), capture_output=True, text=True,
                               timeout=WALL, preexec_fn=limits, env={"PATH": "/usr/bin:/bin"})
            good = p.returncode == 0 and compare(strict(p.stdout), want)
        except Exception:
            good = False
        print("case %%d: %%s" %% (i, "pass" if good else "fail"))
        ok = ok and good
    (logs / "reward.txt").write_text("1\\n" if ok else "0\\n")
if __name__ == "__main__":
    main()
'''
GOOD_TEST_SH = '''#!/bin/sh
# The reward is 0 until verify.py finishes with every case passing; any failure leaves it at 0.
set -eu
umask 077
mkdir -p /logs/verifier
printf '0\\n' > /logs/verifier/reward.txt
exec /usr/local/bin/python3 -I /tests/verify.py --artifact %(ART)s --cases /tests/cases.json --golden /tests/golden.json --logs /logs/verifier
'''
GOOD_TESTS_DOCKER = '''FROM python:3.12.14-slim
RUN mkdir -p /app/work /logs/verifier
COPY test.sh verify.py cases.json golden.json /tests/
RUN chmod -R go-rwx /tests && chmod 700 /tests/test.sh /logs/verifier
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /tests
CMD ["/bin/sh", "/tests/test.sh"]
'''
def toml(name, desc, art, hours, separate, diff, sol, ver):
    v = ('environment_mode = "separate"\n\n[verifier.environment]\ncpus = 1\nmemory_mb = 2048\nnetwork_mode = "no-network"\n' if separate else 'environment_mode = "shared"\n')
    return ('schema_version = "1.4"\nartifacts = ["%s"]\n\n[task]\nname = "%s"\ndescription = "%s"\n\n[metadata]\nexpert_time_estimate_hours = %s\n'
            'difficulty_explanation = """\n%s\n"""\nsolution_explanation = """\n%s\n"""\nverification_explanation = """\n%s\n"""\n\n'
            '[verifier]\ntimeout_sec = 900.0\n%s\n[agent]\ntimeout_sec = 14400.0\n\n[environment]\ncpus = 2\nmemory_mb = 4096\nnetwork_mode = "public"\n') % (art, name, desc, hours, diff, sol, ver, v)

TASKS = []

# ============================================================== S-0019: booking intervals (software engineering)
MERGE_REF = r'''import json, sys
from datetime import datetime, timezone
def utc(s):
    d = datetime.fromisoformat(s)
    if d.tzinfo is None: raise ValueError("a time without an offset")
    return d.astimezone(timezone.utc)
case = json.load(sys.stdin)
iv = sorted((utc(a), utc(b)) for a, b in case["intervals"])
out = []
for a, b in iv:
    if a >= b: continue                      # empty intervals are dropped
    if out and a <= out[-1][1]:              # overlapping or touching: merge (half-open intervals)
        out[-1][1] = max(out[-1][1], b)
    else:
        out.append([a, b])
fmt = lambda d: d.strftime("%Y-%m-%dT%H:%M:%SZ")
print(json.dumps({"merged": [[fmt(a), fmt(b)] for a, b in out]}))
'''
def merge_brute(case):
    """Independent check: mark every minute covered by a non-empty half-open interval, then read the runs back."""
    iv = [(datetime.fromisoformat(a).astimezone(timezone.utc), datetime.fromisoformat(b).astimezone(timezone.utc)) for a, b in case['intervals']]
    iv = [(a, b) for a, b in iv if a < b]
    if not iv: return {'merged': []}
    t0 = min(a for a, _ in iv); mins = set()
    for a, b in iv:
        s = int((a - t0).total_seconds() // 60); e = int((b - t0).total_seconds() // 60); mins.update(range(s, e))
    runs = []; ms = sorted(mins)
    for m in ms:
        if runs and m == runs[-1][1]: runs[-1][1] = m + 1
        else: runs.append([m, m + 1])
    from datetime import timedelta
    f = lambda m: (t0 + timedelta(minutes=m)).strftime('%Y-%m-%dT%H:%M:%SZ')
    return {'merged': [[f(a), f(b)] for a, b in runs]}
MERGE_CASES = [
    {'intervals': [['2026-03-02T09:00:00+01:00', '2026-03-02T10:00:00+01:00'], ['2026-03-02T09:30:00+01:00', '2026-03-02T11:00:00+01:00']]},
    {'intervals': [['2026-03-02T10:00:00+00:00', '2026-03-02T11:00:00+00:00'], ['2026-03-02T11:00:00+00:00', '2026-03-02T12:00:00+00:00']]},
    {'intervals': [['2026-03-02T09:00:00-05:00', '2026-03-02T09:00:00-05:00'], ['2026-03-02T15:00:00+01:00', '2026-03-02T16:00:00+01:00']]},
    {'intervals': [['2026-03-28T23:30:00+00:00', '2026-03-29T01:30:00+00:00'], ['2026-03-29T03:00:00+02:00', '2026-03-29T04:00:00+02:00']]},
    {'intervals': [['2026-06-01T08:00:00+05:30', '2026-06-01T09:00:00+05:30'], ['2026-06-01T02:00:00+00:00', '2026-06-01T03:00:00+00:00'], ['2026-05-31T23:00:00-04:00', '2026-06-01T00:30:00-04:00']]},
    {'intervals': [['2026-12-31T23:00:00+09:00', '2027-01-01T02:00:00+09:00'], ['2026-12-31T15:00:00+00:00', '2026-12-31T16:00:00+00:00'], ['2026-12-31T17:00:00+00:00', '2026-12-31T17:00:01+00:00']]},
]
MERGE_GOLDEN = [run_ref(MERGE_REF, c) for c in MERGE_CASES]
for c, g in zip(MERGE_CASES[:5], MERGE_GOLDEN[:5]): assert g == merge_brute(c), (c, g)
assert MERGE_GOLDEN[1] == {'merged': [['2026-03-02T10:00:00Z', '2026-03-02T12:00:00Z']]}   # touching intervals merge
assert MERGE_GOLDEN[2] == {'merged': [['2026-03-02T14:00:00Z', '2026-03-02T15:00:00Z']]}   # the empty interval is dropped
MERGE_CONTRACT_BAD = '''# Booking intervals

Merge the overlapping booking intervals of a case and output them in UTC.

Input: {"intervals": [[start, end], ...]} with ISO 8601 times.
Output: {"merged": [[start, end], ...]}.
'''
MERGE_CONTRACT_GOOD = '''# Booking intervals (contract)

A room-booking service receives reservations from offices in many time zones and must show one merged timeline in UTC.

## Input
One JSON object: {"intervals": [[start, end], ...]} with 1 to 1000 pairs. Every time is ISO 8601 with a UTC offset, for example
"2026-03-02T09:00:00+01:00" or "2026-03-02T08:00:00+00:00". A time without an offset never appears.

## Rules
- An interval [start, end) is half-open: it includes start and excludes end.
- An interval with start equal to end is empty and is dropped. start is never after end.
- Two intervals merge when they overlap or touch (one's end equals the other's start).
- Times are compared as instants: convert every time to UTC first.

## Output
One JSON object: {"merged": [[start, end], ...]}, sorted by start, every time written as "YYYY-MM-DDTHH:MM:SSZ" in UTC.
No interval in the output overlaps or touches another. Print nothing else.
'''
MERGE_INSTR_BAD = '''Write `/app/work/merge.py`: it reads one case as JSON on standard input and prints the merged booking intervals as JSON on standard
output. `/app/docs/contract.md` describes the input and output, and examples are in `/app/examples/`. Make it robust and fast.
'''
MERGE_INSTR_GOOD = '''A room-booking service receives reservations from offices in many time zones and must show one merged timeline in UTC.

Write `/app/work/merge.py`: it reads one case as JSON on standard input and prints the merged intervals as JSON on standard output.
`/app/docs/contract.md` defines the input, the rules (half-open intervals, empty intervals, touching intervals) and the exact output format.
Two solved cases are in `/app/examples/`. Your file is run by itself with Python 3.12's standard library and no network.
'''
MERGE_BAD_VERIFY = '''import json, subprocess, sys
cases = json.load(open("/tests/cases.json")); golden = json.load(open("/tests/golden.json"))
passed = 0
for case, want in zip(cases, golden):
    out = subprocess.run("echo '" + json.dumps(case) + "' | python3 /app/work/merge.py", shell=True, capture_output=True, text=True).stdout
    try:
        got = json.loads(out)
        if len(got["merged"]) == len(want["merged"]):
            passed += 1
    except Exception:
        pass
open("/logs/verifier/reward.txt", "w").write("1" if passed >= 0.8 * len(cases) else "0")
'''
bad19 = {
    'instruction.md': MERGE_INSTR_BAD,
    'task.toml': toml('example/booking-intervals', 'Merge booking intervals.', '/app/work/merge.py', 1, False, 'Hard because time zones are hard.', 'The reference merges intervals.', 'The verifier compares the outputs.'),
    'environment/Dockerfile': 'FROM python:latest\nCOPY docs/ /app/docs/\nCOPY examples/ /app/examples/\nCOPY golden.json /app/data/golden.json\nRUN mkdir -p /app/work\n',
    'environment/golden.json': json.dumps(MERGE_GOLDEN),
    'environment/docs/contract.md': MERGE_CONTRACT_BAD,
    'environment/examples/ex1_input.json': json.dumps(MERGE_CASES[1]),
    'environment/examples/ex1_output.json': json.dumps(MERGE_GOLDEN[1]),
    'environment/examples/ex2_input.json': json.dumps(MERGE_CASES[0]),
    'environment/examples/ex2_output.json': json.dumps({'merged': [['2026-03-02T09:00:00+01:00', '2026-03-02T11:00:00+01:00']]}),
    'tests/test.sh': '#!/bin/sh\necho 1 > /logs/verifier/reward.txt\npython3 /tests/verify.py || true\n',
    'tests/verify.py': MERGE_BAD_VERIFY,
    'tests/cases.json': json.dumps(MERGE_CASES),
    'tests/golden.json': json.dumps(MERGE_GOLDEN),
    'solution/solve.sh': '#!/bin/sh\ncp /solution/merge.py /app/work/merge.py\n',
    'solution/merge.py': MERGE_REF,
    'README.md': '# Booking intervals\n\nMerge intervals. The answers in tests/golden.json come from running solution/merge.py.\n',
}
good19 = {k: v for k, v in bad19.items() if k not in ('environment/golden.json',)}
good19.update({
    'instruction.md': MERGE_INSTR_GOOD,
    'task.toml': toml('cupel-starter/booking-intervals', 'Merge booking intervals from many time zones into one UTC timeline, with half-open intervals.', '/app/work/merge.py', 2, True,
                      'Engineers on booking, scheduling and calendar platforms merge reservations that arrive from offices in many time zones into one timeline. The hard part is exactness rather than the algorithm: instants must be compared in UTC, intervals are half-open, empty intervals are dropped, touching intervals merge, the output format is fixed to the second, and cases cross offsets on both sides of UTC, a daylight-saving change and a year boundary.',
                      'The reference solution converts every time to UTC, sorts the intervals by start, drops empty ones and sweeps once, merging any interval whose start is at or before the current end. The case bank was built by hand to cover each rule, and every golden answer is also produced by an independent minute-grid union of the same intervals (authoring/check_bank.py); the two methods agree on every case that the grid can represent.',
                      'A separate verifier container with no network runs the submitted program once per hidden case as its own process with a time and a memory limit, parses its output as strict JSON (duplicate keys and non-finite numbers rejected) and compares the whole output with the certified answer exactly. The reward file starts at 0 and becomes 1 only when every case passes; a crash, a timeout or any mismatch leaves 0.'),
    'environment/Dockerfile': 'FROM python:3.12.14-slim\nENV PYTHONDONTWRITEBYTECODE=1\nWORKDIR /app\nCOPY docs/ /app/docs/\nCOPY examples/ /app/examples/\nRUN mkdir -p /app/work && chmod 777 /app/work\n',
    'environment/docs/contract.md': MERGE_CONTRACT_GOOD,
    'environment/examples/ex2_output.json': json.dumps(MERGE_GOLDEN[0]),
    'tests/test.sh': GOOD_TEST_SH % {'ART': '/app/work/merge.py'},
    'tests/verify.py': GOOD_VERIFY % {'COMPARE': 'def compare(got, want):\n    return got == want'},
    'tests/Dockerfile': GOOD_TESTS_DOCKER,
    'README.md': '# Booking intervals\n\nA booking-platform task: merge reservations from many time zones into one UTC timeline. The contract fixes half-open intervals, empty intervals and touching intervals. Six cases cover offsets on both sides of UTC, touching intervals, an empty interval, a year boundary and a one-second interval. Answers come from the reference and an independent minute-grid union, which agree.\n',
    'FIXES.md': '# Fixes\n\n(The corrected bundle lists each defect, the fix and the file here.)\n',
})
TASKS.append(dict(code='S-0019', domain='software-engineering', title='Harden a gameable agent-task bundle (booking intervals)', est=180, level='expert', art='/app/work/merge.py',
  summary='A contributor\'s agent-task bundle can be passed without doing the task and leaks its answers. Find every defect and hand back a bundle whose reward means something.',
  instructions='Download the attached bundle (booking-intervals-bundle.zip). It is an agent task in the standard layout: the agent writes /app/work/merge.py to merge booking intervals from many time zones into one UTC timeline, and a verifier decides a reward of 1 or 0. As submitted, an agent can get the reward without doing the task, can read the answers, and cannot know the exact rules. Fix the bundle. Keep the task itself (merging intervals) and keep the reference solution\'s behaviour: the contract you write must match what solution/merge.py does (half-open intervals, empty intervals dropped, touching intervals merged, UTC output as YYYY-MM-DDTHH:MM:SSZ, sorted by start). Hand back the corrected bundle as a zip, with FIXES.md at the top listing every defect you found, the fix, and the file you changed.',
  context='AI companies train and evaluate agents on bundles like this one. A verifier that can be passed without doing the work teaches an agent to cheat, and a contract with unstated rules punishes correct answers. Fixing bundles is the core skill of a frontier task author.',
  requirements=['tests/test.sh writes 0 first, and the reward becomes 1 only when verify.py finishes with every case passing; a crash or failure leaves 0 (no "|| true", nothing written as 1 before checking)',
    'Nothing from tests/ (the cases or the golden answers) is in the agent\'s environment: environment/golden.json is gone and the Dockerfile copies only docs and examples',
    'task.toml runs the verifier separately (environment_mode = "separate") with network_mode = "no-network", and tests/Dockerfile builds that verifier',
    'Both Dockerfiles pin their base image to an exact version (no "latest")',
    'verify.py runs the program with an argument list (no shell), a time limit, parses strict JSON and compares the whole output with the golden answer exactly, case by case; every case must pass (no 80 percent threshold, no comparing only lengths)',
    'The contract states half-open intervals, that empty intervals are dropped, that touching intervals merge, that times are compared in UTC, and the exact output format and order; both examples agree with it (ex2\'s output is in UTC)',
    'instruction.md drops "robust and fast" and names what is checked; task.toml\'s three explanations describe the real practice, the method and the verification',
    'FIXES.md lists every defect with its fix and file, and shows that the reference solution still passes every case (the command and its output)'],
  examples='The reference solution on the first case: {"intervals": [["2026-03-02T09:00:00+01:00", "2026-03-02T10:00:00+01:00"], ["2026-03-02T09:30:00+01:00", "2026-03-02T11:00:00+01:00"]]} gives {"merged": [["2026-03-02T08:00:00Z", "2026-03-02T10:00:00Z"]]}',
  constraints='Keep the bundle layout. Python 3.12 standard library in the verifier. Do not change what the reference solution computes.',
  deliverable='A zip of the corrected bundle with FIXES.md at the top.',
  files=['FIXES.md', 'instruction.md', 'task.toml', 'environment/Dockerfile', 'environment/docs/contract.md', 'tests/Dockerfile', 'tests/test.sh', 'tests/verify.py', 'tests/golden.json', 'solution/solve.sh'],
  rubric=[('The reward is 1 only for real work: test.sh, verify.py, every case, exact comparison', 40), ('No leaks and real isolation: no answers in the agent\'s environment, separate no-network verifier, pinned images', 30), ('The contract and examples state every rule, and FIXES.md accounts for every change', 30)],
  bad=bad19, good=good19,
  solution='''HIDDEN SOLUTION, S-0019 (administrators only)

The ten planted defects and the expected fixes:
1. tests/test.sh writes 1 before anything is checked and ends with "|| true": an empty submission gets reward 1. Fix: write 0 first; only verify.py writes 1, after every case passes.
2. environment/golden.json and "COPY golden.json /app/data/golden.json": the answers are in the agent's container. Fix: delete it; copy only docs and examples.
3. environment_mode = "shared": the verifier runs where the agent can change it or the reward file. Fix: "separate", network_mode = "no-network", add tests/Dockerfile.
4. FROM python:latest: unpinned. Fix: an exact version such as python:3.12.14-slim, in both Dockerfiles.
5. verify.py builds a shell command (echo '...' | python3 ...) with shell=True: quoting breaks on cases with quotes, and there is no time or memory limit. Fix: argument list, input on stdin, timeout and limits.
6. verify.py compares only the number of merged intervals: any output with the right count passes. Fix: exact comparison of the whole output.
7. Reward at 80 percent of cases. Fix: every case.
8. The contract never states half-open intervals, empty intervals, touching intervals, the UTC output format or the order. Fix: state them all (they must match solution/merge.py).
9. ex2_output.json is not in UTC (it keeps +01:00), contradicting "output them in UTC". Fix: [["2026-03-02T08:00:00Z", "2026-03-02T10:00:00Z"]].
10. "Make it robust and fast" is untestable, and task.toml's explanations are one-liners ("Hard because time zones are hard"). Fix: say what is checked; write real explanations.

Accept: all ten fixed (1 to 7 are required for any acceptance). The golden answers in the bundle are already right; a candidate who changes them must show why. A good FIXES.md also notes that the answers come only from the reference and adds an independent check (for example a minute-grid union).''',
  key_values=[]))

# ============================================================== S-0020: decay-chain inventory (scientific computing)
getcontext().prec = 60
YEAR_S = Decimal(31557600)          # 365.25 days
def expm_dec(A, t, terms=200):
    """exp(A t) for a small matrix of Decimals, by scaling and squaring with a Taylor series (independent of numpy)."""
    n = len(A); M = [[A[i][j] * t for j in range(n)] for i in range(n)]
    norm = max(sum(abs(x) for x in row) for row in M); s = 0
    while norm > Decimal('0.5'): norm /= 2; s += 1
    M = [[x / (Decimal(2) ** s) for x in row] for row in M]
    E = [[Decimal(int(i == j)) for j in range(n)] for i in range(n)]; T = [row[:] for row in E]
    for k in range(1, terms):
        T = [[sum(T[i][m] * M[m][j] for m in range(n)) / k for j in range(n)] for i in range(n)]
        E = [[E[i][j] + T[i][j] for j in range(n)] for i in range(n)]
    for _ in range(s): E = [[sum(E[i][m] * E[m][j] for m in range(n)) for j in range(n)] for i in range(n)]
    return E
def chain_exact(case):
    hl = case['half_lives']; t = Decimal(str(case['t'])) / (YEAR_S if case.get('t_unit') == 's' else 1)
    lam = [Decimal(2).ln() / Decimal(str(h)) if h is not None else Decimal(0) for h in hl]
    n = len(hl); A = [[Decimal(0)] * n for _ in range(n)]
    for i in range(n):
        A[i][i] = -lam[i]
        if i > 0: A[i][i - 1] = lam[i - 1]
    E = expm_dec(A, t); n0 = Decimal(str(case['n0']))
    return [E[i][0] * n0 for i in range(n)]
def chain_float_check(case, vals):
    import numpy as np
    from scipy.linalg import expm
    hl = case['half_lives']; t = case['t'] / (31557600.0 if case.get('t_unit') == 's' else 1)
    lam = [math.log(2) / h if h is not None else 0.0 for h in hl]; n = len(hl)
    A = np.zeros((n, n))
    for i in range(n):
        A[i, i] = -lam[i]
        if i > 0: A[i, i - 1] = lam[i - 1]
    f = expm(A * t)[:, 0] * case['n0']
    for a, b in zip(f, vals): assert abs(a - float(b)) <= 1e-9 * max(abs(float(b)), 1e-300) + 1e-12 * case['n0'], (case, a, b)
def chain_euler(case, steps=50):
    """The flawed bundle's answers: forward Euler with 50 steps and the time unit ignored."""
    hl = case['half_lives']; t = case['t']
    lam = [math.log(2) / h if h is not None else 0.0 for h in hl]; n = [0.0] * len(hl); n[0] = case['n0']; dt = t / steps
    for _ in range(steps):
        d = [-lam[i] * n[i] + (lam[i - 1] * n[i - 1] if i else 0.0) for i in range(len(n))]
        n = [x + dt * y for x, y in zip(n, d)]
        if any(abs(x) > 1e300 for x in n): return None
    return n
CHAIN_CASES = [
    {'half_lives': [5.27, None], 'n0': 1e6, 't': 10},
    {'half_lives': [1.0, 3.0, None], 'n0': 1e6, 't': 2.5},
    {'half_lives': [2.0, 2.0, None], 'n0': 1e6, 't': 3},
    {'half_lives': [30.0, 0.01, None], 'n0': 1e9, 't': 31557600, 't_unit': 's'},
    {'half_lives': [4.0, 0.5, 9.0, None], 'n0': 5e5, 't': 6},
    {'half_lives': [1600.0, 1e-3, None], 'n0': 6.02e23, 't': 100},
]
CHAIN_EXACT = [chain_exact(c) for c in CHAIN_CASES]
for c, v in zip(CHAIN_CASES, CHAIN_EXACT): chain_float_check(c, v)
# independent closed forms: one nuclide, the equal-half-life pair (N_B = N0 lambda t exp(-lambda t)), conservation
c0, v0 = CHAIN_CASES[0], CHAIN_EXACT[0]
assert abs(v0[0] - Decimal('1e6') * (Decimal(2) ** (Decimal(-10) / Decimal('5.27')))) < Decimal('1e-30')
lam2 = Decimal(2).ln() / 2
assert abs(CHAIN_EXACT[2][1] - Decimal('1e6') * lam2 * 3 * (-lam2 * 3).exp()) < Decimal('1e-30')
for c, v in zip(CHAIN_CASES, CHAIN_EXACT): assert abs(sum(v) - Decimal(str(c['n0']))) < Decimal(str(c['n0'])) * Decimal('1e-40')
# secular equilibrium in the last case: daughter / parent = T_daughter / T_parent
r = CHAIN_EXACT[5][1] / CHAIN_EXACT[5][0]; assert abs(r - Decimal('1e-3') / Decimal(1600)) / (Decimal('1e-3') / Decimal(1600)) < Decimal('1e-6')
fmt = lambda d: float('%.15e' % d)
CHAIN_GOLD = [{'N': [fmt(x) for x in v]} for v in CHAIN_EXACT]
CHAIN_BAD_GOLD = []
for c in CHAIN_CASES:
    e = chain_euler(c)
    CHAIN_BAD_GOLD.append({'N': None if e is None else [round(x, 3) for x in e]})
assert CHAIN_BAD_GOLD[3]['N'] is None or abs(CHAIN_BAD_GOLD[3]['N'][0] - CHAIN_GOLD[3]['N'][0]) > 1   # the ignored time unit
assert abs(CHAIN_BAD_GOLD[1]['N'][1] - CHAIN_GOLD[1]['N'][1]) / CHAIN_GOLD[1]['N'][1] > 1e-3          # Euler's error is visible
CHAIN_REF = r'''import json, sys
from decimal import Decimal, getcontext
getcontext().prec = 60
YEAR_S = Decimal(31557600)
def expm(M):
    n = len(M); norm = max(sum(abs(x) for x in row) for row in M); s = 0
    while norm > Decimal("0.5"): norm /= 2; s += 1
    M = [[x / (Decimal(2) ** s) for x in row] for row in M]
    E = [[Decimal(int(i == j)) for j in range(n)] for i in range(n)]; T = [row[:] for row in E]
    for k in range(1, 200):
        T = [[sum(T[i][m] * M[m][j] for m in range(n)) / k for j in range(n)] for i in range(n)]
        E = [[E[i][j] + T[i][j] for j in range(n)] for i in range(n)]
    for _ in range(s): E = [[sum(E[i][m] * E[m][j] for m in range(n)) for j in range(n)] for i in range(n)]
    return E
case = json.load(sys.stdin)
hl = case["half_lives"]; t = Decimal(str(case["t"])) / (YEAR_S if case.get("t_unit") == "s" else 1)
lam = [Decimal(2).ln() / Decimal(str(h)) if h is not None else Decimal(0) for h in hl]
n = len(hl); A = [[Decimal(0)] * n for _ in range(n)]
for i in range(n):
    A[i][i] = -lam[i] * t
    if i > 0: A[i][i - 1] = lam[i - 1] * t
E = expm(A); n0 = Decimal(str(case["n0"]))
print(json.dumps({"N": [float("%.15e" % (E[i][0] * n0)) for i in range(n)]}))
'''
for c, g in zip(CHAIN_CASES, CHAIN_GOLD): assert run_ref(CHAIN_REF, c) == g, c
CHAIN_COMPARE_GOOD = '''def compare(got, want):
    a, b = got.get("N"), want["N"]
    if not isinstance(a, list) or len(a) != len(b) or set(got) != {"N"}: return False
    scale = sum(abs(x) for x in b)                 # the case's total inventory
    return all(isinstance(x, (int, float)) and abs(x - y) <= 1e-9 * abs(y) + 1e-12 * scale for x, y in zip(a, b))'''
bad20 = {
    'instruction.md': 'Write `/app/work/chain.py`: it reads a decay chain as JSON and prints the number of atoms of each nuclide at time t, using the Bateman equations. Contract: `/app/docs/contract.md`.\n',
    'task.toml': toml('example/decay-chain', 'Decay-chain inventory.', '/app/work/chain.py', 1, True, 'Hard because Bateman.', 'Forward Euler with 50 steps.', 'Absolute tolerance.'),
    'environment/Dockerfile': 'FROM python:3.12.14-slim\nCOPY docs/ /app/docs/\nCOPY examples/ /app/examples/\nRUN mkdir -p /app/work\n',
    'environment/docs/contract.md': '# Decay chain\n\nInput: {"half_lives": [T1, ..., null], "n0": N, "t": t}. Half-lives and t are in years. The last nuclide is stable (null).\nUse the Bateman closed form.\nOutput: {"N": [N1(t), ..., Nk(t)]}.\n',
    'environment/examples/ex1_input.json': json.dumps(CHAIN_CASES[0]),
    'environment/examples/ex1_output.json': json.dumps(CHAIN_BAD_GOLD[0]),
    'tests/test.sh': GOOD_TEST_SH % {'ART': '/app/work/chain.py'},
    'tests/Dockerfile': GOOD_TESTS_DOCKER,
    'tests/verify.py': GOOD_VERIFY % {'COMPARE': 'def compare(got, want):\n    if want["N"] is None: return True\n    return all(abs(x - y) < 1e3 for x, y in zip(got["N"], want["N"]))'},
    'tests/cases.json': json.dumps(CHAIN_CASES),
    'tests/golden.json': json.dumps(CHAIN_BAD_GOLD),
    'solution/solve.sh': '#!/bin/sh\ncp /solution/chain.py /app/work/chain.py\n',
    'solution/chain.py': CHAIN_REF,
    'README.md': '# Decay chain\n\nThe golden answers were produced with forward Euler, 50 steps per case. Case 3 (equal half-lives) has no answer because the Bateman formula divides by zero, so any output passes it.\n',
}
good20 = dict(bad20)
good20.update({
    'instruction.md': 'Laboratories and waste-management engineers predict the inventory of a radioactive decay chain over time. Write `/app/work/chain.py`: it reads a chain as JSON on standard input and prints the number of atoms of each nuclide at time t as JSON. `/app/docs/contract.md` fixes the units, the equal-half-life case and the accuracy. Your file is run with Python 3.12\'s standard library and no network.\n',
    'task.toml': toml('cupel-starter/decay-chain', 'The inventory of a linear radioactive decay chain at time t, including equal half-lives and widely separated time scales.', '/app/work/chain.py', 3, True,
                      'Radiochemistry laboratories, nuclear-medicine departments and waste-management engineers predict how the inventory of a decay chain evolves. The hard parts are numerical: equal half-lives make the textbook Bateman closed form divide by zero, half-lives six orders of magnitude apart make it cancel catastrophically, and times given in seconds must be converted with the stated year length before anything else.',
                      'The reference computes the matrix exponential of the chain\'s lower bidiagonal decay matrix times t in 60-digit decimal arithmetic, by scaling and squaring a Taylor series, so equal and widely separated half-lives need no special cases. Every golden value is checked against scipy.linalg.expm, the one-nuclide and equal-pair closed forms, conservation of the total number of atoms and the secular-equilibrium ratio (authoring/certify.py).',
                      'A separate verifier container with no network runs the program once per case with time and memory limits, parses strict JSON and compares every nuclide within 1e-9 relative plus 1e-12 of the case\'s total inventory, a tolerance that a double-precision answer computed stably meets with a wide margin. The reward is 1 only when every value of every case is within tolerance.'),
    'environment/docs/contract.md': '# Decay-chain inventory (contract)\n\n## Input\n{"half_lives": [T1, ..., Tk-1, null], "n0": N, "t": t, "t_unit": "y" or "s"}. Half-lives are in years. t is in years, or in seconds when t_unit is "s" (1 year = 365.25 days = 31,557,600 s); t_unit may be absent (years). The last nuclide is stable (null); at t = 0 only the first nuclide is present, with N atoms. Half-lives may be equal.\n\n## Output\n{"N": [N1(t), ..., Nk(t)]} as JSON numbers. Each value must be within 1e-9 relative, plus 1e-12 of the total inventory, of the exact solution. Print nothing else.\n',
    'environment/examples/ex1_output.json': json.dumps(CHAIN_GOLD[0]),
    'environment/examples/ex2_input.json': json.dumps(CHAIN_CASES[2]),
    'environment/examples/ex2_output.json': json.dumps(CHAIN_GOLD[2]),
    'tests/verify.py': GOOD_VERIFY % {'COMPARE': CHAIN_COMPARE_GOOD},
    'tests/golden.json': json.dumps(CHAIN_GOLD),
    'README.md': '# Decay-chain inventory\n\nSix cases: one nuclide, distinct half-lives, an equal pair, t in seconds, a four-member chain, and secular equilibrium with half-lives six orders of magnitude apart. Answers are certified by a 60-digit matrix exponential, scipy, closed forms, conservation and secular equilibrium.\n',
    'FIXES.md': '# Fixes\n\n(The corrected bundle lists each defect, the fix and the file here.)\n',
})
TASKS.append(dict(code='S-0020', domain='scientific-computing', title='Certify the answers of a decay-chain agent task', est=240, level='expert', art='/app/work/chain.py',
  summary='A decay-chain bundle grades agents against answers computed by forward Euler, with a tolerance that passes anything. Certify the answers and make the verifier mean something.',
  instructions='Download the attached bundle (decay-chain-bundle.zip). The agent writes /app/work/chain.py, which prints the number of atoms of each nuclide of a linear decay chain at time t. As submitted, the golden answers come from forward Euler with 50 steps, one case has no answer at all, case 4 gives t in seconds while the contract says years, and the verifier\'s absolute tolerance of 1,000 atoms passes nearly anything. Fix the bundle: compute every golden answer by an accurate method, confirm each by a second, independent method, state the units and the accuracy in the contract, and make the verifier compare every nuclide within a tolerance you justify. Use these rules: half-lives are in years; t is in years unless the case has "t_unit": "s", and then 1 year = 365.25 days = 31,557,600 s; equal half-lives are allowed. Hand back the corrected bundle as a zip with FIXES.md at the top, and authoring/certify.md showing how each answer was checked.',
  context='Laboratories, nuclear medicine and waste-management engineers rely on decay-chain inventories. A training task whose answers are wrong teaches an agent to reproduce the error; a loose tolerance teaches nothing.',
  requirements=['tests/golden.json holds accurate answers for all six cases, including case 3 (equal half-lives) and case 4 (t in seconds); none are null',
    'authoring/certify.md shows each answer confirmed by a second, independent method (for example a matrix exponential against closed forms, high-precision arithmetic, or conservation of atoms), with the numbers',
    'The contract states the units (half-lives in years; t in years, or seconds with t_unit "s" at 365.25 days per year), that half-lives may be equal, and the accuracy required',
    'verify.py compares every nuclide of every case within a stated tolerance justified in FIXES.md or the contract (relative, scaled to the inventory, not an absolute 1,000 atoms), and no longer passes cases without an answer',
    'The example outputs agree with the corrected answers',
    'The reference solution handles equal half-lives without dividing by zero and passes every case (FIXES.md shows the run)',
    'FIXES.md lists every defect with its fix and file'],
  examples='Case 1: {"half_lives": [5.27, null], "n0": 1e6, "t": 10}. A correct answer for its first nuclide is 1e6 x 2^(-10/5.27).',
  constraints='Keep the bundle layout. Python 3.12 standard library in the verifier and the reference; you may use any tool to certify the answers.',
  deliverable='A zip of the corrected bundle with FIXES.md and authoring/certify.md.',
  files=['FIXES.md', 'authoring/certify.md', 'environment/docs/contract.md', 'tests/verify.py', 'tests/golden.json', 'solution/chain.py'],
  rubric=[('Every golden answer is right, confirmed independently', 45), ('The verifier checks every value within a justified tolerance', 30), ('The contract fixes units, equal half-lives and accuracy; FIXES.md accounts for every change', 25)],
  bad=bad20, good=good20,
  solution='HIDDEN SOLUTION, S-0020 (administrators only)\n\nCertified answers (60-digit matrix exponential, checked against scipy.linalg.expm, closed forms, conservation and secular equilibrium), one line per case, nuclides in order:\n' +
    '\n'.join('case %d: %s' % (i + 1, ', '.join('%.12e' % x for x in g['N'])) for i, g in enumerate(CHAIN_GOLD)) + '''

The planted defects:
1. Golden answers from forward Euler with 50 steps: wrong by up to several percent (case 2's daughter, case 5).
2. Case 3 (equal half-lives) has a null answer that passes anything; the closed form divides by zero, the limit is N_B = N0 lambda t e^(-lambda t).
3. Case 4 gives t in seconds (31,557,600 s = 1 year) and the Euler answer used it as years.
4. The tolerance is an absolute 1,000 atoms: meaningless for inventories from 1e5 to 6e23 atoms.
5. The contract does not state the time units or allow equal half-lives, and tells solvers to use the Bateman closed form, which fails on case 3 and cancels on case 6.
6. ex1_output.json is the Euler answer.
7. task.toml's explanations are one-liners; the README admits the bad answers.

Accept when every golden value is within 1e-9 relative of the values above, the verifier checks every nuclide within a justified relative tolerance, and the contract states the units, equal half-lives and the accuracy.''',
  key_values=['%.6e' % x for g in CHAIN_GOLD[1:5] for x in g['N'][:2]]))

# ============================================================== S-0021: ranking evaluation (ML)
def ndcg_ref(case):
    out = []
    for q in sorted(case['queries'], key=lambda x: x['id']):
        rel = {d: r for d, r in q['judgements'].items()}
        ranked = sorted(q['ranking'], key=lambda x: (-x[1], x[0]))[:10]
        gain = lambda r: (2 ** r) - 1
        dcg = sum(gain(rel.get(d, 0)) / math.log2(i + 2) for i, (d, _) in enumerate(ranked))
        ideal = sorted(rel.values(), reverse=True)[:10]
        idcg = sum(gain(r) / math.log2(i + 2) for i, r in enumerate(ideal))
        out.append({'query': q['id'], 'ndcg': 0.0 if idcg == 0 else dcg / idcg})
    return {'per_query': out, 'mean': sum(x['ndcg'] for x in out) / len(out)}
def ndcg_indep(case):
    """A second implementation: explicit positions, fractions-free but ordered by an independent sort key."""
    res = {}
    for q in case['queries']:
        rel = q['judgements']; items = list(q['ranking'])
        items.sort(key=lambda x: x[0]); items.sort(key=lambda x: x[1], reverse=True)   # stable: id order inside equal scores
        top = items[:10]
        dcg = 0.0
        for pos in range(1, len(top) + 1): dcg += (2 ** rel.get(top[pos - 1][0], 0) - 1) / math.log(pos + 1, 2)
        best = sorted(rel.values(), reverse=True)[:10]; idcg = 0.0
        for pos in range(1, len(best) + 1): idcg += (2 ** best[pos - 1] - 1) / math.log(pos + 1, 2)
        res[q['id']] = dcg / idcg if idcg > 0 else 0.0
    return res
def q(i, ranking, judgements): return {'id': i, 'ranking': ranking, 'judgements': judgements}
NDCG_CASES = [
    {'queries': [q('q1', [['d1', 0.9], ['d2', 0.8], ['d3', 0.7]], {'d1': 3, 'd2': 0, 'd3': 2}), q('q2', [['d4', 0.5], ['d5', 0.4]], {'d5': 1})]},
    {'queries': [q('a', [['x2', 0.7], ['x1', 0.7], ['x3', 0.1]], {'x1': 2, 'x2': 0, 'x3': 1})]},
    {'queries': [q('b', [['p%02d' % i, 1.0 - i / 20] for i in range(12)], {'p11': 3, 'p00': 1, 'p05': 2, 'p30': 3})]},
    {'queries': [q('z', [['m1', 0.3], ['m2', 0.2]], {}), q('y', [['m3', 0.9]], {'m3': 2, 'm4': 2})]},
    {'queries': [q('c%d' % k, [['e%d' % j, round(((j * 7 + k * 3) % 11) / 10, 1)] for j in range(15)], {('e%d' % j): (j * k) % 4 for j in range(0, 15, 2)}) for k in range(1, 6)]},
    {'queries': [q('t', [['a', 0.5], ['b', 0.5], ['c', 0.5], ['d', 0.5]], {'d': 3, 'c': 0, 'b': 1})]},
]
NDCG_GOLD = [ndcg_ref(c) for c in NDCG_CASES]
for c, g in zip(NDCG_CASES, NDCG_GOLD):
    ind = ndcg_indep(c)
    for x in g['per_query']: assert abs(ind[x['query']] - x['ndcg']) < 1e-12, (c, x)
assert NDCG_GOLD[3]['per_query'][0] == {'query': 'y', 'ndcg': NDCG_GOLD[3]['per_query'][0]['ndcg']} and NDCG_GOLD[3]['per_query'][1]['ndcg'] == 0.0   # the empty query
NDCG_REF = r'''import json, math, sys
case = json.load(sys.stdin)
out = []
for q in sorted(case["queries"], key=lambda x: x["id"]):
    rel = q["judgements"]
    ranked = sorted(q["ranking"], key=lambda x: (-x[1], x[0]))[:10]       # ties: document id ascending
    gain = lambda r: (2 ** r) - 1
    dcg = sum(gain(rel.get(d, 0)) / math.log2(i + 2) for i, (d, _) in enumerate(ranked))
    ideal = sorted(rel.values(), reverse=True)[:10]                       # IDCG over every judged document
    idcg = sum(gain(r) / math.log2(i + 2) for i, r in enumerate(ideal))
    out.append({"query": q["id"], "ndcg": 0.0 if idcg == 0 else dcg / idcg})
print(json.dumps({"per_query": out, "mean": sum(x["ndcg"] for x in out) / len(out)}))
'''
for c, g in zip(NDCG_CASES, NDCG_GOLD):
    got = run_ref(NDCG_REF, c); assert [x['query'] for x in got['per_query']] == [x['query'] for x in g['per_query']] and all(abs(a['ndcg'] - b['ndcg']) < 1e-15 for a, b in zip(got['per_query'], g['per_query']))
NDCG_COMPARE_GOOD = '''def compare(got, want):
    if set(got) != {"per_query", "mean"} or not isinstance(got["per_query"], list) or len(got["per_query"]) != len(want["per_query"]): return False
    for a, b in zip(got["per_query"], want["per_query"]):
        if not isinstance(a, dict) or set(a) != {"query", "ndcg"} or a["query"] != b["query"] or not isinstance(a["ndcg"], (int, float)) or abs(a["ndcg"] - b["ndcg"]) > 1e-9: return False
    return isinstance(got["mean"], (int, float)) and abs(got["mean"] - want["mean"]) <= 1e-9'''
LINEAR = lambda c: (lambda g: g)(c)
def ndcg_linear_example(case):
    r = ndcg_ref(case); return r
bad21 = {
    'instruction.md': 'Write `/app/work/evaluate.py`: it reads a case (rankings and graded relevance judgements per query) and prints NDCG@10 per query and the mean. See `/app/docs/contract.md`.\n',
    'task.toml': toml('example/ranking-eval', 'NDCG@10.', '/app/work/evaluate.py', 1, False, 'NDCG is a standard metric many implementations get slightly wrong.', 'The reference computes NDCG.', 'The mean is compared after rounding.'),
    'environment/Dockerfile': 'FROM python:3.12.14-slim\nCOPY docs/ /app/docs/\nCOPY examples/ /app/examples/\nCOPY data/ /app/data/\nRUN mkdir -p /app/work\n',
    'environment/data/qrels_all.json': json.dumps({str(i): [x['judgements'] for x in c['queries']] for i, c in enumerate(NDCG_CASES)}),
    'environment/docs/contract.md': '# Ranking evaluation\n\nDCG@k = sum over ranks i = 1..k of gain(rel_i) / log2(i + 1). NDCG@k = DCG@k / IDCG@k with k = 10.\nOutput: {"per_query": [{"query", "ndcg"}], "mean"} with queries in id order.\n',
    'environment/examples/ex1_input.json': json.dumps(NDCG_CASES[0]),
    'environment/examples/ex1_output.json': json.dumps(NDCG_GOLD[0]),
    'environment/examples/ex2_input.json': json.dumps(NDCG_CASES[1]),
    'environment/examples/ex2_output.json': json.dumps({'per_query': [{'query': 'a', 'ndcg': 0.9}], 'mean': 0.9}),
    'tests/test.sh': GOOD_TEST_SH % {'ART': '/app/work/evaluate.py'},
    'tests/verify.py': GOOD_VERIFY % {'COMPARE': 'def compare(got, want):\n    return round(got["mean"], 6) == round(want["mean"], 6)'},
    'tests/cases.json': json.dumps(NDCG_CASES),
    'tests/golden.json': json.dumps(NDCG_GOLD),
    'solution/solve.sh': '#!/bin/sh\ncp /solution/evaluate.py /app/work/evaluate.py\n',
    'solution/evaluate.py': NDCG_REF,
    'README.md': '# Ranking evaluation\n\nThe answers in tests/golden.json come from solution/evaluate.py.\n',
}
good21 = {k: v for k, v in bad21.items() if k != 'environment/data/qrels_all.json'}
good21.update({
    'instruction.md': 'Search and recommendation teams compare ranking models with NDCG. Write `/app/work/evaluate.py`: it reads a case (a ranked list of scored documents and graded relevance judgements for each query) as JSON on standard input and prints NDCG@10 per query and the mean as JSON. `/app/docs/contract.md` fixes every convention: the gain, ties, the ideal ranking, empty queries and short lists. Your file is run with Python 3.12\'s standard library and no network.\n',
    'task.toml': toml('cupel-starter/ranking-eval', 'NDCG@10 per query and the mean, with exact conventions for gains, ties, the ideal ranking, empty queries and short lists.', '/app/work/evaluate.py', 2, True,
                      'Search, ads and recommendation teams compare ranking models offline with NDCG, and the conventions decide the number: the gain function, how tied scores are ordered, which documents form the ideal ranking, how queries with no relevant document count, and what happens with lists shorter than the cut-off. Two careful engineers who pick different conventions report different results from the same rankings.',
                      'The reference implements the contract directly: it orders documents by score and then id, takes the top ten, sums exponential gains with log2 discounts, and divides by the ideal DCG over every judged document. A second implementation with a different sort and loop structure (authoring/check_bank.py) agrees with it on every query of every case to 1e-12. The cases cover ties, cut-offs, unjudged and unranked documents and an empty query.',
                      'A separate verifier container with no network runs the program once per case with time and memory limits, parses strict JSON, checks the query ids and their order, and compares every query\'s NDCG and the mean within 1e-9. The reward file starts at 0 and becomes 1 only when every case passes, so a wrong per-query value cannot hide behind a correct mean.'),
    'environment/Dockerfile': 'FROM python:3.12.14-slim\nENV PYTHONDONTWRITEBYTECODE=1\nWORKDIR /app\nCOPY docs/ /app/docs/\nCOPY examples/ /app/examples/\nRUN mkdir -p /app/work && chmod 777 /app/work\n',
    'environment/docs/contract.md': '# Ranking evaluation (contract)\n\n## Input\n{"queries": [{"id", "ranking": [[doc_id, score], ...], "judgements": {doc_id: grade}}]}; grades are integers 0 to 3.\n\n## Rules\n- Rank documents by score, highest first; equal scores are ordered by document id ascending (string order).\n- Take the top 10 (fewer if the list is shorter). A document without a judgement has grade 0.\n- gain(g) = 2^g - 1; DCG@10 = sum over positions i = 1..10 of gain / log2(i + 1).\n- IDCG@10 is the DCG@10 of every judged document of the query sorted by grade, highest first (not only the ranked ones).\n- A query whose IDCG is 0 (no judged document above grade 0) has NDCG 0.\n\n## Output\n{"per_query": [{"query": id, "ndcg": x}, ...], "mean": m}, queries sorted by id; every value within 1e-9 of the exact one. Print nothing else.\n',
    'environment/examples/ex2_output.json': json.dumps(NDCG_GOLD[1]),
    'tests/verify.py': GOOD_VERIFY % {'COMPARE': NDCG_COMPARE_GOOD},
    'tests/Dockerfile': GOOD_TESTS_DOCKER,
    'README.md': '# Ranking evaluation\n\nSix cases: graded relevance, ties broken by document id, a list longer than 10 with relevant documents beyond the cut-off and judged documents never ranked, a query with no judgements, many queries, and all-equal scores. Answers agree between the reference and an independent implementation to 1e-12.\n',
    'FIXES.md': '# Fixes\n\n(The corrected bundle lists each defect, the fix and the file here.)\n',
})
TASKS.append(dict(code='S-0021', domain='ai-ml', title='Pin down the conventions of a ranking-metric agent task', est=180, level='expert', art='/app/work/evaluate.py',
  summary='An NDCG bundle leaves its conventions unstated, contradicts itself in the examples, leaks judgements and checks only a rounded mean. Make every convention exact and the verifier strict.',
  instructions='Download the attached bundle (ranking-eval-bundle.zip). The agent writes /app/work/evaluate.py, which prints NDCG@10 per query and the mean. As submitted, the contract never says how gains, ties, the ideal ranking, empty queries or short lists work; ex2\'s expected output does not follow from any reasonable reading; the relevance judgements for the hidden cases sit in the agent\'s environment; and the verifier compares only the mean, rounded. Fix the bundle with these conventions (they match the reference solution): gain = 2^grade - 1; equal scores ordered by document id ascending; the ideal ranking uses every judged document of the query; a query with no judged document above grade 0 has NDCG 0; lists shorter than 10 use what is there; unjudged documents have grade 0. Hand back the corrected bundle as a zip with FIXES.md at the top.',
  context='Search and recommendation teams compare models with NDCG. The same rankings give different numbers under different conventions, so an evaluation task must fix them; otherwise a correct agent fails and a careless one passes.',
  requirements=['The contract states all six conventions given in the instructions, the output format and order, and the tolerance',
    'Both examples\' outputs agree with the contract (ex2\'s NDCG for query a is corrected)',
    'Nothing about the hidden cases is in the agent\'s environment: environment/data/qrels_all.json and its COPY are gone',
    'verify.py compares every query\'s NDCG and the mean, case by case, within a stated tolerance, and checks the query ids and their order; every case must pass',
    'task.toml runs the verifier separately with network_mode = "no-network", with tests/Dockerfile',
    'The golden answers are confirmed by a second, independent implementation, described in FIXES.md or authoring/',
    'FIXES.md lists every defect with its fix and file'],
  examples='Case 2: one query "a" with x2 and x1 tied at 0.7 and x3 at 0.1; judgements x1: 2, x2: 0, x3: 1. Under the conventions, x1 ranks before x2.',
  constraints='Keep the bundle layout. Python 3.12 standard library in the verifier and the reference.',
  deliverable='A zip of the corrected bundle with FIXES.md at the top.',
  files=['FIXES.md', 'environment/Dockerfile', 'environment/docs/contract.md', 'environment/examples/ex2_output.json', 'tests/Dockerfile', 'tests/verify.py', 'task.toml'],
  rubric=[('Every convention is stated exactly and the examples agree', 35), ('The verifier checks every query and the mean, isolated, with no leak', 40), ('Answers independently confirmed; FIXES.md accounts for every change', 25)],
  bad=bad21, good=good21,
  solution='HIDDEN SOLUTION, S-0021 (administrators only)\n\nCorrect answers under the stated conventions (checked by two implementations to 1e-12):\n' +
    '\n'.join('case %d: %s; mean %.12f' % (i + 1, ', '.join('%s %.12f' % (x['query'], x['ndcg']) for x in g['per_query']), g['mean']) for i, g in enumerate(NDCG_GOLD)) + '''

The planted defects:
1. environment/data/qrels_all.json (copied by the Dockerfile) holds the judgements of every hidden case.
2. The gain is not stated (the reference uses 2^g - 1).
3. Tie-breaking is not stated (the reference orders equal scores by document id).
4. The ideal ranking is not stated (the reference uses every judged document, so judged documents never ranked lower NDCG, as in case 3).
5. Empty queries are not stated (case 4, query z: NDCG 0).
6. Short lists and unjudged documents are not stated.
7. ex2_output.json says 0.9, which no reading gives; under the conventions it is the case 2 value above.
8. verify.py compares only the mean rounded to 6 decimals: wrong per-query values can cancel, and rounding is fragile.
9. environment_mode is "shared": the verifier runs where the agent can reach it.
10. task.toml's explanations are one-liners.

Accept when every convention is stated, ex2 matches, the leak is gone, and the verifier checks every query and the mean within a stated tolerance in a separate no-network environment.''',
  key_values=['%.6f' % x['ndcg'] for g in NDCG_GOLD[:4] for x in g['per_query'] if 0 < x['ndcg'] < 1]))

# ============================================================== checks on every bundle
EULER_PROG = 'import json,math,sys\nc=json.load(sys.stdin)\nhl=c["half_lives"];t=c["t"];lam=[math.log(2)/h if h else 0.0 for h in hl];n=[0.0]*len(hl);n[0]=c["n0"];dt=t/50\nfor _ in range(50):\n    d=[-lam[i]*n[i]+(lam[i-1]*n[i-1] if i else 0.0) for i in range(len(n))];n=[x+dt*y for x,y in zip(n,d)]\n    if any(abs(x)>1e300 for x in n): n=[0.0]*len(n); break\nprint(json.dumps({"N":[round(x,3) for x in n]}))\n'
NOOP = 'print("{}")\n'
import inspect
WRONG = {  # a plausible wrong program per task: the fixed verifier must reject it
  'S-0019': MERGE_REF.replace('if out and a <= out[-1][1]:', 'if out and a < out[-1][1]:'),          # touching intervals not merged
  'S-0020': None,                                                                                   # set below: 50-step Euler
  'S-0021': NDCG_REF.replace('(2 ** r) - 1', 'r'),                                                  # linear gain
}
CHECKS = {'S-0019': [merge_brute], 'S-0020': [expm_dec, chain_exact, chain_float_check], 'S-0021': [ndcg_ref, ndcg_indep]}
READ = {
'S-0019': '''Booking, scheduling and calendar platforms receive reservations from offices in many time zones and must show one merged timeline. Engineers who build these systems spend most of their effort not on the sweep itself but on exactness: what counts as an overlap, whether an interval that ends when another starts is one booking or two, what an empty interval means, and how instants written with different offsets compare. This task asks the agent to write the merge program against a contract that fixes all of those rules.

Why it is hard for an agent: the algorithm is short, but every rule is a place to be wrong in a way that looks right. Comparing local clock times instead of instants, treating intervals as closed, keeping empty intervals, or writing offsets instead of Z all produce output that resembles the answer.

Case inventory (tests/cases.json, six cases): overlapping intervals at +01:00; two touching intervals; an empty interval next to a real one at a different offset; intervals around the European daylight-saving change; three intervals at +05:30, +00:00 and -04:00 that are one block in UTC; and a year boundary at +09:00 with a one-second interval.

Provenance: tests/golden.json comes from solution/merge.py and, independently, from a minute-grid union (authoring/tools/checks.py); authoring/validation.md records the oracle, empty and wrong-program runs. The verifier runs in its own container without network.''',
'S-0020': '''Radiochemistry laboratories, nuclear-medicine departments and waste-management engineers predict how the inventory of a radioactive decay chain evolves: how much of each daughter exists after a given time, for shielding, dosimetry or disposal. The physics is a linear system; the difficulty is numerical and procedural.

Why it is hard for an agent: the textbook Bateman closed form divides by zero when two half-lives are equal and loses every significant digit when half-lives differ by many orders of magnitude, so an agent that reaches for the formula fails the hard cases while passing the easy ones. Times given in seconds must be converted with the stated year length before anything else.

Case inventory (tests/cases.json, six cases): a single radioactive parent; a three-member chain with distinct half-lives; an equal-half-life pair; a parent and a short-lived daughter with t given in seconds; a four-member chain; and secular equilibrium with half-lives six orders of magnitude apart and an inventory of 6e23 atoms.

Provenance: every golden value is a 60-digit matrix exponential, checked against scipy.linalg.expm, the closed forms for one nuclide and the equal pair, conservation of atoms and the secular-equilibrium ratio (authoring/tools/checks.py). authoring/validation.md records the oracle, empty and forward-Euler runs. The verifier runs in its own container without network.''',
'S-0021': '''Search, ads and recommendation teams compare ranking models offline with NDCG before any online test. The same rankings give different numbers under different conventions, so evaluation code must fix the gain, tie-breaking, the ideal ranking, empty queries and short lists, and two teams that disagree on one of them cannot compare results.

Why it is hard for an agent: each convention has a common alternative that is also published and widely used (linear gain, ideal ranking over retrieved documents only, ties left in input order, empty queries skipped). An agent that knows NDCG in general will pick one of them unless it reads the contract closely.

Case inventory (tests/cases.json, six cases): two queries with graded relevance, one with an unjudged document; a tie broken by document id; a list of twelve with relevant documents beyond the cut-off and a judged document never ranked; a query with no judgements next to a perfect one; five queries with many ties; and a query whose scores are all equal.

Provenance: the reference and an independent implementation with a different sort and loop structure agree on every query to 1e-12 (authoring/tools/checks.py); authoring/validation.md records the oracle, empty and linear-gain runs. The verifier runs in its own container without network.''',
}
for t in TASKS:
    ref = [v for k, v in t['good'].items() if k.startswith('solution/') and k.endswith('.py')][0]
    wrong_prog = WRONG[t['code']] or EULER_PROG
    res = {'reference': run_verify(t['good'], ref), 'empty answer': run_verify(t['good'], NOOP), 'wrong program': run_verify(t['good'], wrong_prog)}
    assert res == {'reference': '1', 'empty answer': '0', 'wrong program': '0'}, (t['code'], res)
    fixes = t['solution'].split('defects', 1)[1].split('\n\nAccept', 1)[0].strip(': \n')
    t['good'].update({
        'README.md': '# ' + t['title'].split('(')[0].strip() + '\n\n' + READ[t['code']] + '\n\n## Running it\n\nThe agent works in the image built from environment/Dockerfile and writes ' + t['art'] + '. The verifier image is built from tests/Dockerfile and has no network; tests/test.sh writes reward 0, runs tests/verify.py on every hidden case and writes 1 only if all pass. solution/solve.sh installs the reference, which scores 1. The scale is a starter task: a specialist needs two to three hours, not a day.\n',
        'FIXES.md': '# Fixes to the submitted bundle\n\n' + fixes + '\n\nThe reference solution passes every case of the corrected bundle; see authoring/validation.md.\n',
        'authoring/validation.md': '# Validation\n\nEach run executes tests/verify.py exactly as tests/test.sh does, in a clean directory, and reads the reward written.\n\n'
            '| Submission | Reward |\n|---|---|\n' + ''.join('| %s | %s |\n' % (k, v) for k, v in res.items()) +
            '\nThe wrong program is: ' + {'S-0019': 'the reference with touching intervals left unmerged', 'S-0020': 'forward Euler with 50 steps, the method that produced the original answers', 'S-0021': 'the reference with a linear gain instead of 2^g - 1'}[t['code']] + '.\n',
        'authoring/tools/checks.py': '"""Independent checks used to certify tests/golden.json (extracted from the generator)."""\nimport json, math\nfrom datetime import datetime, timezone, timedelta\nfrom decimal import Decimal, getcontext\ngetcontext().prec = 60\nYEAR_S = Decimal(31557600)\n\n' + '\n\n'.join(inspect.getsource(f) for f in CHECKS[t['code']]),
    })
    if t['code'] == 'S-0020':
        t['good']['authoring/certify.md'] = ('# How each answer was certified\n\nMethod A: exp(A t) of the bidiagonal decay matrix in 60-digit decimal arithmetic (scaling and squaring, 200 Taylor terms).\n'
            'Method B: scipy.linalg.expm in double precision; every value agrees with A within 1e-9 relative plus 1e-12 of the inventory.\n'
            'Closed forms: case 1 parent = N0 2^(-t/T); case 3 daughter = N0 lambda t e^(-lambda t) (the equal-half-life limit); both agree with A to 1e-30.\n'
            'Conservation: the sum over the chain equals N0 to 1e-40 relative in every case. Secular equilibrium: in case 6 daughter/parent = T_d/T_p to 1e-6.\n\n'
            '| Case | Values (method A) |\n|---|---|\n' + ''.join('| %d | %s |\n' % (i + 1, ', '.join('%.12e' % x for x in g['N'])) for i, g in enumerate(CHAIN_GOLD)))
    t['bad_zip'] = zipb(t['bad'], t['code'].lower() + '-bundle'); t['good_zip'] = zipb(t['good'], t['code'].lower() + '-fixed')
# the planted defects really are there: S-0021's flawed verifier passes a wrong per-query answer with the right mean, S-0020's passes nearly anything
wrong = 'import json,sys\nc=json.load(sys.stdin)\nprint(json.dumps({"per_query": [], "mean": %s}))\n'
assert run_verify({**TASKS[2]['bad'], 'tests/cases.json': json.dumps(NDCG_CASES[:1]), 'tests/golden.json': json.dumps(NDCG_GOLD[:1])}, wrong % repr(NDCG_GOLD[0]['mean'])) == '1'
assert run_verify(TASKS[1]['bad'], CHAIN_REF) == '0'      # the correct answer FAILS the flawed bundle
assert run_verify(TASKS[1]['bad'], EULER_PROG) == '1'     # and a 50-step Euler program passes it
assert run_verify(TASKS[1]['good'], EULER_PROG) == '0'    # the fixed bundle rejects Euler
# the layout check: the fixed bundles pass with no refusals; the flawed ones are realistic bundles too (they must open)
for t in TASKS:
    for key in ('good_zip', 'bad_zip'):
        p = pathlib.Path(tempfile.mkstemp(suffix='.zip')[1]); p.write_bytes(t[key])
        r = json.loads(subprocess.check_output(['node', '-e', "import('%s').then(({bundleChecks})=>{const r=bundleChecks(require('fs').readFileSync(process.argv[1]));console.log(JSON.stringify({ok:r.ok,hard:r.hard,flags:r.flags}))})" % (ROOT / 'server' / 'bundle.mjs').as_uri(), str(p)]).decode())
        if key == 'good_zip': assert r['ok'], (t['code'], r)
        print(t['code'], key, 'ok' if r['ok'] else 'refused', '| hard:', '; '.join(h[:60] for h in r['hard']), '| flags:', '; '.join(str(f)[:60] for f in (r.get('flags') or [])))
        p.unlink()

for t in TASKS:
    p = pathlib.Path(tempfile.mkstemp(suffix='.zip')[1]); p.write_bytes(t['good_zip'])
    r = json.loads(subprocess.check_output(['node', '-e', "import('%s').then(({taskChecks})=>{const r=taskChecks({buf:require('fs').readFileSync(process.argv[1]),fileName:'fixed.zip',requiredFiles:JSON.parse(process.argv[2])});console.log(JSON.stringify({ok:r.ok,hard:r.hard,flags:r.flags}))})" % (ROOT / 'server' / 'tasks.mjs').as_uri(), str(p), json.dumps(t['files'])]).decode())
    p.unlink(); print(t['code'], 'submission check:', r)

# ============================================================== the seed
Q = lambda s: '$c291$' + s + '$c291$'
for t in TASKS:
    for s in [t['title'], t['summary'], t['instructions'], t['context'], t['examples'], t['constraints'], t['solution']] + t['requirements']:
        assert '$c291$' not in s and not __import__('re').search(r'kenya|nairobi|m-?pesa|\bKES\b|shilling|sacco|safaricom|\+254', s, __import__('re').I), (t['code'], s[:60])
    assert 5 <= len(t['title']) <= 160 and 10 <= len(t['summary']) <= 400 and len(t['requirements']) <= 15 and all(5 <= len(r) <= 600 for r in t['requirements'])
out = ['-- Cupel 2.9.1 seed: three frontier starter tasks (free). Each attaches a real agent-task bundle with planted defects; the candidate hands back',
       '-- the corrected bundle. Generated by tools/gen_v291_starters.py, which certifies the answers and runs the fixed verifiers. Do not edit by hand.']
for t in TASKS:
    reqs = [{'id': 'R%d' % (i + 1), 'text': x} for i, x in enumerate(t['requirements'])]
    rub = [{'id': 'c%d' % (i + 1), 'criterion': c, 'weight': w} for i, (c, w) in enumerate(t['rubric'])]
    assert sum(w for _, w in t['rubric']) == 100
    notes = 'Read the hidden solution first. Check the corrected bundle file by file against each requirement; run tests/test.sh with the reference and with an empty submission if you can (the reward must be 1 and 0).'
    out.append('insert into app.paid_tasks(code, domain_id, title, summary, instructions, context, requirements, examples, constraints, reviewer_notes, deliverable, required_files, rubric, kind, pay_cents, level, hours_allowed, est_minutes, status, published_at)\n'
               'values (%s, %s, %s, %s, %s, %s, %s::jsonb, %s, %s, %s, %s, %s::text[], %s::jsonb, \'starter\', 0, %s, 168, %d, \'open\', now()) on conflict (code) do nothing;' % (
               Q(t['code']), Q(t['domain']), Q(t['title']), Q(t['summary']), Q(t['instructions']), Q(t['context']), Q(json.dumps(reqs)), Q(t['examples']), Q(t['constraints']), Q(notes), Q(t['deliverable']),
               Q('{' + ','.join('"%s"' % f for f in t['files']) + '}'), Q(json.dumps(rub)), Q(t['level']), t['est']))
    out.append('insert into app.task_solutions(task_id, solution, key_values) select id, %s, array[%s]::text[] from app.paid_tasks where code = %s on conflict (task_id) do nothing;' % (
               Q(t['solution']), ', '.join(Q(k) for k in t['key_values']), Q(t['code'])))
    name = t['code'].lower() + '-' + {'S-0019': 'booking-intervals', 'S-0020': 'decay-chain', 'S-0021': 'ranking-eval'}[t['code']] + '-bundle.zip'
    out.append("insert into app.task_blobs(kind, ref_id, bytes, size_bytes) select 'starter', id, decode(%s, 'base64'), %d from app.paid_tasks where code = %s on conflict (kind, ref_id) do nothing;" % (
               Q(base64.b64encode(t['bad_zip']).decode()), len(t['bad_zip']), Q(t['code'])))
    out.append("update app.paid_tasks set starter_name = %s, starter_size = %d where code = %s and starter_name is null;" % (Q(name), len(t['bad_zip']), Q(t['code'])))
(ROOT / 'db' / 'seed' / '0035_v291_frontier_starters.sql').write_text('\n'.join(out) + '\n')
(ROOT / 'tools' / 'v291').mkdir(exist_ok=True)
for t in TASKS: (ROOT / 'tools' / 'v291' / (t['code'] + '-fixed-reference.zip')).write_bytes(t['good_zip'])
print('wrote', len(TASKS), 'frontier starter tasks; answers certified; fixed verifiers give 1 for the reference and 0 for an empty answer')
