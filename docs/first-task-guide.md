# The first-task guide (Cupel 2.11): how it works

`/first-task` is a public page for experts, for both kinds of task. The two task guides hold the rules; this page holds the way through: what makes
a task too easy, five questions to settle before building, eight steps (each with when to move on), what to do with a returned task, where to ask,
and a last check. `build.py` writes it (`first_task_page`), with the pay and the bars filled in from both live rules (`/api/secure/rule`,
`/api/intake/rule`).

What leads to it: the first row of a member's Overview until a first Science or Secure systems task of theirs is accepted, both task tabs and their
idea checks, Support, and the two task guides.

## Keeping it true
"What makes a task too easy" comes from Cupel's own runs. When a new run teaches something, change it here and in the "too easy" rules of the idea
reader (`server/idea-review.mjs`) together, so an idea is not praised for what the page warns about. Write the lesson in general words: never
describe a person's task, not even a returned one.

## The brief is the expert's own
DeepSeek's reviews of both kinds of task say what is wrong with instruction.md and never offer wording for it, not even as an example.
