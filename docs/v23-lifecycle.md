# Cupel 2.3: business accounts and the work lifecycle

Cupel is a quality-first expert work platform, not a freelance marketplace. A business does not browse people or haggle.
It describes the outcome in writing, Cupel checks that the request meets the written standard, prices it, the business
pays Cupel first, verified experts do the work, Cupel reviews every piece before the business sees it, and the business
accepts what was delivered against the requirements it wrote. The written requirements are the contract for everyone:
the business, the expert and Cupel.

## Who does what

| Party | Can |
| --- | --- |
| Business owner | Open the business account, post and edit work, accept or decline quotes, pay, cancel before paying, accept deliveries or ask for revisions, add colleagues |
| Business member | Post and edit work, follow progress, download deliveries, accept or ask for revisions |
| Cupel (owner) | Review requests, return them with notes, decline, turn them into tasks, quote, confirm payments, review every submission, send revision requests to the expert or rule on them, cancel items, record refunds |
| Expert (passport holder) | Claim a published task, run the full check, submit, revise when asked |
| System | Expire claims, auto-accept deliveries after the review window, complete orders, keep the event log |

## Two kinds of work a business can post

- **A task**: one well-defined piece of work done by one verified expert. The business writes it in the same structure
  as an AI benchmark task: problem statement, context, numbered requirements, examples or test cases, constraints, what
  to hand in, the files, and acceptance criteria. One optional input file (up to 4 MB).
- **A project**: a larger outcome Cupel manages end to end. The business writes the outcome, the scope and volume, the
  deadline and how it will judge the result; Cupel breaks it into tasks.

Task audits and two-week pilots (2.1) keep their own simpler flow.

## Money

- Price = what the experts are paid + Cupel's fee (20% of expert pay, a setting). Each quote line shows both.
- The business pays the whole quote before any work starts. Payment: PayPal on the invoice (confirmed by PayPal), or the
  PayPal link with the transaction ID reported, which Cupel checks and confirms.
- Expert pay on client work is **held** when Cupel accepts the work and becomes **payable** when the business accepts the
  delivery (or the review window ends). Pay for calibration tasks is payable on acceptance, as in 2.2.
- If an item is cancelled after payment, its line (pay + fee) is owed back to the business; Cupel refunds it in PayPal
  and records the reference. Cupel never moves money from inside the platform.

## The work order lifecycle

```
draft ──submit──▶ requested ──quote──▶ quoted ──accept──▶ awaiting_payment ──paid──▶ active ──all items done──▶ accepted
  ▲                │   ▲  │              │                    │                       │
  │             return │  │decline      decline/expired      cancel (owner) /         cancel item (Cupel)
  │                ▼   │  ▼              ▼                    unpaid 30 days (Cupel)    + refund owed
  └──edit/resubmit─ returned   closed ◀── requested ...       ▼
                                                             closed
```

| State | Meaning | Who moves it, and to where | Time limit |
| --- | --- | --- | --- |
| draft | The business is writing | Business: submit → requested; owner: cancel → closed | none |
| requested | With Cupel for the standards review | Cupel: return with notes → returned; decline with reason → closed; turn into tasks and quote → quoted. Business: withdraw → draft | Cupel replies within 1 working day (shown) |
| returned | Cupel asked for changes to the request | Business: edit and resubmit → requested; owner: cancel → closed | none |
| quoted | A fixed price is on the table | Business owner: accept → awaiting_payment (invoice issued); decline with reason → requested. Cupel: withdraw → requested | 14 days, then it cannot be accepted |
| awaiting_payment | Invoice issued, nothing has started | Payment confirmed → active (tasks published). Owner: cancel → closed (invoice voided). Cupel: cancel after 30 days unpaid → closed | 30 days |
| active | Paid; tasks are published and worked on | System: every item accepted or cancelled, at least one accepted → accepted; every item cancelled → closed | per item |
| accepted | Completed | final | files kept 90 days |
| closed | Declined, cancelled or unpaid; the reason is recorded | final | |

## The item lifecycle (one task inside a paid order)

```
priced ─paid─▶ open ─claim─▶ in_progress ─submit─▶ in_qa ─Cupel accepts─▶ delivered ─business accepts / 7 days─▶ accepted
                 ▲              │  ▲                 │ │                     │
                 │   release /  │  └── Cupel: changes┘ │                     └─revision request─▶ revision
                 └── time runs out                      └─ Cupel: not accepted → open             │
                                                                                   Cupel: send back to expert → in_progress
                                                                                   Cupel: outside the brief → accepted
Cupel can cancel an item that is not in_progress, in_qa or delivered → cancelled (refund owed)
```

| Item state | Business sees | Expert side | Rules |
| --- | --- | --- | --- |
| priced | In the quote | not visible | |
| open | Waiting for a verified expert | In the pool, for passport holders in the field | flagged to Cupel after 7 days unclaimed |
| in_progress | A verified expert is on it, due date | Claimed, one person only | the time allowed; then back to open |
| in_qa | Cupel is reviewing the work | Submitted | Cupel aims for 2 working days; changes asked → in_progress (72 hours more) |
| delivered | Download, Cupel's QA note, the expert's passport code | Accepted by Cupel, pay held | 7 days to accept or ask for a revision, then accepted automatically |
| revision | Cupel is handling your revision request | If sent back: changes, 72 hours, pay still held | 2 rounds per item; the request must name the requirement(s) not met |
| accepted | Done | Pay becomes payable; counts on the passport | |
| cancelled | Refund owed or recorded | Removed from the pool | |

A revision request is about the written requirements. Cupel reads it and either sends it back to the same expert (72 hours,
pay still held) or, if it asks for something the request never said, explains why and the delivery stands as accepted. New
scope is a new order. If the expert does not deliver the revision in time, the task returns to the pool for another expert
and the first expert's held pay is cancelled.

## Expert side

- Client work shows as "Client work"; confidential work never shows the business's name.
- The terms (version tasks-2026-11b) add: client work includes up to two revision rounds within the written requirements;
  pay on client work is held until the business accepts or the review window ends; pay is cancelled if a revision is
  not delivered in time.
- A revision arrives as "Changes asked" with the business's reason (anonymised) and the round number.

## What everyone can see

- The business sees every state change of its orders and items in an event log, with dates, and who acted (Cupel, the
  business, a verified expert, or the system). It never sees the expert's name, only the public passport code.
- The expert never sees the business's name on confidential work, or anything about the order beyond the task.
- Cupel sees everything and gets an email for every new request, quote acceptance, reported payment and revision request
  (Netlify form "work-order").
