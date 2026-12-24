# Task intake (Cupel 2.9.6; domains 2.9.7; status bars 2.9.8; catalogue layout and DeepSeek's check 2.9.9; pay, bonus and probe models 2.9.10): how it works

A panel of its own, apart from Frontier tasks. Cupel's contributors send finished agent tasks; Cupel reviews each one, accepts or rejects
it, and pays a flat fee for an accepted task ($80 by default), with a bonus for every few accepted tasks ($20 for every 3 by default). Cupel owns an accepted task, adds the metadata and submits it under its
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

The tab, the admin page and the guide are called **Science task intake** since 2.9.15 (Task intake before); the addresses are the same.

## The form (2.9.15)
Four steps, as in Secure systems: the kind of task (the other offer opens its own tab), the domain, the task name (the last part of `[task] name`
in task.toml; a difference is refused) and the zip.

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

The rule in force (Admin -> Task intake -> Settings; by default gpt-6.3-astra or claude-opus-5-6, each at xhigh effort, at least 240 minutes
per trial, at least 8 trials that ran to a result, at most 4 passes) is checked on upload (`server/intake.mjs`) and again in the database
(`app.intake_probe_ok`). Refusals and errors do not count as trials. A task outside the rule is refused before anything is stored.

The probe models are a list (`task_settings.intake_models`, 1 to 6 entries of `{model, effort, label}`; Settings shows one per line as
`API id, effort, name`). A probe uses one of them at that model's effort; spellings such as `claude-opus-5.6` or `anthropic/claude-opus-5-6`
are read as `claude-opus-5-6`. Cupel's own trials count toward a task's verdict when they use the model of the task's probe, at that
model's effort (the trial form starts from it). `intake_model` and `intake_effort` stay as the first entry, for anything that still reads them.

## Pay and the bonus (2.9.10)
Each accepted task pays the offer made when it was sent (`declarations.pay_cents`; $80 from 2.9.10, $75 before). When a contributor's
accepted tasks reach a multiple of `intake_bonus_every` (3), a trigger on `task_earnings` adds a bonus earning of `intake_bonus_cents`
($20) beside that task's fee (`task_earnings.intake_bonus_task_id`, once per task; logged as `intake.bonus`). Every accepted task counts,
including those accepted before 2.9.10. The count is of accepted tasks and only grows, so an earning cancelled by hand later does not
reopen its set. Setting the bonus or the count to 0 turns it off. The contributor's
tab shows how many accepted tasks are left to the next bonus, and the Paid step shows the bonus that came with a task.

## Where a task is (2.9.8)
Each submitted task has a status bar: **Submitted** (with the date), **In review** (waiting for Cupel, being reviewed, or verified by
Cupel's probe), the **decision** (Accepted, Returned with changes needed, Too easy, or Rejected) and **Paid** (the fee if accepted; once
accepted, in the contributor's earnings, then "Payout requested", then paid with the date, from the payout it is in). Over the contributor's
tasks, a bar counts them: waiting for review, in review, needs changes, accepted, rejected, and what they earned. The admin inbox shows
the same bar on each task. The upload button reads **Submit task**.

## The catalogue layout (2.9.9)
Contributors build to the rules of the task catalogues Cupel submits to, and the upload check (`server/intake.mjs`) enforces them:
- Files: instruction.md, task.toml, README.md (sections ## Difficulty, ## Reference solution, ## Verification), environment/Dockerfile,
  solution/solve.sh with executable controls in solution/controls/ (shortcut, near-copy, perturbed; published-answer when
  published_answer = true; controls/ at the root is still read), tests/test.sh and tests/Dockerfile (pinning pytest==8.4.1 and
  pytest-json-ctrf==0.3.5, with tests/requirements.txt), and authoring/ (provenance/, evidence/, an optional hint.md).
- task.toml: the task's own [metadata] (domain from the catalogue's eight, field, subfield, category "Science", subcategory, tags,
  expert_time_estimate_hours, the difficulty, solution and verification explanations, allowed_hosts, published_answer, tier T1 or T2,
  data_source, research_question, expert_result), and no author field anywhere (authors, author_*, research_advisor, referred_by,
  relevant_experience, conflicts_of_interest: Cupel adds them). artifacts includes /app/METHODS.md; [task] name is cupel/<slug> (at most
  three words); agent.timeout_sec is exactly 28800; the verifier is separate with no network and 600 to 28800 s; cpus 1/2/4/8/16;
  memory 1024 to 16384 MB in the standard sizes; storage at most 40960 MB; gpus 0 or 1; never allow_internet.
- The probe report is authoring/evidence/difficulty_probe.json, its logs in authoring/evidence/probe/ (the 2.9.6 place is still read,
  with a note to move it).
- Notes (not refusals): an instruction that never names METHODS.md or seems to state a tolerance, missing pins, files in environment/
  that mention /solution/ or /tests/, loose files directly in authoring/, a solve.sh over 20 lines, a T1 data source that is not synthetic.

The template (`/intake-bundle-template.zip`, from `samples/intake-template/`) is a tiny complete task in this layout that validates
(oracle 1, nop and controls 0). The sample task (`/intake-sample-task.zip`, from `samples/lens-time-delay/`) shows the quality Cupel looks
for: time-delay cosmography with a quadruply imaged quasar, two independent implementations, allowances from the likelihood's curvature,
three controls and a verifier audit. Both carry an example probe, so both are refused as they are.

## DeepSeek's check (2.9.9)
Every new task, and every new version, is queued for DeepSeek's check (when it is on: Admin -> Task intake -> Settings). The workspace
starts the background worker (`/api-bg/intake-queue`) right after Submit task, and the 5-minute sweep starts it too. DeepSeek reads what
the agent sees, plus README.md and task.toml; tests/, solution/ and authoring/ never leave Cupel. It checks the domain, visible author
details, the instruction (every output named and scored, METHODS.md asked for, no tolerance, no method), the contract, exposed answers,
room for scientific judgment, the [metadata], originality and safety (`server/intake-review.mjs`); fixed rules turn its answers into
the verdict.
- ready: the task goes to Cupel's review (In review), as if Cupel had marked it.
- changes: returned to the contributor with DeepSeek's notes; a new version is checked again.
- unsafe: rejected with the reason.
A failed call is kept with its cost and tried by the next sweep, three times in all; then the task waits for Cupel. The checks have their
own monthly cap (default $50). Cupel can run the check again or put a task DeepSeek returned or rejected back in its review. Accepting
and paying stay Cupel's decision. The status bar shows the check as its second step.

## What Cupel sees
Admin -> Task intake lists each task with the contributor (for payment only; never in the task), the instructions, and the evidence:
every attempt of the probe (by whichever listed model ran it) with its result, time and log (an excerpt of the start and the end, and the whole log on demand).
Buttons: **Mark in review** (the contributor sees In review), **Accept and pay** (the fee becomes the contributor's earning at once,
paid through the normal payout requests), **Reject** or **Return for changes** with a reason. Cupel can also record its own probe
trials: more passes than the rule allows mark the task too easy (it cannot be accepted); enough failures mark it verified.
The fee paid is the one offered when the task was sent. Every action is in the audit log.

## Tests
`node test/v296_test.mjs` (the checks and the API against a fresh local database) and `python3 test/v296_e2e.py` (both panels in Chrome).
