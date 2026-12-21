# How each record was made

Everything below runs offline from the task root, with numpy 2.5.3 and scipy 1.18.1 (as pinned in environment/Dockerfile).

| Record | Command | Result |
|---|---|---|
| the public data and `authoring/provenance/truth.json` | `python3 authoring/provenance/generate_system.py` | seed 20261221; the SIE deflection checked against ∇·α = 2κ and ∇ψ = α to 3 × 10⁻⁹ |
| `tests/reference.json` | `python3 authoring/provenance/build_reference.py` | the second implementation: J = 548.3511977, H0 = 65.0712, interval 60.9614 to 69.1351 |
| `tests/tolerances.json`, `implementation_comparison.json` | `python3 authoring/provenance/tolerances.py <oracle output>` | one tenth of each standard error; σ(H0) = 4.00 from the curvature; the smallest allowance is 35.6 times the difference of the two implementations (κ of image C) |
| `local_runs.json` | `python3 authoring/provenance/run_local.py runs`, then `merge` | each case in a fresh sandbox through the unmodified `tests/test.sh`; the two oracle runs wrote byte-identical files. A typo in tests/test_outputs.py was fixed after the solves, so their stored output was graded again (`run_local.py regrade`, marked `graded_again`); nothing the solutions wrote changed |
| `verifier_audit.json` | `python3 authoring/provenance/run_local.py audit` | 29 of 29 file-rule violations rejected, 6 of 6 harmless variations accepted, 44 of 44 boundary cases as expected (0.5 of an allowance passes, 1.5 fails) |

`run_local.py` needs root on Linux: each case gets a scratch folder that a private mount namespace (`unshare -m`) binds at `/app`,
`/solution`, `/tests` and `/logs`, so the scripts run unmodified without touching the machine's own folders.

## The cases

| Case | What it is | Expected |
|---|---|---|
| oracle (twice) | `solution/solve.sh` | reward 1, 32 of 32 |
| nop | nothing written | reward 0 |
| control-shortcut | cross-correlation delays and a source-plane lens fit | reward 0: only the file rules, the parities and the two self-consistency checks pass |
| control-near-copy | the reference solution without κ_ext | reward 0: H0 (4.3 % high), the interval ends, D_Δt and the delay consistency fail |
| control-perturbed | the reference output with θ_sat moved by 1.5 allowances | reward 0: that test alone fails |

## Notes from the search

- The light curves alone put the delays at −27.579, +15.075 and −1.160 days. Both implementations find these to 3 × 10⁻⁵ days.
- The lens-only fit from 16 starting orientations has several distinct minima, at χ² 2.66, 1138.5, 16608 and higher.
- A joint fit started from the second-best of those minima ends in a separate minimum at J = 1464.1.
- Along the flat H0 valley, least-squares runs stop short by about 10⁻⁵ in J, which is 0.02 km/s/Mpc in H0. A one-dimensional search of the
  profile over H0 (Brent in `solution/`, golden section in the second implementation) settles both implementations to within
  0.003 km/s/Mpc of each other.
