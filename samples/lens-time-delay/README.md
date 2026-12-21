# Time-delay cosmography with a quadruply imaged quasar

A Cupel sample task: the quality and the layout Cupel looks for. A quasar is imaged four times by an elliptical galaxy with a small
satellite. From the image positions, the lens-light centroid, flux ratios and three seasons of photometry of the four images, the agent
must find the maximum of one fully specified joint likelihood (lens model and light curves together), report the Hubble constant with its
68 % profile-likelihood interval, and give the lens parameters, the delays and the image properties at that maximum. The participant receives
`instruction.md` and the image built from `environment/`; everything else here is reviewer material. Its probe file
(`authoring/evidence/difficulty_probe.json`) is a format example: nobody has run GPT-6.3 Astra on this sample.

## Difficulty

The inputs are synthetic (`authoring/provenance/generate_system.py`, seed 20261221), built to the standard of a real single-quad analysis:
correlated astrometric errors of 3 to 6 mas, flux ratios carrying a microlensing allowance, and three monitoring seasons with weather
gaps, in which the quasar varies like a smoothed damped random walk and every image drifts with its own slow microlensing.

The linked decisions:

* **The images must come from the lens equation.** Positions are compared in the image plane with their covariances. Fitting in the
  source plane (back-tracing the observed positions and making them meet) is the usual shortcut; `solution/controls/shortcut` takes it,
  with cross-correlation delays. It passes only 6 of the 32 tests: the file rules, the parities and the two self-consistency checks.
* **The delays come from the curves, jointly with the lens.** The labels follow position angle, not arrival order, so nothing says which
  image leads. One delay is under a day (the fold pair A and D) and another is 27 days. Each light curve is the same penalised spline shifted by
  its model delay, so the delays and the lens parameters have to be fitted together. Freezing delays measured first gives the wrong maximum.
* **J is multimodal and flat.** The lens-only fit has several local minima, and a joint fit started from the second-best of them ends in
  a separate minimum at J = 1464.1 instead of 548.35. Near the maximum, J is flat along a valley that runs mostly through H0, with the
  ellipticity and the external shear trading against it. A plain least-squares run stops short along it; the reference walks it by
  minimising the profile over H0 in one dimension.
* **The interval is a profile likelihood.** Its two ends need ten parameters refitted at each trial H0.
* **Conventions decide the number.** East-positive offsets, position angles east of north, the shear about the lens centre, the delay sign
  and the external convergence. `solution/controls/near-copy` is the reference solution with κ_ext left out: H0 moves by 4.3 %, and it fails.

The generator's own H0 (72.40) lies outside the 68 % interval of this realisation (60.96 to 69.14). The task asks for the maximum of the
specified likelihood, and the verifier grades that, so reporting the generator's input would fail.

## Reference solution

`solution/solve.sh` runs `solution/lensfit.py` in about 8 minutes on one core:

1. Candidate delays from the light curves alone: each image scanned against A over ±150 days, then the three together.
2. The lens fitted to the astrometry, centroid and flux ratios from 16 starting orientations. This gives 8 distinct minima.
3. A starting H0 from the delays and each minimum's Fermat potentials.
4. A joint fit of all eleven parameters, with the 73 linear light-curve unknowns profiled exactly at every step.
5. A one-dimensional Brent minimisation of the profile over H0, then a final fit with all eleven parameters free.
6. The interval ends, found by Brent's root finder on warm-started ten-parameter profile fits.

The SIE uses the closed-form arctan/artanh deflection (checked against ∇·α = 2κ to 3 × 10⁻⁹), the potential uses the isothermal identity
ψ = d·α, and image finding uses Newton's method from the observed positions, with a polar grid of starts as fallback.

## Verification

`tests/test.sh` runs the 32 tests of `tests/test_outputs.py` (pytest 8.4.1 with pytest-json-ctrf 0.3.5, pinned in
`tests/requirements.txt`) in its own image with no network, and writes 1 to `/logs/verifier/reward.txt` only when all 32 pass. It also
writes the test report to `/logs/verifier/ctrf.json`. The tests check:

* the file rules of section 5 of `lens_spec.md`
* every reported number against `tests/reference.json`
* two numbers against the submission itself: D_Δt against the submitted H0, and each delay against its submitted Fermat potential

`tests/reference.json` comes from a second implementation, `authoring/provenance/build_reference.py`, that shares no code with
`solution/`:

* the Tessore–Metcalf hypergeometric series for the deflection
* a triangle-mapping image search
* a hand-written Cox–de Boor spline basis, solved through its normal equations by Cholesky
* Gauss–Legendre distances
* MINPACK Levenberg–Marquardt in ellipticity and shear components
* golden-section search over H0 and bisection for the interval

**Allowances.** Each allowance is one tenth of the quantity's standard error at the maximum. The standard errors come from the
Gauss–Newton covariance of the eleven parameters, propagated to each output; the light-curve offsets and trends add their own variance.
The H0 standard error from the curvature, 4.00, matches the interval's half-width of 4.09. J is graded to 0.01, and the interval ends to
0.04 km/s/Mpc. The two implementations differ by at most 1/35.6 of any allowance (`authoring/evidence/implementation_comparison.json`).
The instruction names every output, its format and what it is scored on, but no allowance.

**Controls and audit.** In `authoring/evidence/local_runs.json`:

* the oracle scores 1, with 32 of 32, and two runs wrote byte-identical files
* the nop scores 0
* the shortcut passes 6 of 32
* the near-copy passes 27 of 32: it fails on H0, both interval ends, D_Δt and the delay consistency
* the perturbed control passes 31 of 32: it fails on θ_sat alone

`authoring/evidence/verifier_audit.json` records the verifier against three kinds of input:

* 29 file-rule violations, all rejected (symbolic links, repeated keys, NaN, strings for numbers, missing or extra keys and rows, files over
  1 MiB, UTF-16 and more)
* 6 harmless variations, all accepted
* 44 boundary cases, all as expected: each graded value moved by 0.5 of its allowance passes, and by 1.5 fails

`authoring/evidence/replay.md` gives the command behind every record.

## Files

| Path | Content |
|---|---|
| `environment/data/lens_spec.md` | the contract: model, conventions, objective, output rules |
| `environment/data/*.csv`, `system.json` | the public data |
| `tests/reference.json`, `tests/tolerances.json` | the second implementation's answer and the hidden allowances |
| `solution/lensfit.py`, `solution/controls/` | the reference solution; shortcut, near-copy and perturbed controls |
| `authoring/provenance/` | generator and latent truth, second implementation, tolerance derivation, local-run harness |
| `authoring/evidence/` | local runs, verifier audit, implementation comparison, the probe (format example) |
