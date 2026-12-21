# Task intake (Cupel 2.9.6, domains in 2.9.7): how it works

A panel of its own, apart from Frontier tasks. Cupel's contributors send finished agent tasks; Cupel reviews each one, accepts or rejects
it, and pays a flat fee for an accepted task ($75 by default). Cupel owns an accepted task, adds the metadata and submits it under its
own name.

## The guide
The public guide at `/intake` (built by `build.py`, `intake_page()`) is what contributors read: the offer, what Cupel looks for, how to send a
task step by step, the task instructions file by file, the probe with an example, what Cupel checks in review, payment and ownership, and
questions. The rule and the pay on it are filled in from the live settings (`/api/intake/rule`). The Task intake tab and the admin inbox link to it.

## Domains
For now Cupel takes tasks in four domains: Scientific computing, Astronomy, Astrophysics and Physics (2.9.7). The contributor chooses one
when sending a task; a task without one, or in another domain, is refused (the API and `app.submit_intake_task`). Cupel changes the list in
Admin -> Task intake -> Settings (one domain per line, 1 to 20); the panel, the upload form and the guide follow it. Frontier tasks are not
affected.

## What contributors send
One zip (up to 4 MB) in the agent-task (Harbor) layout: `instruction.md`, `task.toml`, `environment/` (Dockerfile, contract, examples),
`tests/` (a separate verifier with no network that writes `/logs/verifier/reward.txt`), `solution/solve.sh`, and `authoring/` with the
difficulty probe. The task only: no names, emails or other author details in any file, and no `[metadata]` table in `task.toml`.
The template is served at `/intake-bundle-template.zip` (built by `build.py` from the frontier template: no author line, no
`[metadata]`, and an example probe the check refuses until it holds real results).

## The difficulty probe
`authoring/difficulty_probe.json`, one entry per trial, each with its log in `authoring/probe/` (or a `log_url`):

    { "model": "gpt-6.3-astra", "effort": "xhigh", "budget_minutes": 240, "harness": "harbor, terminus-2", "run_date": "2026-12-19",
      "trials": [ { "outcome": "fail", "minutes": 240, "log": "authoring/probe/trial-1.log" }, ... ] }

The rule in force (Admin -> Task intake -> Settings; by default gpt-6.3-astra at xhigh effort, at least 240 minutes per trial, at least
8 trials that ran to a result, at most 3 passes) is checked on upload (`server/intake.mjs`) and again in the database
(`app.intake_probe_ok`). Refusals and errors do not count as trials. A task outside the rule is refused before anything is stored.

## Where a task is (2.9.8)
Each submitted task has a status bar: **Submitted** (with the date), **In review** (waiting for Cupel, being reviewed, or verified by
Cupel's probe), the **decision** (Accepted, Returned with changes needed, Too easy, or Rejected) and **Paid** (the fee if accepted; once
accepted, in the contributor's earnings, then "Payout requested", then paid with the date, from the payout it is in). Over the contributor's
tasks, a bar counts them: waiting for review, in review, needs changes, accepted, rejected, and what they earned. The admin inbox shows
the same bar on each task. The upload button reads **Submit task**.

## What Cupel sees
Admin -> Task intake lists each task with the contributor (for payment only; never in the task), the instructions, and the evidence:
every Astra attempt of the probe with its result, time and log (an excerpt of the start and the end, and the whole log on demand).
Buttons: **Mark in review** (the contributor sees In review), **Accept and pay** (the fee becomes the contributor's earning at once,
paid through the normal payout requests), **Reject** or **Return for changes** with a reason. Cupel can also record its own probe
trials: more passes than the rule allows mark the task too easy (it cannot be accepted); enough failures mark it verified.
The fee paid is the one offered when the task was sent. Every action is in the audit log.

## Tests
`node test/v296_test.mjs` (the checks and the API against a fresh local database) and `python3 test/v296_e2e.py` (both panels in Chrome).
