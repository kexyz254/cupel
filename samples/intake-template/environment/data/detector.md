# Detector log of a decaying source

`counts.csv` lists consecutive counting windows: the start time `t_start_s` of each window (seconds after the first), its live length
`live_window_s` and the number of `counts` recorded.

Model. The true rate at time t is r(t) = A0 · exp(−ln 2 · t / T½) + B, with the source's initial rate A0 and the constant background B
(counts per second). The detector is non-paralysable with dead time τ = 2.0 × 10⁻⁴ s, so a true rate r is recorded as r / (1 + r τ).
The expected count of a window that starts at t and lasts Δt is μ = Δt · r_m / (1 + r_m τ), with r_m = r(t + Δt / 2). Counts are Poisson.

The answer is the maximum-likelihood (T½, A0, B) of this model over all windows.

## Output

`/app/result.json`: one JSON object with exactly the keys `half_life_s`, `initial_rate_cps` and `background_cps`, each a finite JSON
number. `/app/METHODS.md`: your methods, checks and limitations (at least 200 bytes).
