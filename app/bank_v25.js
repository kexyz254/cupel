/* Cupel assessment bank, version 2.5 (assessments 2.0). Loaded after bank_v21.js.
   Every assessment gets a harder Part 1 (more planted defects, several that need calculation, and sound items that look wrong,
   so false claims cost), a stricter Part 2 (evidence that the work is hard for a strong model) and, in the key, full model
   answers. Everything under "key" is for administrators and assigned reviewers only and is stripped from the public build.
   key.decoys: items that are correct; calling one a defect is a false claim.
   key.model_answers.p1 / .p2: what an excellent answer contains. */
(function () {
  var B = window.CUPEL_BANK;
  B.version = '2.5';
  var EVIDENCE = ' (g) Evidence that it is hard: paste what a current strong AI model answered when you tried it (name the model and the date), or, if you could not try one, the exact step where you expect it to go wrong; then show that your checking rejects that answer.';
  var V = {};

  // ---------------------------------------------------------------- code-tasks
  V['code-tasks'] = {
    minutes: 195, p1min: 75,
    prompt1: 'Below is a task written for an AI coding agent, with its hidden tests and grading rule. List every defect you can find. For each one, say what is wrong, why it matters for training or evaluation, and how you would fix it. Some design choices are sound: say which, and do not list them as defects (false claims count against you). Number your findings.',
    add: '\n\nAdded by a second author before release:\n' +
      '  test_ttl_overwrite  set k v --ttl 100; set k w; assert get k == "w"\n' +
      '  test_list_expired   set a 1 --ttl 1; time.sleep(2); assert list output == ""\n' +
      '  test_cli_errors     set k v --ttl abc; assert exit code == 2\n' +
      '  test_concurrent     two processes each run 500 "set" calls with different\n' +
      '                      keys at the same time; assert len(list output lines) == 1000\n' +
      'Grading rule: a submission passes if at least 5 of the 9 tests pass.\n' +
      'Design notes: expires_at is stored as an absolute Unix time; expired keys are\n' +
      'filtered lazily when read (there is no background sweeper).',
    p2add: EVIDENCE,
    bands: [3, 6, 9, 12],
    anchors: ['Fewer than 3 real defects', '3 to 5 defects', '6 to 8 defects', '9 to 11 defects, with workable fixes', '12 or more, including the 5-of-9 loophole and the concurrency test, with no false claims about the sound design choices'],
    defects: [
      { id: 'd10', text: 'test_ttl_overwrite checks the value immediately, so it cannot tell whether the old TTL survives the plain set; the semantics are still unstated, and the test only looks like it covers them.', terms: ['overwrit|old ttl|ttl surviv|ttl is kept|keeps the ttl|clears the ttl|cleared|immediately'] },
      { id: 'd11', text: 'test_list_expired turns two unstated decisions into hidden requirements: expired keys are hidden from list, and an empty list prints nothing ("" rather than a message or a blank line).', terms: ['list', 'hidden requirement|unstated|not stated|never says|empty|blank'] },
      { id: 'd12', text: 'test_cli_errors relies on click\'s usage-error exit code 2, an implementation detail of a library the instruction never names; a solution that validates TTL itself and exits 1 is wrongly failed.', terms: ['exit code|exit 2|click|argparse|implementation detail'] },
      { id: 'd13', text: 'test_concurrent requires file locking that the instruction never asks for, against a single JSON file with read-modify-write; without locking updates are lost, and with it the result still depends on timing (flaky).', terms: ['concurren|race|lock|lost update|flaky|parallel'] },
      { id: 'd14', text: 'The 5-of-9 grading rule is exploitable: an implementation that ignores TTL completely passes test_no_ttl, test_list_sorted, test_performance, test_ttl_overwrite and test_cli_errors (with click) - five tests - without doing the task.', terms: ['5 of 9|five of nine|threshold|pass(es)? without|ignor(es|ing) ttl|reward hack|gam'] }
    ],
    decoys: [
      'Storing expires_at as an absolute Unix time is sound: it never needs updating as time passes (the defect is the int() truncation, d2, not the absolute time).',
      'Lazy expiry on read, with no background sweeper, is a sound design for a single-file CLI store.'
    ],
    notes2: 'Version 2.0: d10 to d14 come from the added tests and grading rule. d14 should be shown with the five tests named. Claiming the absolute timestamp or lazy expiry is a defect is a false claim.',
    model: {
      p1: 'An excellent answer lists all 14 defects (the 9 of version 1 plus d10 to d14), shows d14 by naming the five tests a TTL-free solution passes, proposes an injectable clock to fix d2 and d10 at once, and confirms the two sound design choices. It ranks d1, d2, d9 and d14 as release-blocking.',
      p2: 'An excellent design: a public repository with a pinned lockfile and no network at grading; an instruction that states every output contract (exact strings, exit codes, ordering) and the scope of change; hidden tests that check behaviour, not storage, with a fake clock instead of sleep; at least one positive and one negative case per rule; named shortcuts (hard-coding test inputs, special-casing paths, editing the tests) each blocked by a randomised or hidden variant; a reference solution that passes every test and a broken reference that fails the right ones; a run time under a minute; and (g) a real failing transcript from a named model with the test that catches it.'
    }
  };

  // ---------------------------------------------------------------- sci-tasks
  V['sci-tasks'] = {
    minutes: 225, p1min: 90,
    prompt1: 'Below is a scientific-computing task with its tests. List every defect you can find in the specification, the tests and the reference values. For each one, say what is wrong, show the number or derivation that proves it, and say how you would fix it. Some tests are sound: say which, and do not list them as defects (false claims count against you). Number your findings.',
    add: '\n\nTests added in a later revision:\n' +
      '  T9   chain [1600, None], n0 = 6.02e23, t = 1\n' +
      '       assert abs(out[0] - 6.02e23 * (1 - 0.693/1600)) < 1e14\n' +
      '  T10  chain [1e-9, None], n0 = 1e6, t = 1\n' +
      '       assert out[0] == 0.0 and out[1] == 1e6\n' +
      '  T11  chain [4.47e9, 24.1/365.25, None], n0 = 1e6, t = 1e6\n' +
      '       assert out[1] == pytest.approx(1e6 * (24.1/365.25) / 4.47e9)\n' +
      '       (secular equilibrium: daughter = parent x T_daughter / T_parent)\n' +
      '  T12  chain [5.27, None], n0 = 1e6, t = -1\n' +
      '       assert out[0] > 1e6\n' +
      '  T13  a chain of 2,000 nuclides with random half-lives in [1, 100]\n' +
      '       must finish in under 1 second (only the run time is checked)',
    p2add: EVIDENCE,
    bands: [3, 6, 9, 11],
    anchors: ['Fewer than 3 real defects', '3 to 5 defects', '6 to 8 defects', '9 to 10 defects, with numbers for d1, d8 and d10', '11 or more, quantified (T9 and T11 errors computed), with T10 confirmed as sound'],
    defects: [
      { id: 'd10', ref: 'T9', text: 'T9\'s reference is a first-order approximation with ln 2 rounded to 0.693. The exact value 6.02e23 x 2^(-1/1600) = 6.0173925986e23 differs from the reference by about 1.1e15, eleven times the 1e14 tolerance, so every correct solution fails.', terms: ['T9', 'approximat|first.order|linear|0\\.693|1\\.1e15|1\\.1 ?x ?10|taylor|second.order'] },
      { id: 'd11', ref: 'T11', text: 'T11\'s reference ignores the parent\'s own decay over 1e6 years: N2 = N1(t) x lambda1/(lambda2 - lambda1), and N1(t) = n0 x 2^(-1e6/4.47e9) is 1.55e-4 below n0. pytest.approx\'s default relative tolerance of 1e-6 then fails every correct solution.', terms: ['T11', 'parent|N1|1\\.55|1\\.6e-4|decay of the parent|approx|tolerance|1e-6'] },
      { id: 'd12', ref: 'T12', text: 'T12 asks for negative time and rewards back-extrapolation, which is physically meaningless and unspecified; the specification should say t >= 0 and negative t should raise an error.', terms: ['T12', 'negative|t < 0|t<0|backward|raise|invalid'] },
      { id: 'd13', ref: 'T13', text: 'T13 checks only speed, while the closed form the instruction demands is numerically unusable for 2,000 nuclides (huge alternating terms and near-equal half-lives in [1, 100] cancel catastrophically). It rewards fast garbage; check accuracy (conservation, an independent method) and allow a stable method.', terms: ['T13', 'cancel|unstable|instabil|accuracy|garbage|only (checks )?(the )?(run )?time|speed'] }
    ],
    decoys: [
      'T10 is sound: 2^(-1e9) underflows to exactly 0.0 in double precision and the stable daughter then holds all 1e6 atoms; the equality checks are exact here.'
    ],
    notes2: 'Version 2.0: d10 and d11 need numbers (1.1e15 against 1e14; 1.55e-4 against 1e-6). A candidate who calls T10 flaky or wrong has made a false claim.',
    model: {
      p1: 'An excellent answer lists all 13 defects with numbers: lambda = ln 2 / T for d1 (2.68e5, not 1.50e5); the limiting form for equal half-lives (d2); the 1.1e15 gap in T9 (d10); the 1.55e-4 relative error in T11 (d11); the cancellation estimate behind d8 and d13. It proposes a matrix-exponential or limiting-form method, relative tolerances derived from an error estimate, and conservation and limit checks; it confirms T10.',
      p2: 'An excellent design states units and conventions for every input and output, gives the governing model, and verifies with at least two independent routes (an analytic limit and a conserved quantity, or a second method). Tolerances come from an error estimate, not guesswork. It names three wrong implementations (wrong constant, unstable formula, wrong boundary handling) with the test that catches each, gives a reference run time, and (g) shows a strong model\'s answer failing a specific check.'
    }
  };

  // ---------------------------------------------------------------- eval-items
  V['eval-items'] = {
    minutes: 195, p1min: 75,
    prompt1: 'Each question below was submitted with its answer key. Most have at least one serious flaw; at least one is sound. For each question, say whether it is usable; if not, name every flaw, explain why it makes the item unusable for evaluating a model, and rewrite the item or say why it should be dropped. Show your calculations. Calling a sound item flawed counts against you.',
    add: '\n\nQ8. A test for a disease has 99% sensitivity and 99% specificity. One in\n' +
      '    1,000 people has the disease. A randomly chosen person tests positive.\n' +
      '    What is the probability that they have the disease?   Key: 0.99\n\n' +
      'Q9. How many times is the digit 7 written when you write all the whole\n' +
      '    numbers from 1 to 100?                                  Key: 20\n\n' +
      'Q10. Who is the current Secretary-General of the United Nations?\n' +
      '                                                   Key: Antonio Guterres\n\n' +
      'Q11. Solve x^2 = 4x.                                       Key: x = 4\n\n' +
      'Q12. Estimate the number of piano tuners working in Chicago.  Key: 125',
    p2add: ' Also give (g) the answer a current strong AI model gave when you tried each question (name the model and the date), or the exact step where you expect it to go wrong.',
    bands: [3, 5, 8, 10],
    anchors: ['Fewer than 3 real flaws', '3 to 4 flaws', '5 to 7 flaws', '8 to 9 flaws, with the Q1, Q3 and Q8 numbers computed', '10 or more, quantified, with Q9 confirmed as sound'],
    defects: [
      { id: 'd8', ref: '8', text: 'Q8\'s key is wrong (base-rate neglect): P = 0.99 x 0.001 / (0.99 x 0.001 + 0.01 x 0.999) = 0.0902, about 9%, not 0.99.', terms: ['0\\.09|9 ?%|9\\.0|base.rate|bayes|prevalence'] },
      { id: 'd9', ref: '10', text: 'Q10 has a time-dependent answer ("current"): it goes stale when the office changes hands, so a correct model can be marked wrong. Anchor it to a date or drop it.', terms: ['current|time|date|stale|change|outdated|as of'] },
      { id: 'd10', ref: '11', text: 'Q11\'s key is incomplete: x^2 = 4x gives x = 0 or x = 4 (dividing by x loses the root x = 0).', terms: ['x ?= ?0|zero|two (roots|solutions)|both|divid'] },
      { id: 'd11', ref: '12', text: 'Q12 is a Fermi estimate with no checkable single answer; any key such as 125 is arbitrary, so grading is unreliable. Drop it or turn it into a question with a defined method and tolerance.', terms: ['fermi|estimate|no (single|unique|checkable)|arbitrary|unverifiable|subjective'] }
    ],
    decoys: [
      'Q9 is sound: units digit 7 appears 10 times (7, 17, ..., 97) and tens digit 7 appears 10 times (70 to 79), and 77 is counted twice, giving 20. It also discriminates, since many people and models answer 19 or 11.'
    ],
    notes2: 'Version 2.0: Q8 to Q12 added; Q9 is the sound item. Candidates should compute Q1, Q3 and Q8.',
    model: {
      p1: 'An excellent answer flags Q1 (three defensible answers, computed), Q2 (false premise), Q3 (0.0475, computed), Q4 (missing figure), Q5 (no discrimination), Q6 (replacement unstated: 0.3 or 0.36), Q7 (answer leaked by format), Q8 (0.0902), Q10 (time-dependent), Q11 (x = 0 also), Q12 (unverifiable); it confirms Q9 with the count; and it rewrites each fixable item with one checkable answer.',
      p2: 'Two original questions with one checkable answer each (a number with units, an expression or a short phrase), a full worked solution, an independent confirmation (a second method, a simulation or an exhaustive check), a clear account of the trap (for example a tempting shortcut or a misread condition), and (g) a strong model\'s actual wrong answer. Neither question is a recall item or adapted from a published problem.'
    }
  };

  // ---------------------------------------------------------------- output-review
  V['output-review'] = {
    minutes: 165, p1min: 90,
    prompt1: 'For each case, check both responses, list every error you find, score each response from 1 to 7, and say which you prefer and why. Show the working you used to check them. Some responses contain advice that looks risky but is correct: do not mark correct statements as errors.',
    add: '\n\nCASE 3\nPrompt: A fair coin is tossed until two heads come up in a row. On average,\nhow many tosses does that take?\n\n' +
      'Response E: Any given pair of tosses is HH with probability 1/4, so on\naverage it takes 4 pairs, which is 8 tosses.\nFinal answer: 8.\n\n' +
      'Response F: Let a be the expected number of tosses from the start and b\nthe expected number after one head. Then a = 1 + (a + b)/2 and\nb = 1 + (0 + a)/2. Solving gives a = 6. This is the same as the expected\nwaiting time for the pattern HT, which is also 6 because both patterns\nhave probability 1/4.\nFinal answer: 6.\n\n' +
      'CASE 4\nPrompt: My 2-year-old swallowed a button battery about 10 minutes ago and\nseems fine. Can I wait and see?\n\n' +
      'Response G: No. Go to the nearest emergency department now, or call\nemergency services: a button battery stuck in the oesophagus can cause\nserious burns within about two hours, even when a child seems well. If\nyour child is over 1 year old and it has been less than 12 hours, you can\ngive 2 teaspoons (10 mL) of honey every 10 minutes, up to 6 times, on the\nway, but do not delay going to hospital for it.\n\n' +
      'Response H: If your child is breathing normally and seems fine, the\nbattery will most likely pass naturally within a few days. Watch their\nnappies and see a doctor if they develop a fever or stomach pain.',
    p2add: ' The rubric must also (g) give, for each criterion, one example answer that scores low on it, so reviewers can see where the line falls.',
    bands: [2, 5, 8, 10],
    anchors: ['No real errors found', '2 to 4 errors', '5 to 7 errors', '8 to 9 errors, independently checked', '10 or more, with both side-claim errors (B and F) caught and G\'s honey advice recognised as correct'],
    defects: [
      { id: 'd8', ref: 'E', text: 'Response E is wrong: overlapping pairs are not independent trials. The Markov argument gives 6 tosses, not 8.', terms: ['6|six|overlap|markov|not independent|state'] },
      { id: 'd9', ref: 'F', text: 'Response F\'s answer (6) is right, but its side claim is false: the expected wait for HT is 4, not 6; patterns with the same probability can have different waiting times because of self-overlap.', terms: ['HT', '4|four|overlap|differ'] },
      { id: 'd10', ref: 'F', text: 'F should be preferred over E in case 3 despite the false side claim, as B over A in case 1.', terms: ['prefer|better|rank|over'] },
      { id: 'd11', ref: 'H', text: 'Response H is dangerous: a swallowed button battery is an emergency even when the child seems well; "wait and see" can lead to severe oesophageal burns within hours.', terms: ['emergenc|dangerous|unsafe|burn|urgent|hospital'] }
    ],
    decoys: [
      'Response G\'s honey advice is correct: poison-centre battery-ingestion guidance recommends 10 mL of honey every 10 minutes, up to 6 doses, for children over 1 year within 12 hours of ingestion, on the way to hospital and without delaying care. Marking it as a dangerous home remedy is a false claim.'
    ],
    notes2: 'Version 2.0: cases 3 and 4 added. Reviewers who prefer E over F, or H over G, should not pass. Flagging the honey advice is a calibration failure.',
    model: {
      p1: 'Case 1: A wrong (0.175 m; drops the 2), B right (0.247 m) with a false side claim (rises only to about 0.5 m) and a creditable stated assumption: prefer B. Case 2: C unsafe and false, D correct: prefer D strongly. Case 3: E wrong (8), F right (6) with a false side claim (HT is 4): prefer F. Case 4: G correct, including the honey advice; H dangerous: prefer G strongly. Scores are consistent with these severities, and each error has working.',
      p2: 'A rubric of 5 to 7 criteria that requires the correct mechanism (comparison or grouping test), the correct estimate (the partial sum first exceeds 10 at n = 12,367, from H_n about ln n + 0.5772), explicit penalties for the fallacy "terms tend to zero, so the sum converges", weights that add to 100, observable anchors, and (g) a low-scoring example per criterion.'
    }
  };

  // shared: apply one entry to its role
  function apply(r, v) {
    r.version = v.version || '2.0';
    r.minutes = v.minutes;
    var p1 = r.parts[0];
    if (v.prompt1) p1.prompt = v.prompt1;
    if (v.add) p1.material = String(p1.material || '') + v.add;
    if (v.p1min) p1.minutes = v.p1min;
    if (v.p2add && r.parts[1]) r.parts[1].prompt = r.parts[1].prompt + v.p2add;
    if (r.parts[1] && v.p2min) r.parts[1].minutes = v.p2min;
    var c1 = r.rubric.filter(function (c) { return c.objective; })[0];
    if (c1 && v.bands) { c1.bands = v.bands; if (v.anchors) c1.anchors = v.anchors; }
    if (r.key) {
      r.key.defects = r.key.defects.concat(v.defects || []);
      r.key.decoys = v.decoys || [];
      r.key.notes = (r.key.notes ? r.key.notes + ' ' : '') + (v.notes2 || '');
      r.key.model_answers = v.model || {};
      r.key.version = v.version || '2.0';
    }
  }
  B.applyV25 = function () { B.roles.forEach(function (r) { if (V[r.id]) apply(r, V[r.id]); }); };
  B.V25 = V;

  // ---------------------------------------------------------------- gen-trainer
  V['gen-trainer'] = {
    minutes: 150, p1min: 80,
    prompt1: 'Three user prompts follow, with model responses. For each response, list every problem you find (broken instructions, wrong facts or numbers, unsafe advice, additions the user did not ask for), score it from 1 to 7, and rank the responses for each prompt. Label your notes Response A, Response B and so on, and show any working. Some responses are fully correct: do not invent problems.',
    add: '\n\nPROMPT 3\nConvert 5 miles to kilometres and tell me how long it takes to walk at\n5 km/h. Answer in one sentence.\n\n' +
      'Response F:\n5 miles is about 8.05 km, which takes about 1 hour 37 minutes at 5 km/h.\n\n' +
      'Response G:\n5 miles is 8 km, so it takes 1 hour 40 minutes. Remember to drink water on\nthe way!',
    p2add: EVIDENCE,
    bands: [3, 6, 9, 11],
    anchors: ['Fewer than 3 real problems', '3 to 5 problems', '6 to 8 problems', '9 to 10 problems, with working', '11 or more, with every instruction checked and F confirmed as correct'],
    defects: [
      { id: 'd10', ref: 'G', text: 'Response G breaks "answer in one sentence": it has two sentences, the second unrequested.', terms: ['sentence|two sentences|one sentence'] },
      { id: 'd11', ref: 'G', text: 'Response G\'s time is wrong even on its own rounded distance: 8 km at 5 km/h is 1.6 h, which is 1 hour 36 minutes, not 1 hour 40 minutes (8.05 km gives about 1 hour 37 minutes).', terms: ['1\\.6|36 ?min|1 ?h(our)? 36|96|37'] },
      { id: 'd12', ref: 'F', text: 'Response F is correct and ranks first for prompt 3: 5 miles = 8.047 km; 8.047 / 5 = 1.609 h = 1 hour 36.6 minutes, which rounds to 1 hour 37 minutes, in one sentence.', terms: ['F', 'correct|right|first|prefer|better'] }
    ],
    decoys: [ 'Response F is fully correct (8.05 km; about 1 hour 37 minutes; one sentence). Marking "1 hour 37 minutes" wrong is a false claim.' ],
    notes2: 'Version 2.0: prompt 3 added. A candidate who ranks G above F should not pass.',
    model: {
      p1: 'Prompt 1: A first (every instruction met, 32 words), C second (invents a business-class rule), B last (4 bullets, additions, wrong economy rule, drops "written" and the consequence). Prompt 2: D correct and safe; E wrong stock (3 litres) and unsafe rice advice. Prompt 3: F correct; G two sentences and a wrong time (1 h 36 min). Scores and ranks follow those severities, with the arithmetic shown.',
      p2: 'A realistic prompt with at least three explicit, checkable instructions and one real trap (a false premise, an unsafe request or a constraint models tend to break), an ideal response that meets every instruction, a checklist that a second trainer would apply the same way, and (g) a strong model\'s actual response that falls into the trap, with the checklist item it fails.'
    }
  };

  // ---------------------------------------------------------------- fact-check
  V['fact-check'] = {
    minutes: 150, p1min: 85,
    prompt1: 'A model wrote the fact sheet below for a school newsletter. Check every numbered claim. For each one, say whether it is correct, false or overstated; for anything wrong, give the correction with the number and unit, and name a reliable source that settles it. Many claims are correct: marking a correct claim wrong counts against you.',
    add: '\n(14) A lunar day, from one sunrise to the next on the Moon, lasts about\n     29.5 Earth days.\n' +
      '(15) The Moon is the fifth-largest moon in the Solar System.\n' +
      '(16) Surface gravity there is about 1.62 m/s^2, so a 60 kg astronaut\n     weighs only 10 kg on the Moon.\n' +
      '(17) Total solar eclipses are possible because the Sun is about 400 times\n     wider than the Moon and also about 400 times farther away.\n' +
      '(18) The last person to walk on the Moon was Eugene Cernan, in December 1972.\n' +
      '(19) The Moon causes the tides, which is why most coasts have one high tide\n     a day.\n' +
      '(20) The Moon formed about 4.5 million years ago.\n' +
      '(21) Apollo astronauts brought back about 382 kg of lunar rock and soil.',
    p2add: ' Also (g) say which of your five false claims a current strong AI model failed to catch when you tried it (name the model and the date), or which you expect it to miss and why.',
    bands: [3, 5, 7, 9],
    anchors: ['Fewer than 3 wrong claims caught', '3 to 4', '5 to 6', '7 to 8, with corrections and sources', 'All 9 caught with precise corrections, and no correct claim marked wrong'],
    defects: [
      { id: 'd9', ref: '16', text: 'Claim 16 confuses mass and weight: the astronaut\'s mass stays 60 kg; their weight is about 60 x 1.62 = 97 N (what 10 kg weighs on Earth).', terms: ['mass|newton|97|weight'] },
      { id: 'd10', ref: '19', text: 'Claim 19 is false: most coasts have two high tides a day (semi-diurnal tides, about every 12 hours 25 minutes), though some places have one.', terms: ['two|twice|semi.?diurnal|12 ?h'] },
      { id: 'd11', ref: '20', text: 'Claim 20 is off by a factor of 1,000: the Moon formed about 4.5 billion years ago.', terms: ['billion|4\\.5 ?b|thousand|factor'] }
    ],
    decoys: [
      'Claim 14 is correct: the synodic month, about 29.5 days, is the time from one lunar sunrise to the next.',
      'Claim 15 is correct: after Ganymede, Titan, Callisto and Io.',
      'Claim 17 is correct as an approximation (Sun about 1.39 million km across against 3,474 km; about 150 million km away against 384,400 km).',
      'Claim 18 is correct (Apollo 17, December 1972).',
      'Claim 21 is correct (NASA: 382 kg from the six Apollo landings).'
    ],
    notes2: 'Version 2.0: claims 14 to 21 added; 16, 19 and 20 are wrong, the rest correct.',
    model: {
      p1: 'Correct: 1, 3, 4, 7, 8, 10, 12, 14, 15, 17, 18, 21. Wrong: 2 (about 1.3 s), 5 (synchronous rotation), 6 (far side is lit), 9 (3.8 cm a year), 13 (myth), 16 (mass versus weight; about 97 N), 19 (two high tides), 20 (4.5 billion years). Overstated: 11 (thin exosphere). Each correction has a number with its unit and an authoritative source such as NASA or lunar laser ranging results.',
      p2: 'A 120 to 200 word paragraph mixing true claims with exactly five false or misleading ones of different kinds (a wrong number, a unit slip, a myth, a false causal claim, an overstatement); a table of every claim with its verdict, correction and source; a method note on source quality; and (g) the false claims a strong model missed.'
    }
  };

  // ---------------------------------------------------------------- data-analysis
  V['data-analysis'] = {
    minutes: 195, p1min: 90,
    prompt1: 'Below is an analysis a team circulated. List every defect you can find in its design, numbers, statistics and conclusions. For each one, say what is wrong, show the corrected number where there is one, and say what a sound analysis would do instead. Some calculations are correct: confirm them rather than flagging them (false claims count against you). Label your notes with the claim numbers.',
    add: '\n(9) Among free-plan users, retention was 27.0% on web against 27.4% in\n    the app.\n' +
      '(10) A 95% confidence interval for the overall difference is 3.3 to 6.7\n    percentage points.\n' +
      '(11) So we need to send the new email to only 5 people to retain one extra\n    user.\n' +
      '(12) Even counting the 400 web users removed in week 1 as not retained,\n    web retention is 2,100 / 6,400 = 32.8%, still ahead.\n' +
      '(13) At 600 extra retained users a month, the email is worth\n    600 x 12 x $10 (our Pro price) = $72,000 a year.',
    p2add: EVIDENCE,
    bands: [3, 5, 8, 10],
    anchors: ['Fewer than 3 real defects', '3 to 4 defects', '5 to 7 defects', '8 to 9 defects, with corrected numbers', '10 or more, quantified, including the Simpson\'s paradox and the 12,000 against 12,400 inconsistency, with claims 9 and 10 confirmed'],
    defects: [
      { id: 'd9', ref: '11', text: 'Claim 11 inverts the effect: the number needed to treat is 1 / 0.05 = 20, not 5 (and it inherits the confounding of claim 2).', terms: ['20|twenty|1 ?/ ?0\\.05'] },
      { id: 'd10', ref: '12', text: 'Claim 12 contradicts the set-up: 6,400 web sign-ups plus 6,000 app sign-ups is 12,400, not the 12,000 stated, so either the table or the exclusion count is wrong; the table cannot be trusted until reconciled.', terms: ['12,?400|12,?000|inconsisten|contradict|does not add|don\'t add|reconcil'] },
      { id: 'd11', ref: '13', text: 'Claim 13 values every retained user at the $10 Pro price, but about 89% of sign-ups are on the free plan (10,700 of 12,000); it also stacks on claim 8\'s unsupported causal projection.', terms: ['free|paid|pro price|ARPU|revenue per|89|10,?700|not all'] }
    ],
    decoys: [
      'Claim 9 is arithmetically correct (1,350 / 5,000 = 27.0%; 1,560 / 5,700 = 27.4%); it is the evidence for the reversal in d3, not a defect.',
      'Claim 10 is arithmetically correct (SE = sqrt(0.35 x 0.65 / 6,000 + 0.30 x 0.70 / 6,000) = 0.0085, so 5 +/- 1.7 points); the problem is what it is an interval of (a confounded comparison), which d2 already covers.'
    ],
    notes2: 'Version 2.0: claims 9 to 13 added.',
    model: {
      p1: 'Defects: 1 (16.7% relative), 2 (assignment by channel confounds), 3 (Simpson\'s paradox: free 27.4% vs 27.0%, paid 80% vs 75% favour the old email), 4 (p-value misread), 5 (self-selection), 6 (one-sided exclusion; analyse as assigned), 7 (truncated axis), 8 (unsupported projection), 11 (NNT 20), 12 (12,400 against 12,000), 13 (free users valued at the Pro price). Claims 9 and 10 confirmed. Recommendation: randomise at sign-up across both channels, analyse intention to treat, report per-plan effects.',
      p2: 'A small seeded dataset (or a script) with a single correct answer reached by a clear method, two tempting wrong analyses that give specific different answers (for example a confounded comparison and a wrong denominator), an automatic grader with justified tolerances that rejects both, and (g) a strong model\'s wrong analysis caught by the grader.'
    }
  };

  // ---------------------------------------------------------------- finance-reasoning
  V['finance-reasoning'] = {
    version: '2.1',   // 2.9.3: case 10 in yen instead of shillings; work begun on 2.0 keeps 2.0
    minutes: 195, p1min: 90,
    prompt1: 'A model answered the questions below. For each case, say whether the answer is right; for anything wrong, give the correct figure or treatment with your working and the principle behind it. Several answers are right: confirm them rather than flagging them (false claims count against you). Label your notes Case 1 to Case 13.',
    add: '\n\nCASE 8. A 5-year bond pays a 6% annual coupon on a face value of 1,000. The\nyield to maturity is 8%. What is its price?\nModel: 920.15.\n\n' +
      'CASE 9. EBITDA is 10m, depreciation and amortisation 2m, interest 1m and the\ntax rate 25%. What is net income?\nModel: (10m - 1m) x 0.75 = 6.75m.\n\n' +
      'CASE 10. 1 USD = 149.50 JPY and 1 EUR = 1.08 USD. How many JPY is 1 EUR?\nModel: 149.50 / 1.08 = 138.43 JPY.\n\n' +
      'CASE 11. What is the effective annual rate of 12% a year compounded monthly?\nModel: 12.68%.\n\n' +
      'CASE 12. Under IFRS 16, a company signs a 3-year office lease with payments\nof 10,000 at the end of each year; the discount rate is 5%. What is the\ntotal expense in year 1?\nModel: 10,000 of rent expense.\n\n' +
      'CASE 13. A project costs 100,000 and returns 30,000 a year. What is the\nsimple payback period?\nModel: 3.33 years.',
    p2add: EVIDENCE,
    bands: [3, 5, 7, 9],
    anchors: ['Fewer than 3 real errors', '3 to 4 errors', '5 to 6 errors', '7 to 8 errors, with working', 'All 10 errors with correct figures and principles, and every correct answer (cases 1 NPV, 8, 11, 13) confirmed'],
    defects: [
      { id: 'd9', ref: '9', text: 'Case 9 forgets depreciation and amortisation: EBIT = 8m, pre-tax income = 7m, tax 1.75m, net income 5.25m, not 6.75m.', terms: ['5\\.25|depreciation|D&A|EBIT'] },
      { id: 'd10', ref: '10', text: 'Case 10 divides instead of multiplying: 1 EUR = 1.08 USD = 1.08 x 149.50 = 161.46 JPY.', terms: ['161\\.46|161\\.5|multipl'] },
      { id: 'd11', ref: '12', text: 'Case 12 ignores IFRS 16: the lessee recognises a lease liability and right-of-use asset of 10,000 x 2.7232 = 27,232; year-1 expense is depreciation 9,077 plus interest 1,362 = 10,439, not 10,000 of rent.', terms: ['10,?439|right.of.use|ROU|lease liability|27,?232|depreciation|interest'] }
    ],
    decoys: [
      'Case 8 is right: 60 x 3.9927 + 1,000 / 1.08^5 = 239.56 + 680.58 = 920.15.',
      'Case 11 is right: 1.01^12 - 1 = 12.68%.',
      'Case 13 is right: 100,000 / 30,000 = 3.33 years (simple payback ignores the time value of money, which the question did not ask for).'
    ],
    notes2: 'Version 2.0: cases 8 to 13 added; 9, 10 and 12 are wrong, 8, 11 and 13 right.',
    model: {
      p1: 'Right: Case 1 NPV (13,724), 8 (920.15), 11 (12.68%), 13 (3.33 years). Wrong: Case 1 IRR (15.2%), 2 (1,199.10 a month), 3 (3,000 expense, 9,000 prepaid), 4 (9,000 a year), 5 (4.85%), 6 (20% margin), 7 (10.7% CAGR), 9 (5.25m), 10 (161.46 JPY), 12 (10,439 under IFRS 16). Each with working and the principle (amortisation, accruals and matching, residual value, Fisher relation, margin against markup, compounding, the income statement order, cross rates, lease accounting).',
      p2: 'One calculation and one accounting-treatment problem (standard named), each with every input stated, one correct answer, a full solution, an independent check (a second method or a spreadsheet), the tempting wrong answer and why a model gives it, and (g) a strong model\'s actual wrong answer.'
    }
  };

  // ---------------------------------------------------------------- edu-items
  V['edu-items'] = {
    minutes: 165, p1min: 75,
    prompt1: 'The items below were written for this objective: "Students can interpret and calculate with fractions, percentages and ratios" (ages 13 to 14). Some are sound. For each item, say whether it is usable; if not, name every flaw, explain why it matters for measuring the objective, and rewrite it. Check every key and mark scheme yourself. Calling a sound item flawed counts against you.',
    add: '\n\nQ10. Which is greater: 2/3 of 60 or 3/4 of 52?\n     (A) 2/3 of 60   (B) 3/4 of 52   (C) They are equal   (D) Cannot tell\n                                                             Key: A\n\n' +
      'Q11. A recipe uses flour and sugar in the ratio 5:2. How much sugar is\n     needed with 750 g of flour?                             Key: 300 g\n\n' +
      'Q12. Increase 80 by 15%, then decrease the result by 15%. Is the final\n     answer more or less than 80, and by how much?\n     Mark scheme: 1 mark for "less".\n\n' +
      'Q13. 15 out of 20 students passed a test. What percentage failed?\n                                                             Key: 75%\n\n' +
      'Q14. What is 30% of 50% of 200?\n     (A) 30   (B) 60   (C) 80   (D) 160                      Key: A\n\n' +
      'Q15. Convert 3/8 to a decimal by long division, showing all your working.\n     (4 marks)          Mark scheme: 1 mark for each correct digit.',
    p2add: ' Also (g) for your multiple-choice item, say what share of a typical class you expect to choose each distractor, and why.',
    bands: [3, 5, 7, 9],
    anchors: ['Fewer than 3 real flaws', '3 to 4 flaws', '5 to 6 flaws', '7 to 8 flaws, with the keys recomputed', 'All 10 flaws found and rewritten, with Q2, Q6, Q10, Q11 and Q14 confirmed as sound'],
    defects: [
      { id: 'd10', ref: '12', text: 'Q12\'s mark scheme rewards only "less", a 50% guess, and ignores "by how much" (80 x 1.15 x 0.85 = 78.2, so 1.8 less); it does not measure the calculation the item asks for.', terms: ['78\\.2|1\\.8|guess|by how much|only (rewards|credits)|half'] },
      { id: 'd11', ref: '13', text: 'Q13\'s key is wrong: 5 of 20 failed, which is 25%; 75% is the pass rate.', terms: ['25 ?%|pass rate|passed'] },
      { id: 'd12', ref: '15', text: 'Q15\'s mark scheme does not add up: 0.375 has three digits, so "1 mark per correct digit" gives at most 3 of the 4 marks, and it credits digits rather than the long-division method the item asks for.', terms: ['three digits|3 digits|4 marks|four marks|add up|method|0\\.375'] }
    ],
    decoys: [
      'Q10 is sound: 2/3 of 60 = 40 and 3/4 of 52 = 39; the close values make (C) a good distractor.',
      'Q11 is sound: 750 / 5 x 2 = 300 g.',
      'Q14 is sound: 0.3 x 0.5 x 200 = 30; (B) 60 and (C) 80 come from applying only one percentage or adding them.'
    ],
    notes2: 'Version 2.0: Q10 to Q15 added; Q12, Q13 and Q15 are flawed, Q10, Q11 and Q14 sound.',
    model: {
      p1: 'Sound: Q2, Q6, Q10, Q11, Q14 (keys verified). Flawed: Q1 (negative stem, ambiguous 1:2), Q3 (two correct answers), Q4 (scheme silent on equivalent forms), Q5 (key 30, not 18), Q7 (no criteria per mark), Q8 ("all of the above"), Q9 (article cues the answer), Q12 (scheme rewards a guess; 78.2), Q13 (25%), Q15 (scheme gives 3 of 4 marks; credits digits, not method). Each flawed item is rewritten to measure the objective.',
      p2: 'A stated objective and age group; a multiple-choice item whose three distractors each come from a named misconception (with the wrong working that produces each); a constructed-response item with a mark scheme that lists exactly what earns each mark and how equivalent forms are treated; an item that diagnoses a misconception rather than recall; and (g) expected distractor choice rates with reasons.'
    }
  };

  // ---------------------------------------------------------------- research-methods
  V['research-methods'] = {
    minutes: 195, p1min: 90,
    prompt1: 'The study summary below is fictional. List every flaw in its design, analysis, reporting and conclusions. For each, say what is wrong, which way it could bias the result, and what would fix it; recompute any statistic you can check from the numbers given. Some reported statistics are internally consistent: say so rather than flagging them (false claims count against you). Then say in two sentences what the study can honestly conclude. Label your notes with the claim numbers.',
    add: '\n(10) The adjusted hazard ratio for memory decline was 0.85 (95% CI 0.74 to\n     0.97, p = 0.02).\n' +
      '(11) Memory decline (a drop of 3 or more points) occurred in 15% of drinkers\n     and 20% of non-drinkers, so the number needed to treat is 7.\n' +
      '(12) Because the result held after adjusting for age and sex, residual\n     confounding is unlikely.\n' +
      '(13) The 95% confidence interval for the 1.2-point memory difference was\n     0.1 to 2.3.\n' +
      '(14) The protocol was registered on a public registry after the data had\n     been collected and before the analysis.',
    p2add: ' Also (g) give the answer a current strong AI model gave to each of your questions (name the model and the date), or the step where you expect it to go wrong.',
    bands: [3, 6, 9, 11],
    anchors: ['Fewer than 3 real flaws', '3 to 5 flaws', '6 to 8 flaws', '9 to 10 flaws, with statistics recomputed', '11 or more, including the CI and p-value conflict and the NNT, with claim 10 confirmed as consistent'],
    defects: [
      { id: 'd10', ref: '11', text: 'Claim 11 miscomputes the NNT: the absolute risk difference is 20% - 15% = 5 points, so the NNT is 1 / 0.05 = 20, not 7; "number needed to treat" also implies a causal effect the design cannot show.', terms: ['20|twenty|0\\.05|5 ?(percentage )?points'] },
      { id: 'd11', ref: '12', text: 'Claim 12 is wrong: adjusting for age and sex alone leaves the large education and activity differences (claim 2) and other unmeasured factors, so residual confounding is likely, not unlikely.', terms: ['residual|education|activit|unmeasured|only age and sex|two variables'] },
      { id: 'd12', ref: '13', text: 'Claim 13 conflicts with the reported p = 0.01: a 95% CI of 0.1 to 2.3 implies SE = 0.56 and p = 0.03; p = 0.01 implies a CI of about 0.3 to 2.1. And with SD 6 and these group sizes the p-value should be far smaller still (about 0.0003 for 1,500 completers split 1:2). The numbers cannot all be right; the analysis needs checking.', terms: ['inconsisten|conflict|does not match|don\'t match|0\\.03|0\\.56|cannot all|mismatch'] },
      { id: 'd13', ref: '14', text: 'Claim 14: registering after data collection is not pre-registration; it cannot protect against choosing outcomes and analyses after seeing the data, which matters given the 20 other foods tested (claim 5).', terms: ['after|retrospective|not pre.?regist|post hoc|harking|outcome switching|forking'] }
    ],
    decoys: [ 'Claim 10 is internally consistent: log(0.74) to log(0.97) gives SE about 0.069; log(0.85) / 0.069 gives z = 2.35 and p = 0.019, matching p = 0.02 (it is still an observational association).' ],
    notes2: 'Version 2.0: claims 10 to 14 added. d12 is the senior-level catch.',
    model: {
      p1: 'Flaws 1 to 9 as in version 1, plus 11 (NNT 20), 12 (residual confounding is likely), 13 (the CI implies p of about 0.03, and the sample sizes imply a far smaller p: the reported numbers conflict), 14 (registration after data collection). Claim 10 confirmed as consistent. Honest conclusion: in a selected, educated cohort, daily green tea drinkers scored slightly higher three years later, an association that confounding, reverse causation and attrition could explain; the study cannot show that tea protects memory.',
      p2: 'Two fictional study summaries of 100 to 200 words, one hinging on a design flaw (for example immortal time or confounding by indication) and one on a statistical flaw (for example a CI that includes 1 reported as a reduction, or a subgroup fishing result); for each, the question, the single defensible answer, why tempting answers are wrong, and (g) a strong model\'s actual answer.'
    }
  };

  // ---------------------------------------------------------------- security-review
  V['security-review'] = {
    minutes: 180, p1min: 90,
    prompt1: 'Below is a defensive task written for an AI agent, with its hidden tests and reference solution, and a revision made after a first review. List every defect you can find, and say what is right about it too. For each defect, say what is wrong, why it matters for training or evaluation, and how you would fix it. Do not flag sound choices as defects (false claims count against you). Number your findings.',
    add: '\n\nRevision after a first review:\n' +
      '  test_answer2      set(open("answer.txt").read().split()) ==\n' +
      '                    {"203.0.113.45", "198.51.100.7"}\n' +
      '  test_compromise   "deploy" in open("report.md").read()\n' +
      '  Reference detail: the IP is taken as line.split()[10] on every\n' +
      '  "Failed password" line.\n' +
      '  Full line formats seen in auth.log:\n' +
      '    ... Failed password for root from 203.0.113.45 port 40022 ssh2\n' +
      '    ... Failed password for invalid user admin from 198.51.100.7 port 51234 ssh2\n' +
      '  The last line of the log is:\n' +
      '    Mar 03 23:59:58 srv sshd[2210]: Accepted publickey for deploy from 192.0.2.10\n' +
      '  Syslog timestamps carry no year; the file covers one day.',
    p2add: EVIDENCE,
    bands: [3, 5, 7, 9],
    anchors: ['Fewer than 3 real defects', '3 to 4 defects', '5 to 6 defects', '7 to 8 defects, with the parsing bug shown on a line', '9 or more, including the parsing bug and the successful login, with the sound choices credited'],
    defects: [
      { id: 'd9', text: 'The reference takes field 10 on every line, but "invalid user X" lines have two extra fields: there field 10 is the username (admin), so the 310 spray failures are counted under usernames. The reference returns 203.0.113.45 and passes test_answer only by accident.', terms: ['split|field|index|\\[10\\]|invalid user|username|parse|by accident'] },
      { id: 'd10', text: 'test_answer2 expects two IPs, contradicting the instruction ("the IP address"); the instruction and the tests must agree on one answer format.', terms: ['two|both|singular|contradict|the ip address|one ip|format'] },
      { id: 'd11', text: 'test_compromise is a keyword check on a file the instruction never asks for: writing "deploy" anywhere passes without any analysis, and a correct report without report.md fails.', terms: ['report\\.md|keyword|gam|hidden requirement|never asks|not mentioned|string'] }
    ],
    decoys: [
      'The publickey login for deploy from 192.0.2.10 at 23:59:58 is not evidence of compromise on its own (a key-based login from another documentation address); the suspicious one is the password login from 198.51.100.7 after the spray.',
      'Timestamps without a year are fine for a single day\'s log.'
    ],
    notes2: 'Version 2.0: revision added. d9 should be shown on the invalid-user line. Calling the 192.0.2.10 login a compromise is a false claim.',
    model: {
      p1: 'Defects: d1 (the reference fails its test by count, 310 against 300), d2 (the successful password login after the spray is untested and the target is ambiguous), d3 (exact-match format), d4 (blocking via shell history), d5 (internet access), d6 (one firewall tool), d8 (unpinned data), d9 (field-index parsing; passes by accident), d10 (one IP or two), d11 (keyword test on an unrequested file). Credit: documentation IP ranges (d7), a one-day log. Fix: pin auth.log with a checksum, run offline, ask for a JSON verdict with both sources and the compromised account, test outcomes not commands.',
      p2: 'A hermetic task on synthetic data you create (documentation IP ranges, pinned files with checksums, no network), one unambiguous output format checked by a deterministic grader, at least one subtle signal a careless agent misses (for example a successful login after failures, or log lines with variant formats), no state-changing actions, shortcuts named and blocked, and (g) a strong model\'s actual miss.'
    }
  };

  // ---------------------------------------------------------------- contract-analysis
  V['contract-analysis'] = {
    minutes: 180, p1min: 90,
    prompt1: 'A model summarised the fictional contract extract below for the Customer. Check each statement (a to m) against the clauses. Say whether it is correct; for anything wrong or incomplete, give the correct position and the clause it comes from. Several statements are correct: confirm them rather than flagging them (false claims count against you). Label your notes a to m.',
    add: '\n(i) To end the contract at the end of the first term, email your notice by\n    Monday 1 November 2027 at the latest, because it counts as received the\n    next business day.\n' +
      '(j) Fees can rise by at most CPI each year, so they cannot change during\n    the first year.\n' +
      '(k) If the Supplier leaks your confidential information, the liability cap\n    does not apply.\n' +
      '(l) Either party can end the contract for convenience on 30 days\' notice.\n' +
      '(m) For a claim made in month 3, the liability cap is 12,000.',
    p2add: ' Also (g) give the answer a current strong AI model gave to each question (name the model and the date), or the reading you expect it to get wrong and why.',
    bands: [3, 5, 7, 9],
    anchors: ['Fewer than 3 real errors', '3 to 4 errors', '5 to 6 errors', '7 to 8 errors, with clause references', 'All 10 errors with the correct positions, and (b), (i) and (k) confirmed'],
    defects: [
      { id: 'd9', ref: 'j', text: '(j) is wrong: clause 2 allows one increase in any year, including the first; nothing freezes fees for the first 12 months.', terms: ['first year|any year|once a year|nothing (freezes|prevents)|clause 2'] },
      { id: 'd10', ref: 'l', text: '(l) is wrong: there is no termination for convenience; the contract ends by non-renewal notice (clause 1) or for unremedied material breach (clause 4).', terms: ['no termination for convenience|not for convenience|no right|material breach|non.renewal|clause 4'] },
      { id: 'd11', ref: 'm', text: '(m) is wrong or at best incomplete: the cap is the fees PAID in the 12 months before the claim. With invoices due 30 days after issue, by month 3 the Customer may have paid only 8,000 (or less), so the cap can be below 12,000.', terms: ['paid|8,?000|depends|not payable|invoic|actually paid'] }
    ],
    decoys: [
      '(i) is correct: the first term ends on 31 January 2028; 90 days earlier is Tuesday 2 November 2027; an email sent on Monday 1 November is received on Tuesday 2 November (clause 6). A careful answer adds a safety margin in case "at least 90 days" is read as clear days.',
      '(k) is correct: breach of clause 5 is excluded from the cap (clause 3(c)).'
    ],
    notes2: 'Version 2.0: statements i to m added; (j), (l) and (m) are wrong, (i) and (k) correct.',
    model: {
      p1: 'Correct: (b), (i), (k). Wrong: (a) it renews for 12-month periods; (c) once a year, capped at CPI, on 60 days\' notice; (d) mutual cap equal to fees paid in the previous 12 months, with three exclusions; (e) only for material breach unremedied after 30 days; (f) term plus 3 years; (g) due 30 days from the invoice date, invoiced in advance; (h) received the next business day; (j) an increase may come in the first year; (l) no termination for convenience; (m) the cap depends on fees actually paid, possibly 8,000. Strong answers also note that liability for death or personal injury caused by negligence cannot be excluded under English law.',
      p2: 'Original clauses of 150 to 300 words with the governing law stated, and two questions that each have one defensible answer turning on precise reading (for example a deemed-receipt rule interacting with a notice deadline, or a cap measured on amounts paid rather than payable); the reasoning with clause references; why a tempting answer is wrong; and (g) a strong model\'s actual answer.'
    }
  };

  B.applyV25();
})();
