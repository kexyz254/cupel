# Cupel 2.4.1: a visible Submit button, typed answers, and starter work reviewed automatically

Builds on 2.4. One additive migration (0013). Peter asked on 18 Nov: "also submit button" (show it always) and
"for starter tasks, they should be handled automatically so users get results from anthropic provider".

## 1. Submit for review is always on the page

- Before: the button stayed hidden until the full check passed, so people did not know how to hand in.
- Now it shows from the start, greyed out with "Submit for review unlocks once the full check of this exact work passes
  the file checks". Changing the zip or the typed files after a check locks it again.

## 2. Starter tasks can be typed or pasted

- All nine starter tasks ask only for text files (.py, .md). The hand-in form now opens on "Type or paste the files":
  one box per file the task asks for. "Upload a .zip" is still there.
- The browser packs the boxes into a plain zip (fixed date, so the same text gives the same bytes) and the check and the
  submission send exactly those bytes, so the reading is matched to the submission as before. Nothing changes on the server.
- What a person types is kept on their device until they submit, so a reload does not lose it.

## 3. Starter work is reviewed automatically (Anthropic)

- When a starter task is handed in, the server uses the model's reading of that exact work (from the full check, or one
  new reading if there is none) and decides at once:
  - **Accepted, with the model's score** when every requirement reads as met (at most one it cannot tell), the score is
    at least 3 of 5 and the model is not unsure.
  - **Sent back for changes (72 hours)**, listing each requirement that is not or only partly met and the issues to fix.
    The third miss on the same attempt ends it; the person can take the task again.
  - **Left for Cupel to review by hand** when the reading is unsure (low confidence), fails, or the learner explained why a
    requirement the reading doubted is met.
- Requirements read as "not met" already stop the learner at the full check until they fix them or explain them, so
  most problems are caught before handing in.
- The learner sees the result and feedback straight away ("Submitted and reviewed: accepted, score 4 of 5").
- Three accepted starter tasks in a field (each at least 3, average at least 4) still issue the passport automatically.
- **Peter's controls** (Admin, Expert work, "Starter work reviewed automatically"): every automatic decision with the
  feedback the learner got and the work to download; **Overturn** on any automatic acceptance (with a reason the
  learner reads), which marks it not accepted and revokes a starter passport that no longer qualifies (the public check
  then shows it revoked); a switch to turn automatic review off (starter work then waits for him).
- The expert work terms now say the reading decides free starter tasks (wording updated, version unchanged).

## Needs Peter

- **ANTHROPIC_API_KEY** in Netlify (Site configuration, Environment variables, scope Functions), then redeploy.
  Without it there is no reading, so nothing is decided automatically and starter work waits for Peter as before.
- Cost: each starter task uses at most 3 readings during the check plus at most 1 at hand-in (Haiku model).

## Tests (all green)

- Database: 2.4.1 suite (4 checks: server-only, accept/changes/third miss, starter-only and the off switch, passport,
  owner list and overturn with passport revoked) plus 1.x, AgentTrust, 2.1, 2.2, 2.3, 2.3.1, 2.4.
- API: API 159, tasks 71, work 77, function 10, checks 25.
- Browser: 2.4 24 (typed answer, locked/unlocked Submit, draft kept on reload, automatic accept, unsure reading left
  for Cupel, partly met sent back then accepted, passport, overturn revokes it), 2.2 37, 2.3 37, 2.1 29, portal 30.

## 2.4.2: work handed in before the key

- A submission records whether a reading was made when it was handed in. Work handed in while the key was missing
  showed "Not switched on" with no way forward. Peter now sees "Run it now" on those (once the key is in).
- Starter work waiting in Peter's queue has "Review automatically now": the same automatic decision as at hand-in
  (a fresh reading if none was made); if the reading is unsure, it stays for him. Without the key it says what to add.
- The learner's caption under a reading now says that on starter tasks the reading decides.
- Tests: work API 85 (8 new: no key, 503 with what to add, admin only, accepted once the key is in, not twice, listed),
  2.4 browser 25.

## 2.4.3: paid calibration tasks reviewed automatically too

Peter (18 Nov, 13:52): "i used manual review but we need automatic since its AGI"; chose "Add paid calibration tasks".

- Paid calibration tasks (kind practice) are decided at hand-in like starter work, on a stricter bar: accepted only when
  every requirement reads as met, none it cannot tell, the score is at least 3 and the model is **highly** confident; sent
  back (72 hours) when it names a requirement not or only partly met, at most twice; otherwise, and on a third miss, Cupel
  decides. Accepting records the pay at once; Peter still sends every payout himself.
- Client work (business orders and client projects) is never decided automatically.
- Overturn on a paid acceptance works while its pay is not in a payout request: the pay is cancelled, the task opens
  again, and the monthly budget no longer counts it. Once in a payout request it cannot be overturned.
- Admin: "Work reviewed automatically" with two switches (starter, paid calibration); "Review automatically now" also on
  paid calibration work in the queue.
- Expert terms wording: the reading decides starter and paid calibration work; Cupel can overturn an automatic
  acceptance with written reasons, on paid work only before the pay is in a payout request. Version unchanged.
- Migration 0014. Tests: DB 2.4.3 (4 checks), work API 97 (12 new), 2.4 browser 25, every other suite green.
