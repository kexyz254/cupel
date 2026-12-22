# Cupel Task intake template

A complete, tiny example of the layout Cupel takes. Replace its content with your task, keep its structure, zip the task folder and
submit the zip from Task intake in your Cupel workspace. This toy task (a half-life from detector counts) only shows the format: it is far
too easy to qualify. The sample task on the guide page shows the quality Cupel looks for.

Submit the task only: no names, emails or other author details in any file. Fill in the task's own fields in task.toml ([task] and
[metadata]), and leave out every author field; Cupel adds those.

## Difficulty

Say what makes the task hard for a real scientific reason: the linked decisions the data force, why the obvious shortcut fails, and whether
the inputs are real or synthetic. Here the decisions are the background and the dead-time correction. A straight line through log(counts)
ignores both, and solution/controls/shortcut shows that it fails.

## Reference solution

solution/solve.sh runs solution/fit.py, a Poisson maximum likelihood of the stated detector model from two starts. A second, independent
implementation (authoring/provenance/reference_fit.py, Newton's method with an analytic Hessian) produced tests/reference.json. The two agree
to better than 3e-5 in every value.

## Verification

tests/test.sh runs tests/test_outputs.py (pytest with pytest-json-ctrf, pinned in tests/requirements.txt) in its own container with no
network. It writes 1 to /logs/verifier/reward.txt only when all 5 tests pass: the file rules, the presence of METHODS.md, and each value
within a hidden allowance. The allowances stay in tests/; the instruction names every output and what it is scored on, but states no
tolerance. The oracle scores 1. The nop (nothing written) and every control in solution/controls/ (shortcut, near-copy, perturbed) score 0.
authoring/evidence/local_validation.md records those runs.

## The difficulty probe

Run one model on your task, GPT-6.3 Astra (gpt-6.3-astra) or Claude Opus 5.6 (claude-opus-5-6), at xhigh effort, at least 4 hours per
trial, for at least 8 trials. Cupel takes the task only if that model passes at most 4 (the Task intake tab shows the rule in force).
Write the model's API id in "model". Record every trial in
authoring/evidence/difficulty_probe.json and keep each log in authoring/evidence/probe/. The example file here is marked "example": true
and is refused until you replace it with your own results.
