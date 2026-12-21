# Local validation

Each run: a fresh /app holding only environment/data, the folder under test at /solution, its solve.sh, then the unmodified
tests/test.sh in a separate container with no network.

| Run | Reward | Tests passed |
|---|---:|---:|
| oracle (solution/) | 1 | 5 of 5 |
| nop (nothing written) | 0 | 0 of 5 |
| solution/controls/shortcut | 0 | 2 of 5 |
| solution/controls/near-copy | 0 | 2 of 5 |
| solution/controls/perturbed | 0 | 4 of 5 |

Replace this table with your own task's runs, and give the command behind each.
