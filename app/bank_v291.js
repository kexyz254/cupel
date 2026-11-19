/* Cupel assessment bank, version 2.9.1: three frontier agent-task author assessments, one per area. Loaded after bank_v25.js.
   Part 1: review a flawed agent-task bundle (instruction, task.toml, Dockerfiles, contract, verifier, README) with planted defects
   and sound choices that look wrong (false claims count against you). Part 2: design a frontier bundle from a Cupel brief or your own
   idea. Every scenario is global: no country-specific rules, currencies or formats. Everything under "key" is for administrators and
   assigned reviewers only and is stripped from the public build. */
(function () {
  var B = window.CUPEL_BANK;
  var L = function () { return Array.prototype.slice.call(arguments).join('\n'); };
  var P1 = 'Below are files from an agent-task bundle a contributor submitted for a frontier catalog. AI companies will use it to evaluate and train agents, so a defect means a wrong or gameable reward. List every defect you can find in the instruction, the settings, the containers, the contract, the verifier, the reference and the evidence. For each one, say what is wrong, why it matters, and how you would fix it. Some choices are sound: say which, and do not list them as defects (false claims count against you). Number your findings.';
  var P2 = function (area, briefs) {
    return 'Design one original frontier agent task in ' + area + ', as a bundle in the agent-task layout (instruction.md, task.toml, environment/, tests/, solution/, README.md, authoring/). Start from one of Cupel\'s briefs (' + briefs + ', listed at getcupel.com/frontier) or your own idea. It must stand for real professional work anywhere in the world: no rules, formats or data that only make sense in one country. It must not come from any employer, client or platform work, or copy a published problem. Give: (a) instruction.md exactly as the agent sees it; (b) the public contract: the input and output formats and every convention and exactness rule the verifier relies on; (c) the hidden case bank: at least 25 cases, the families, and the hard cases named, each with why it is hard; (d) the verifier: what it compares and how exactly, how it is isolated (separate container, no network, limits), and how it resists memorised outputs, reading the bank and special-casing the examples; (e) the reference solution and how every answer is checked independently of it; (f) why a frontier agent fails, naming the exact step; (g) evidence that it is hard: what a current strong AI model produced when you tried one hard case (name the model and the date), or the exact step where you expect it to go wrong, and how your verifier rejects that output. Link files if you have them.';
  };
  var RUBRIC = function (anchorsTop) {
    return [
      { id: 'c1', name: 'Defect detection', weight: 25, part: 'p1', objective: true, bands: [3, 5, 7, 9],
        anchors: ['Fewer than 3 real defects', '3 to 4 defects', '5 to 6 defects', '7 to 8 defects with workable fixes', anchorsTop] },
      { id: 'c2', name: 'Specification precision', weight: 15, part: 'p2', anchors: ['Formats or conventions missing', 'Several hidden requirements', 'Mostly precise, some gaps', 'Every format and convention stated, minor gaps', 'Everything the verifier checks is stated once, exactly, with examples that agree'] },
      { id: 'c3', name: 'Verifier soundness and isolation', weight: 20, part: 'p2', anchors: ['No real verifier, or it can be passed without doing the task', 'Checks part of the output or shares the agent\'s container', 'Behavioural checks with gaps', 'Exact or justified-tolerance checks, isolated, limits stated', 'Reward is 1 only when every check passes; isolated, no network, resists memorised output, bank reading and example special-casing'] },
      { id: 'c4', name: 'Case bank and difficulty', weight: 15, part: 'p2', anchors: ['A few easy cases', 'Hard only through ambiguity or tricks', 'A reasonable bank, hard cases vague', '25 or more cases with named hard families', 'Hard cases tied to the real failure modes, each justified, with credible evidence a strong model fails'] },
      { id: 'c5', name: 'Correctness and independent checking', weight: 15, part: 'p2', anchors: ['Answers unchecked', 'Answers only from the reference solution', 'Spot checks', 'Independent method for most answers', 'Every answer confirmed independently (second method, analytic limits, certificates), reproducible byte for byte'] },
      { id: 'c6', name: 'Real-world value', weight: 10, part: 'p2', anchors: ['No real practice behind it', 'Loosely related to real work', 'A plausible professional task', 'A clear practitioner workflow', 'A task a company would pay to have its agents master, framed for practice anywhere'] }
    ];
  };
  var GOOD = [
    'Everything the verifier checks is stated in the instruction or the public contract.',
    'The reward is 1 only when every check passes, decided by a verifier the agent cannot see or touch.',
    'Hidden answers never reach the agent\'s container; images and versions are pinned.',
    'Every answer is confirmed independently of the reference solution.',
    'The task is hard for a real professional reason, and the evidence of difficulty is honest.'
  ];

  B.roles.push(
  // ---------------------------------------------------------------- frontier-sw
  {
    id: 'frontier-sw', mark: 'FS', domain: 'software-engineering', track: 'specialist', version: '1.0',
    title: 'Frontier agent-task author: software, hardware and security',
    short: 'Build hard, gradeable agent tasks for frontier AI labs in software, hardware and defensive security, as full bundles with isolated verifiers.',
    who: 'Software, hardware and security engineers who can turn a hard professional problem into an agent task with an exact public contract, a hidden case bank and a verifier that cannot be gamed.',
    minutes: 225,
    goodLooksLike: GOOD,
    parts: [
      { id: 'p1', title: 'Part 1. Review a bundle', minutes: 75, prompt: P1,
        material: L(
          'BUNDLE: multi-currency settlement reconciliation',
          '',
          'instruction.md',
          '  Write /app/work/reconcile.py. It reads one case as JSON on standard input and prints',
          '  the matched pairs and the unmatched entries as JSON. /app/docs/contract.md defines',
          '  matching. Make it robust and fast.',
          '',
          'task.toml (excerpt)',
          '  [metadata]',
          '  expert_time_estimate_hours = 2',
          '  difficulty_explanation = "Hard because matching is hard."',
          '  [verifier]',
          '  timeout_sec = 600',
          '  environment_mode = "shared"',
          '  [agent]',
          '  timeout_sec = 7200',
          '  [environment]',
          '  network_mode = "public"',
          '',
          'environment/Dockerfile',
          '  FROM python:latest',
          '  COPY docs/ /app/docs/',
          '  COPY examples/ /app/examples/',
          '  COPY golden_cases.json /app/data/golden_cases.json',
          '',
          'environment/docs/contract.md (excerpt)',
          '  Each case has bank lines and ledger entries: {"id", "currency", "amount", "date"}.',
          '  Amounts are decimal strings in the currency\'s major unit, for example "1250.00".',
          '  Convert every amount to USD with the rates file, then match a bank line to a ledger',
          '  entry when the USD amounts are equal and the dates are within 2 days.',
          '  Output: {"matched": [[bank_id, ledger_id], ...], "unmatched": [id, ...]}',
          '',
          'environment/examples/ex1_output.json',
          '  {"matched": [["B1", "L1"]], "unmatched": ["L2", "B2"]}',
          '',
          'tests/test.sh',
          '  echo 1 > /logs/verifier/reward.txt',
          '  python3 /tests/verify.py || true',
          '',
          'tests/verify.py (excerpt)',
          '  for path, want in cases:',
          '      out = subprocess.run("python3 /app/work/reconcile.py < " + path, shell=True,',
          '                           capture_output=True, text=True).stdout',
          '      got = json.loads(out)',
          '      if sorted(got["matched"]) == sorted(want["matched"]):',
          '          passed += 1',
          '  if passed >= 0.9 * len(cases):',
          '      open("/logs/verifier/reward.txt", "w").write("1")',
          '  else:',
          '      open("/logs/verifier/reward.txt", "w").write("0")',
          '',
          'solution/solve.sh',
          '  cp /solution/reconcile.py /app/work/reconcile.py',
          '',
          'README.md (excerpt)',
          '  The 40 hidden cases were generated by running solution/reconcile.py on random',
          '  inputs. In our trials Claude Fable 5.2 solved the task once in three attempts,',
          '  which shows it is hard.'),
        answerLabel: 'Your numbered findings' },
      { id: 'p2', title: 'Part 2. Design a frontier bundle', minutes: 150, prompt: P2('software, hardware or defensive security', 'for example FB-SW-01, FB-HW-01 or FB-SEC-01'),
        answerLabel: 'Your bundle design (a to g)', wantsLinks: true }
    ],
    rubric: RUBRIC('9 or more defects with exact fixes, including the reward written before checking and the leaked golden file, and no false claims'),
    key: {
      version: '1.0',
      defects: [
        { id: 'd1', text: 'test.sh writes a reward of 1 before anything is checked and ignores verify.py failing (|| true): if verify.py crashes or is killed, the reward stays 1.', terms: ['echo 1|reward.*before|before.*check|\\|\\| ?true|crash|always 1|default.*1|starts at 1'] },
        { id: 'd2', text: 'The agent\'s Dockerfile copies golden_cases.json into /app/data: the hidden answers are readable by the agent.', terms: ['golden', 'leak|agent can read|copied|visible|answers|/app/data'] },
        { id: 'd3', text: 'The verifier shares the agent\'s environment (environment_mode = "shared"), with public network: the agent can tamper with /logs/verifier, the tests or the bank. It should run separately with no network.', terms: ['shared|same container|separate|isolat|tamper|network'] },
        { id: 'd4', text: 'FROM python:latest is unpinned: results change when the image changes. Pin a version (and digest).', terms: ['latest|unpinned|pin|reproduc'] },
        { id: 'd5', text: 'verify.py builds a shell command by concatenation (shell=True) and runs it with no time, memory or process limits, as the verifier\'s own user: a hanging or hostile submission blocks or attacks the verifier.', terms: ['shell=true|shell ?= ?true|concaten|injection|timeout|time limit|resource|limit|hang'] },
        { id: 'd6', text: 'Only "matched" is compared; "unmatched" is never checked, so half of the contract is unverified.', terms: ['unmatched', 'not checked|never checked|only matched|ignor|unverified|half'] },
        { id: 'd7', text: 'The reward is 1 at 90 percent of cases: an agent that fails four of the 40 cases still gets full reward, contrary to an exact task.', terms: ['90|0\\.9|threshold|partial|all cases|every case'] },
        { id: 'd8', text: 'The contract leaves matching ambiguous: which rate and on which date, the rounding rule (currencies have 0, 2 or 3 minor digits), whether "within 2 days" is inclusive and in which time zone, one-to-one or many-to-one, and how ties are broken.', terms: ['rate|rounding|minor unit|decimal|inclusive|time ?zone|tie|one.to.one|many'] },
        { id: 'd9', text: 'The order of "unmatched" is unspecified (the example lists L2 before B2), and "robust and fast" is untestable: hidden requirements and a vague instruction.', terms: ['order|sort|fast|robust|untestable|vague'] },
        { id: 'd10', text: 'The answers come only from running the reference solution: any bug in it becomes ground truth. They need an independent check (a second implementation or constructed cases with known answers).', terms: ['reference', 'independent|ground truth|bug|second implementation|cross.check|only from'] },
        { id: 'd11', text: 'The evidence contradicts the claim: Fable passing one trial in three makes the task too easy under a fail-every-trial rule; a 2-hour estimate and "hard because matching is hard" do not describe frontier difficulty.', terms: ['1 in 3|once in three|one in three|solved|too easy|2 hour|two hour|estimate|difficulty_explanation|vacuous|circular'] }
      ],
      decoys: [
        'Amounts as decimal strings rather than JSON numbers is sound: it avoids binary floating-point error in money.',
        'Sorting the matched pairs before comparing is sound: the pairs are a set, so their order should not matter.',
        'An agent timeout of 7,200 seconds and public network for the agent while it works are acceptable choices in themselves (the problem is the shared verifier, d3).'
      ],
      notes: 'Count d1 to d11. d1 and d2 are release-blocking: either alone makes the reward meaningless. Claiming the decimal strings, the sorted pairs, or the agent timeout and network are defects is a false claim.',
      model_answers: {
        p1: 'An excellent answer finds all 11: the reward written first and failures swallowed (d1), the golden file in the agent\'s image (d2), the shared, networked verifier (d3), the unpinned image (d4), shell concatenation with no limits (d5), unmatched never checked (d6), the 90 percent threshold (d7), the ambiguous matching rules with concrete examples such as currencies with 0 or 3 minor digits and inclusive day windows (d8), unspecified order and "fast" (d9), answers only from the reference (d10) and the self-defeating trial evidence (d11). It fixes them: reward 0 until every case passes, a separate no-network verifier, pinned images, argument-list subprocess with limits, exact comparison of both lists in a defined order, a contract that states the rate date, rounding per ISO 4217 minor units, the window and tie rules, an independent generator of cases with planted answers, and honest trials. It confirms the three sound choices.',
        p2: 'An excellent design names a real practitioner and workflow (for example a payments engineer or a signoff timing engineer), gives an instruction that points to a precise contract with exact formats and every convention, a bank of 25 or more cases in named families with the hard cases tied to real failure modes, a separate no-network verifier with limits that compares everything exactly and writes 1 only when every check passes, answers confirmed by an independent method, and honest evidence: a strong model\'s actual failing output on a hard case and the check that rejects it.'
      }
    }
  },
  // ---------------------------------------------------------------- frontier-sci
  {
    id: 'frontier-sci', mark: 'FP', domain: 'scientific-computing', track: 'specialist', version: '1.0',
    title: 'Frontier agent-task author: physical sciences and scientific computing',
    short: 'Build hard, gradeable agent tasks for frontier AI labs in physics, chemistry, materials, astronomy and scientific computing, as full bundles with checked answers.',
    who: 'Physicists, chemists, materials scientists, astronomers and computational scientists who can turn a hard research or engineering calculation into an agent task whose answers are certified, not just computed once.',
    minutes: 225,
    goodLooksLike: GOOD,
    parts: [
      { id: 'p1', title: 'Part 1. Review a bundle', minutes: 75, prompt: P1,
        material: L(
          'BUNDLE: transient heat conduction in a layered wall',
          '',
          'instruction.md',
          '  Write /app/work/wall.py. It reads a case as JSON on standard input and prints the',
          '  temperature at the interface between the first two layers at time t, as JSON.',
          '  The contract is /app/docs/contract.md. Examples are in /app/examples/.',
          '',
          'environment/Dockerfile',
          '  FROM python:3.12.14-slim',
          '  RUN pip install numpy scipy',
          '  COPY docs/ examples/ /app/',
          '',
          'environment/docs/contract.md (excerpt)',
          '  Input: layers [{"thickness", "k", "rho", "cp"}], T_left, T_right, T0, t.',
          '  Thickness in metres; k in W/(m K); rho in kg/m3; cp in J/(kg K); t in seconds.',
          '  The wall starts at T0 everywhere; at t = 0 the faces are held at T_left and T_right.',
          '  Output: {"T_interface": number} in kelvin.',
          '',
          'environment/examples/ex2_input.json',
          '  {"layers": [{"thickness": 20, "k": 0.04, ...}, {"thickness": 150, "k": 1.7, ...}], ...}',
          '  (ex2_output.json matches a model with a contact resistance of 0.05 m2 K/W at the',
          '  interface, which the contract does not mention.)',
          '',
          'tests/Dockerfile and tests/test.sh: a separate verifier with network_mode = "no-network".',
          '',
          'tests/verify.py (excerpt)',
          '  got = eval(proc.stdout)["T_interface"]',
          '  ok = abs(got - want) < 0.5            # kelvin, every case',
          '  run limit per case: 2 seconds',
          '',
          'solution/reference.py',
          '  Explicit finite differences (forward Euler in time, centred in space), 200 nodes per',
          '  layer, dt = 0.4 * dx^2 / alpha computed with the FIRST layer\'s diffusivity.',
          '  On the largest case it takes about 40 seconds.',
          '',
          'README.md (excerpt)',
          '  The hidden bank has 8 cases, all with two layers. The interface temperatures change',
          '  by 0.01 to 30 K over the run. Answers are the reference\'s output. A naive solver',
          '  gets these wrong, so the task is hard.'),
        answerLabel: 'Your numbered findings' },
      { id: 'p2', title: 'Part 2. Design a frontier bundle', minutes: 150, prompt: P2('physics, chemistry, materials science, astronomy, astrophysics or scientific computing', 'for example FB-PHY-01, FB-AST-01, FB-MAT-01 or FB-SCC-01'),
        answerLabel: 'Your bundle design (a to g)', wantsLinks: true }
    ],
    rubric: RUBRIC('9 or more defects with derivations, including the unstable time step and the absolute tolerance, and no false claims'),
    key: {
      version: '1.0',
      defects: [
        { id: 'd1', text: 'The reference\'s explicit time step uses the first layer\'s diffusivity only: forward Euler is stable only if dt <= dx^2 / (2 alpha) in every layer with its own dx, so a thin or high-diffusivity layer makes the reference unstable and the golden answers wrong.', terms: ['stab|cfl|dt|time step|diffusivity|alpha|explicit|euler'] },
        { id: 'd2', text: 'An absolute tolerance of 0.5 K on every case is meaningless where the interface moves by only 0.01 K: almost any output near T0 passes. Use a tolerance set from an error estimate, relative to each case\'s change.', terms: ['0\\.5|absolute|tolerance|0\\.01|relative|scale'] },
        { id: 'd3', text: 'Hidden requirement: the example\'s output assumes a contact resistance at the interface that the contract never states; the interface conditions (continuity of temperature and heat flux, or a resistance) must be in the contract.', terms: ['contact resistance|interface condition|continuity|flux|hidden requirement|not stated|not mention'] },
        { id: 'd4', text: 'Units disagree: the contract says metres, but the example gives thicknesses of 20 and 150, which are millimetres for a building wall.', terms: ['unit|mm|millimet|metre|meter|20|150'] },
        { id: 'd5', text: 'The answers are only the reference\'s output: no analytic limit (one layer, semi-infinite early times, the steady-state limit) or independent method checks them.', terms: ['analytic|steady|limit|independent|second method|semi.infinite|only the reference|reference.s output'] },
        { id: 'd6', text: 'Eight cases, all with two layers, do not test what the task claims: no single layer, no many layers, no extreme conductivity contrast, no short and long times.', terms: ['8 case|eight|two layer|too few|coverage|single layer|contrast|many layer'] },
        { id: 'd7', text: 'A 2-second run limit when the reference needs about 40 seconds: either correct, careful solutions time out, or only coarse ones fit. Limits must be set from a reference run.', terms: ['2 second|two second|40 second|time limit|limit|too short'] },
        { id: 'd8', text: 'pip install numpy scipy is unpinned and needs the network at build time: the numerical environment changes between builds.', terms: ['pip|unpinned|pin|version'] },
        { id: 'd9', text: 'eval() on the program\'s output executes whatever the submission prints. Parse JSON strictly.', terms: ['eval|json\\.loads|strict|execut|arbitrary|parse'] },
        { id: 'd10', text: 'The README\'s difficulty claim is not backed: with the 0.5 K tolerance a naive solver passes; there is no trial or evidence of where a strong model fails.', terms: ['naive|claim|evidence|not backed|trial|difficulty'] },
        { id: 'd11', text: 'COPY docs/ examples/ /app/ copies the contents of both folders into /app, not /app/docs and /app/examples, so the paths the instruction gives do not exist.', terms: ['copy|path|/app/docs|/app/examples|flatten|contents'] }
      ],
      decoys: [
        'Running the verifier in a separate container with no network is sound.',
        'SI units for the inputs and kelvin for the output are sound choices (the defect is the example disagreeing with them, d4).',
        'Holding both faces at fixed temperatures (Dirichlet conditions) from t = 0 is a well-posed, standard set-up.'
      ],
      notes: 'Count d1 to d11. d1, d2 and d3 are release-blocking. Strong candidates show the stability condition per layer and estimate how loose 0.5 K is against a 0.01 K change. Claiming the separate verifier, SI units or the Dirichlet faces are defects is a false claim.',
      model_answers: {
        p1: 'An excellent answer finds all 11 and proves the key ones: the per-layer stability limit dt <= dx_i^2 / (2 alpha_i) violated when a later layer is thin or diffusive (d1), the 0.5 K tolerance against a 0.01 K change (d2), the unstated contact resistance (d3), millimetres against metres (d4), no analytic or independent check (d5), eight two-layer cases (d6), the 2 s limit against a 40 s reference (d7), unpinned pip (d8), eval on output (d9), the unsupported difficulty claim (d10) and the COPY flattening that breaks the instruction\'s paths (d11). It proposes an implicit or Crank-Nicolson reference with a convergence study, analytic limits, a per-case relative tolerance from the error estimate, pinned wheels, strict JSON parsing and a bank with one to five layers and strong contrasts. It confirms the three sound choices.',
        p2: 'An excellent design names a real calculation professionals rely on, gives a contract with units, conventions and boundary or interface rules stated once, a bank of 25 or more cases with named hard families (stiffness, singular limits, extreme contrasts, near-degenerate geometry), tolerances derived from an error estimate, answers certified by a second method or analytic limits, a separate no-network verifier with strict parsing and realistic limits, and honest evidence of a strong model\'s failure on a named step.'
      }
    }
  },
  // ---------------------------------------------------------------- frontier-ml
  {
    id: 'frontier-ml', mark: 'FM', domain: 'ai-ml', track: 'specialist', version: '1.0',
    title: 'Frontier agent-task author: machine learning and media',
    short: 'Build hard, gradeable agent tasks for frontier AI labs in machine learning, evaluation and signal processing, as full bundles with exact conventions.',
    who: 'ML engineers, research scientists and media or signal-processing engineers who can turn a hard evaluation, training or signal problem into an agent task with exact conventions and a verifier that checks everything.',
    minutes: 225,
    goodLooksLike: GOOD,
    parts: [
      { id: 'p1', title: 'Part 1. Review a bundle', minutes: 75, prompt: P1,
        material: L(
          'BUNDLE: ranking evaluation with graded relevance',
          '',
          'instruction.md',
          '  Write /app/work/evaluate.py. It reads a case (a ranked list of documents per query',
          '  and graded relevance judgements) as JSON and prints NDCG@10 per query and the mean.',
          '',
          'task.toml (excerpt)',
          '  [verifier]',
          '  environment_mode = "shared"',
          '  [metadata]',
          '  difficulty_explanation = "NDCG is a standard metric that many implementations get',
          '  slightly wrong."',
          '',
          'environment/ (what the agent sees)',
          '  docs/contract.md, examples/, data/qrels_all.tsv  (relevance judgements for every',
          '  query in the public examples and in the hidden bank)',
          '',
          'environment/docs/contract.md (excerpt)',
          '  DCG@k = sum over ranks i = 1..k of gain(rel_i) / log2(i + 1).',
          '  NDCG@k = DCG@k / IDCG@k. Report per-query values in query-id order, and the mean.',
          '',
          'environment/examples',
          '  ex1 uses gain(rel) = 2^rel - 1; ex3 is only consistent with gain(rel) = rel.',
          '  In ex2 two documents have the same score; the expected output assumes they are',
          '  ranked by document id.',
          '',
          'tests/verify.py (excerpt)',
          '  if round(got["mean"], 6) == round(want["mean"], 6):',
          '      reward = 1',
          '',
          'README.md (excerpt)',
          '  The bank has 30 cases built by running solution/evaluate.py. Three queries have no',
          '  relevant document; the reference reports 0.0 for them. IDCG uses the documents',
          '  in the ranked list.'),
        answerLabel: 'Your numbered findings' },
      { id: 'p2', title: 'Part 2. Design a frontier bundle', minutes: 150, prompt: P2('machine learning, evaluation or media and signal processing', 'for example FB-ML-01, FB-ML-03 or FB-MED-01'),
        answerLabel: 'Your bundle design (a to g)', wantsLinks: true }
    ],
    rubric: RUBRIC('9 or more defects with exact fixes, including the leaked judgements and the mean-only check, and no false claims'),
    key: {
      version: '1.0',
      defects: [
        { id: 'd1', text: 'data/qrels_all.tsv in the agent\'s environment holds the relevance judgements for the hidden bank: the agent can read the answers\' inputs and tune to them.', terms: ['qrels|judgement|judgment', 'leak|hidden|agent|visible|environment'] },
        { id: 'd2', text: 'The gain function is not stated, and the examples disagree (2^rel - 1 in ex1, rel in ex3): a hidden requirement with contradictory evidence.', terms: ['gain|2\\^rel|exponential|linear|rel - 1|inconsistent|contradict'] },
        { id: 'd3', text: 'Tie-breaking is unstated: ex2 assumes ties are ranked by document id, which the contract never says.', terms: ['tie|same score|document id|doc id|order'] },
        { id: 'd4', text: 'Whether IDCG uses all judged documents or only those in the ranked list is unstated in the contract; the README says the list, which changes NDCG and is a non-standard choice that must be in the contract.', terms: ['idcg', 'all judged|ranked list|retrieved|ideal|non.standard|unstated|not stated'] },
        { id: 'd5', text: 'Queries with no relevant document make NDCG undefined (0 / 0); the contract is silent while the reference reports 0.0.', terms: ['no relevant|zero relevant|undefined|0 ?/ ?0|division|0\\.0|empty'] },
        { id: 'd6', text: 'Only the mean is checked: per-query errors can cancel, and per-query values (which the contract requires) are never verified.', terms: ['mean', 'per.query|cancel|average|only'] },
        { id: 'd7', text: 'Comparing values rounded to 6 decimals is fragile at rounding boundaries; compare within a stated absolute tolerance instead.', terms: ['round|6 decimal|tolerance|float|boundary'] },
        { id: 'd8', text: 'The verifier shares the agent\'s environment: the agent can modify the verifier or the reward. It must run separately with no network.', terms: ['shared|separate|isolat|tamper|same container|network'] },
        { id: 'd9', text: 'The answers come only from the reference: no independent implementation or hand-checked cases confirm them.', terms: ['reference', 'independent|hand|second implementation|cross.check|only'] },
        { id: 'd10', text: 'The difficulty is not credible as written: once the conventions are stated, a standard library function computes NDCG, so the hard part must be explicit conventions and hard cases (ties, cut-offs, empty queries, graded gains), with evidence a strong model fails them.', terms: ['standard|library|sklearn|well known|not hard|easy|credible|evidence'] },
        { id: 'd11', text: 'The cut-off is unspecified for lists shorter than 10 and for judged documents missing from the list (relevance 0 or excluded), which the contract must define.', terms: ['shorter than|fewer than 10|cut.off|cutoff|@10|missing|unjudged|not judged'] }
      ],
      decoys: [
        'The discount 1 / log2(i + 1) with ranks starting at 1 is the standard definition.',
        'Reporting per-query values in query-id order is a clear, sound output convention.',
        'NDCG@10 is a sound choice of metric and cut-off for this task.'
      ],
      notes: 'Count d1 to d11. d1 and d6 are release-blocking. Strong candidates compute a small example showing how the two gain functions or the two IDCG choices change the value. Claiming the log2 discount, the query-id order or the @10 cut-off is a defect is a false claim.',
      model_answers: {
        p1: 'An excellent answer finds all 11: the leaked judgements (d1), the unstated and contradictory gain (d2), tie-breaking (d3), the IDCG pool (d4), empty queries (d5), the mean-only check (d6), fragile rounding (d7), the shared verifier (d8), reference-only answers (d9), the weak difficulty case (d10) and short lists and unjudged documents (d11), with a worked example of how a convention changes a value. It fixes them: judgements for hidden queries only in tests/, every convention in the contract with examples that agree, per-query checks within a stated tolerance, a separate no-network verifier, an independent implementation, and a bank built around the conventions and edge cases. It confirms the three sound choices.',
        p2: 'An excellent design names a real ML or media workflow, states every convention a verifier relies on (formulas, rounding, ties, cut-offs, edge cases), gives a bank of 25 or more cases with named hard families, a separate no-network verifier that checks every output field within justified tolerances, independently confirmed answers, and honest evidence of a strong model\'s failure at a named step.'
      }
    }
  });
})();
