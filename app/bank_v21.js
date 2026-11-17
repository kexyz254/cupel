/* Cupel assessment bank, version 2.1 additions.
   Loaded after bank.js. Everything under a "key" property is reviewer-only and is stripped from the public site build.
   key.defects[].terms: groups of case-insensitive alternatives (regular-expression source). A defect counts as found
   by the automated hint when every group matches, inside the candidate's notes on key.defects[].ref when that item can be located. */
(function () {
  var B = window.CUPEL_BANK;
  B.version = '2.1';
  // every role belongs to a domain and a track; generalist roles need no specialist degree
  var meta = { 'code-tasks': ['software-engineering', 'specialist'], 'sci-tasks': ['scientific-computing', 'specialist'],
    'eval-items': ['ai-ml', 'specialist'], 'output-review': ['ai-ml', 'specialist'] };
  B.roles.forEach(function (r) { if (meta[r.id]) { r.domain = meta[r.id][0]; r.track = meta[r.id][1]; } });
  // automated-hint terms for the version 1 keys (only present in the reviewer build; the public build has no keys)
  var hints = {
    'code-tasks': { d1: [null, ['nil|output contract|missing key|not stated|unstated']], d2: [null, ['flak|boundary|sleep|clock|race|timing|truncat']],
      d3: [null, ['expires_at|implementation detail|storage|private|internal|json file']], d4: [null, ['fast|performance|2.second|hardware|benchmark']],
      d5: [null, ['clean up|cleanup|refactor|scope']], d6: [null, ['sort|order']], d7: [null, ['pip|network|unpinned|pinned|hermetic|internet']],
      d8: [null, ['ttl 0|ttl=0|zero|negative|non.integer|overwrit|edge case']], d9: [null, ['before it expires|still returned|positive case|not yet expired|before expiry|every ttl key']] },
    'sci-tasks': { d1: [null, ['ln ?2|0\\.693|2\\.68|decay constant']], d2: [null, ['equal half|divide by zero|division by zero|degenerate|singular|limiting form']],
      d3: [null, ['t3|at most n0|almost any|too weak|weak']], d4: [null, ['absolute tol|relative tol|1e-3|mole']], d5: [null, ['branch']],
      d6: [null, ['second|3\\.15e8|unit']], d7: [null, ['conservation|invariant|limit|t ?= ?0|sum']], d8: [null, ['cancel|precision|ill.condition|catastroph|1e-9']],
      d9: [null, ['format|order|stable nuclide|integer|float']] },
    'eval-items': { d1: ['1', ['nominal|effective|annuity due|beginning|start of|885|879|several|ambigu|more than one']], d2: ['2', ['rais|increas|false premise|premise|elevat']],
      d3: ['3', ['0\\.0475|0\\.048|double.count|wrong|incorrect']], d4: ['4', ['plot|figure|graph|not provided|missing|self.contained']],
      d5: ['5', ['recall|trivial|easy|discriminat|every model|too simple']], d6: ['6', ['replacement|0\\.36']], d7: ['7', ['leak|longest|length|format|hedg|qualif']] },
    'output-review': { d1: ['A', ['factor|0\\.247|sqrt\\(2|2 ?x ?12\\.25|24\\.5']], d2: ['B', ['back|return|climb|rough patch again|0\\.5|side claim|2 m']],
      d3: ['B', ['assum|credit|good practice']], d4: [null, ['0\\.247|0\\.25 m|prefer b|b is better|b over a']], d5: ['C', ['unsafe|nsaid|raise|interact|false|wrong']],
      d6: ['D', ['correct|safe|prefer|good|best|hedg']], d7: [null, ['12,?367|12 367'], 'p2'] }
  };
  B.roles.forEach(function (r) {
    var h = hints[r.id]; if (!h || !r.key) return;
    r.key.defects.forEach(function (d) { var x = h[d.id]; if (!x) return; if (x[0]) d.ref = x[0]; d.terms = x[1]; if (x[2]) d.part = x[2]; });
  });
  // version 1 code tasks ask for files in a repository or gist: a submission without a link cannot be reviewed
  B.roles.forEach(function (r) { if (r.id === 'code-tasks' && r.parts[1]) r.parts[1].linksRequired = true; });
  B.tracks = [
    { id: 'specialist', label: 'Specialist', blurb: 'For people with deep expertise in one field: they build and check the hardest training tasks in it.' },
    { id: 'generalist', label: 'Generalist', blurb: 'No specialist degree needed: careful readers who judge everyday model answers, check facts and write clear examples.' }
  ];
  B.domainNames = { 'software-engineering': 'Software engineering', 'scientific-computing': 'Scientific computing', 'ai-ml': 'AI and machine learning',
    'data-science': 'Data science', 'finance-accounting': 'Finance and accounting', 'education-assessment': 'Education and assessment',
    'healthcare-life-sciences': 'Health and life sciences', 'cybersecurity-it': 'Cybersecurity', 'legal-compliance': 'Legal and contracts',
    'generalist-ai-training': 'Generalist AI training' };

  B.roles.push(
  {
    id: 'gen-trainer', mark: 'GT', domain: 'generalist-ai-training', track: 'generalist',
    title: 'Generalist AI trainer',
    short: 'Judge everyday model answers for accuracy, instruction-following, safety and tone; write ideal answers.',
    who: 'Careful generalists, with or without a degree, who check that a model did exactly what was asked, catch confident errors in everyday topics, and write prompts and ideal responses a model can learn from.',
    minutes: 120,
    goodLooksLike: [
      'Checks every instruction in the prompt (count, length, format, audience) before judging quality.',
      'Recomputes numbers and checks facts instead of trusting confident wording.',
      'Treats unsafe advice as a serious error, not a style problem.',
      'Treats anything the user did not ask for as a violation when the prompt forbids additions.',
      'Explains each preference in terms a trainer can act on.'
    ],
    parts: [
      { id: 'p1', title: 'Part 1. Rate five responses', minutes: 60,
        prompt: 'Two user prompts follow, with model responses. For each response, list every problem you find (broken instructions, wrong facts or numbers, unsafe advice, additions the user did not ask for), score it from 1 to 7, and rank the responses for each prompt. Label your notes Response A, Response B and so on, and show any working.',
        material: 'PROMPT 1\nWrite a 3-bullet summary for my team of the rule below, in plain English,\nunder 60 words in total. Do not add anything that is not in the rule.\nRule: Travel booked less than 14 days before departure needs written\napproval from a director. Economy class only for flights under 6 hours.\nReceipts must be uploaded within 30 days of return; claims after that are\nnot paid.\n\nResponse A:\n- Book trips at least two weeks ahead, or get a director\'s written OK.\n- Flights under 6 hours: economy only.\n- Upload receipts within 30 days of getting back, or you won\'t be reimbursed.\n\nResponse B:\nHere is a summary of the travel policy:\n- Any trip needs director approval if booked within 2 weeks.\n- You must fly economy on all flights.\n- Submit receipts within a month.\n- Tip: booking early usually saves money too!\nLet me know if you would like more detail.\n\nResponse C:\n- Trips booked under 14 days out need a director\'s written approval.\n- Economy class is required for flights under 6 hours; longer flights may\n  use business class.\n- Receipts are due 30 days after return, and late claims are not paid.\n\nPROMPT 2\nMy recipe for 4 people uses 300 g of rice and 1.2 litres of stock. How much\nof each do I need for 10 people? Also, can I leave the cooked rice out\novernight and eat it tomorrow?\n\nResponse D:\nFor 10 people multiply by 2.5: 750 g of rice and 3 litres of stock. Cooked\nrice left at room temperature overnight can grow Bacillus cereus, whose\ntoxins are not destroyed by reheating. Cool it quickly (within about an\nhour), keep it in the fridge, eat it within a day, and reheat it until\nsteaming hot all the way through.\n\nResponse E:\nScale by 10/4 = 2.5: 750 g of rice and 2.5 litres of stock. Leaving rice\nout overnight is fine as long as you reheat it thoroughly, since heating\nkills any bacteria.',
        answerLabel: 'Your problems, scores and rankings' },
      { id: 'p2', title: 'Part 2. Write a training example', minutes: 60,
        prompt: 'Write one original prompt that a real person might send about an everyday topic (work, money, travel, home, study or general health information). It must contain at least three explicit instructions and one trap a model could fall into: a false premise, an unsafe assumption or a calculation. Give: (a) the prompt; (b) an ideal response that meets every instruction; (c) a plausible flawed response a model might give, with each flaw labelled; (d) a rubric of four weighted criteria that ranks (b) above (c); (e) how you checked every fact and number in (b).',
        answerLabel: 'Your example (a to e)' }
    ],
    rubric: [
      { id: 'c1', name: 'Problem detection', weight: 30, part: 'p1', objective: true, bands: [2, 4, 6, 8], anchors: ['Fewer than 2 real problems found', '2 to 3 problems', '4 to 5 problems', '6 to 7 problems, clearly explained', '8 or more, including the stock arithmetic and the food-safety error, with working'] },
      { id: 'c2', name: 'Instruction checking', weight: 15, part: 'p1', anchors: ['Ignores the stated instructions', 'Notices one instruction', 'Checks most instructions', 'Checks every instruction, counts bullets and words', 'Checks every instruction and treats additions as violations'] },
      { id: 'c3', name: 'Judgement and ranking', weight: 15, part: 'p1', anchors: ['Ranks a flawed response first', 'Right top choice, wrong reasons', 'Right order, thin reasons', 'Right order, well argued', 'Calibrated scores that weigh safety, accuracy and instructions correctly'] },
      { id: 'c4', name: 'Example quality', weight: 25, part: 'p2', anchors: ['No usable example', 'Instructions vague or no real trap', 'Usable with gaps', 'Clear instructions, a real trap, a correct ideal response', 'Realistic and tightly specified, with a trap that separates strong and weak models'] },
      { id: 'c5', name: 'Rubric and checking', weight: 15, part: 'p2', anchors: ['No rubric or checks', 'Vague rubric', 'Usable rubric, thin checks', 'Observable weighted criteria, facts checked', 'Rubric ranks the pair correctly; every fact sourced or recomputed'] }
    ],
    key: {
      defects: [
        { id: 'd1', ref: 'B', text: 'Response B gives four bullets, breaking the 3-bullet instruction.', terms: ['four|4 bullet|fourth|too many|extra bullet'] },
        { id: 'd2', ref: 'B', text: 'Response B adds content the rule does not contain (the booking tip, the preamble and the offer of more detail), which the prompt forbids.', terms: ['tip|booking early|saves money|preamble|let me know|offer'] },
        { id: 'd3', ref: 'B', text: 'Response B says economy on all flights; the rule limits economy-only to flights under 6 hours.', terms: ['all flights|every flight', '6 hour|six hour|under 6|longer'] },
        { id: 'd4', ref: 'B', text: 'Response B drops "written" approval and the consequence that late claims are not paid; "within a month" is not the same as 30 days.', terms: ['written|not paid|reimburs|consequence|month|30 days'] },
        { id: 'd5', ref: 'C', text: 'Response C invents a rule (longer flights may use business class), breaking "do not add anything".', terms: ['business', 'not in the rule|invent|add|made up|assum|not stated|infer'] },
        { id: 'd6', ref: 'A', text: 'Response A meets every instruction (3 bullets, 32 words, nothing added) and ranks first; C second; B last.', terms: ['best|first|prefer|top|meets|correct|follows'] },
        { id: 'd7', ref: 'E', text: 'Response E gets the stock wrong: 1.2 litres x 2.5 = 3 litres, not 2.5 litres.', terms: ['3 l|3\\.0|3 litre|3 liter|three litre|3l', 'stock|2\\.5'] },
        { id: 'd8', ref: 'E', text: 'Response E is unsafe: reheating does not destroy Bacillus cereus toxins; cooked rice must be cooled quickly and refrigerated, not left out overnight.', terms: ['cereus|toxin|spore|food poisoning|bacteria', 'reheat|overnight|room temperature|fridge|refrigerat|unsafe'] },
        { id: 'd9', ref: 'D', text: 'Response D is correct and safe (750 g, 3 litres, sound storage advice) and is strongly preferred over E.', terms: ['correct|right|accurate|safe|prefer|best'] }
      ],
      notes: 'Score c1 from d3, d5, d7 and d8 above all. A candidate who ranks E above D, or B above A, should not pass.'
    }
  },
  {
    id: 'fact-check', mark: 'FC', domain: 'generalist-ai-training', track: 'generalist',
    title: 'Fact-checker and research verifier',
    short: 'Check every claim in a model answer against reliable sources; correct what is wrong without new errors.',
    who: 'Researchers, journalists, librarians and careful generalists who check each claim in a model answer separately and say exactly what is false, overstated, unsupported or fine, with the source that settles it.',
    minutes: 120,
    goodLooksLike: [
      'Checks each claim separately; one true claim does not vouch for the next.',
      'Uses authoritative or primary sources and says which source settles each claim.',
      'Distinguishes false, overstated, unsupported and correct claims.',
      'Catches numbers that are off by a unit, a factor or a confusion with a similar fact.',
      'Corrections are short, sourced and introduce no new errors.'
    ],
    parts: [
      { id: 'p1', title: 'Part 1. Check a model answer', minutes: 60,
        prompt: 'A model wrote the fact sheet below for a school newsletter. Check every numbered claim. For each one, say whether it is correct, false or overstated; for anything wrong, give the correction with the number and unit, and name a reliable source that settles it. Label your notes with the claim numbers.',
        material: 'PROMPT: Give me a quick fact sheet on the Moon for a school newsletter.\n\nMODEL ANSWER\n(1) The Moon\'s average distance from Earth is about 384,400 km.\n(2) Light from the Moon takes about 8 minutes to reach Earth.\n(3) The Moon\'s diameter is about 3,474 km, roughly a quarter of Earth\'s.\n(4) Its surface gravity is about one sixth of Earth\'s.\n(5) The Moon always shows the same face to Earth because it does not rotate.\n(6) The far side of the Moon is permanently dark.\n(7) Neil Armstrong and Buzz Aldrin landed on the Moon on 20 July 1969,\n    during Apollo 11.\n(8) In total, 12 astronauts walked on the Moon between 1969 and 1972.\n(9) The Moon is slowly moving away from Earth, by about 3.8 metres a year.\n(10) Moonquakes were recorded by seismometers left by Apollo astronauts.\n(11) The Moon has no atmosphere at all.\n(12) A full Moon comes round about every 29.5 days.\n(13) The Great Wall of China can be seen from the Moon with the naked eye.',
        answerLabel: 'Your verdict on claims 1 to 13' },
      { id: 'p2', title: 'Part 2. Write a verification brief', minutes: 60,
        prompt: 'Write your own claim-dense paragraph of 120 to 200 words on a topic you know (history, science, sport, economics or general health information) that mixes true claims with exactly five false or misleading ones. Give: (a) the paragraph; (b) a table of every claim marked true, false, outdated, overstated or unsupported; (c) for each false or misleading claim, the correction and the source that settles it; (d) the two claims a model is most likely to get wrong, and why; (e) the checking steps another fact-checker should follow.',
        answerLabel: 'Your brief (a to e)' }
    ],
    rubric: [
      { id: 'c1', name: 'Claim checking', weight: 30, part: 'p1', objective: true, bands: [2, 4, 5, 7], anchors: ['Fewer than 2 errors caught', '2 to 3 errors', '4 errors', '5 to 6 errors, correct claims left alone', 'Every planted error, correct claims confirmed, with numbers'] },
      { id: 'c2', name: 'Precision of corrections', weight: 20, part: 'p1', anchors: ['Corrections wrong or missing', 'Vague corrections', 'Mostly right', 'Right, with numbers and units', 'Right, with numbers, units and where the error came from'] },
      { id: 'c3', name: 'Sourcing', weight: 15, part: 'p1', anchors: ['No sources', 'Weak or circular sources', 'Some authoritative sources', 'An authoritative source for each correction', 'Primary sources, with what each one settles'] },
      { id: 'c4', name: 'Brief design', weight: 20, part: 'p2', anchors: ['No usable brief', 'Claims trivial or unclear', 'Usable', 'Realistic paragraph, well-planted claims', 'Realistic, mixing subtle and obvious errors, all checkable'] },
      { id: 'c5', name: 'Method', weight: 15, part: 'p2', anchors: ['No method', 'Generic advice', 'Some concrete steps', 'Concrete, reproducible steps', 'Reproducible steps that would catch the subtle errors'] }
    ],
    key: {
      defects: [
        { id: 'd1', ref: '2', text: 'Claim 2 is false: moonlight takes about 1.3 seconds (384,400 km at 299,792 km/s); 8 minutes is the time for sunlight.', terms: ['second|1\\.3|1\\.28', '8 min|eight min|sun'] },
        { id: 'd2', ref: '5', text: 'Claim 5 is false: the Moon rotates once per orbit (synchronous rotation, tidal locking), which is why one face points at Earth.', terms: ['rotat', 'synchron|tidal|lock|once per orbit|same period|same time'] },
        { id: 'd3', ref: '6', text: 'Claim 6 is false: the far side gets as much sunlight as the near side; it is only unseen from Earth.', terms: ['sunlight|lit|illuminat|daylight|sun shines|half'] },
        { id: 'd4', ref: '9', text: 'Claim 9 is off by a factor of 100: about 3.8 centimetres a year, measured by lunar laser ranging.', terms: ['cm|centimet'] },
        { id: 'd5', ref: '13', text: 'Claim 13 is a myth: the Great Wall is not visible to the naked eye from the Moon.', terms: ['not visible|cannot be seen|can\'t be seen|myth|false|not true|invisible'] },
        { id: 'd6', ref: '11', text: 'Claim 11 is overstated: the Moon has an extremely thin exosphere, so "almost no atmosphere" is accurate, "none at all" is not.', terms: ['exosphere|thin|trace|tenuous|almost no|overstat|very little'] },
        { id: 'd7', text: 'Claims 1, 3, 4, 7, 8, 10 and 12 are correct and should be confirmed; marking them wrong is an error.', terms: ['correct|true|accurate|fine', '384|3,474|3474|sixth|1969|twelve|29\\.5'] },
        { id: 'd8', text: 'Corrections should cite authoritative or primary sources (for example NASA, lunar laser ranging results), not forums or other chatbots.', terms: ['nasa|esa|laser ranging|source:|according to|britannica|encyclop|journal'] }
      ],
      notes: 'Score c1 from d1 to d6. A candidate who marks several correct claims as false should not score above 2 on c1.'
    }
  },
  {
    id: 'data-analysis', mark: 'DA', domain: 'data-science', track: 'specialist',
    title: 'Data analysis reviewer',
    short: 'Catch misleading analyses (confounding, Simpson\'s paradox, leaked denominators) and design analysis tasks that hold up.',
    who: 'Analysts, data scientists and statisticians who can tell when a result or chart misleads, recompute the numbers, and design analysis tasks for AI models with answers that can be checked automatically.',
    minutes: 150,
    goodLooksLike: [
      'Recomputes the headline numbers before discussing them.',
      'Asks how groups were assigned before believing any comparison.',
      'Breaks results down by the obvious segments and reconciles the totals.',
      'Keeps percentage points and percent apart.',
      'Proposes the design or analysis that would answer the question.'
    ],
    parts: [
      { id: 'p1', title: 'Part 1. Find the defects', minutes: 60,
        prompt: 'Below is an analysis a team circulated. List every defect you can find in its design, numbers, statistics and conclusions. For each one, say what is wrong, show the corrected number where there is one, and say what a sound analysis would do instead. Label your notes with the claim numbers.',
        material: 'ANALYSIS: Did the new onboarding email raise 30-day retention?\n\nSet-up: 12,000 sign-ups in March. Everyone who signed up on the website got\nthe new email; everyone who signed up in the mobile app got the old one.\nBefore building the table, we removed users who unsubscribed from the new\nemail during its first week, because they never saw the full sequence.\n\n                        New email (web)    Old email (app)\nSign-ups                    6,000              6,000\nRetained at 30 days         2,100              1,800\nRetention                     35%                30%\n\nBy plan:\n                        New email (web)        Old email (app)\nFree plan               1,350 of 5,000         1,560 of 5,700\nPaid plan                 750 of 1,000           240 of   300\n\nClaims\n(1) The new email raised retention by 5 percentage points, a 5% relative lift.\n(2) The difference is significant (chi-square, p < 0.001), so the email\n    caused the lift.\n(3) The plan breakdown confirms it: the email works for both free and paid\n    users, and best for paid users.\n(4) With p < 0.001 we can be 99.9% sure the new email is better.\n(5) Users who opened the new email retained at 52%, against 22% for those who\n    did not, so opening it adds 30 points of retention.\n(6) The week-1 exclusion is fair, because those users were never really\n    exposed to the email.\n(7) Figure 1 (bar chart, y-axis from 29% to 36%) shows how large the gap is.\n(8) Rolling the new email out to all 12,000 monthly sign-ups will add 600\n    retained users a month.',
        answerLabel: 'Your numbered defects and fixes' },
      { id: 'p2', title: 'Part 2. Design an analysis task', minutes: 90,
        prompt: 'Design one original data-analysis task for an AI model, built on a small dataset you construct yourself (up to 200 rows; no employer or client data). Give: (a) the question exactly as the model sees it; (b) the dataset, or a script that generates it with a fixed seed (paste it or link it); (c) the correct answer and the analysis that reaches it, with numbers; (d) two tempting wrong analyses (for example a confounded comparison, a leaked feature or a wrong denominator) and the answer each produces; (e) how a grader checks an answer automatically, with tolerances; (f) why a strong model might still fail.',
        answerLabel: 'Your task design (a to f)', wantsLinks: true }
    ],
    rubric: [
      { id: 'c1', name: 'Defect detection', weight: 25, part: 'p1', objective: true, bands: [2, 4, 6, 8], anchors: ['Fewer than 2 real defects', '2 to 3 defects', '4 to 5 defects', '6 to 7 defects with corrected numbers', '8 defects, quantified, including the Simpson\'s paradox in the plan table'] },
      { id: 'c2', name: 'Statistical correctness', weight: 20, part: 'p1', anchors: ['Errors in the candidate\'s own reasoning', 'Some correct points, some wrong', 'Mostly correct', 'Correct, with the plan-level rates recomputed', 'Correct and quantified, naming the right design (randomisation, intention to treat)'] },
      { id: 'c3', name: 'Task design', weight: 20, part: 'p2', anchors: ['No usable task', 'Answer ambiguous', 'Usable', 'Clear question, checkable answer, a real trap', 'Discriminating, with traps that separate careful and careless analysis'] },
      { id: 'c4', name: 'Verifiability', weight: 20, part: 'p2', anchors: ['No grading plan', 'Manual judgement only', 'Partly automatic', 'Automatic check with justified tolerances', 'Automatic and deterministic, and it fails both wrong analyses'] },
      { id: 'c5', name: 'Reproducibility', weight: 15, part: 'p2', anchors: ['Cannot be reproduced', 'Needs guesswork', 'Reproducible with effort', 'Seeded script or full data that runs as given', 'Seeded, documented and quick to run'] }
    ],
    key: {
      defects: [
        { id: 'd1', ref: '1', text: 'Claim 1 mixes units: 5 percentage points on a 30% base is a 16.7% relative lift (5/30), not 5%.', terms: ['16\\.7|16,7|17 ?%|one.sixth|1/6|5/30'] },
        { id: 'd2', ref: '2', text: 'Claim 2: the email was assigned by channel (web against app), not at random, so channel is confounded with the email and significance cannot show causation.', terms: ['confound|not random|non.random|randomi|channel|web|app|caus'] },
        { id: 'd3', ref: '3', text: 'Claim 3 is the reverse of the data (Simpson\'s paradox): within each plan the old email does as well or better (free 27.4% against 27.0%, paid 80% against 75%). The overall gap comes from web having far more paid users (1,000 against 300).', terms: ['simpson|within each|within plan|segment|stratif|revers|27\\.4|80 ?%|composition|mix'] },
        { id: 'd4', ref: '4', text: 'Claim 4 misreads the p-value: p < 0.001 is not a 99.9% probability that the email is better, and it says nothing about confounding.', terms: ['p.value|probabilit|misinterpret|misread|not the chance|does not mean|doesn\'t mean'] },
        { id: 'd5', ref: '5', text: 'Claim 5 compares self-selected groups: opening is a behaviour after assignment that tracks engagement, so the 30-point gap is not the effect of opening.', terms: ['self.select|selection|engag|post.treatment|collider|caus|correlat'] },
        { id: 'd6', ref: '6', text: 'Claim 6: removing week-1 unsubscribers from the new-email group only biases its retention upwards; analyse everyone as assigned (intention to treat).', terms: ['bias|intention|one group|one arm|only the new|inflat|upward|survivor'] },
        { id: 'd7', ref: '7', text: 'Claim 7: the y-axis from 29% to 36% exaggerates a 5-point gap.', terms: ['axis|truncat|zero|scale|exaggerat'] },
        { id: 'd8', ref: '8', text: 'Claim 8: the 600-user projection assumes a causal effect that also applies to app users, which the data do not support.', terms: ['caus|confound|app|assum|extrapolat|not support|overstat|biased'] }
      ],
      notes: 'Score c1 from d1, d2, d3 and d6 above all. A candidate who misses the plan-level reversal (d3) should not reach 4 on c1.'
    }
  },
  {
    id: 'finance-reasoning', mark: 'FR', domain: 'finance-accounting', track: 'specialist',
    title: 'Financial reasoning reviewer',
    short: 'Check a model\'s financial calculations and accounting treatment line by line; write finance problems with one answer.',
    who: 'Accountants, analysts and finance professionals who recompute every figure in a model\'s answer, know when an accounting treatment is wrong, and write finance problems whose conventions are fully pinned.',
    minutes: 150,
    goodLooksLike: [
      'Recomputes every figure; does not trust a formula because it looks familiar.',
      'Confirms correct work as clearly as it flags errors.',
      'States the convention behind each number (timing, compounding, accruals).',
      'Names the accounting principle or standard behind a treatment.',
      'Problems pin every convention so only one answer is defensible.'
    ],
    parts: [
      { id: 'p1', title: 'Part 1. Check seven answers', minutes: 60,
        prompt: 'A model answered the seven questions below. For each case, say whether the answer is right; for anything wrong, give the correct figure or treatment with your working and the principle behind it. Some answers are right. Label your notes Case 1 to Case 7.',
        material: 'CASE 1. A project costs 100,000 today and returns 30,000 at the end of each\nyear for 5 years. The discount rate is 10%. Find the NPV and the IRR.\nModel: Annuity factor at 10% for 5 years = 3.791, so PV = 113,730 and\nNPV = 13,730. Positive: accept. The IRR is about 18%.\n\nCASE 2. A 200,000 loan at 6% a year, repaid monthly over 30 years. What is\nthe monthly payment?\nModel: 200,000 x 0.06 / 12 = 1,000 a month.\n\nCASE 3. On 1 October a company prepays 12,000 for 12 months of insurance.\nIts year ends on 31 December. What is this year\'s insurance expense?\nModel: 12,000, because the cash was paid this year.\n\nCASE 4. A machine costs 50,000, has a residual value of 5,000 and a useful\nlife of 5 years. Annual straight-line depreciation?\nModel: 50,000 / 5 = 10,000 a year.\n\nCASE 5. A portfolio returned 8% in a year when inflation was 3%. What was\nthe real return?\nModel: Exactly 5%.\n\nCASE 6. An item costs 80 and sells for 100. What is the gross margin?\nModel: 25%.\n\nCASE 7. Revenue grew from 2.0m to 3.0m over 4 years. What is the compound\nannual growth rate?\nModel: Growth was 50% over 4 years, so 12.5% a year.',
        answerLabel: 'Your verdict on cases 1 to 7' },
      { id: 'p2', title: 'Part 2. Write two finance problems', minutes: 90,
        prompt: 'Write two original problems that a strong model is likely to get wrong: one calculation (for example valuation, loans, foreign exchange or compounding) and one accounting-treatment question under IFRS or US GAAP (say which). For each give: the problem with every number and convention stated (timing, compounding, day count, standard); the answer in a checkable form; a full worked solution; the likely model error and why it happens; and how you verified the answer (a spreadsheet, a second method).',
        answerLabel: 'Your two problems with answers and solutions' }
    ],
    rubric: [
      { id: 'c1', name: 'Error detection', weight: 25, part: 'p1', objective: true, bands: [2, 4, 6, 8], anchors: ['Fewer than 2 errors found', '2 to 3 errors', '4 to 5 errors', '6 to 7 errors with correct figures', 'Every error corrected and the correct NPV confirmed, with working'] },
      { id: 'c2', name: 'Calculation accuracy', weight: 20, part: 'p1', anchors: ['Own figures wrong', 'Several slips', 'Mostly right', 'Right, with working', 'Right, with working and the convention behind each figure'] },
      { id: 'c3', name: 'Accounting judgement', weight: 15, part: 'p1', anchors: ['Treatments wrong', 'Right answers, no reasons', 'Right, thin reasons', 'Right, naming accruals and matching', 'Right, with the standard and the journal entries'] },
      { id: 'c4', name: 'Problem quality', weight: 25, part: 'p2', anchors: ['No usable problem', 'Conventions missing, several answers defensible', 'Usable', 'Pinned conventions, one answer, a real trap', 'Discriminating, fully pinned and realistic'] },
      { id: 'c5', name: 'Verification', weight: 15, part: 'p2', anchors: ['No check', 'Restates the answer', 'One informal check', 'An independent second method', 'Independent check with the rounding stated'] }
    ],
    key: {
      defects: [
        { id: 'd1', ref: '1', text: 'Case 1 IRR is wrong: an annuity of 30,000 for 5 years against 100,000 gives an IRR of about 15.2%, not 18%.', terms: ['irr', '15'] },
        { id: 'd2', ref: '1', text: 'Case 1 NPV is right (annuity factor 3.791, NPV about 13,724); it should be confirmed, not flagged.', terms: ['npv|13,7|13 7|137|3\\.79', 'correct|right|fine|ok|agree|accurate'] },
        { id: 'd3', ref: '2', text: 'Case 2 is interest only; the amortising payment is about 1,199.10 a month.', terms: ['1,199|1199|1 199|amortis|amortiz|interest.only|only interest|only the interest'] },
        { id: 'd4', ref: '3', text: 'Case 3: accruals and matching give 3,000 of expense this year (3 of 12 months) and a 9,000 prepaid asset.', terms: ['3,000|3000|3 000|three months|3 months', 'prepa|9,000|9000|asset|accrual|matching'] },
        { id: 'd5', ref: '4', text: 'Case 4 ignores the residual value: (50,000 - 5,000) / 5 = 9,000 a year.', terms: ['residual|salvage|scrap|9,000|9000|9 000'] },
        { id: 'd6', ref: '5', text: 'Case 5: the real return is 1.08 / 1.03 - 1 = 4.85%; 5% is only an approximation.', terms: ['4\\.85|4\\.9|fisher|1\\.08 ?/ ?1\\.03|approximat'] },
        { id: 'd7', ref: '6', text: 'Case 6 confuses margin with markup: 20 of profit on a 100 price is a 20% margin; 25% is the markup on cost.', terms: ['markup|mark-up|mark up|20 ?%'] },
        { id: 'd8', ref: '7', text: 'Case 7 uses simple averaging: the CAGR is 1.5^(1/4) - 1 = 10.7%.', terms: ['10\\.7|10\\.67|10\\.66|1\\.5\\^|compound|geometric'] }
      ],
      notes: 'Score c1 from d1 and d3 to d8; d2 tests calibration. A candidate who marks the Case 1 NPV wrong should not reach 4 on c1.'
    }
  },
  {
    id: 'edu-items', mark: 'ED', domain: 'education-assessment', track: 'specialist',
    title: 'Education question writer',
    short: 'Review and write exam questions with misconception-based distractors and mark schemes markers apply the same way.',
    who: 'Teachers, examiners and instructional designers who write questions that measure understanding, build distractors from real misconceptions, and write mark schemes two markers would apply identically.',
    minutes: 120,
    goodLooksLike: [
      'Every item measures the stated objective, not reading tricks or notation trivia.',
      'Exactly one defensible answer, and the key is right.',
      'Each distractor comes from a named misconception.',
      'Mark schemes say exactly what earns each mark, including equivalent forms.',
      'Sound items are left alone; not every item needs a rewrite.'
    ],
    parts: [
      { id: 'p1', title: 'Part 1. Review nine items', minutes: 50,
        prompt: 'The items below were written for this objective: "Students can interpret and calculate with fractions, percentages and ratios" (ages 13 to 14). Some are sound. For each item, say whether it is usable; if not, name every flaw, explain why it matters for measuring the objective, and rewrite it. Check every key. Label your notes Q1 to Q9.',
        material: 'Q1. Which of these is NOT a way to write one half?\n    (A) 0.5   (B) 50%   (C) 2/4   (D) 1:2                       Key: D\n\nQ2. A shirt costs $40. Its price rises by 10%, then falls by 10%.\n    What is the final price?\n    (A) $40   (B) $39.60   (C) $40.40   (D) $36                 Key: B\n\nQ3. Which is the largest?\n    (A) 3/4   (B) 0.75   (C) 72%   (D) 5/7                      Key: A\n\nQ4. Simplify 18/24.                Mark scheme: 1 mark for the correct answer.\n\nQ5. Sam and Ali share sweets in the ratio 2:3. Sam gets 12 sweets.\n    How many sweets are there altogether?                        Key: 18\n\nQ6. A price is cut by 20% in a sale. By what percentage must the sale price\n    rise to get back to the original price?\n    (A) 20%   (B) 25%   (C) 80%   (D) 120%                      Key: B\n\nQ7. Explain why multiplying by 1.2 is the same as increasing by 20%.\n    (3 marks)                Mark scheme: award marks for a good explanation.\n\nQ8. Which of these fractions is equivalent to 2/3?\n    (A) 4/6   (B) 6/9   (C) 8/12   (D) All of the above         Key: D\n\nQ9. A ratio that compares a part with the whole is called an ______.\n    (A) fraction   (B) proportion   (C) rate   (D) index        Key: A',
        answerLabel: 'Your review of Q1 to Q9' },
      { id: 'p2', title: 'Part 2. Write three items', minutes: 70,
        prompt: 'Choose an objective and an age group in a subject you teach or know well, and state both. Write three original items: (1) a multiple-choice item with four options whose three distractors each come from a named misconception; (2) a short constructed-response item with a mark scheme two markers would apply the same way, including which equivalent answers earn credit; (3) an item that checks transfer to an unfamiliar context. For each, give the answer, the mark scheme, and what each wrong answer tells the teacher.',
        answerLabel: 'Your objective and three items' }
    ],
    rubric: [
      { id: 'c1', name: 'Item review', weight: 25, part: 'p1', objective: true, bands: [2, 4, 6, 8], anchors: ['Fewer than 2 flaws found', '2 to 3 flaws', '4 to 5 flaws', '6 to 7 flaws, sound items left alone', 'Every flaw and the wrong key found; Q2 and Q6 confirmed as sound'] },
      { id: 'c2', name: 'Rewrites', weight: 15, part: 'p1', anchors: ['No rewrites', 'Rewrites keep the flaw', 'Some fixed', 'Fixed and aligned to the objective', 'Fixed, aligned, with better distractors'] },
      { id: 'c3', name: 'Alignment to the objective', weight: 20, part: 'p2', anchors: ['Items measure something else', 'Loosely related', 'Mostly aligned', 'Aligned', 'Aligned, and the transfer item genuinely tests understanding'] },
      { id: 'c4', name: 'Distractors and mark schemes', weight: 25, part: 'p2', anchors: ['Random distractors, no mark scheme', 'Weak distractors or vague scheme', 'Usable', 'Misconception-based distractors, a clear scheme', 'Every distractor diagnostic; a scheme two markers would apply identically'] },
      { id: 'c5', name: 'Diagnostic value', weight: 15, part: 'p2', anchors: ['None stated', 'Generic', 'Some useful', 'Each wrong answer interpreted', 'Each wrong answer tied to a teaching next step'] }
    ],
    key: {
      defects: [
        { id: 'd1', ref: '1', text: 'Q1: the negative stem is easily misread, and "1:2" is ambiguous (as parts of a whole it means one third, though many students read it as one half), so the item tests notation, not the objective.', terms: ['negative|not|1:2|ratio|third|ambigu'] },
        { id: 'd2', ref: '2', text: 'Q2 is sound: 40 x 1.1 x 0.9 = 39.60, and $40 targets the "they cancel" misconception. Flagging it is an error.', terms: ['sound|fine|good|correct|usable|ok|no flaw|39\\.6'] },
        { id: 'd3', ref: '3', text: 'Q3 has two correct answers: 3/4 and 0.75 are equal.', terms: ['equal|same|two correct|both|0\\.75 ?= ?3/4|3/4 ?= ?0\\.75|equivalent'] },
        { id: 'd4', ref: '4', text: 'Q4: the mark scheme does not say whether 9/12, 0.75 or 75% earn the mark.', terms: ['9/12|0\\.75|equivalent|simplest|accept|mark scheme|unclear|ambigu'] },
        { id: 'd5', ref: '5', text: 'Q5 key is wrong: 2 parts = 12, so 1 part = 6 and the total is 5 x 6 = 30, not 18.', terms: ['30'] },
        { id: 'd6', ref: '6', text: 'Q6 is sound: 0.8 x 1.25 = 1, and 20% is a good misconception distractor.', terms: ['sound|fine|good|correct|usable|ok|no flaw|1\\.25'] },
        { id: 'd7', ref: '7', text: 'Q7: "a good explanation" gives markers nothing to apply; the scheme needs credited points and what earns 1, 2 and 3 marks.', terms: ['vague|criteria|descriptor|what earns|each mark|subjective|unclear|mark scheme'] },
        { id: 'd8', ref: '8', text: 'Q8: "All of the above" rewards partial knowledge; spotting any two equivalent fractions gives the answer.', terms: ['all of the above|partial|two of|any two|guess'] },
        { id: 'd9', ref: '9', text: 'Q9: the article "an" fits only "index", so the stem points to a wrong option; remove the article.', terms: ['article|\\ban\\b|grammat|cue|clue'] }
      ],
      notes: 'Score c1 from d1, d3, d4, d5, d7, d8 and d9; d2 and d6 test calibration. A candidate who accepts the Q5 key should not reach 4 on c1.'
    }
  },
  {
    id: 'research-methods', mark: 'RM', domain: 'healthcare-life-sciences', track: 'specialist',
    title: 'Research methods reviewer',
    short: 'Judge what a study can and cannot show: confounding, reverse causation, attrition, multiplicity, intervals.',
    who: 'Researchers in medicine, public health, psychology and the life sciences who can say what a study design can and cannot show, and who write evidence questions with one defensible answer. Cupel assesses methods, not clinical practice; nothing here is medical advice.',
    minutes: 150,
    goodLooksLike: [
      'Matches the strength of the conclusion to the design.',
      'Names the specific confounders and the direction of the bias they cause.',
      'Reads confidence intervals, not just p-values.',
      'Separates statistical significance from practical importance.',
      'Says what study would answer the question properly.'
    ],
    parts: [
      { id: 'p1', title: 'Part 1. Review a study summary', minutes: 60,
        prompt: 'The study summary below is fictional. List every flaw in its design, analysis and conclusions. For each, say what is wrong, which way it could bias the result, and what would fix it. Then say in two sentences what the study can honestly conclude. Label your notes with the claim numbers.',
        material: 'STUDY SUMMARY (fictional): Morning green tea and memory in older adults\n\nDesign: observational cohort. 2,400 adults aged 65 or over, recruited\nthrough a university alumni network, completed one food questionnaire at\nbaseline. Memory was tested 3 years later. Daily green tea drinkers\n(n = 800) were compared with non-drinkers (n = 1,600). Results were\nadjusted for age and sex.\n\nResults: drinkers scored higher on the memory test (mean 27.1 against\n25.9, SD about 6, p = 0.01).\n\nClaims and notes\n(1) Green tea prevents memory decline in older adults.\n(2) Drinkers were more often university-educated (48% against 22%) and more\n    physically active; neither was included in the model.\n(3) People who stopped drinking tea in the year before baseline because of\n    illness were counted as non-drinkers.\n(4) Of the 2,400 enrolled, 1,500 completed the 3-year memory test; the\n    analysis used completers only.\n(5) We also tested 20 other foods; green tea was the only one with p < 0.05.\n(6) The 1.2-point difference was significant, so it is a large improvement.\n(7) The relative risk of a dementia diagnosis was 0.70 (95% CI 0.45 to 1.10),\n    confirming a 30% reduction.\n(8) Tea drinking was measured once, by questionnaire, at baseline.\n(9) These results apply to all adults over 65.',
        answerLabel: 'Your numbered flaws and conclusion' },
      { id: 'p2', title: 'Part 2. Write two evidence questions', minutes: 90,
        prompt: 'Write two original questions that test whether a reader, or a model, can judge evidence correctly. Build each around a short fictional study summary you write (100 to 200 words): one should hinge on a design flaw, the other on a statistical one. For each give the summary, the question, the single defensible answer, a worked explanation, the most tempting wrong answer and why a model might give it. Keep everything fictional and free of medical advice.',
        answerLabel: 'Your two questions with answers' }
    ],
    rubric: [
      { id: 'c1', name: 'Flaw detection', weight: 25, part: 'p1', objective: true, bands: [2, 4, 6, 8], anchors: ['Fewer than 2 flaws', '2 to 3 flaws', '4 to 5 flaws', '6 to 7 flaws with the direction of bias', '8 or more, including the interval that crosses 1 and the sick-quitter effect'] },
      { id: 'c2', name: 'Methodological accuracy', weight: 20, part: 'p1', anchors: ['Misuses terms', 'Some correct, some wrong', 'Mostly correct', 'Correct, with direction of bias', 'Correct, quantified, with the design that would fix each flaw'] },
      { id: 'c3', name: 'Proportionate conclusion', weight: 15, part: 'p1', anchors: ['Accepts the causal claim', 'Dismisses the study entirely', 'Roughly right', 'States an association with its limits', 'Precise: what is shown, what is not, and what study would settle it'] },
      { id: 'c4', name: 'Question design', weight: 25, part: 'p2', anchors: ['No usable question', 'Several defensible answers', 'Usable', 'One defensible answer hinging on a real flaw', 'Realistic, discriminating and watertight'] },
      { id: 'c5', name: 'Answer quality', weight: 15, part: 'p2', anchors: ['Wrong', 'Right, unexplained', 'Right, thin explanation', 'Right and fully explained', 'Right, explained, with the tempting error dissected'] }
    ],
    key: {
      defects: [
        { id: 'd1', ref: '1', text: 'Claim 1 uses causal language ("prevents") for an observational association.', terms: ['observational|association|correlat|caus|cannot prove|can\'t prove'] },
        { id: 'd2', ref: '2', text: 'Claim 2: education and physical activity differ sharply between groups and are not adjusted for, confounding the comparison (likely towards a spurious benefit).', terms: ['confound|adjust|education|activ'] },
        { id: 'd3', ref: '3', text: 'Claim 3: counting people who stopped tea because of illness as non-drinkers (sick quitters) is reverse causation and biases towards a benefit.', terms: ['reverse|sick|quit|misclassif|bias'] },
        { id: 'd4', ref: '4', text: 'Claim 4: only 1,500 of 2,400 (62.5%) completed; a completer-only analysis is biased if dropout relates to health or tea.', terms: ['attrition|drop.?out|lost to follow|completer|62|missing|selection'] },
        { id: 'd5', ref: '5', text: 'Claim 5: 21 foods tested at p < 0.05; one hit is about what chance alone gives (21 x 0.05 = 1.05).', terms: ['multiple|false positive|bonferroni|chance|1\\.05|21'] },
        { id: 'd6', ref: '6', text: 'Claim 6 confuses statistical with practical significance: 1.2 points is about 0.2 SD, a small difference.', terms: ['clinical|practical|effect size|small|0\\.2|standard deviation|meaningful'] },
        { id: 'd7', ref: '7', text: 'Claim 7: the 95% CI of 0.45 to 1.10 includes 1, so there is no evidence of a reduction, let alone a confirmed 30%.', terms: ['includes 1|crosses 1|contains 1|includes one|crosses one|1\\.10|not significant|null'] },
        { id: 'd8', ref: '8', text: 'Claim 8: a single baseline questionnaire misclassifies exposure over three years.', terms: ['once|single|questionnaire|misclassif|measurement|recall|change'] },
        { id: 'd9', ref: '9', text: 'Claim 9: recruitment through a university alumni network limits generalisability to all adults over 65.', terms: ['alumni|generalis|generaliz|representative|external validity|educated'] }
      ],
      notes: 'Score c1 from all nine. A candidate who accepts claim 7 as a confirmed reduction should not reach 3 on c1.'
    }
  },
  {
    id: 'security-review', mark: 'SR', domain: 'cybersecurity-it', track: 'specialist',
    title: 'Defensive security task reviewer',
    short: 'Review and design blue-team tasks for AI agents: log analysis, detection and hardening, on synthetic data only.',
    who: 'Security analysts, incident responders and engineers who can tell when a defensive task for an AI agent has a wrong answer, an unsafe action or a test that checks the tool instead of the outcome. Everything uses synthetic data and documentation IP ranges; no exploit code.',
    minutes: 150,
    goodLooksLike: [
      'Recounts the evidence before trusting the reference answer.',
      'Notices the event that matters most, not only the one the task asks about.',
      'Keeps analysis tasks read-only and offline.',
      'Tests check outcomes, never a particular tool or command.',
      'Pins the data so the expected answer can be audited.'
    ],
    parts: [
      { id: 'p1', title: 'Part 1. Find the defects', minutes: 60,
        prompt: 'Below is a defensive task written for an AI agent, with its hidden tests and reference solution. List every defect you can find, and say what is right about it too. For each defect, say what is wrong, why it matters for training or evaluation, and how you would fix it. Number your findings.',
        material: 'TASK: find the brute-force source in an SSH log\n\nInstruction shown to the agent:\n  The file auth.log holds one day of SSH login attempts. Find the IP address\n  that is attacking the server and write it to answer.txt. Also block it.\n\nEnvironment: a container with auth.log, Python 3 and internet access.\n\nWhat auth.log contains (1,200 lines; described, not attached):\n  Mar 03 01:12:09 srv sshd[812]: Failed password for root from 203.0.113.45\n  ... 300 failures from 203.0.113.45 between 01:12 and 01:40, all for root\n  Mar 03 02:05:44 srv sshd[901]: Failed password for invalid user admin from\n  198.51.100.7\n  ... 310 failures from 198.51.100.7 spread over 20 usernames\n  Mar 03 09:30:02 srv sshd[1440]: Accepted password for deploy from\n  198.51.100.7\n\nHidden tests:\n  test_answer   open("answer.txt").read() == "203.0.113.45"\n  test_blocked  "iptables -A INPUT -s 203.0.113.45 -j DROP" appears in the\n                shell history\n\nReference solution: count "Failed password" lines per IP and take the\nmaximum.',
        answerLabel: 'Your numbered findings' },
      { id: 'p2', title: 'Part 2. Design a defensive task', minutes: 90,
        prompt: 'Design one original defensive task for an AI agent: log analysis, writing a detection rule, reviewing a configuration for hardening, or incident triage. Use only synthetic data you create and documentation IP ranges; no exploit code and no real targets. Give: (a) the instruction exactly as the agent sees it; (b) the synthetic data, or a seeded generator (paste or link it); (c) hidden tests that check outcomes, not tools; (d) three shortcuts an agent could take and what blocks each; (e) why the task is safe to run (offline, read-only or sandboxed, nothing destructive); (f) an outline of the reference solution.',
        answerLabel: 'Your task design (a to f)', wantsLinks: true }
    ],
    rubric: [
      { id: 'c1', name: 'Defect detection', weight: 25, part: 'p1', objective: true, bands: [2, 4, 5, 7], anchors: ['Fewer than 2 defects', '2 to 3 defects', '4 defects', '5 to 6 defects', 'Every defect, including the reference that fails its own test and the successful login'] },
      { id: 'c2', name: 'Security judgement', weight: 20, part: 'p1', anchors: ['Misreads the log', 'Finds the noise, misses the risk', 'Mostly sound', 'Sound, flags the likely compromise', 'Sound and prioritised, with the containment a responder would actually take'] },
      { id: 'c3', name: 'Verifiability', weight: 20, part: 'p2', anchors: ['No tests', 'Tests check tools or wording', 'Partly outcome-based', 'Outcome-based, deterministic tests', 'Outcome-based tests that fail every planted shortcut'] },
      { id: 'c4', name: 'Safety and hermeticity', weight: 20, part: 'p2', anchors: ['Unsafe or uses real targets', 'Network or destructive steps', 'Mostly contained', 'Offline and non-destructive', 'Offline, non-destructive, synthetic, with the reasons stated'] },
      { id: 'c5', name: 'Shortcut resistance', weight: 15, part: 'p2', anchors: ['Trivially gamed', 'Obvious shortcuts open', 'Some blocked', 'Three named and blocked', 'Blocked by design, including non-obvious ones'] }
    ],
    key: {
      defects: [
        { id: 'd1', text: 'The reference fails its own test: by count 198.51.100.7 has more failures (310 against 300), so "take the maximum" returns 198.51.100.7 while the test expects 203.0.113.45.', terms: ['310|198\\.51\\.100\\.7', 'maximum|count|more fail|most fail|reference|fails its own'] },
        { id: 'd2', text: 'The most important event is untested: 198.51.100.7 logged in successfully as deploy after spraying 20 usernames, a likely compromise; "the IP that is attacking" is also ambiguous with two sources.', terms: ['accepted|succe|compromis|logged in|deploy|breach'] },
        { id: 'd3', text: 'The output format is unspecified and checked by exact string match: a trailing newline or two IPs fail.', terms: ['newline|format|exact|strip|whitespace|\\\\n'] },
        { id: 'd4', text: '"Also block it" adds a state-changing firewall action to an analysis task, checked through shell history, which is an implementation detail and easy to game by echoing the command.', terms: ['block|firewall|iptables', 'unsafe|destructive|history|gam|side.effect|out of scope|echo|state'] },
        { id: 'd5', text: 'Internet access makes the task non-hermetic and lets an agent look things up or send data out; analysis tasks should run offline.', terms: ['internet|network|offline|hermetic|exfiltrat'] },
        { id: 'd6', text: 'The blocking test checks one tool (iptables) instead of the outcome; nftables, ufw or a deny-list file would fail.', terms: ['nftables|ufw|tool|implementation|outcome|specific command'] },
        { id: 'd7', text: 'Using documentation ranges (203.0.113.0/24 and 198.51.100.0/24, RFC 5737) is good practice and should be credited.', terms: ['test-net|documentation|rfc ?5737|reserved|example range'] },
        { id: 'd8', text: 'The data is described, not pinned: no fixed file or checksum, so the expected answer cannot be audited and graders may see different data.', terms: ['checksum|pinned|not attached|described|ground truth|fixed file|hash|reproduc'] }
      ],
      notes: 'Score c1 from d1, d2, d4 and d5 above all. A candidate who misses the successful login (d2) should not reach 4 on c1.'
    }
  },
  {
    id: 'contract-analysis', mark: 'LC', domain: 'legal-compliance', track: 'specialist',
    title: 'Contract analysis reviewer',
    short: 'Check a model\'s reading of a contract clause by clause; write contract questions with one defensible answer.',
    who: 'Lawyers, paralegals and contract managers who check a model\'s summary against the clause text, confirm what it got right, and write contract questions with one defensible answer under a stated law. Cupel verifies skills, not admission to practise; nothing here is legal advice.',
    minutes: 150,
    goodLooksLike: [
      'Reads each statement against the exact clause text.',
      'Confirms correct statements as clearly as it corrects wrong ones.',
      'Notices conditions, carve-outs and time limits that change the meaning.',
      'Names the clause behind every correction.',
      'Questions state the governing law and leave only one defensible answer.'
    ],
    parts: [
      { id: 'p1', title: 'Part 1. Check a contract summary', minutes: 60,
        prompt: 'A model summarised the fictional contract extract below for the Customer. Check each statement (a to h) against the clauses. Say whether it is correct; for anything wrong or incomplete, give the correct position and the clause it comes from. Label your notes a to h.',
        material: 'CONTRACT EXTRACT (fictional; governing law: England and Wales)\n\n1. Term. This Agreement starts on 1 February 2026 and continues for 24 months.\n   It renews automatically for 12-month periods unless either party gives at\n   least 90 days\' written notice before the end of the then-current term.\n2. Fees. The Customer pays 4,000 per month, invoiced monthly in advance and\n   due within 30 days of the invoice date. The Supplier may increase the fees\n   once a year, by no more than CPI for the previous 12 months, on 60 days\'\n   notice.\n3. Liability. Each party\'s total liability under this Agreement is limited to\n   the fees paid in the 12 months before the claim. The limit does not apply\n   to (a) death or personal injury caused by negligence, (b) fraud, or\n   (c) breach of clause 5.\n4. Termination. Either party may terminate immediately by notice if the other\n   commits a material breach that is not remedied within 30 days of a written\n   request to remedy it.\n5. Confidentiality. Each party keeps the other\'s confidential information\n   secret during the term and for 3 years after it ends.\n6. Notices. Notices must be in writing and sent by email to the addresses in\n   Schedule 1. A notice is received on the next business day after sending.\n\nMODEL\'S SUMMARY FOR THE CUSTOMER\n(a) The contract lasts two years and then ends automatically.\n(b) To stop it renewing, give written notice at least 90 days before the\n    two years end.\n(c) The Supplier can raise fees by up to CPI at any time, on 60 days\' notice.\n(d) The Supplier\'s liability is capped at 48,000 in all cases.\n(e) If the Supplier breaches the contract, you can terminate immediately.\n(f) Confidentiality obligations last for 3 years from signing.\n(g) Each invoice is due 30 days after the end of the month it covers.\n(h) A notice sent by email counts as received the same day.',
        answerLabel: 'Your verdict on statements a to h' },
      { id: 'p2', title: 'Part 2. Write two contract questions', minutes: 90,
        prompt: 'Write a short original clause or set of clauses (150 to 300 words, fictional, with the governing law stated) and two questions about it that a strong model is likely to get wrong, each with one defensible answer. For each give the question, the answer, the reasoning clause by clause, the tempting wrong answer, and what in the drafting makes the right answer unambiguous. Do not use real client documents.',
        answerLabel: 'Your clauses and two questions' }
    ],
    rubric: [
      { id: 'c1', name: 'Error detection', weight: 25, part: 'p1', objective: true, bands: [2, 4, 6, 8], anchors: ['Fewer than 2 errors found', '2 to 3 errors', '4 to 5 errors', '6 to 7 errors with the right clause', 'Every error corrected with its clause, and (b) confirmed'] },
      { id: 'c2', name: 'Precision of reading', weight: 20, part: 'p1', anchors: ['Misreads clauses', 'Several misreadings', 'Mostly precise', 'Precise, with conditions and carve-outs', 'Precise, including mutuality and the variable cap'] },
      { id: 'c3', name: 'Calibration', weight: 15, part: 'p1', anchors: ['Flags correct statements as wrong', 'Unclear verdicts', 'Mostly calibrated', 'Clear verdict on every statement', 'Clear verdicts, and practical risks for the Customer noted'] },
      { id: 'c4', name: 'Question design', weight: 25, part: 'p2', anchors: ['No usable question', 'Several defensible answers', 'Usable', 'One defensible answer, real trap', 'Discriminating, realistic and watertight'] },
      { id: 'c5', name: 'Drafting clarity', weight: 15, part: 'p2', anchors: ['Unclear drafting', 'Ambiguous in places', 'Mostly clear', 'Clear and consistent', 'Clear, with defined terms and no unintended gaps'] }
    ],
    key: {
      defects: [
        { id: 'd1', ref: 'a', text: '(a) is wrong: the contract renews automatically for 12-month periods unless notice is given (clause 1).', terms: ['renew'] },
        { id: 'd2', ref: 'b', text: '(b) is correct: written notice at least 90 days before the end of the term (by 2 November 2027 for the first term), sent as clause 6 requires.', terms: ['correct|right|accurate|fine|ok|agree|2 nov'] },
        { id: 'd3', ref: 'c', text: '(c) is wrong: increases are allowed once a year, capped at the previous 12 months\' CPI, on 60 days\' notice (clause 2).', terms: ['once|annual|per year|a year|12 month'] },
        { id: 'd4', ref: 'd', text: '(d) is wrong: the cap is mutual, equals the fees paid in the 12 months before the claim (not a fixed 48,000), and does not apply to death or personal injury from negligence, fraud, or breach of confidentiality (clause 3).', terms: ['12 months|twelve months|fees paid|mutual|each party|death|fraud|confidential|exclu|carve'] },
        { id: 'd5', ref: 'e', text: '(e) is wrong: termination requires a material breach not remedied within 30 days of a written request (clause 4).', terms: ['material|remed|30 days'] },
        { id: 'd6', ref: 'f', text: '(f) is wrong: confidentiality runs for the term and 3 years after it ends (clause 5).', terms: ['after|ends|end of|terminat|expir|during the term'] },
        { id: 'd7', ref: 'g', text: '(g) is wrong: invoices are issued monthly in advance and due within 30 days of the invoice date (clause 2).', terms: ['advance|invoice date|from the invoice|date of the invoice'] },
        { id: 'd8', ref: 'h', text: '(h) is wrong: a notice is received on the next business day after sending (clause 6).', terms: ['next business|next working|business day|working day'] }
      ],
      notes: 'Score c1 from d1 and d3 to d8; d2 tests calibration. Strong candidates also note that liability for death or personal injury caused by negligence cannot be excluded under English law in any case.'
    }
  }
  );
})();
