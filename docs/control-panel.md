# The control panel, activity log, screening and idea check (Cupel 2.10)

## Accounts
Every account is active, suspended or deleted (`app.accounts`). The API asks `app.account_gate` on every signed-in request; an open account is
remembered for 20 seconds per function instance, so a suspension reaches every page within that time. The refusal carries a `code`
(`suspended`, `closed`, `screening`) and the workspace redraws itself.

- **Suspend** (a reason is needed; the person reads it): only `/me` and Support stay open. Out of the group chat, no automatic emails.
- **Reactivate**: everything is back as it was.
- **Delete** (type DELETE, a reason): for good. Erased: name, email, payout details, profile links, screening answers, Support messages, email
  history. Kept: earnings, payouts (with where each was sent), work already handed in, group chat messages (under "Deleted account"), the
  activity log. Waiting tasks and ideas are withdrawn, held work goes back to the pool, passports are revoked. Refused while a payout is
  waiting, or when the person is the only owner of a business with open work or an unpaid invoice. When Cupel owes them money, the owner must
  confirm it is settled outside Cupel.
- Nobody can suspend or delete themselves or the Lead; only the Lead can act on an administrator.
- The person is emailed about each step when the box is ticked and `RESEND_API_KEY` is set. A notice about the account itself goes out even to
  someone who unsubscribed from Cupel's other emails.
- Deleting also removes the Netlify Identity user (`@netlify/identity`, `admin.deleteUser`), so the same address can join again as a new
  account. If that fails, the page says so: remove the user by hand in Netlify, Identity. Until then, signing in only shows a closed account.
- On a deploy preview nothing leaves Cupel: no account emails, no sign-in removed (previews share the site's Identity users).

Admin, People lists everyone; each person's page has their answers, work, money, roles, passports, emails and recent activity, and writes to them
in Support or by email.

## Activity log
`app.audit_log`, read through `app.admin_activity`: by person (what they did, and what was done to them or their tasks), area, dates and words, 60
at a time. The workspace says each action in plain words (`ACT_TEXT` in app/portal.js); "Record" shows the raw entry. An action without a sentence
still shows, by its name. New actions: `account.join`, `account.suspend`, `account.reactivate`, `account.delete`, `screening.*`, `idea.*`.

## Screening
New people answer a few questions once, after their first sign-in; Cupel then opens at once, with no approval. The first question (what brings you
to Cupel) is fixed: people who come to have work done are asked only the questions for everyone. The owner edits the rest in Admin, Screening. An
answer keeps the question as it was asked. Asked only of accounts made after screening was switched on, never of Cupel's team. It is on from the
start where Cupel already has people, and off in an empty database (so tests and new installs start open).

## Idea check
Optional, in both task intakes: a title and a few short answers. DeepSeek reads it in the background (`netlify/functions/idea-queue.mjs`,
`server/idea-review.mjs`), then Cupel answers go, change or no in Admin, Idea checks. The expert sees the reading as advice. DeepSeek also gets the
code, name and one line of Cupel's other ideas and tasks to spot overlap; what it finds is shown to Cupel only, and other people's codes are taken
out of everything the expert reads. At most 3 ideas wait per person and kind of task, and 10 a day. Its own switch and monthly cap ($10).

## Overview
`GET /api/home`. Experts: the two offers with where their tasks stand, the idea check, expert work, money, Support and Chat. Businesses: Business
and Support. Administrators: what waits in each inbox. Tasks that came back and answers to ideas are listed first under "What needs you".
