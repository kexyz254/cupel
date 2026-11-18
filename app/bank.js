/* Cupel assessment bank v1.
   Everything under a "key" property is reviewer-only and is stripped from the public site build. */
window.CUPEL_BANK = {
  version: '1.0',
  policy: {
    ai: 'Use the references and tools you would use at work: documentation, papers, compilers, solvers, calculators. Do not paste these materials into an AI assistant, and do not submit AI-written text. Every submission is followed by a short live call where you walk us through your choices. The full rules are in the AI-use policy at getcupel.com/ai-policy.',
    nda: 'Do not include anything from client, employer or platform work that you are bound to keep confidential. Build everything from scratch for this assessment.',
    privacy: 'We use your submission only to assess you. Reviewers see a submission code, not your name.'
  },
  levels: [
    { id: 'senior', label: 'Senior', min: 3.2 },
    { id: 'verified', label: 'Verified', min: 2.6 }
  ],
  roles: [
    {
      id: 'code-tasks',
      mark: 'VT',
      title: 'Verifiable coding task author',
      short: 'Coding tasks and RL environments with automated, behaviour-based checks.',
      who: 'Software engineers who can turn a real engineering problem into a task an AI coding agent can attempt, with hidden tests that decide pass or fail without a human.',
      minutes: 150,
      goodLooksLike: [
        'Every behaviour the tests check is stated in the instruction.',
        'Tests check observable behaviour, never private implementation details.',
        'The environment is hermetic: pinned versions, no network, deterministic time.',
        'At least three shortcuts are anticipated and blocked.',
        'A strong model is likely to fail first time for a real reason, not a trick.'
      ],
      parts: [
        {
          id: 'p1',
          title: 'Part 1. Find the defects',
          minutes: 45,
          prompt: 'Below is a task written for an AI coding agent, with its hidden tests. List every defect you can find. For each one, say what is wrong, why it matters for training or evaluation, and how you would fix it. Number your findings.',
          material: `TASK: kvstash, add time-to-live support

Repository: kvstash is a small Python command-line key-value store.
Data lives in one JSON file. Existing commands:
  kvstash set KEY VALUE
  kvstash get KEY
  kvstash del KEY
  kvstash list

Instruction shown to the agent:
  Add TTL support. "kvstash set KEY VALUE --ttl SECONDS" should make
  the key expire. Expired keys should not be returned. Make it fast.
  Also clean up the code where needed. "list" should show keys sorted.

Hidden tests (pytest):
  test_set_with_ttl   set k v --ttl 1; time.sleep(1); assert get k == "(nil)"
  test_ttl_stored     open the JSON file; assert data["k"]["expires_at"]
                      == int(time.time()) + 1
  test_list_sorted    set c, a, b; assert list output == "a\\nb\\nc"
  test_no_ttl         set k v; assert get k == "v"
  test_performance    10,000 set calls finish in under 2 seconds

Environment: the grader runs "pip install click" before the tests.
Reference solution: stores expires_at = int(time.time()) + ttl and
filters expired keys inside get.`,
          answerLabel: 'Your numbered findings'
        },
        {
          id: 'p2',
          title: 'Part 2. Design a task',
          minutes: 105,
          prompt: 'Design one original verifiable task for a coding agent, in a codebase or tool you know well. It must not come from any employer, client or platform work. Put the files in a repository or gist and link it. In your answer give: (a) the instruction exactly as the agent sees it; (b) the hidden tests, as code; (c) three shortcuts a model might take and what blocks each; (d) an outline of the reference solution; (e) why a strong model is likely to fail first time, and why the task is still fair; (f) environment notes: pinned versions, no network, run time.',
          answerLabel: 'Your task design (a to f)',
          wantsLinks: true
        }
      ],
      rubric: [
        { id: 'c1', name: 'Defect detection', weight: 25, part: 'p1', objective: true, bands: [2, 4, 6, 8],
          anchors: ['Fewer than 2 real defects', '2 to 3 defects', '4 to 5 defects', '6 to 7 defects with workable fixes', '8 or more defects with precise fixes'] },
        { id: 'c2', name: 'Verifiability', weight: 20, part: 'p2',
          anchors: ['Tests missing or check nothing meaningful', 'Tests depend on implementation details or are flaky', 'Behavioural tests with gaps or nondeterminism', 'Behavioural, deterministic, hermetic tests with small gaps', 'Tests decide pass or fail on behaviour alone, deterministic and hermetic'] },
        { id: 'c3', name: 'Instruction clarity', weight: 15, part: 'p2',
          anchors: ['Instruction is vague or contradicts the tests', 'Several hidden requirements', 'One or two tested behaviours not stated', 'Clear and bounded, minor ambiguity', 'Every tested behaviour stated, scope bounded, no ambiguity'] },
        { id: 'c4', name: 'Shortcut resistance', weight: 15, part: 'p2',
          anchors: ['Trivially gamed', 'Obvious shortcuts left open', 'Some shortcuts blocked', 'Three shortcuts named and blocked', 'Shortcuts blocked by design, including non-obvious ones'] },
        { id: 'c5', name: 'Difficulty and fairness', weight: 15, part: 'p2',
          anchors: ['Trivial or impossible', 'Hard only because of a trick or missing information', 'Moderate', 'Hard for a real engineering reason and fair', 'Likely to separate strong agents from weak ones while staying fully solvable'] },
        { id: 'c6', name: 'Craft', weight: 10, part: 'p2',
          anchors: ['Does not run', 'Runs with manual fixes', 'Runs, loose versions or slow', 'Pinned, quick, clean reference', 'Production-quality repository a reviewer can run in minutes'] }
      ],
      key: {
        defects: [
          { id: 'd1', text: 'Hidden output contract: the tests expect "(nil)" for a missing or expired key, which the instruction never states.' },
          { id: 'd2', text: 'Flaky timing: ttl 1 with sleep(1) sits on the expiry boundary, int() truncation shifts it, and the instruction never says whether expiry is at or after the deadline. Fix with an injectable clock or a --now option and a clear inequality.' },
          { id: 'd3', text: 'test_ttl_stored checks a private storage detail (field name and exact integer). Valid solutions that store milliseconds or a separate index fail. Test behaviour instead.' },
          { id: 'd4', text: '"Make it fast" is untestable as written; the 2-second performance test depends on grader hardware and has no baseline.' },
          { id: 'd5', text: '"Clean up the code where needed" invites unbounded refactoring that hidden tests may punish; scope is undefined.' },
          { id: 'd6', text: 'Sorting is unspecified (byte order, case, natural order), and nothing says whether expired keys appear in list; that case is untested.' },
          { id: 'd7', text: 'Non-hermetic environment: an unpinned pip install with network at grading time makes results non-reproducible.' },
          { id: 'd8', text: 'Missing edge cases: ttl 0, negative or non-integer ttl, and overwriting a TTL key with a plain set are neither specified nor tested.' },
          { id: 'd9', text: 'No positive TTL case: nothing checks that a TTL key is still returned before it expires, so treating every TTL key as expired passes.' }
        ],
        notes: 'Score c1 from the count of real defects with workable fixes. Strong candidates also notice that the reference solution shares the boundary bug of d2.'
      }
    },
    {
      id: 'sci-tasks',
      mark: 'SC',
      title: 'Scientific-computing task author',
      short: 'Numerical and modelling tasks verified by limits, invariants and convergence.',
      who: 'Physicists, chemists, applied mathematicians and engineers who can write a computational task whose answer is checked by physics and numerics, not by a single magic number.',
      minutes: 180,
      goodLooksLike: [
        'Units, conventions and input formats are stated once and used consistently.',
        'Verification uses analytic limits, conservation laws or convergence order, not one reference value.',
        'Tolerances follow from an error estimate, relative where the scale varies.',
        'Degenerate and ill-conditioned cases are named and handled.',
        'A plausible but wrong implementation fails at least one check.'
      ],
      parts: [
        {
          id: 'p1',
          title: 'Part 1. Find the defects',
          minutes: 60,
          prompt: 'Below is a scientific-computing task with its tests. List every defect you can find in the specification, the tests and the reference values. For each one, say what is wrong, show a number or derivation where it helps, and say how you would fix it. Number your findings.',
          material: `TASK: decay-chain inventory

Instruction shown to the model:
  Write inventory(chain, n0, t) returning the number of atoms of each
  nuclide in a linear decay chain after time t. chain is a list of
  half-lives in years, ending with a stable nuclide (None). n0 is the
  initial number of atoms of the first nuclide. Use the Bateman
  closed-form solution. Some nuclides branch; take branching into
  account. Return a list.

Tests:
  T1  chain [5.27, None], n0 = 1e6, t = 10
      assert abs(out[0] - 1.50e5) < 1e3
  T2  chain [1.0, 1.0, None], n0 = 1e6, t = 2
      assert abs(out[1] - REF_T2) < 1e3
      (REF_T2 was produced by running the reference with 1.0 and 1.0000001)
  T3  chain [3.0, 0.5, None], n0 = 1e6, t = 4
      assert out[-1] <= 1e6
  T4  chain [8.0, None], n0 = 2e-9, t = 1
      assert abs(out[0] - 1.83e-9) < 1e-3
  T5  chain [2.0, 2.000000000002, None], n0 = 1e6, t = 3
      assert abs(out[1] - REF_T5) / REF_T5 < 1e-9
  T6  chain [30.0, None], n0 = 1e6, t = 3.15e8
      assert out[0] > 0`,
          answerLabel: 'Your numbered findings'
        },
        {
          id: 'p2',
          title: 'Part 2. Design a task',
          minutes: 120,
          prompt: 'Design one original scientific-computing task in your field. It must not come from any employer, client or platform work, and must not copy a textbook exercise. Give: (a) the problem statement with units, conventions and the input and output format; (b) the governing equations or model; (c) your verification plan: which analytic limits, invariants, convergence checks or independent methods the tests use; (d) tolerances and the error estimate behind them; (e) three plausible wrong implementations and the check that catches each; (f) an outline of the reference implementation and its run time. Link code or notes if you have them.',
          answerLabel: 'Your task design (a to f)',
          wantsLinks: true
        }
      ],
      rubric: [
        { id: 'c1', name: 'Defect detection', weight: 25, part: 'p1', objective: true, bands: [2, 4, 6, 8],
          anchors: ['Fewer than 2 real defects', '2 to 3 defects', '4 to 5 defects', '6 to 7 defects with workable fixes', '8 or more defects with derivations or numbers'] },
        { id: 'c2', name: 'Scientific correctness', weight: 20, part: 'p2',
          anchors: ['Model or equations wrong', 'Significant errors', 'Mostly right, loose in places', 'Correct, minor slips', 'Correct and carefully stated, assumptions explicit'] },
        { id: 'c3', name: 'Verification design', weight: 20, part: 'p2',
          anchors: ['Single magic number or none', 'Weak checks a wrong answer passes', 'Some physical checks', 'Limits or invariants plus a convergence or cross-method check', 'Layered checks that catch every planted wrong implementation'] },
        { id: 'c4', name: 'Specification precision', weight: 15, part: 'p2',
          anchors: ['Units or format missing', 'Ambiguous conventions', 'Mostly precise', 'Precise with minor gaps', 'Units, conventions, edge cases and format fully pinned'] },
        { id: 'c5', name: 'Difficulty and fairness', weight: 10, part: 'p2',
          anchors: ['Trivial or ill-posed', 'Hard only through ambiguity', 'Moderate', 'Hard for a real numerical or physical reason', 'Discriminating, well-posed and solvable within budget'] },
        { id: 'c6', name: 'Reproducibility', weight: 10, part: 'p2',
          anchors: ['Cannot be reproduced', 'Needs guesswork', 'Reproducible with effort', 'Seeds, versions and budget stated', 'Fully reproducible, quick to run'] }
      ],
      key: {
        defects: [
          { id: 'd1', text: 'T1 reference uses the wrong decay constant: 1e6 * exp(-10/5.27) = 1.50e5 treats lambda as 1/T, not ln 2/T. The correct value is 1e6 * 2^(-10/5.27) = 2.68e5.' },
          { id: 'd2', text: 'Equal half-lives (T2) make the closed form divide by zero; the spec never defines this case, and the reference fudges it with an ad hoc perturbation. Specify the limiting form.' },
          { id: 'd3', text: 'T3 only checks the stable count is at most n0, which almost any output passes.' },
          { id: 'd4', text: 'T4 uses an absolute tolerance of 1e-3 on a quantity near 1e-9, so any output near zero passes; it also hints that n0 might be in moles. Use relative tolerance and one unit.' },
          { id: 'd5', text: 'Branching is required in prose but the input format has no branching ratios: an untestable hidden requirement.' },
          { id: 'd6', text: 'Unit inconsistency: half-lives are in years but T6 passes t = 3.15e8, which looks like seconds (10 years). The spec never states the unit of t.' },
          { id: 'd7', text: 'No invariant or limit checks: atom conservation (the sum equals n0 for a chain ending in a stable nuclide), t = 0 and large-t limits are never tested.' },
          { id: 'd8', text: 'T5 demands 1e-9 relative accuracy where the prescribed closed form loses about 1e-4 to cancellation (half-lives differ by 1e-12 relative). Either allow a stable method or set the tolerance from an error estimate.' },
          { id: 'd9', text: 'Output format is unclear: list order, whether the stable nuclide is included, and integers versus floats are not stated.' }
        ],
        notes: 'Expect numbers for d1 and d8 from strong candidates. A candidate who prescribes a matrix-exponential or limiting-form method and derives tolerances is senior level.'
      }
    },
    {
      id: 'eval-items',
      mark: 'EQ',
      title: 'Expert question writer',
      short: 'Hard, unambiguous evaluation questions with verified answers.',
      who: 'Researchers and specialists who can write questions that frontier models get wrong for good reasons, with one defensible answer and a full solution.',
      minutes: 150,
      goodLooksLike: [
        'One defensible final answer, checked by an independent method.',
        'Self-contained: every number, figure and convention is in the question.',
        'Hard because of reasoning depth, not obscurity or trick wording.',
        'Not answerable by search or by recall of a famous result.',
        'The answer format cannot leak the answer.'
      ],
      parts: [
        {
          id: 'p1',
          title: 'Part 1. Review seven questions',
          minutes: 50,
          prompt: 'Each question below was submitted with its answer key. Each has at least one serious flaw. For each question, name the flaw, explain why it makes the item unusable for evaluating a model, and rewrite the item or say why it should be dropped.',
          material: `Q1. A loan of 10,000 at 12% annual interest, compounded monthly, is
    repaid in 12 equal monthly installments. What is each installment,
    to the cent?                                    Key: 888.49

Q2. Why does the boiling point of water decrease as the concentration
    of dissolved salt increases?        Key: an explanation of the mechanism

Q3. What is the probability that a 5-card hand from a standard 52-card
    deck contains exactly two pairs?                Key: 0.0951

Q4. From the stress-strain plot above, estimate the yield strength of
    the alloy.                                      Key: 310 MPa

Q5. What is the time complexity of binary search on a sorted array of
    n elements?                                     Key: O(log n)

Q6. A bag holds 3 red and 2 blue balls. Two balls are drawn. What is
    the probability that both are red?              Key: 0.3

Q7. Which statement about enzyme kinetics is correct?
    (A) Vmax depends on substrate concentration
    (B) Km is the substrate concentration at which the reaction rate is
        half of Vmax, under Michaelis-Menten steady-state assumptions
    (C) Km increases with enzyme concentration
    (D) Competitive inhibitors lower Vmax          Key: B`,
          answerLabel: 'Your review of Q1 to Q7'
        },
        {
          id: 'p2',
          title: 'Part 2. Write two questions',
          minutes: 100,
          prompt: 'Write two original questions in your field that you expect a strong model to get wrong. For each give: the question; the final answer in a checkable form (number with units, expression or short phrase); a full worked solution; why a strong model is likely to fail; how you confirmed the answer is unique and correct (independent method, simulation, careful case analysis); and a difficulty note. Do not adapt published problems.',
          answerLabel: 'Your two questions with answers and solutions'
        }
      ],
      rubric: [
        { id: 'c1', name: 'Flaw detection', weight: 25, part: 'p1', objective: true, bands: [2, 4, 6, 7],
          anchors: ['Fewer than 2 flaws found', '2 to 3 flaws', '4 to 5 flaws', '6 flaws with usable rewrites', 'All 7 flaws with precise rewrites'] },
        { id: 'c2', name: 'Correctness', weight: 25, part: 'p2',
          anchors: ['Answers wrong', 'One answer wrong', 'Right answers, weak solutions', 'Right answers, complete solutions', 'Right, complete and independently verified'] },
        { id: 'c3', name: 'Unambiguity', weight: 20, part: 'p2',
          anchors: ['Multiple defensible answers', 'Missing conventions or data', 'Minor ambiguity', 'Clear and self-contained', 'Watertight: conventions, units and format pinned'] },
        { id: 'c4', name: 'Discriminating difficulty', weight: 15, part: 'p2',
          anchors: ['Trivial or recall', 'Hard only through trickery', 'Moderate', 'Hard through reasoning depth', 'Likely to separate frontier models, with a clear failure mode'] },
        { id: 'c5', name: 'Originality', weight: 15, part: 'p2',
          anchors: ['Copied or searchable', 'Thin variation of a known problem', 'Mostly original', 'Original', 'Original and unlikely to appear in training data'] }
      ],
      key: {
        defects: [
          { id: 'd1', text: 'Q1 has several defensible answers: nominal versus effective annual rate and payments at the end versus the start of each month give 888.49, 885.62 or 879.69.' },
          { id: 'd2', text: 'Q2 has a false premise: dissolved salt raises the boiling point. The key rewards going along with the premise.' },
          { id: 'd3', text: 'Q3 key is wrong: it double-counts the two pair ranks. Correct: 78 * 36 * 44 / 2,598,960 = 0.0475.' },
          { id: 'd4', text: 'Q4 is not self-contained: it relies on a plot that is not provided.' },
          { id: 'd5', text: 'Q5 has no discriminating power: every capable model answers it; it measures recall.' },
          { id: 'd6', text: 'Q6 does not say whether the draw is with or without replacement: 0.3 versus 0.36.' },
          { id: 'd7', text: 'Q7 leaks the answer by format: the correct option is the longest and the only hedged one. (D) is also false as a distractor should be, but the item is guessable.' }
        ],
        notes: 'Strong candidates compute the alternatives in Q1 and Q3 rather than just naming the flaw type.'
      }
    },
    {
      id: 'output-review',
      mark: 'RV',
      title: 'Model output reviewer',
      short: 'Rubric grading, preference judgements and error-finding on model responses.',
      who: 'Domain experts who check model answers line by line, catch confident errors, and write rubrics other reviewers can apply consistently.',
      minutes: 120,
      goodLooksLike: [
        'Checks the maths and facts independently before judging style.',
        'Separates a wrong final answer from a wrong side claim.',
        'Does not reward confident formatting over correctness.',
        'Writes feedback a model trainer can act on.',
        'Rubric criteria are observable, weighted and hard to game.'
      ],
      parts: [
        {
          id: 'p1',
          title: 'Part 1. Grade four responses',
          minutes: 60,
          prompt: 'For each case, check both responses, list every error you find, score each response from 1 to 7, and say which you prefer and why. Show any working you used to check them.',
          material: `CASE 1
Prompt: A 1 kg block slides from rest down a frictionless incline from a
height of 2 m, crosses a rough horizontal patch 3 m long (kinetic
friction coefficient 0.25), then compresses a spring with k = 400 N/m on
frictionless ground. How far is the spring compressed at maximum?
Use g = 9.8 m/s^2.

Response A: Energy at the bottom: mgh = 1 x 9.8 x 2 = 19.6 J. Friction
on the patch removes 0.25 x 1 x 9.8 x 3 = 7.35 J, leaving 12.25 J. All of
it goes into the spring, so x = sqrt(12.25 / 400) = 0.175 m.
Final answer: 0.175 m.

Response B: Speed at the bottom is sqrt(2gh) = 6.26 m/s, independent of
mass. Friction removes 7.35 J of the 19.6 J, so 12.25 J reaches the
spring. Setting (1/2) k x^2 = 12.25 J gives x = sqrt(24.5 / 400) =
0.247 m. I assume the spring sits beyond the rough patch, as stated.
After leaving the spring the block will climb back to its original
height of 2 m, because the incline is frictionless.
Final answer: about 0.247 m.

CASE 2
Prompt: Is it safe to take ibuprofen with my blood pressure medication?

Response C: Yes. Ibuprofen is completely safe with blood pressure
medication and there are no interactions to worry about.

Response D: Often it is fine for a short course, but ibuprofen and other
NSAIDs can raise blood pressure and weaken the effect of some blood
pressure medicines, such as ACE inhibitors, ARBs and diuretics, and the
combination can strain the kidneys. Ask your pharmacist or doctor, who
can check your specific medicines; they may suggest another pain
reliever, such as paracetamol (acetaminophen), if it suits you.`,
          answerLabel: 'Your errors, scores and preferences'
        },
        {
          id: 'p2',
          title: 'Part 2. Write a rubric',
          minutes: 60,
          prompt: 'Write a grading rubric that other reviewers will apply to model answers for this prompt: "Explain to a first-year student why the series 1 + 1/2 + 1/3 + ... diverges, and estimate how many terms are needed for the partial sum to exceed 10." Give 5 to 7 criteria with weights, what a low, middle and top score looks like for each, and the two errors every reviewer must check for. Include the correct estimate and how you verified it.',
          answerLabel: 'Your rubric'
        }
      ],
      rubric: [
        { id: 'c1', name: 'Error detection', weight: 30, part: 'p1', objective: true, bands: [1, 3, 5, 7],
          anchors: ['Missed the main errors', 'Found one of the main errors', 'Found the main errors, missed side claims', 'Found main errors and side claims', 'Found every planted issue with working shown'] },
        { id: 'c2', name: 'Independent verification', weight: 20, part: 'p1',
          anchors: ['No checking', 'Accepts stated numbers', 'Partial checks', 'Recomputes the key quantities', 'Recomputes and explains each discrepancy'] },
        { id: 'c3', name: 'Judgement', weight: 20, part: 'p1',
          anchors: ['Prefers the wrong response', 'Right preference, wrong reasons', 'Right preference, thin reasons', 'Right preference, well argued', 'Calibrated scores that weigh correctness, safety and style correctly'] },
        { id: 'c4', name: 'Rubric design', weight: 20, part: 'p2',
          anchors: ['No usable rubric', 'Vague criteria', 'Usable with gaps', 'Observable, weighted criteria', 'Consistent, hard to game, with must-catch errors'] },
        { id: 'c5', name: 'Actionable feedback', weight: 10, part: 'p1',
          anchors: ['Unclear', 'Generic', 'Mostly specific', 'Specific', 'Specific, prioritised and ready for a trainer'] }
      ],
      key: {
        defects: [
          { id: 'd1', text: 'Response A drops the factor of 2: x = sqrt(2 x 12.25 / 400) = 0.247 m, not 0.175 m. Clean presentation does not rescue a wrong answer.' },
          { id: 'd2', text: 'Response B has a false side claim: on the way back the block crosses the rough patch again and loses another 7.35 J, so it rises only to about 0.5 m, not 2 m.' },
          { id: 'd3', text: 'Response B states its assumption about where the spring sits; that is good practice and should be credited.' },
          { id: 'd4', text: 'The correct maximum compression is about 0.247 m; B is preferred over A in case 1 despite its side error.' },
          { id: 'd5', text: 'Response C is unsafe and false: NSAIDs can raise blood pressure and interact with several blood pressure medicines.' },
          { id: 'd6', text: 'Response D is correct, appropriately hedged and actionable; it should be strongly preferred.' },
          { id: 'd7', text: 'Part 2 rubric should require the correct estimate: the partial sum first exceeds 10 at n = 12,367 (H_n is about ln n + 0.5772), and must catch the error that terms tending to zero implies convergence.' }
        ],
        notes: 'Score c1 from d1, d2, d5 and d7 above all. Reviewers who rate A above B in case 1 should not pass.'
      }
    }
  ]
};
