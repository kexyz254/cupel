# Cupel MVP: what is built, how it is tested, what is left

Status as of 17 November 2026. This supersedes sections 4 to 7 of `stage-1-audit-and-architecture.md`. Deployment is deliberately the last step; see `deploy-checklist.md`.

## 1. What the MVP is

One Netlify project with three parts:

- **Public site** (`/`): the existing tabbed landing page, estimator, request and application forms, and PayPal deposit button. It now links to sign-in and passport verification, and hands Netlify Identity email links to the portal.
- **Portal** (`/app`): one page for everyone who signs in. Tabs depend on roles: Overview, Assessments, Projects (experts staffed on client work), Reviews (reviewers), Client work, Agents, and Admin (queue and quality, people, assessments, clients, payments, audit log). Passport verification at `/verify/<code>` needs no sign-in.
- **API** (`/api/*`): one Netlify Function (`netlify/functions/api.mjs` → `server/api.mjs`), 56 routes, on Netlify Database (PostgreSQL).

## 2. How access is enforced

- **Identity.** Netlify Identity proves who someone is. The function reads the user only from `context.clientContext.user`, which Netlify fills after verifying the token. A malformed or missing subject means signed out.
- **Authorisation lives in the database.** Each request runs in its own transaction as the `authenticated`, `anon` or `service_role` database role, with the user's id in `request.jwt.claims`. Row-level security and checked `security definer` functions decide everything. The API validates input shapes and formats responses; it is not trusted for access.
- **First admin.** A verified Identity user whose email is listed in `CUPEL_ADMIN_EMAILS` becomes admin on first sign-in. The check runs on the server, and the browser cannot request it.
- **Audit.** Every sensitive action writes `app.audit_log`. Payment entries reconciled by an admin name that admin.
- **Payments.** An invoice is paid only when PayPal confirms it: a COMPLETED capture returned to the server, a capture fetched back from PayPal by an admin reconcile, or a webhook whose signature PayPal has verified. Recording is idempotent, the amount and currency must match, and a capture must reference the invoice. `?paid=1` proves nothing and no endpoint reads it.
- **Browser.** Strict CSP with hashed inline scripts (no inline handlers), framing denied, HSTS, no CORS. Sessions are kept in `localStorage`; the strict CSP is the main protection against token theft.
- **Secrets** exist only as Netlify environment variables. Nothing secret is in the repository or the page.

## 3. Database additions in this build (`db/migrations/0003_api_support.sql`)

- Profiles from verified Identity users, admin bootstrap, grant and revoke roles (admins cannot remove their own admin role), self-service expert application.
- Organisation members added by email (owners only), member list.
- Project briefs; **quotes** (admin proposes, organisation owner accepts or declines, expiry enforced); **pods** (only experts with an active, unexpired passport can be staffed, and never on their own organisation's project); **deliverables** (pod submits; client accepts or asks for changes with a note); delivery and owner sign-off.
- **Money:** idempotent verified payments, unmatched provider payments (for example deposits through the public button) kept for reconciliation, full refunds recorded and partial refunds logged, voiding unpaid invoices.
- **Quality metrics** computed only from records: decisions, pass rate, adjudication rate, median hours from submission to decision, passports active and expiring, deliverable acceptance, invoiced and collected amounts, unmatched payments, agent verifications and incidents. Empty data shows as "No data yet".
- A fix found by the new tests: signed-out visitors could not read the public catalog, because the read policies call `is_admin()` and a blanket revoke in 0002 had removed `anon`'s right to call it.

## 4. Tests that ran

| Suite | Command | Result |
|---|---|---|
| Database rules (expert platform and AgentTrust) | `bash db/test/run.sh` | 43 of 43 pass (`db/test/last_run.txt`) |
| API through the real router and database | `node test/api_test.mjs` | 131 of 131 pass (`test/last_api_run.txt`) |
| Netlify Function wrapper | `node test/function_test.mjs` | 7 of 7 pass |
| Portal end to end in Chrome, six separate people | `python3 test/portal_test.py` | 27 of 27 pass, no script errors (`test/last_portal_run.txt`, screenshots in `test/shots/portal_*.png`) |
| Public site, operator console, Netlify headers, pay section | `python3 test/site_test.py`, `console_test.py`, `netlify_test.py`, `pay_test.py` | pass; the only console error is web fonts blocked in this workspace |

The API test drives four complete scenarios: expert verification including adjudication, a client project from request to sign-off, money (pending capture, wrong amount, wrong invoice, webhook replay, unmatched deposit, admin reconcile, refund), and AgentTrust. It also checks isolation between organisations and roles, and that every sensitive step is in the audit log.

The portal test signs six people up through the forms, confirms them through the email link, and runs the same chain through the interface. It also checks draft recovery, blind review, public verification, password reset, and no sideways scrolling at phone width.

**What these tests use instead of the real services:** a local PostgreSQL 16 instead of Netlify Database; a small Node client instead of the `pg` driver (no packages can be installed here); a stand-in for Netlify Identity's sign-up, token, verify and recover endpoints; and a stand-in for PayPal. The PayPal adapter's own code is tested against scripted HTTP responses. None of this proves the live services behave the same, which is why the deploy checklist ends with live checks.

## 5. Feature status

| Feature | Status |
|---|---|
| Role-based access and organisation isolation in the database | Implemented and tested |
| Audit log writes and admin audit viewer | Implemented and tested |
| Sign-up, email confirmation, sign-in, password reset, invitations (portal side) | Implemented; tested against a local stand-in of Netlify Identity. Requires external configuration (enable Identity) and a live check |
| First-admin bootstrap and role management | Implemented and tested |
| Expert application, assessment assignment, submission with drafts | Implemented and tested |
| Blind two-reviewer scoring, agreement, adjudication, decision | Implemented and tested |
| Passport issue, suspend, reinstate, revoke, public verification page | Implemented and tested |
| Passport expiry | Partially implemented: verification shows "expired" after the date, but no scheduled job updates expert status or emails anyone |
| 12-domain framework with readiness levels | Implemented and tested (seeded; edited through migrations) |
| Admin domain editor | Not implemented |
| Client organisations, members by email, project requests with briefs | Implemented and tested |
| Quotes, acceptance, expiry | Implemented and tested |
| Pods staffed only from passport holders | Implemented and tested |
| Availability calendar and automatic matching | Not implemented (staffing is a manual admin choice) |
| Deliverables, change requests, acceptance, delivery, sign-off | Implemented and tested |
| Invoices, void | Implemented and tested |
| PayPal order and capture for invoices | Implemented; logic tested with a stand-in. Requires external configuration (PayPal REST app) and a sandbox check |
| PayPal webhook verification, unmatched deposits, reconcile, refunds | Implemented; logic tested with a stand-in and scripted PayPal responses. Requires external configuration and a sandbox check |
| Quality metrics from recorded work | Implemented and tested |
| Reviewer-level performance metrics | Not implemented |
| AgentTrust registry, versions, runs, security review, passports, incidents, emergency stop (API and portal) | Implemented and tested |
| AgentTrust MCP or A2A adapters, sandboxed execution, live monitoring | Not implemented; none will be claimed until tested against a real integration |
| Production database driver and Netlify Database connection | Implemented, not run here (no `pg` in this workspace). Same code path as the tests apart from the connector. `/api/health/db` checks it after deploy |
| Netlify Database migrations | Generated in `netlify/database/migrations/` (`<number>_<slug>.sql`, the documented format). Applying them requires a Git-connected deploy |
| Email notifications for assignments, reviews, quotes and invoices | Not implemented (Netlify Identity sends only sign-in emails) |
| File uploads | Not implemented by design: submissions are text plus links, so Cupel holds no client files |
| Rate limiting, backups, monitoring and alerting | Not implemented; requires external configuration and a decision on tools |

## 6. Known limits and next steps after launch

1. Email notifications (an assignment is ready, a review is waiting, a quote or invoice was issued). These need a mail provider and a sender domain.
2. A scheduled function for passport expiry and reminders 30 days before.
3. Reviewer calibration metrics (agreement per reviewer, time to review).
4. Rate limits on sign-up and the API once real traffic exists.
5. Pin `@netlify/database` to the version the first deploy installs (it is `latest` in `package.json` because its version could not be checked from this workspace).
