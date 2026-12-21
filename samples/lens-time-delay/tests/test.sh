#!/bin/bash
# Runs the 32 tests of tests/test_outputs.py and writes reward 1 only when all of them pass.
set -eu
cd /
mkdir -p /logs/verifier
printf '0\n' > /logs/verifier/reward.txt
printf '%s\n' '{"results":{"tool":{"name":"pytest"},"summary":{"tests":1,"passed":0,"failed":1,"skipped":0,"pending":0,"other":0,"start":0,"stop":0},"tests":[{"name":"runner","status":"failed","duration":0}]}}' > /logs/verifier/ctrf.json
run=/logs/verifier/run.json
rm -f "$run"
status=0
python3 -I -m pytest --ctrf "$run" /tests/test_outputs.py -q --tb=short -p no:cacheprovider || status=$?
if [ -s "$run" ]; then
    if python3 -I - "$status" <<'PY'
import json, sys
from pathlib import Path
record = Path('/logs/verifier/run.json')
r = json.loads(record.read_text())['results']
tests = r['tests']
if not tests or not isinstance(tests, list):
    raise ValueError('empty result report')
summary = r['summary']
if summary['tests'] != len(tests):
    raise ValueError('inconsistent result report')
record.replace('/logs/verifier/ctrf.json')
ok = (sys.argv[1] == '0' and len(tests) == 32 and len({t['name'] for t in tests}) == 32
      and summary['passed'] == 32 and all(t['status'] == 'passed' for t in tests))
sys.exit(0 if ok else 1)
PY
    then
        printf '1\n' > /logs/verifier/reward.txt
    fi
fi
exit 0
