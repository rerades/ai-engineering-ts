---
name: cag-stress-test-runs
description: Use when running the estimador-cag CAG stress test.
category: dev-tooling
---

# estimador-cag CAG stress test

- Write REPORT.md and PREDICTIONS.md in Spanish. The user confirmed Spanish when asked; do not ask again.
- Run in this sandbox with `NODE_USE_ENV_PROXY=1 node --env-file=.env evals/stress/run.ts ...`. Without it every call fails with Connection error (see `node-fetch-sandbox-proxy`).
- Any run without `--dry-run` needs `--max-usd`. `--cost-budget-usd` is per turn only; there is no per-session cap.
- `run.ts` exits 1 when every row errors and prints `NINGÚN turno salió bien`. Partial failures print `N filas con error` plus the first error. Still read the error column before trusting the CSV.
- Predictions in `PREDICTIONS.md` are committed before the paid pilot. `report.ts` copies them into REPORT.md beside the observed numbers; never edit them after the run.
- Pilot grid used: `--scenarios growing --lengths 1,6 --attachment-sizes 0,20 --repeats 3 --burst 1,4 --seed 7`, about 70 turns under a $1 cap. Follow `paid-eval-run-preflight` for the rest.
