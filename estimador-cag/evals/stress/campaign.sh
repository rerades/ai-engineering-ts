#!/bin/sh
# La campaña del stress test, en trozos de ~1 h que se lanzan uno detrás de otro (nunca a la vez: la concurrencia
# infla la latencia que se mide). Cada trozo deja evals/stress/runs/<trozo>.csv y su .calls.jsonl; merge junta todos.
#
#   sh evals/stress/campaign.sh base-101-a     # un trozo
#   sh evals/stress/campaign.sh merge          # results.csv + results.calls.jsonl
#
# Tamaño (del piloto: CV de la latencia del primer turno, 35 % de semianchura con n=6): 4 repeticiones dan n=20
# primeros turnos por celda, semianchura ≈ 20 %, suficiente para separar efectos de 1,5×. ±10 % pediría ~15
# repeticiones (unos 20 USD y 35 h), fuera del tope de 15 USD. Tope por trozo: 1,5 USD (9 trozos < 15 USD).
set -eu
cd "$(dirname "$0")/../.."
mkdir -p evals/stress/runs
# En un sandbox con proxy, el fetch de Node solo sale por él con esta variable; fuera de él no cambia nada.
export NODE_USE_ENV_PROXY=1
COMMON="--max-usd 1.5 --latency-budget-ms 4000 --cost-budget-usd 0.01"

run() { # trozo, semilla, escenarios, longitudes, tamaños, ráfagas
  node --env-file=.env evals/stress/run.ts $COMMON --seed "$2" --repeats 1 --scenarios "$3" --lengths "$4" \
    --attachment-sizes "$5" --burst "$6" --output "evals/stress/runs/$1.csv" > "evals/stress/runs/$1.log" 2>&1
}

case "$1" in
  base-*-a) run "$1" "$(echo "$1" | cut -d- -f2)" growing,pivot 1,3,6,10,20 0,5,20,50,100 1,2,4,8,16 ;;
  base-*-b) run "$1" "$(echo "$1" | cut -d- -f2)" contradiction 1,3,6,10,20 0,5,20,50,100 "" ;;
  # Brazo de control: sin memoria visible, donde la memoria importa (sesiones largas, sin adjunto).
  ablation) MEMORY_ABLATION=window_only node --env-file=.env evals/stress/run.ts $COMMON --seed 201 --repeats 4 \
    --scenarios growing,contradiction-plain --lengths 6,10,20 --attachment-sizes 0 --burst "" \
    --output evals/stress/runs/ablation.csv > evals/stress/runs/ablation.log 2>&1 ;;
  merge)
    first=$(ls evals/stress/runs/*.csv | head -1)
    head -1 "$first" > evals/stress/results.csv
    for f in evals/stress/runs/*.csv; do tail -n +2 "$f" >> evals/stress/results.csv; done
    cat evals/stress/runs/*.calls.jsonl > evals/stress/results.calls.jsonl
    wc -l evals/stress/results.csv evals/stress/results.calls.jsonl ;;
  *) echo "trozo desconocido: $1" >&2; exit 2 ;;
esac
