#!/bin/bash
# Script per monitorare lo stato dei container OmniRoute
CONTAINERS=("omniroute-a" "omniroute-b" "omniroute-c" "omniroute-d")

for container in "${CONTAINERS[@]}"; do
  status=$(docker inspect -f '{{.State.Running}}' "$container" 2>/dev/null)
  if [ "$status" == "true" ]; then
    echo "[OK] Container $container è attivo."
  else
    echo "[CRITICAL] Container $container non è attivo!"
  fi
done
