# Frontier tasks (Cupel 2.9): how they work and how Cupel runs them

## What experts upload
One zip (up to 4 MB) in the agent-task (Harbor) layout: `instruction.md`, `task.toml`, `environment/` (Dockerfile, contract, examples),
`tests/` (a separate verifier with no network that writes `/logs/verifier/reward.txt`, 1 or 0), `solution/`, `README.md`, `authoring/`
(validation evidence and the tools that built the hidden bank). The template is served at `/frontier-bundle-template.zip`
(source: `app/frontier_template.json`); the public guide and the 36 briefs are at `/frontier` (briefs: `tools/gen_frontier_briefs.py`).

## The pipeline
1. **Layout check** on upload (`server/bundle.mjs`): required files, `task.toml` fields and explanations, the verifier writes the reward,
   no keys or secrets files, no compiled programs, no unsafe paths, the agent's Dockerfile does not copy `tests/` or `solution/`.
   Refusals stop the upload; notes are shown to the author and to Cupel.
2. **Review by Claude** (`server/frontier.mjs`, background function `/api-bg/frontier-queue`, started on upload and by the 5-minute sweep):
   the strong model reads the important files and records safety, specification, verifier soundness, isolation, solution and evidence,
   originality, expert level and real-world value. The rules decide "ready". Reviews stop for the month at the testing cap (Admin).
   **Second review by DeepSeek (2.9.2).** Before Claude, DeepSeek (`deepseek-v4-pro` through its Anthropic-format endpoint) reviews only
   what the agent sees: instruction.md, task.toml, README.md and environment/. tests/, solution/ and authoring/ are never sent to
   DeepSeek, not even their file names, because DeepSeek's API terms do not rule out training on what it receives and a task's value to
   AI companies depends on its answers staying unseen. DeepSeek checks safety, whether the specification is complete from the agent's
   side, whether answers are exposed in the agent's environment, originality, expert level and real-world value. A bundle goes to agent
   trials only when both pass it; an objection from either sends it back with both sets of notes; either finding it unsafe rejects it.
   If DeepSeek fails, the job is retried 20 minutes later without paying for Claude's review. Its calls count toward the monthly cap.
   Admin -> Frontier tasks has the switch; with it off, or without `DEEPSEEK_API_KEY`, Claude reviews alone and the review says so.
   `CUPEL_FRONTIER_SECOND_MODEL` (optional) changes DeepSeek's model.
3. **Agent trials** (outside Netlify, on a machine with Docker): run the bundle with an agent harness that supports the layout (for
   example Harbor), with the solver model (default `claude-fable-5-2`), at least the number of attempts in Admin (default 3). Record each
   batch in Admin -> Frontier tasks -> Record trials: model, agent, passed / failed / refused / errors, cost, minutes, evidence link.
   Any pass on the current version: too easy (the author can upload a harder version). The solver failing the required number with no
   pass: frontier-hard. Refusals and errors do not count. The author's own reported trials are shown but never decide.
4. **Accept** a frontier-hard task into the catalog.
5. **Sell**: after the buyer pays, record the sale (buyer, reference, one line per task: `FT-0001 1500` or `FT-0001 4000 exclusive`).
   The author's share (60% by default) becomes an available earning at once and is paid through the normal payout requests.

## Costs
A review by `claude-opus-5-5` reads up to about 260,000 characters: roughly USD 0.30 to 1.00 per bundle. An agent trial by
`claude-fable-5-2` (USD 8 / 40 per million input / output tokens) on a large task can cost USD 10 to 40. Reviews and Cupel's recorded
trials both count toward the monthly cap (USD 100 by default).

## Settings (Admin -> Frontier tasks)
Reviews on or off, the monthly cap, the author share, the failed trials needed, the solver model, bundles waiting per author.
`CUPEL_FRONTIER_REVIEW_MODEL` (optional, Functions scope) changes the reviewing model; it defaults to `claude-opus-5-5`.

## Posting and editing briefs (2.9.1)
Administrators post and edit briefs in Admin -> Frontier tasks. An expert who leads a client project sees "Post a brief" on the Frontier
tasks tab and can edit, close and reopen the briefs they posted. A new brief gets the next code in its domain and is public at once; a
closed brief leaves the public list and keeps the tasks built from it. Write briefs at the level of the published ones: the practitioner
and the problem, what the agent builds (path, input, output, the public contract), what the hidden bank and the verifier decide, and why
strong agents fail. The safety limits apply: no weapons, offensive security, hazardous or controlled substances, or pathogens.
