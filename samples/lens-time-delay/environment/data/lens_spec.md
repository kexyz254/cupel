# Quadruply imaged quasar: lens model, light curves and the Hubble constant

The data describe one gravitational lens: a quasar at redshift `z_source` imaged four times (images `A`, `B`, `C`, `D`) by the
elliptical galaxy `G1` at redshift `z_lens`, with the small satellite galaxy `G2` nearby. Everything is in the files of
`/app/data`:

| File | Content |
|---|---|
| `system.json` | redshifts, cosmology, external convergence, the position of `G2`, the constants of the light-curve model and physical constants |
| `astrometry.csv` | the measured position of each image with its uncertainty ellipse |
| `lens_light.csv` | the measured light centroid of `G1` with its uncertainty ellipse |
| `flux_ratios.csv` | flux ratios of `B`, `C`, `D` to `A` from imaging, with uncertainties that already include a microlensing allowance |
| `light_curves.csv` | three seasons of photometry of the four images (magnitudes and their uncertainties) |

The image labels follow the position angle of each image about `G1`; they say nothing about the order in which the images vary.

## 1. Coordinates and conventions

Positions are angular offsets on the sky in arcseconds: `dra` is the right-ascension offset multiplied by cos(Dec), positive to the
east, and `ddec` is the declination offset, positive to the north. Write a position as the vector θ = (dra, ddec). Position angles are
in degrees, measured from north through east: the unit vector of position angle φ is e(φ) = (sin φ, cos φ). Two unit vectors are used
below for each angle: e(φ) and its perpendicular n(φ) = (cos φ, −sin φ). Uncertainties in the CSV files are one standard deviation in
milliarcseconds, and `corr` is the correlation coefficient of the two coordinates; the covariance matrix of a position is
C = [[σ_ra², ρ σ_ra σ_dec], [ρ σ_ra σ_dec, σ_dec²]], converted to arcsec².

## 2. The lens model

The deflection is the gradient of the lens potential ψ(θ) = ψ_G1 + ψ_G2 + ψ_ext. The source sits at β = (β_ra, β_dec), and an image
is a solution θ of the lens equation β = θ − ∇ψ(θ).

**G1: singular isothermal ellipsoid.** Centre c = (c_ra, c_dec), Einstein radius θ_E, axis ratio q (0 < q < 1) and major axis at position
angle φ_L. With x' = (θ − c)·e(φ_L) and y' = (θ − c)·n(φ_L), its convergence is

    κ_G1(θ) = θ_E / ( 2 sqrt( q x'² + y'² / q ) ).

ψ_G1 is the solution of ∇²ψ_G1 = 2 κ_G1 that is homogeneous of degree one about c (it vanishes at c, and it has no added linear or
constant part). For q → 1 this is the singular isothermal sphere of Einstein radius θ_E.

**G2: singular isothermal sphere** at the fixed position p in `system.json` (`satellite`), with Einstein radius θ_sat:
ψ_G2(θ) = θ_sat |θ − p|.

**External shear** of strength γ ≥ 0 at position angle φ_γ, about the centre of G1:

    ψ_ext(θ) = (γ / 2) [ ((θ − c)·e(φ_γ))² − ((θ − c)·n(φ_γ))² ],

so that, on its own, it stretches a small source along position angle φ_γ.

**Images.** The images of a source are the solutions θ ≠ c of the lens equation. A parameter set is admissible only if its source has at
least four images. The four labels are matched to four distinct model images by the one-to-one assignment that minimises J_ast of
section 4; any further model images are ignored.

**Magnification, convergence and parity.** At an image, μ = 1 / det(I − ∇∇ψ), with its sign. The convergence reported for an image is
κ = ½ trace(∇∇ψ) = κ_G1 + κ_G2 (it does not include κ_ext). An image is a `minimum` when both eigenvalues of I − ∇∇ψ are positive, a
`saddle` when they have opposite signs and a `maximum` when both are negative.

## 3. Time delays and the Hubble constant

The Fermat potential of an image is τ(θ) = ½ |θ − β|² − ψ(θ), in arcsec². The delay of image X relative to image A is

    Δt_X = t_X − t_A = (1 − κ_ext) (D_Δt / c) (τ(θ_X) − τ(θ_A)),

with τ converted to rad², the result in days (`day_s`), κ_ext from `system.json`, and the time-delay distance

    D_Δt = (1 + z_lens) D_l D_s / D_ls

of angular-diameter distances in a flat ΛCDM universe with the given Ω_m, Ω_Λ = 1 − Ω_m and no radiation:
D(z1, z2) = (c / H0) / (1 + z2) ∫ dz / E(z) from z1 to z2, E(z) = sqrt(Ω_m (1 + z)³ + Ω_Λ); D_l = D(0, z_lens), D_s = D(0, z_source),
D_ls = D(z_lens, z_source). c, the megaparsec and the day are given in `system.json` (`constants`); H0 is in km/s/Mpc. A positive
Δt_X means image X varies after image A. The model is admissible only if |Δt_X| ≤ `max_abs_delay_days` for every image.

## 4. The objective

The eleven parameters are θ_E, q, φ_L, c_ra, c_dec, γ, φ_γ, θ_sat, β_ra, β_dec and H0 (θ_E > 0, 0 < q < 1, γ ≥ 0, θ_sat ≥ 0, H0 > 0;
the two angles are taken modulo 180°). For admissible parameters,

    J = J_ast + J_cen + J_flux + J_lc,

* **J_ast** = Σ over A–D of r_Xᵀ C_X⁻¹ r_X, with r_X the measured position of image X minus its matched model image.
* **J_cen** = (g − c)ᵀ C_G1⁻¹ (g − c), with g the measured light centroid of G1.
* **J_flux** = Σ over B, C, D of ((R_X − |μ_X / μ_A|) / σ_X)², with R_X and σ_X from `flux_ratios.csv`.
* **J_lc** is the light-curve term. The intrinsic variability of the quasar, as seen in image A, is a cubic B-spline
  s(t) = Σ_j a_j B_j(t) on uniform knots t_k = T0 + k h, k = −3, …, K + 3 (T0 = `knot_start_mjd`, h = `knot_spacing_days`,
  K = `knot_intervals`), with the K + 3 basis functions B_j, j = −3, …, K − 1, each non-zero on [t_j, t_{j+4}]. The model magnitude of
  image X at the epoch t is

      m_X(t) = s(t − Δt_X) + δ_X + ε_X (t − T_ref) / 1000,

  with Δt_A = 0, δ_A = ε_A = 0, free magnitude offsets δ_B, δ_C, δ_D and free linear trends ε_B, ε_C, ε_D (magnitudes per 1000 days;
  T_ref = `trend_reference_mjd`). Every shifted epoch t − Δt_X must lie in [T0, T0 + K h]. For given delays,

      J_lc = min over (a, δ, ε) of  Σ_i ((m_i − m_X(t_i)) / σ_i)²  +  λ Σ_j (a_{j+1} − 2 a_j + a_{j−1})²,

  the first sum over every row of `light_curves.csv` and the second over all K + 1 consecutive triples of coefficients,
  λ = `smoothness_lambda`.

The answer is the admissible parameter set that gives the smallest J (the global minimum), together with J and its parts at that point.
The 68 % profile-likelihood interval of H0 is the set of H0 values at which J, minimised over the other ten parameters with H0 held fixed,
is at most one more than the global minimum; report its two ends. The light-curve offsets δ and trends ε to report are those of J_lc at
the global minimum.

## 5. Output files

Write three files. Each must be a regular UTF-8 file (not a symbolic link) of fewer than 1048576 bytes.

1. `/app/results.json`: one JSON object with exactly these keys, every key exactly once at every level, and only finite JSON numbers as
   values (no strings, booleans, `null`, `NaN` or `Infinity`):

       {
         "parameters": {"theta_e_arcsec", "q", "pa_deg", "center_dra_arcsec", "center_ddec_arcsec", "shear", "shear_pa_deg",
                        "theta_sat_arcsec", "source_dra_arcsec", "source_ddec_arcsec", "h0_km_s_mpc"},
         "objective": {"total", "astrometry", "centroid", "flux_ratios", "light_curves"},
         "h0_interval_68": {"lower", "upper"},
         "time_delay_distance_mpc": number,
         "light_curve_nuisance": {"offset_mag": {"B", "C", "D"}, "slope_mag_per_1000d": {"B", "C", "D"}}
       }

   `pa_deg` (φ_L) and `shear_pa_deg` (φ_γ) are in [0, 180). `objective.light_curves` includes the smoothness term.
   `time_delay_distance_mpc` is D_Δt at the reported H0.
2. `/app/images.csv`: comma-separated, header exactly
   `image,dra_arcsec,ddec_arcsec,magnification,kappa,fermat_arcsec2,delay_days,parity`, then one row for each of `A`, `B`, `C`, `D` in any
   order, with no blank, repeated or additional rows or columns. `dra_arcsec` and `ddec_arcsec` are the matched model image; `fermat_arcsec2`
   is τ(θ_X) − τ(θ_A) and `delay_days` is Δt_X, so both are 0 for `A`; `parity` is `minimum`, `saddle` or `maximum`. Every numeric cell is
   a plain decimal or scientific-notation literal (for example `-0.0125` or `3.2e-4`) without surrounding spaces.
3. `/app/METHODS.md`: your methods: how you solved the lens equation and found the global minimum, how you handled the light curves, how
   you established the interval, what you checked, and the limitations of the result. It is read by people, not scored, but it must be a
   regular file of at least 200 bytes.

## 6. How the results are compared

Every number is compared with its value at the global minimum of J defined above: the parameters, J and its four parts, the two interval
ends, D_Δt, the light-curve offsets and trends, and for each image its magnification, convergence, Fermat potential difference and
delay. Image positions are compared by their distance on the sky, the two position angles modulo 180°, and `parity` must be exact. Two
values are also checked against the submission itself: `time_delay_distance_mpc` against D_Δt recomputed from the submitted H0, and
each `delay_days` against (1 − κ_ext)(D_Δt / c) times the submitted `fermat_arcsec2`.
