# Cupel 2.4: business terms, reminders, appeals, the ledger, and starter tasks

Builds on 2.3 (business accounts, docs/v23-lifecycle.md). Two migrations (0010, 0011) and one seed (0012), all additive.

## 1. Business terms (version business-2026-11)

- Text in app/common.js (`CupelKit.BUSINESS_TERMS`), shown in the workspace and published at **/terms/business**.
- Covers: who Cupel is, the written requirements as the standard, price and the 20% fee, payment first, delivery and
  automatic acceptance after 7 days (reminders on day 5 and day 6), two revisions per item, disputes, appeals and
  arbitration (Nairobi, Arbitration Act 1995, sole arbitrator, NCIA appointing), cancellations and refunds,
  confidentiality and data, ownership on payment and acceptance, acceptable use, liability capped at the order value,
  changes, Kenyan law.
- A business accepts them to open its account; the version, time and person are recorded. When the version changes, an
  owner accepts the new one before the next quote (the database refuses the quote otherwise).
- **Have a Kenyan lawyer review the terms and the arbitration clause before relying on them.**

## 2. Automatic acceptance: countdown and reminders

- Every delivery shows "Accepted automatically in N days (date)", red within 2 days; the order list, the business
  page and the workspace overview show the soonest one.
- Day 5 and day 6: Cupel's board lists the reminders due with every address of the business (billing email and members),
  a ready Gmail draft, and "Mark sent", which logs the reminder for the business. Automatic sending needs an email service
  (docs/tech-debt.md, D-3).

## 3. Disputes and appeals

- Public page **/disputes** (same text source), linked from every delivery and from the terms.
- An owner can appeal Cupel's ruling on a revision request, or a final delivery after both revisions, within 7 days
  (Appeal on the delivery; named requirements; at least 50 characters). An open appeal pauses automatic acceptance.
- Cupel decides on the board: uphold with a refund up to the item's price (pay + fee), or not uphold, with written
  reasons. The decision closes the delivery, releases the expert's held pay, and any refund becomes "owed" until recorded.
- Notes: the business and Cupel can write to each other on any order; notes go in the order log.

## 4. Money ledger and weekly reconciliation

- Admin, Business work, "Money": totals (paid in, refunded, refunds owed, expert pay payable, held and paid), refunds
  owed with since-dates, refunds recorded with PayPal IDs, payments received with PayPal IDs; CSV download.
- A weekly scheduled task compares PayPal refunds and payments (PayPal connector) with the ledger and reports differences.

## 5. Starter tasks and passports earned through work

- New task kind `starter`: free, open to anyone signed in, no passport needed; written and reviewed exactly like paid
  work (requirements, full check with 3 automatic readings, Cupel's review with a score). Many people can work on the same
  starter task; each person once (again after a rejection); still one task at a time.
- 3 accepted starter tasks in one field, each scored at least 3 and averaging at least 4 (settings), issue a passport in
  that field automatically, `basis = starter_tasks`. The public check says "Earned through reviewed work: 3 starter tasks,
  average score X". Paid tasks in the field then open. Starter work earns no money and is not counted as paid work on the
  passport.
- Nine starter tasks seeded and open (tools/gen_v24_starter.py checks every coding and data example): Software Engineering
  (durations, Kenyan phone numbers, tests that catch a bug), Data Science (monthly totals, IQR outliers, messy dates),
  Generalist AI Training (fact-check with sources, rate two model answers, write a task and rubric).
- The owner writes more starter tasks in the task editor (type "Starter task", no price).

## Deploy

1. Merge. Netlify applies 0010, 0011 and the seed 0012 (the starter tasks are open at once).
2. Netlify serves /disputes and /terms/business (redirects in netlify.toml, plain CSP in _headers).
3. Peter: review starter submissions under Admin, Expert work (they sort after paid work).

## Tests (all green)

- Database: 2.3.1 11 checks, 2.4 9 checks, plus 1.x, AgentTrust, 2.1, 2.2, 2.3 (31).
- API: work 77 (2.3 + 2.3.1 + 2.4), API 159, tasks 71, function 10, checks 25.
- Browser: 2.3 37 (terms, countdown, disputes link, notes, public pages), 2.4 13 (starter to passport), portal 30,
  2.1 29, 2.2 37.
- Known stale: test/site_test.py and test/netlify_test.py (docs/tech-debt.md D-1, D-2, due 27 Nov).
