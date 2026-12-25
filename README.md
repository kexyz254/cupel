# Cupel

Expert verification, managed expert pods for AI training data, and AgentTrust for AI agents. One Netlify project: public site, portal, API and database.

Start with `docs/mvp-build-and-status.md` (what is built and tested), then `docs/v21-build-and-status.md` (version 2.1), then `docs/deploy-checklist.md` (deployment, done last).

- `app/`: sources for the public site (`site.*`), the portal (`portal.*`) and the operator console. `python3 build.py` builds them into `dist/`, writes `dist/netlify/` (pages, `_headers` with CSP), and mirrors the migrations into `netlify/database/migrations/`.
- `server/`: the API (`api.mjs`), database access (`db.mjs`) and PayPal calls (`paypal.mjs`). `netlify/functions/api.mjs` is the Netlify entry point.
- `db/migrations`, `db/seed`: PostgreSQL schema, row-level security, checked workflow functions, and the 12-domain and assessment seed.
- Tests, all run against a local PostgreSQL 16 on port 5433:
  - `bash db/test/run.sh`: database rules, 43 checks.
  - `node test/api_test.mjs`: the API through the real router and database, 159 checks.
  - `node test/function_test.mjs`: the Netlify wrapper, 10 checks.
  - `node test/checks_test.mjs`: the assessment bank and the automated checks, 25 checks.
  - `python3 test/v21_e2e.py`: version 2.1 end to end in Chrome, 28 checks.
  - `python3 test/portal_test.py`: the portal end to end in Chrome, 27 checks.
  - `node test/v296_test.mjs` and `python3 test/v296_e2e.py`: Task intake (2.9.6; domains 2.9.7; status bars 2.9.8; layout 2.9.9; pay and band 2.9.10; `docs/task-intake.md`), 132 and 42 checks.
  - `node test/v297_test.mjs` and `python3 test/v297_e2e.py`: Cupel chat (2.9.7, everyone from 2.9.8, `docs/chat.md`), 57 and 19 checks.
  - `node test/v2911_test.mjs` and `python3 test/v2911_e2e.py`: the chat's replies, edits, likes and emoji, @tags, and Support, a private chat with Cupel's team for every person (2.9.11, `docs/chat.md`), 84 and 40 checks.
  - `python3 test/v2912_e2e.py`: staying signed in (2.9.12): one sign-in renewal at a time, renewals shared between tabs, a network failure keeps the session, only a real refusal signs out; 12 checks.
  - `node test/v2913_test.mjs`: a task going back to the pool (claim ran out, released, cancelled, sent back) is no longer stopped by the difficulty gate, and one claim that cannot be expired no longer breaks the task pool and the boards (2.9.13); 17 checks.
  - `node test/v299_test.mjs` and `python3 test/v299_e2e.py`: DeepSeek's check of Task intake and the catalogue layout (2.9.9, `docs/task-intake.md`), 45 and 12 checks.
  - `node test/v2910_test.mjs` and `python3 test/v2910_e2e.py`: Task intake's $80 pay, the bonus for every 3 accepted tasks, the probe by GPT-6.3 Astra or Claude Opus 5.6 and the band of at most 4 passes in 8 (2.9.10, `docs/task-intake.md`), 77 and 23 checks.
  - `node test/v2914_test.mjs` and `python3 test/v2914_e2e.py`: Secure systems, an offer of its own beside Task intake: the starter kit Cupel publishes, the structure check against it, DeepSeek's check, Cupel's runs and 5 attempts (at least 2 working, at most 1 secure), $100 per accepted task with no bonus, and nothing that names the client (2.9.14, `docs/secure-systems.md`; the made-up kit is `test/lib/secure_fixture.mjs`), 200 and 33 checks.
  - `node test/v2915_test.mjs` and `python3 test/v2915_e2e.py`: the four-step submission form of Secure systems and Task intake (kind of task, domain and field, task name, zip), the tab names Science task intake and Secure systems task intake, its choices checked against task.toml, and the levels that show where Cupel needs tasks (2.9.15, `docs/secure-systems.md`); the tabs down the left side (2.9.16); 18 and 22 checks.
  - `python3 test/v2110_e2e.py`: the first-task guide (/first-task): both live offers, every link, phones, and the ways to it from the Overview, both task tabs, the idea check and Support.
  - `test/site_test.py`, `console_test.py`, `netlify_test.py`, `pay_test.py`: public site, console, headers and pay section.
- `node test/devserver.mjs [port] [database] --reset`: local stand-in for Netlify (static files with headers, the real API, an imitation Identity service). For development only.
- `samples/`: the Task intake template and the sample task, zipped by `build.py` for the guide.
- Secure systems keeps the client's starter kit out of the repository: Cupel uploads it in Admin -> Secure systems, and it is served to signed-in accounts only.
- `.env.example`: environment variable names, without values.
