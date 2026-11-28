#!/usr/bin/env python3
"""Totals of a proof run: python3 discovery/clearance-proof-2026-11/summarize.py discovery/clearance-proof-2026-11/run-1"""
import glob, json, sys
rows = {}
for path in sorted(glob.glob(sys.argv[1] + "/*.summary.json")):
    s = json.load(open(path))
    r = rows.setdefault(s["family"], {"cases": 0, "passed": 0, "failed": 0, "generatorErrors": 0, "apart": 0, "touching": 0, "overlap": 0, "constructed": 0, "exactSolves": 0, "maxErr": 0.0, "maxUlps": 0.0, "minGap": float("inf"), "maxGap": 0.0, "maxCoord": 0.0, "seconds": 0.0, "chunks": 0})
    for k in ("cases", "passed", "failed", "generatorErrors", "exactSolves", "seconds"): r[k] += s[k]
    for k in ("apart", "touching", "overlap"): r[k] += s["truth"][k]
    r["constructed"] += s["withConstructedTruth"]; r["chunks"] += 1
    r["maxErr"] = max(r["maxErr"], s["maxAbsErrorMm"]); r["maxUlps"] = max(r["maxUlps"], s["maxErrorUlps"])
    r["minGap"] = min(r["minGap"], s["smallestPositiveGapMm"] or float("inf")); r["maxGap"] = max(r["maxGap"], s["largestGapMm"]); r["maxCoord"] = max(r["maxCoord"], s["maxCoordinateMm"])
print("| family | pairs | failed | apart | touching | overlap | truth by construction | exact solves | max error mm | max error ulp | gaps mm | largest coordinate mm |")
print("|---|---|---|---|---|---|---|---|---|---|---|---|")
t = {"cases": 0, "failed": 0, "generatorErrors": 0, "apart": 0, "touching": 0, "overlap": 0, "constructed": 0, "exactSolves": 0, "seconds": 0.0}
for name, r in rows.items():
    print(f"| {name} | {r['cases']} | {r['failed'] + r['generatorErrors']} | {r['apart']} | {r['touching']} | {r['overlap']} | {r['constructed']} | {r['exactSolves']} | {r['maxErr']:.2e} | {r['maxUlps']:.2f} | {r['minGap']:.3g} to {r['maxGap']:.3g} | {r['maxCoord']:.3g} |")
    for k in t: t[k] += r[k]
print(f"| total | {t['cases']} | {t['failed'] + t['generatorErrors']} | {t['apart']} | {t['touching']} | {t['overlap']} | {t['constructed']} | {t['exactSolves']} | {max(r['maxErr'] for r in rows.values()):.2e} | {max(r['maxUlps'] for r in rows.values()):.2f} | | |")
print(f"\nchunks: {sum(r['chunks'] for r in rows.values())}, CPU seconds: {t['seconds']:.0f}")
