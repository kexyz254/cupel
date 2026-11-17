#!/usr/bin/env bash
# Creates a fresh database, applies migrations and seed, runs the test suite. Needs PostgreSQL 15+.
set -euo pipefail
PSQL="psql -h ${PGHOST:-/tmp} -p ${PGPORT:-5433} -U ${PGUSER:-postgres} -v ON_ERROR_STOP=1 -q"
$PSQL -d postgres -c "drop database if exists cupel_test" -c "create database cupel_test"
for f in db/migrations/*.sql db/seed/*.sql; do $PSQL -d cupel_test -f "$f"; done
$PSQL -d cupel_test -f db/test/run_tests.sql 2>&1 | grep -E "PASS|FAIL|ERROR|ALL TESTS" | sed -e "s/^psql:[^ ]* NOTICE:  //"
$PSQL -d cupel_test -f db/test/run_agent_tests.sql 2>&1 | grep -E "PASS|FAIL|ERROR|ALL AGENTTRUST" | sed -e "s/^psql:[^ ]* NOTICE:  //"
