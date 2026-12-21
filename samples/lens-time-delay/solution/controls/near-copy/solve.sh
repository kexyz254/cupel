#!/bin/bash
# Near-copy control: the reference solution with one modelling slip. It leaves out the external convergence
# (kappa_ext), so the delays are predicted as if no mass sheet lay along the line of sight.
set -euo pipefail
export OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 PYTHONDONTWRITEBYTECODE=1
cd /app
LENS_KEXT_SCALE=0 python3 /solution/lensfit.py
