#!/bin/bash
# Near-copy control: the reference solution with the dead-time correction left out.
set -euo pipefail
cd /app
DEAD_TIME_SCALE=0 python3 /solution/fit.py
