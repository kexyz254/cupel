#!/bin/bash
# Runs the 5 tests of tests/test_outputs.py; reward 1 only when all of them pass. Writes /logs/verifier/ctrf.json too.
set -eu
mkdir -p /logs/verifier
printf '0\n' > /logs/verifier/reward.txt
status=0
python3 -I -m pytest --ctrf /logs/verifier/ctrf.json /tests/test_outputs.py -q --tb=short -p no:cacheprovider || status=$?
if [ "$status" = 0 ] && python3 -I -c "import json,sys; r=json.load(open('/logs/verifier/ctrf.json'))['results']; s=r['summary']; sys.exit(0 if s['tests']==5 and s['passed']==5 else 1)"; then
    printf '1\n' > /logs/verifier/reward.txt
fi
exit 0
