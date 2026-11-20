#!/usr/bin/env bash
# Creates a fresh database, applies migrations and seed, runs the test suite. Needs PostgreSQL 15+.
set -euo pipefail
PSQL="psql -h ${PGHOST:-/tmp} -p ${PGPORT:-5433} -U ${PGUSER:-postgres} -v ON_ERROR_STOP=1 -q"
$PSQL -d postgres -c "drop database if exists cupel_test" -c "create database cupel_test"
# the same ordered files Netlify applies (python3 build.py writes them)
python3 build.py > /dev/null
for f in netlify/database/migrations/*.sql; do $PSQL -d cupel_test -f "$f"; done
# 2.9.5: new paid drafts are marked for the difficulty test; the older suites open paid tasks freely, so the gate is off for them
# (run_v294_tests.sql and run_v295_tests.sql switch it back on and check it)
$PSQL -d cupel_test -c "update app.task_settings set difficulty_gate = false where id"
$PSQL -d cupel_test -f db/test/run_tests.sql 2>&1 | grep -E "PASS|FAIL|ERROR|ALL TESTS" | sed -e "s/^psql:[^ ]* NOTICE:  //"
$PSQL -d cupel_test -f db/test/run_agent_tests.sql 2>&1 | grep -E "PASS|FAIL|ERROR|ALL AGENTTRUST" | sed -e "s/^psql:[^ ]* NOTICE:  //"
$PSQL -d cupel_test -f db/test/run_v21_tests.sql 2>&1 | grep -E "PASS|FAIL|ERROR|ALL 2.1" | sed -e "s/^psql:[^ ]* NOTICE:  //"
$PSQL -d cupel_test -f db/test/run_v22_tests.sql 2>&1 | grep -E "PASS|FAIL|ERROR|ALL 2.2" | sed -e "s/^psql:[^ ]* NOTICE:  //"
$PSQL -d cupel_test -f db/test/run_v23_tests.sql 2>&1 | grep -E "PASS|FAIL|ERROR|ALL 2.3" | sed -e "s/^psql:[^ ]* NOTICE:  //"
$PSQL -d cupel_test -f db/test/run_v231_tests.sql 2>&1 | grep -E "PASS|FAIL|ERROR|ALL 2.3.1" | sed -e "s/^psql:[^ ]* NOTICE:  //"
$PSQL -d cupel_test -f db/test/run_v24_tests.sql 2>&1 | grep -E "PASS|FAIL|ERROR|ALL 2.4" | sed -e "s/^psql:[^ ]* NOTICE:  //"
$PSQL -d cupel_test -f db/test/run_v241_tests.sql 2>&1 | grep -E "PASS|FAIL|ERROR|ALL 2.4.1" | sed -e "s/^psql:[^ ]* NOTICE:  //"
$PSQL -d cupel_test -f db/test/run_v243_tests.sql 2>&1 | grep -E "PASS|FAIL|ERROR|ALL 2.4.3" | sed -e "s/^psql:[^ ]* NOTICE:  //"
$PSQL -d cupel_test -f db/test/run_v25_tests.sql 2>&1 | grep -E "PASS|FAIL|ERROR|ALL 2.5" | sed -e "s/^psql:[^ ]* NOTICE:  //"
$PSQL -d cupel_test -f db/test/run_v251_tests.sql 2>&1 | grep -E "PASS|FAIL|ERROR|ALL 2.5.1" | sed -e "s/^psql:[^ ]* NOTICE:  //"
$PSQL -d cupel_test -f db/test/run_v252_tests.sql 2>&1 | grep -E "PASS|FAIL|ERROR|ALL 2.5.2" | sed -e "s/^psql:[^ ]* NOTICE:  //"
$PSQL -d cupel_test -f db/test/run_v253_tests.sql 2>&1 | grep -E "PASS|FAIL|ERROR|ALL 2.5.3" | sed -e "s/^psql:[^ ]* NOTICE:  //"
$PSQL -d cupel_test -f db/test/run_v26_tests.sql 2>&1 | grep -E "PASS|FAIL|ERROR|ALL 2.6" | sed -e "s/^psql:[^ ]* NOTICE:  //"
$PSQL -d cupel_test -f db/test/run_v261_tests.sql 2>&1 | grep -E "PASS|FAIL|ERROR|ALL 2.6.1" | sed -e "s/^psql:[^ ]* NOTICE:  //"
$PSQL -d cupel_test -f db/test/run_v262_tests.sql 2>&1 | grep -E "PASS|FAIL|ERROR|ALL 2.6.2" | sed -e "s/^psql:[^ ]* NOTICE:  //"
$PSQL -d cupel_test -f db/test/run_v27_tests.sql 2>&1 | grep -E "PASS|FAIL|ERROR|ALL 2.7" | sed -e "s/^psql:[^ ]* NOTICE:  //"
$PSQL -d cupel_test -f db/test/run_v271_tests.sql 2>&1 | grep -E "PASS|FAIL|ERROR|ALL 2.7.1" | sed -e "s/^psql:[^ ]* NOTICE:  //"
$PSQL -d cupel_test -f db/test/run_v28_tests.sql 2>&1 | grep -E "PASS|FAIL|ERROR|ALL 2.8" | sed -e "s/^psql:[^ ]* NOTICE:  //"
$PSQL -d cupel_test -f db/test/run_v281_tests.sql 2>&1 | grep -E "PASS|FAIL|ERROR|ALL 2.8.1" | sed -e "s/^psql:[^ ]* NOTICE:  //"
$PSQL -d cupel_test -f db/test/run_v291_tests.sql 2>&1 | grep -E "PASS|FAIL|ERROR|ALL 2.9.1" | sed -e "s/^psql:[^ ]* NOTICE:  //"
$PSQL -d cupel_test -f db/test/run_v293_tests.sql 2>&1 | grep -E "PASS|FAIL|ERROR|ALL 2.9.3" | sed -e "s/^psql:[^ ]* NOTICE:  //"
$PSQL -d cupel_test -f db/test/run_v294_tests.sql 2>&1 | grep -E "PASS|FAIL|ERROR|ALL 2.9.4" | sed -e "s/^psql:[^ ]* NOTICE:  //"
$PSQL -d cupel_test -f db/test/run_v295_tests.sql 2>&1 | grep -E "PASS|FAIL|ERROR|ALL 2.9.5" | sed -e "s/^psql:[^ ]* NOTICE:  //"
