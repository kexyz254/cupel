# Cupel: Stage 1 audit, target architecture and foundation

> **Update, 17 November 2026:** sections 4 to 7 are superseded by `mvp-build-and-status.md`, and the stack is Netlify only (section 9). Deployment steps are in `deploy-checklist.md`.

Status on 16 November 2026: Stage 1 is complete, and the data-security core of Stage 2 is built and tested (29 of 29 database tests pass on PostgreSQL 16). Cupel is **not production-ready as a platform yet**: there is no sign-in interface, there are no portals and there is no payment webhook. The public site is ready to launch as a marketing and intake site.

## 1. Audit of the existing product

| Feature | What it really does | Verdict |
|---|---|---|
| Four assessment tracks, weighted rubrics, answer keys (`app/bank.js`) | Original content: a planted-defect Part 1 with a fixed key and an original-task Part 2 per track | Works. The public build strips every answer key, and the build fails if a key leaks |
| Expert application form | Validates in the browser, builds a packet, saves a draft locally; on Netlify it also posts to Netlify Forms | Works as intake only. No account, assignment, or server-side validation |
| Client request form (audit or pilot) | Same packet and Netlify Forms path; estimator text prefills it | Works as intake only. No organisation account |
| Browser draft saving | `localStorage`, one browser only | Works; a convenience, not storage |
| Submission packets | Base64 JSON plus an FNV-1a check value | Works. **The check value only catches copy errors; it is not authentication or encryption, and anyone can forge a packet.** The console wording now says exactly that |
| Netlify Forms | Posts only when the build sets `CUPEL_NETLIFY`, so no other host ever shows a false "received" | Works by design. Netlify form detection must be switched on in the site settings |
| PayPal hosted button | Customer-entered amount; renders on the Netlify build | Works for founding audits with **manual reconciliation only**. It cannot be matched to an invoice automatically. Not tested against live PayPal (no network from the build workspace) |
| `?paid=1` return message | Previously said "Payment received" | **Fixed:** it now says that payments are confirmed against PayPal's records before work starts. A URL is never proof of payment |
| Audit price estimator | Client-side arithmetic | Works; the written quote is final |
| Console (claude.ai artifact) | Pipeline, blind-review screen, calibration, passports, buyers, pilots, economics, on the artifact's database | Works for one operator. Access depends on artifact sharing; reviewer independence is enforced in the screen only (Editors can read everything); passports cannot be verified publicly. Example records are marked and removable |
| Site claims | "Two blind reviews", "scored against an answer key", "no client files kept", "reply within one working day" | The process is real, but two reviews cannot happen until there is a second reviewer. The new database refuses a decision without two submitted reviews. The privacy terms should name the processors (Netlify, PayPal, email) |
| Naming | Old SkillGrid identifiers in code, storage keys and packet markers | **Fixed** in the source. The public claude.ai copy of the old site still says SkillGrid and cannot be edited from here: make it private |

## 2. Target architecture: a modular monolith

Cupel runs as one application with clear module boundaries, not as microservices:

- **Database, authentication and file storage:** Supabase (PostgreSQL with built-in sign-in, sessions, account recovery and file storage).
- **Hosting and server functions:** Netlify, which already hosts the site.
- **Payments:** PayPal.

All of these have free tiers to start. Every authorization rule lives in the database, as row-level security plus checked functions. Browsers and server functions call the database with the user's own token, so a bug in a screen cannot leak another organisation's data.

| Module | Database objects (built = in `0001_foundation.sql`) | Interface |
|---|---|---|
| Identity and access | profiles, platform_roles, organizations, org_members (built) | Supabase Auth plus a sign-up hook that creates the profile (Stage 2) |
| Audit and governance | audit_log, written only by checked functions (built) | Admin audit view (Stage 6) |
| Domains | domains with readiness levels, specialisations (built; 12 domains seeded) | Admin domain editor (Stage 3) |
| Assessment engine | assessment_templates, private assessment_keys, assignments, submissions (built) | Expert portal (Stage 3) |
| Reviewer and adjudication | review_assignments, reviews, adjudications, decisions, `review_agreement()` (built) | Reviewer workspace and admin decisions (Stage 3) |
| Passport service | passports and a public `passport_verifications` view (built) | Public verify page; expiry job (Stage 3) |
| Workforce | pods, availability, matching (Stage 4) | Admin pod builder, client team requests |
| Client operations | projects (built); deliverables, revisions, acceptance (Stage 4) | Client workspace |
| Commercial | invoices and verified payments (built); quotes, refunds (Stage 5) | Netlify Functions for PayPal |
| Quality | task events and metrics views computed from recorded work (Stage 6) | Admin and client dashboards |

**Payment flow (Stage 5):**

1. An admin issues an invoice in the database.
2. The client presses Pay, and a server function creates a PayPal order with the invoice number. The amount is read from the database, never from the browser.
3. The client approves the payment and the server captures it.
4. PayPal sends a webhook. The server checks its signature with PayPal's verification service.
5. Only after that check does the server call `app.record_verified_payment`, which only the server role can execute. It checks that the amount and currency match the invoice before marking it paid.

The test suite proves the database half of this flow.

## 3. Built and tested in this stage

- **Schema and rules (`db/migrations/0001_foundation.sql`):** the tables, row-level security, and checked workflow functions:
  - assign and submit an assessment
  - assign two different qualified reviewers, never the expert themselves
  - save and submit reviews (scores checked against the rubric; immutable once submitted)
  - measure agreement (a split of 2 points on any criterion, or 0.75 in weighted score, forces adjudication by a non-reviewer)
  - decide (the weighted score is computed by the server; two reviews are required)
  - issue a passport (requires a recorded pass)
  - suspend or revoke a passport (revocation is final)
  - create organisations, request projects, issue invoices, record verified payments
- **Seed (`db/seed/0002_domains_and_assessments.sql`):** generated from `app/bank.js`:
  - the 12 domains, three of them at "assessment designed" and nine at "configured"
  - healthcare, finance and engineering trades flagged as regulated, with a restriction that Cupel verifies skills, not licences
  - four specialisations
  - the four live assessments, with their answer keys stored privately
- **Tests (`db/test/run_tests.sql`, run by `db/test/run.sh`):** 29 assertions, all passing, with the output saved in `db/test/last_run.txt`. Scenario 1 (expert verification) is fully covered. Scenario 4 (security) is fully covered:
  - organisation isolation in both reading and writing
  - experts isolated from each other
  - answer keys hidden from experts
  - reviews hidden from experts
  - anonymous visitors limited to the public verification view
  - the audit log readable by admins only

  Scenario 2 covers only the payment core. Scenario 3 is not built yet.
- **Site and console fixes:** old naming removed, the payment-return message corrected, the check-value warning corrected. All four page test suites were re-run and pass: 11 console flows, the site, Netlify forms and the payment section. The only error is web fonts, which cannot load in the build workspace.

## 4. Feature status

| Feature | Status |
|---|---|
| Role-based access enforced in the database | Implemented and tested |
| Organisation data isolation | Implemented and tested |
| Audit log writes | Implemented and tested |
| Audit log viewer | Not implemented |
| Sign-up, sessions, account recovery | Requires external configuration (Supabase Auth); no interface yet |
| Assessment assignment and submission | Implemented and tested in the database; portal not implemented |
| Blind two-reviewer workflow, agreement, adjudication, decision | Implemented and tested in the database |
| Reviewer performance metrics | Not implemented |
| Passport issue, suspend, revoke, public verification | Implemented and tested in the database |
| Passport expiry job | Not implemented |
| 12-domain framework with readiness levels | Implemented and tested (seeded, read rules tested) |
| Admin domain editor | Not implemented |
| Workforce directory, availability, pods, matching | Not implemented |
| Client project requests | Partially implemented (database function tested) |
| Deliverables, revisions, acceptance | Not implemented |
| Invoices and verified payment recording | Implemented and tested in the database |
| PayPal order creation and webhook verification | Not implemented; requires external configuration |
| Quotes, refunds, reconciliation | Not implemented |
| Quality metrics from recorded work | Not implemented in the platform (the claude.ai console has a single-operator version) |
| Public site, forms, estimator, PayPal button | Implemented and tested locally; live PayPal and Netlify form detection require external configuration |

## 5. Plan for the next stages

Each stage ends with tests that actually run.

1. **Stage 2, remaining.** Create the Supabase project and apply the migration and seed. Add the sign-up hook and an admin bootstrap. Build a portal shell with sign-in and navigation that depends on the user's role. *Done when* the same 29 tests pass against Supabase, plus tests for sign-in and account recovery.
2. **Stage 3.** Build the expert portal, reviewer workspace, admin decision and passport screens, public verification page and domain editor. *Done when* Scenario 1 passes end to end in browser tests.
3. **Stage 4.** Build workforce management (availability, pods, matching) and the client workspace (requests, deliverables, revisions, acceptance). *Done when* Scenarios 3 and 4 pass end to end.
4. **Stage 5.** Add quotes, PayPal orders, webhook verification, reconciliation and refunds. *Done when* Scenario 2 passes end to end in PayPal's sandbox.
5. **Stage 6.** Add quality metrics views, rate limits, backups, monitoring, a security review and operating documentation.

## 6. External dependencies and environment variables

These services are needed: Netlify (hosting, functions, forms), Supabase (database, sign-in, file storage) and PayPal (a REST app with sandbox and live credentials, plus a webhook). Secrets go only into Netlify's environment settings, never into code or chat. The names are listed in `.env.example`.

## 7. Decisions needed from the owner

1. Approve the Supabase and Netlify stack.
2. Create a free Supabase project.
3. Create a PayPal REST app in sandbox mode.
4. Make the old public SkillGrid page private.

## 8. Cupel AgentTrust, stage A (built and tested)

AgentTrust verifies AI agents with the same identity, organisation and audit rules as human experts, but under a separate verification model. The schema is in `db/migrations/0002_agenttrust.sql`, and its 14 tests are in `db/test/run_agent_tests.sql`. All pass, with the output in `db/test/last_run.txt`.

- **Registry and ownership.** Organisation members register agents and name a responsible person from their organisation. An administrator verifies ownership against recorded evidence. Other organisations cannot see, change or report on an agent.
- **Versioned configurations.** Each version records the model and model version, framework, runtime, tools, permissions and endpoint. A configuration hash binds verification to that exact setup. A new version puts the agent back to "assessment pending", and old passports do not carry over.
- **Independent evidence.** Only Cupel evaluators record runs, and never for their own organisation's agents. Every run records inputs, expected and actual outputs, trace, test environment, pass or fail, duration, cost and tokens. Runs cannot be edited, and a run without a recorded environment is refused.
- **Security review.** An independent evaluator records the findings and a risk class (low, moderate, high or critical). A passport requires a passed review.
- **Passports.** Each passport covers one version and one capability. It requires verified ownership, a passed security review, at least three repeated runs and a pass rate of at least 60%. A pass rate of 80% or more gives "verified"; 60 to 80% gives "conditionally verified". Known limitations are mandatory. High and critical risk need approval from two different administrators, and nobody can approve their own organisation's agent. Passports expire after six months. The public verification view shows the evidence and the test conditions, never the traces.
- **Incidents and emergency stop.** The owner or an administrator can stop an agent at once, which suspends all of its passports and records a critical incident. A suspended agent cannot be approved. Revocation is final.

**Not implemented yet:** the MCP and A2A adapters, isolated execution of untrusted agents, live monitoring and regression alerts, scheduled reassessment, human-agent team matching, the marketplace and subscriptions, and the AgentTrust admin dashboard. Each needs either the platform interface or a real external integration, and none will be reported as working until it is tested against a real implementation. Brief workflows 1 to 6, 8 and 14 are covered by the database tests; workflows 7 and 9 to 13 are not built.

The proposed AgentTrust prices in the brief ($500 to $7,500 per assessment or audit, $200 to $1,000 a month for monitoring) are untested experiments. Measure the delivery cost of the first agent audit before quoting any of them.

## 9. Stack change, 17 November 2026: Netlify only

The owner chose to keep everything on Netlify, so Supabase is replaced:

- **Database:** Netlify Database (managed PostgreSQL). The migrations and tests in `db/` are standard PostgreSQL and move to `netlify/database/migrations/`, which Netlify applies on deploy.
- **Sign-in:** Netlify Identity, which handles sign-up, login and password recovery. It only proves who someone is; their roles still live in the `platform_roles` table.
- **API:** Netlify Functions. Each request verifies the Identity token, then runs inside a transaction as the `authenticated` database role, with the user's id set in `request.jwt.claims`. `app.uid()` and every row-level rule work unchanged. The connecting database user must be granted membership of the `authenticated` and `service_role` roles.
- **Unchanged:** Netlify Forms, and PayPal verification in a Function.

Two caveats. Netlify Database is generally available on credit-based plans, so check that the account's plan includes it. Functions and database migrations need a Git-connected or command-line deploy; drag-and-drop deploys only publish the static site. The function layer cannot be run in the build workspace, which has no network for package installs, so it will be tested on Netlify's deploy previews.
