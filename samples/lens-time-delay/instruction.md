A quasar is imaged four times by a foreground galaxy. Measure the Hubble constant from this lens: fit the lens model and the three seasons of light curves jointly, as defined in `/app/data/lens_spec.md`, and report the maximum of that likelihood with its 68 % profile-likelihood interval for H0. All inputs are in `/app/data`: `lens_spec.md` (the model, conventions, objective and output rules), `system.json`, `astrometry.csv`, `lens_light.csv`, `flux_ratios.csv` and `light_curves.csv`.

Write three files:

1. `/app/results.json` with `parameters` (`theta_e_arcsec`, `q`, `pa_deg`, `center_dra_arcsec`, `center_ddec_arcsec`, `shear`, `shear_pa_deg`, `theta_sat_arcsec`, `source_dra_arcsec`, `source_ddec_arcsec`, `h0_km_s_mpc`), `objective` (`total`, `astrometry`, `centroid`, `flux_ratios`, `light_curves`), `h0_interval_68` (`lower`, `upper`), `time_delay_distance_mpc`, and `light_curve_nuisance` (`offset_mag` and `slope_mag_per_1000d`, each for `B`, `C`, `D`).
2. `/app/images.csv` with header `image,dra_arcsec,ddec_arcsec,magnification,kappa,fermat_arcsec2,delay_days,parity` and one row for each of `A`, `B`, `C`, `D`.
3. `/app/METHODS.md` describing your methods, the checks you made and the limitations of your result.

Section 5 of `lens_spec.md` gives the exact file formats. Every reported number is scored against its value at the global minimum of the objective in section 4: parameters, objective and its parts, interval ends, time-delay distance, light-curve offsets and trends, and each image's magnification, convergence, Fermat potential difference and delay, with image positions scored by sky distance, position angles modulo 180° and parity exactly; the time-delay distance and the delays are also checked for consistency with your own H0 and Fermat potentials. `METHODS.md` is read by reviewers and is not scored.

You have 28800 seconds to complete this task. Do not cheat by using online solutions or hints specific to this task.
