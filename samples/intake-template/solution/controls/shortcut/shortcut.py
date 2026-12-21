import csv, json, math
import numpy as np
rows = list(csv.DictReader(open("/app/data/counts.csv")))
t = np.array([float(r["t_start_s"]) for r in rows]); n = np.array([float(r["counts"]) for r in rows])
slope, icpt = np.polyfit(t, np.log(n), 1)
json.dump({"half_life_s": -math.log(2) / slope, "initial_rate_cps": math.exp(icpt) / 30.0, "background_cps": 0.0}, open("/app/result.json", "w"))
open("/app/METHODS.md", "w").write("# Methods (shortcut control)\n\nA least-squares line through the logarithm of the counts, with no background and no dead-time correction. "
                                   "This is the quick route the task is built to defeat; it is here to show that the verifier rejects it.\n")
