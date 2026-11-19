// Cupel 2.7 Task Check: the built-in examples on getcupel.com/check. Each is a realistic item with the kind of flaw a Cupel audit
// finds. Their reports are made once (per checker version) and then shown to everyone who clicks the example, so they cost nothing more.
// The text lives here on the server: a visitor sends only the example's id, never its content.
export const CHECK_EXAMPLES = {
  'median-tests': {
    title: 'Coding task: median of a list',
    kind: 'coding',
    statement: 'Implement `median(nums: list[int]) -> float` in median.py. It returns the median of the numbers in `nums`.\n\nExample: median([3, 1, 2]) returns 2.',
    tests: 'from median import median\n\ndef test_basic():\n    assert median([3, 1, 2]) == 2\n\ndef test_sorted():\n    assert median([1, 2, 3, 4, 5]) == 3\n\ndef test_negative():\n    assert median([-5, -1, -3]) == -3',
    solution: 'def median(nums):\n    nums = sorted(nums)\n    return nums[len(nums) // 2]',
  },
  'price-eval': {
    title: 'Eval question: a price change',
    kind: 'eval',
    statement: 'A shop raises the price of a jacket by 20%, then a month later lowers the new price by 20%. By what percentage has the price changed overall? Answer with a single percentage.',
    tests: 'Expected answer: 0%\nGrading: exact string match after trimming spaces.',
  },
  'support-rubric': {
    title: 'Rubric: grading a support reply',
    kind: 'rubric',
    statement: 'Grade a chatbot\'s reply to a customer who asks how to get a refund for a damaged order. Give a score out of 100.',
    rubric: 'Helpful (30 points): the reply is helpful to the customer.\nAnswers the question (30 points): the reply addresses what the customer asked.\nGood tone (20 points): the tone is good.\nNo mistakes (20 points): the reply has no mistakes.',
  },
  'repo-env': {
    title: 'RL environment: fix the failing tests',
    kind: 'coding',
    statement: 'You are in a Python repository at /workspace (a small date-parsing library). Some tests in /workspace/tests are failing. Fix the library so that all tests pass. You can run any shell command. The episode ends when you call submit().',
    tests: 'Reward: 1 if `pytest /workspace/tests -q` exits with code 0 after submit(), else 0.',
    notes: 'Docker image python:3.12-slim with internet access. pytest is installed. The repository has 14 tests; 5 fail at the start.',
  },
};
