# Cupel 2.3: business accounts and managed work

The lifecycle (every state, who moves it, time limits) is in [v23-lifecycle.md](v23-lifecycle.md). This page says what
was built, how to deploy it, and how it is tested.

## What it does

**For businesses (workspace, tab "Business")**
- Open a business account: name, website, country, email for invoices. The opener is its owner and adds colleagues
  (members post work, follow it and accept deliveries; owners also accept quotes, pay and cancel).
- Post work in two forms: **a task**, written like a benchmark task (problem statement, context, numbered requirements,
  examples and test cases, constraints, deliverable and files, weighted acceptance criteria), or **a managed project**
  (outcome, scope and volume, how it will be judged, milestones). Optional input file up to 4 MB, a wanted-by date, a
  budget, and a confidential flag (on by default).
- One page per order: the lifecycle stepper, a "Next" line that says who acts and by when, Cupel's notes, the quote line
  by line (expert pay, Cupel's fee, total), the invoice with Pay (PayPal link plus "I have paid", or PayPal checkout when
  the REST app is configured), each item's own timeline, deliveries with Cupel's QA note, the expert's passport code
  (never the name) and a download, Accept or "Ask for a revision" against named requirements (2 rounds), refunds, and
  the full event log with who acted.
- A badge on the Business tab counts what is waiting for the person.

**For Cupel (Admin, "Business work")**
- Counts: requests to review, revision requests, awaiting payment, payments reported, paid items unclaimed for 7 days,
  refunds owed. The fee setting (20% of expert pay).
- A request: the spec as written, the attachment, the business's details. Create a draft task from it (the attachment
  becomes the starter file, pay estimated from the budget), edit it in place, then send the fixed quote (computed from
  the tasks). Or return it with a question, or decline it with a reason.
- Quotes can be withdrawn and resent; the business's reason for declining is shown.
- Payments are confirmed under Payments as in 2.1; confirming the invoice publishes the order's tasks automatically.
- In progress: every item with its holder, revision requests (send back to the same expert with 72 hours, or rule that
  the request is outside the written requirements), cancel an unstarted item, record the PayPal refund.
- QA review of client work asks for a note the business reads with the delivery.

**For experts**
- Client work shows as before; a member of the business cannot see or take its work.
- Pay for client work is held until the business accepts (7 days at most) and shown as "held". A revision arrives as
  "Revision 1 of 2" with the client's reason (anonymised) and Cupel's note; missing it cancels the held pay and returns
  the task to the pool.
- The terms are updated to tasks-2026-11b (a new section on delivery and revisions); experts accept them again before
  their next claim.

**Notifications**: the workspace posts a Netlify form "work-order" when a business opens an account, sends work, accepts
or declines a quote, reports a payment, asks for a revision or cancels. The hidden form is on the home page so Netlify
registers it. If the site's form notification covers all forms, Peter gets an email "Cupel: new work-order"; if not,
add the notification for this form in Netlify (Forms, Form notifications).

## Deploy steps

1. Merge the pull request. Netlify applies migration 0009 (additive: new tables and columns, replaced functions).
2. In Netlify, Forms: check that "work-order" appears after the deploy and that its email notification reaches Peter.
3. Optional: change the fee under Admin, Business work (default 20%).

## Security model

All new tables (business profiles, deliveries, events, refunds) are closed to direct reads; everything goes through
checked functions. Who may do what is enforced in the database: members versus owners, Cupel-only steps, one live claim,
conflicts of interest, the 2-round revision limit, the 7-day window, held pay. The 2.1 quote and project-status functions
refuse business work, so the lifecycle cannot be skipped, and a paid item can only be cancelled through the step that
tracks its refund. The business never receives the expert's name, Cupel's private task notes, or the holder's details.

## Tests (all green)

- db/test/run_v23_tests.sql: 31 checks (accounts and isolation, spec checks, attachment access, submit, withdraw,
  return, decline, task from spec, no publishing before payment, quote = pay + fee, owner-only decisions, expiry, legacy
  routes refused, payment publishes, conflicts of interest, old terms refused, passport code not name, QA note, held pay,
  revision against named requirements, send back, revision delivered as round 1, completion, auto-acceptance, Cupel's
  ruling, cancelled item and refund, missed revision, two rounds at most, cancel before paying, voided invoice).
- test/work_test.mjs: 63 checks through the API, the whole lifecycle plus a project brief, a declined quote and a
  cancellation.
- test/v23_e2e.py: 30 checks in Chrome with three people (business, Cupel, expert), from account to completion, plus the
  site section, the notification form, phone width and script errors.
- Still green: database 1.x/AgentTrust/2.1/2.2, API 159, tasks 71, function 10, checks 25, portal 30, 2.1 browser 29,
  2.2 browser 37, payment links. (test/site_test.py and test/netlify_test.py look for a 1.x page element and fail the
  same way on the 2.2 build; they need rewriting separately.)
