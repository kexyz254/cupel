# Cupel 2.2: expert work

Cupel is a quality-first platform for expert work, not a freelance marketplace. 2.2 adds **expert work**: tasks that
passport holders take on, written the way AI benchmark tasks are written, checked before submission, reviewed by
Cupel before acceptance, paid, and recorded on the passport.

## What it does

**For experts (workspace, tab "Expert work")**
- A pool of open tasks. Anyone signed in can read the pool; only holders of an active passport in the task's field
  (or a field the task is also open to) can claim, after accepting the expert work terms once.
- One task at a time. A claimed task is held by that person alone until it is decided, released, or its time runs out
  (then it returns to the pool automatically).
- Each task: problem statement, context, numbered requirements (R1, R2, ...), examples and test cases, constraints,
  what to hand in (required files), weighted scoring criteria, pay and time allowed, optional starter file.
- **Full check before submission.** The expert uploads one zip (up to 4 MB) and runs the full check: file checks
  (valid zip, required files, unsafe paths, password-protected archives, files that can hold keys, zip bombs) and then an
  automatic reading of every requirement and criterion by Anthropic's API. Up to 10 readings per task. A requirement read
  as not met must be fixed, or explained by the expert in a sentence, before the zip can be submitted. The database
  refuses a submission unless the full check ran on that exact file (by SHA-256).
- A timeline: Claimed, Full check, Submitted, In review, Accepted, Paid. Feedback on every decision.
- Record: accepted count, average score, balance, payout requests (PayPal email or M-PESA number) and their status
  with the transaction code.

**For the owner (Admin, "Expert work")**
- Task editor in nine parts mirroring the benchmark structure, plus private reviewer notes that workers never see, and a
  preview exactly as an expert sees it. Draft, publish, unpublish, close, reopen, take a task back with a reason.
- Two kinds of work: **calibration tasks** ($1 to $20, up to 7 days, paid from the monthly budget, $100 by default) and
  **client work** (up to $500, up to 30 days, outside the budget, optionally linked to a client project and confidential:
  the expert confirms confidentiality when claiming and never sees the client's name).
- Review queue: the worker, their passports and earlier record, the note, the expert's explanations for requirements
  the reading said were not met, the file list, the file checks, the full reading with a suggested score and notes for
  the owner only, and a download of the exact zip. Decisions: accept with a score from 1 to 5 (the pay becomes owed),
  ask for changes (72 more hours), or do not accept (back to the pool, or closed). Only the owner reviews; no limit.
- Payouts: the owner sends money himself by PayPal or M-PESA and records the transaction code. Cupel never moves money.
- Budget and minimum payout ($10 by default) are settings.
- Submission files are deleted 90 days after the decision; records, checks and reviews stay.

**Passport**: the public check shows accepted expert work in the passport's field and the average score.

**Site**: a "quality-first platform" section with the five promises (verified experts, expert work, professional
projects, independent quality assurance, managed delivery), an "Expert work" section with live counts and pay range
(from /api/tasks/public: counts and pay only), and "A managed project" in the request form.

**First ten calibration tasks** (db/seed/0008, all drafts, $77 in total if all are accepted): totals per customer, ISO
durations, exposing a date bug, deduplicating customers, SQL retention, pagination off-by-one, sliding-window rate limiter,
data quality report, reviewing AI-written code, and writing a shortcut-proof task. tools/gen_v22_tasks.py generates them
and checks every example against a reference solution. The owner reviews, edits and publishes each one.

## Deploy steps

1. Merge the pull request. Netlify applies migration 0007 and seed 0008 to Netlify Database.
2. To switch on the automatic reading: create a new Anthropic API key (with a monthly spend limit) and add it in Netlify
   as the environment variable ANTHROPIC_API_KEY, scope Functions, then redeploy. Optional: CUPEL_AI_MODEL (default
   claude-haiku-5-5). Without a key the file checks still run and the reading shows as "not switched on".
3. Admin, Expert work: review the ten drafts, edit, publish.

## Security model

All new tables are closed to direct reads (row-level security on, privileges revoked). Workers and the owner reach them
only through checked functions. Who may claim, the budget, the one-claim lock, the full-check rule, the explanation rule,
reviewer-only notes and the payout rules are enforced in the database. The automatic reading is stored only by the server
(service role) after the API has checked who is asking; workers never see the suggested score or the owner's notes.
Submissions are untrusted: the prompt tells the model to treat them as data, the reply is parsed to a fixed shape, and
files that can hold secrets are never sent to it.

## Tests

- db/test/run_v22_tests.sql: 22 checks (claim lock, eligibility, terms, budget, full check required, explanations,
  first look storage, privacy between workers, review states, earnings, passport counts, payouts, release, expiry,
  rejection, client work, confidentiality, public stats).
- test/tasks_test.mjs: 71 checks (zip reader and checks including a Python-made zip and a zip bomb, the Anthropic module
  against a stand-in API, every route end to end).
- test/v22_e2e.py: 37 checks in Chrome (owner writes, previews and publishes; locked pool; terms; claim; starter download;
  full check refusing a missing file; reading with R2 not met; explanation required; submission; owner review with the
  full reading; acceptance; payout recorded; passport; client work with confidentiality; site section; phone width).
- Unchanged and passing: database 1.x/AgentTrust/2.1, API 159, function 10, checks 25, 2.1 browser 29, portal 30,
  payment deep links.

## Next: 2.3 (decided 18 Nov)

Businesses create accounts and post tasks and projects. Money flow: the business pays Cupel first; Cupel quotes the
expert pay plus a 20% fee, the work goes live once the invoice is paid, Cupel reviews it and pays the experts.
