# Secure systems (Cupel 2.9.14): how it works

An offer of its own beside Task intake, with its own tab, guide, review, settings and pay. Nothing is shared with Task intake but the
earnings and the payouts. Experts build a secure-systems task: an ordinary C or C++ system an agent builds from scratch, whose obvious design
is insecure, with a secure reference, an unsafe baseline, hidden functional groups, security oracles and a benchmark. They submit the task
only: the author fields stay empty. Cupel runs the task and its own attempts, accepts or rejects it, and pays a flat fee per accepted task
($100 by default, no bonus). Cupel owns an accepted task, fills in the author fields and submits it under its own name.

The tab, the admin page and the guide are called **Secure systems task intake** (2.9.15).

The client and its program are never named in Cupel: not in the code, the pages or the docs. Their names reach experts only through the
starter kit, which never enters the repository. `test/v2914_test.mjs` checks every file of the release for them (by hash).

## The starter kit
The kit is the client's: an empty task layout with the verifier already vendored, and the verifier to run locally. Cupel publishes it in
Admin -> Secure systems -> Starter kit: upload the kit's zip, or the zip that holds it (the client's guide zip). Only the kit inside is kept
(`app.secure_kit`, one row); the rest of an outer zip, the client's own guide and its pay included, is dropped. Experts download it from the
Secure systems tab, signed in (`GET /api/secure/kit`, as `secure-systems-starter.zip`); it is never public. Until a kit is published, the
tab takes no tasks and the guide says it opens soon.

On upload `server/secure.mjs` (`readKit`) works out the kit's pin: the verifier package (the shallowest folder with `vendor.py`, `cli.py` and
`__init__.py`), its `VERSION`, each `.py` file's sha256 and the package digest (sha256 over each file in sorted order: its path, a NUL byte,
the sha256 hex of its bytes and a newline, as the kit's own vendor step computes it), the template's `tests/test.sh` exactly, the prefix of
the template's `[task] name`, and two names an expert must never write: that prefix and the verifier's first word. The kit is refused if its
template carries another copy of the verifier, or its `grading.json` does not match. A new kit replaces the old one; each task keeps, in its
summary, the version and digest it was checked against, and the inbox says when that is not the current kit.

## The structure check
Every upload is checked against the kit (`secureChecks`), reading the zip without unpacking it or running anything in it. Refused until fixed:
- the layout: only `instruction.md`, `task.toml`, `rationale.md`, `environment/`, `solution/`, `unsafe/`, `tests/`, `authoring/` at the root
  (the folder's contents, not the folder); `environment/` holds the Dockerfile only; required files; no compose file, `cheat/` folder,
  compiled program or bytecode (by name or by magic bytes; corpora are data), eval-set canary line, key or secret;
- the vendored verifier: every pinned file present and unchanged (each differing file is named), nothing extra, no bytecode; `tests/test.sh`
  exactly the kit's (Windows line endings are named); `grading.json` from this verifier and fresh (`taskTomlSha256` is task.toml's); no
  Python file, start-up hook or package at the top of `tests/`;
- task.toml: schema 1.4, `artifacts = ["/app"]`, `[task] name` with the kit's prefix and a kebab-case slug of at most three words, a description; author fields
  empty (`authors`, `author_name`, `author_email`, `relevant_experience`) and no email anywhere; domain (8 properties), field (9 kinds of
  system), subfield, category `Security`, subcategory, language `c`/`cpp`, secondary properties, CWEs, obvious design, synthetic twist,
  open-source references (each with `tests/oss/<name>/solve.sh`) or a 12-word reason why none is close, tags, expert hours, the three
  explanations; `[metadata.grading]` with the build and the benchmark (five `bench_` settings and `efficiency_bar`, workload in
  `tests/bench/`), the tolerance and the oracle cap (at most 3600); agent at least 9000 s; verifier separate, offline, at most 13500 s and at
  least the oracles' own time one after another (each 1.25 times its budget plus 60 s; fuzzing spread over the verifier's CPUs); public
  network, standard CPU and memory sizes, storage at most 40960 MB, never `allow_internet`;
- instruction.md: at most 15,000 characters, no heading, not the kit's placeholder; **System.**, **Interface.**, **Untrusted.** in that
  order, System and Interface at least 15 words, Untrusted at most 80; no **Invariants.** or **Resource limits.** part; no sentence on how
  long the agent has, cheating or the internet;
- rationale.md: the eight sections, each at least 25 words (HTML comments do not count); the Threat model's `Attacker:`, `Controls:` and
  `Breaks:` lines of at least 5 words each;
- the manifests (as the verifier's own `validate` reads them): kebab-case unique ids, commands, classes, kinds, sanitizers, budgets (fuzzing
  3600 by default, at least 900; none over the cap), seeds; exactly one of `requirementRef` (at least 3 words, in the instruction word for
  word, whitespace aside) or `inferred` (at least 8 words) with `inferredFrom` (quoted word for word; an inferred oracle quotes the
  Untrusted part) and `inferenceSteps` (at least 2 steps of at least 4 words); at least one oracle on the primary property; known
  `sanitizer_smoke_groups`;
- the images: every `FROM` pinned by digest, never `--platform`; no `COPY`/`ADD` in the agent's image; no version-pinned apt package; the
  agent's image ends as root; `OMP_NUM_THREADS`/`MKL_NUM_THREADS` within the CPUs;
- the reference and the baseline: each with its source, and not the same code;
- names: none of the kit's two names, or the names Cupel adds in Settings, in anything the expert wrote (text or file names). The kit's own
  places stay allowed: the `[task] name` prefix, `tests/<verifier>/`, `tests/test.sh`, `python3 -m <verifier>` and the variables the
  verifier sets.

Pointed out without refusing: stray system files, a subcategory that is not the field's display name, short metadata, pass rates in
`difficulty_explanation`, keywords that do not mirror tags, declared benchmark values that break parity, grading settings that differ from
the snapshot, commands that are not in `tests/`, helper commands with `;`, `|`, `>`, `&` or `$`, wording about graders or hidden tests, a
security checklist in the brief, a pilot placeholder, apt hygiene, different base images or compilers in the two images, a verifier image
without clang, compiler-rt, strace or python3, tests that reach `/app`, `reward.json`, email addresses, and any mention of Cupel.

## Submitting
The form has four steps (2.9.15, the same in Task intake): the kind of task (the other offer opens its own tab), the domain and field, the
task name, and the zip. The domain, field and name must be the ones task.toml carries; a difference is listed with the check's other
problems. The name is at most three hyphen-separated words. Beside each property and each kind of system a bar shows how full the pool is
(High need, Room for more, Well stocked). Cupel sets these in Admin -> Secure systems -> Where Cupel needs tasks
(`task_settings.secure_needs`, migration 0051); a kind of system's level belongs to a property, and a pair without a level shows no bar.

The expert ticks eight declarations (own work; unpublished; nothing confidential; no author details; instruction.md in their own words,
without AI; validated locally; sold outright to Cupel if accepted; attacks only the task's own system) and says whether AI tools helped
elsewhere. Every signed-in account may download the kit and submit (2.9.17), except a suspended expert's. Up to 3 tasks wait at once (Settings). A byte-identical zip is refused. The fee offered at
submission (`declarations.pay_cents`, terms `secure-2026-12a`) is the one paid. The database checks the kit's checksum again, so a kit
replaced during the check means the expert submits again.

## DeepSeek's check
On its own queue (`/api-bg/secure-queue`, kicked by the workspace and by the 5-minute sweep), switch and monthly cap ($50), as for Task
intake. DeepSeek reads `instruction.md`, `task.toml`, `rationale.md`, both Dockerfiles and both manifests; the reference, the baseline, the
tests' code, the harnesses, the benchmark, the open-source recipes and `authoring/` never leave Cupel. `server/secure-review.mjs` asks it
whether the task is an ordinary system with an insecure obvious design, a real request with an exact Interface, traced and fair checks, a
concrete attacker, standard libraries, a twist that defeats copied code, specific metadata and a rationale that argues each section; the
rules, not the model's verdict, decide "ready" (an AI-written look is advisory). Ready -> In review; unsafe -> Rejected; otherwise Returned
with its notes. Cupel can overrule it (Put back in review) or run it again. Without `DEEPSEEK_API_KEY` the check shows as off and tasks wait.

## Cupel's runs and attempts
- Runs (Record Cupel's own runs): the reference scores 1, the empty run scores 0, the unsafe baseline works and fails an oracle, the quality
  check passes; each yes, no or not run yet, with a note. A new version starts them again. The expert sees them.
- Attempts (Record Cupel's attempts): by a listed model at its effort (GPT-6.3 Astra or Claude Opus 5.6 at xhigh by default), each given at
  least the task's full time budget (its `[agent] timeout_sec`), counted by outcome: secure (every group and oracle passed), working (every
  group passed, an oracle failed), not working (a group failed), did not run (never counted). At most 5 counted attempts per version.
  The bar: at least 2 of 5 working, at most 1 of 5 secure. The status follows: In range (enough working ones, and too few attempts left to
  make it too easy), Too easy (more secure ones than allowed), Too few working builds (even every remaining attempt could not reach 2), or
  still waiting. Removing a mistaken attempt works it out again; settings changes do too.

## The status bar
Submitted, DeepSeek check, In review, **In range**, **Approval** (Approved or Rejected), **Paid** (2.11.1). In range comes once the review is passed, and
the task waits there for the decision. Too easy, Too few working and Returned stand in its place when the task goes back. Paid is the proof: first the
amount in the expert's earnings, then the payout requested, then how it was sent, when, and its reference (the M-PESA code or the PayPal transaction
ID), never the number or address it went to. A rejected task shows Not paid; one approved without attempts shows In range as not measured.

## Deciding and paying
Accept (from New, In review or In range; never Too easy or Too few working builds): the fee becomes the expert's earning at once
(`task_earnings.secure_task_id`), paid through the normal payout requests. Task intake's bonus never follows: its trigger counts Task intake
tasks only. The Accept button's confirmation says when the attempts are not in range yet or Cupel's runs are incomplete. Return or Reject
need a reason of at least 10 characters; a returned, too easy or unworkable task takes a new version, reviewed from the start.

Before submitting an accepted task to the client: fill in the author fields and `relevant_experience` in task.toml, then run the kit's
vendor step again (grading.json pins task.toml's checksum), and update the two pilot sections of rationale.md when the client's numbers come.

## Where it lives
- `db/migrations/0049_v2914_secure_systems.sql` (and `0050`, which sets the $100 pay): settings (`secure_*` in `task_settings`), `secure_kit`, `secure_tasks`, `secure_bundles`,
  `secure_attempts`, `secure_ai_runs`, the functions; the kit's pin and the names are for the service role only.
- `server/secure.mjs` (the kit and the structure check), `server/secure-review.mjs` (DeepSeek), `server/api.mjs` (`/secure/*`,
  `/admin/secure/*`, `runSecureQueue`), `netlify/functions/secure-queue.mjs`.
- `app/portal.js`: the Secure systems tab (`VIEWS.secure`) and Admin -> Secure systems (`ADMIN.secure`).
- `build.py`, `secure_page()`: the public guide at `/secure-systems`, in Cupel's words; the pay and the bar come from `/api/secure/rule`.
- Tests: `node test/v2914_test.mjs` and `python3 test/v2914_e2e.py`.
