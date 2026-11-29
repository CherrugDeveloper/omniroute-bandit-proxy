#!/usr/bin/env bash
# ============================================================
# free-port-emergency.sh - Emergenza: libera porta 8080
# Da usare SOLO in caso di conflitto bloccante
# ============================================================
# Uso:
#   ./scripts/free-port-emergency.sh
#   ./scripts/free-port-emergency.sh --dry-run    # Verifica senza azioni
#   ./scripts/free-port-emergency.sh --timeout N  # Timeout (default: 30)
# ============================================================

set -euo pipefail

# Configuration
SERVICE="omniroute-bandit-proxy.service"
HOST="127.0.0.1"
PORT="8080"
TIMEOUT=30
DRY_RUN=false

# Determine if we need sudo (non-root user)
NEED_SUDO=false
if [ "$(id -u)" -ne 0 ]; then
  NEED_SUDO=true
fi

# ============================================================
# Utility Functions
# ============================================================

# Color codes for output
RED='\033[31m'
GREEN='\033[32m'
YELLOW='\033[33m'
BLUE='\033[34m'
NC='\033[0m' # No Color

# Logging function with timestamp and levels
log() {
  local level="$1"
  shift
  local message="$*"
  local timestamp
  timestamp=$(date '+%Y-%m-%d %H:%M:%S')
  local color=""

  case "$level" in
    ERROR)   color="$RED" ;;
    WARN)    color="$YELLOW" ;;
    SUCCESS) color="$GREEN" ;;
    INFO)    color="$BLUE" ;;
    *)       color="$NC" ;;
  esac

  printf "${color}[%s] [%s] %s${NC}\n" "$timestamp" "$level" "$message"
}

run_systemctl() {
  if [ "$NEED_SUDO" = true ]; then
    if systemctl --user "$@" 2>/dev/null; then
      return 0
    elif sudo systemctl "$@" 2>/dev/null; then
      return 0
    fi
  else
    if systemctl "$@" 2>/dev/null; then
      return 0
    fi
  fi
  return 1
}

# ============================================================
# Main Function
# ============================================================

emergency_port_free() {
  log WARN "EMERGENZA: Liberazione porta ${PORT}"
  echo "─────────────────────────────────────────"

  # Dry-run mode: just check status
  if [ "$DRY_RUN" = true ]; then
    log INFO "[DRY-RUN] Verifica condizioni di emergenza..."

    # Check if anything is listening on port
    if command -v nc >/dev/null 2>&1; then
      if nc -z -w1 "$HOST" "$PORT" 2>/dev/null; then
        log WARN "Porta $PORT attualmente in uso"
      else
        log SUCCESS "Porta $PORT libera"
      fi
    elif command -v ss >/dev/null 2>&1; then
      if ss -tuln "sport = :${PORT}" 2>/dev/null | grep -q ":${PORT}"; then
        log WARN "Porta $PORT attualmente in uso (rilevata via ss)"
      else
        log SUCCESS "Porta $PORT libera"
      fi
    fi

    log INFO "[DRY-RUN] Condizioni verificate"
    return 0
  fi

  # 1. Trova processi sulla porta
  log INFO "Ricerca processi su porta ${PORT}..."
  local PROCESSES=""

  if command -v lsof >/dev/null 2>&1; then
    PROCESSES=$(lsof -i :${PORT} -t 2>/dev/null || true)
  elif command -v ss >/dev/null 2>&1; then
    PROCESSES=$(ss -ltnp "sport = :${PORT}" 2>/dev/null | grep -o 'pid=[0-9]*' | cut -d= -f2 | tr '\n' ' ' || true)
  else
    log WARN "Nessuno strumento disponibile per rilevare processi"
  fi

  if [ -z "${PROCESSES:-}" ]; then
    log SUCCESS "Nessun processo trovato su porta ${PORT}"
  else
    # Trim trailing space
    PROCESSES="${PROCESSES%" "}"
    if [ -n "$PROCESSES" ]; then
      log WARN "PID rilevati: ${PROCESSES}"

      # 2. Verifica se è il servizio systemd
      if run_systemctl is-active --quiet "$SERVICE" 2>/dev/null; then
        log INFO "Servizio systemd attivo, si tenta stop graceful..."
        run_systemctl stop "$SERVICE" || true
        sleep 3
      fi

      # 3. Kill forzato processi individuati
      for pid in $PROCESSES; do
        if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
          log INFO "Terminazione PID ${pid}..."
          kill -TERM "$pid" 2>/dev/null || true
          sleep 2
          if kill -0 "$pid" 2>/dev/null; then
            log WARN "SIGKILL su PID ${pid}..."
            kill -KILL "$pid" 2>/dev/null || true
            sleep 1
          fi
          log SUCCESS "PID ${pid} terminato"
        fi
      done
    fi
  fi

  # 4. Verifica liberazione
  log INFO "Verifica liberazione porta..."
  local elapsed=0
  while [ $elapsed -lt $TIMEOUT ]; do
    if command -v nc >/dev/null 2>&1; then
      if ! nc -z -w1 "$HOST" "$PORT" 2>/dev/null; then
        log SUCCESS "Porta ${PORT} libera"
        exit 0
      fi
    fi
    if command -v ss >/dev/null 2>&1; then
      if ! ss -tuln "sport = :${PORT}" 2>/dev/null | grep -q ":${PORT}"; then
        log SUCCESS "Porta ${PORT} libera"
        exit 0
      fi
    fi
    sleep 1
    elapsed=$((elapsed + 1))
  done

  # Timeout: try additional node process killing
  log WARN "Porta ${PORT} ancora occupata dopo ${TIMEOUT}s"
  log INFO "Prova kill su processi node..."
  pkill -f "node.*src/index.mjs" 2>/dev/null || true
  pkill -f "omniroute-bandit-proxy" 2>/dev/null || true
  sleep 2

  # Final verification
  if command -v nc >/dev/null 2>&1; then
    if ! nc -z -w1 "$HOST" "$PORT" 2>/dev/null; then
      log SUCCESS "Porta ${PORT} liberata"
      exit 0
    fi
  fi

  log ERROR "ATTENZIONE: Verifica manuale richiesta"
  log INFO "  sudo lsof -i :${PORT}"
  log INFO "  sudo netstat -tulpn | grep :${PORT}"
  exit 1
}

# ============================================================
# Signal Handler
# ============================================================

cleanup() {
  log WARN "Interruzione ricevuta, pulizia in corso..."
  exit 130
}

trap cleanup SIGINT SIGTERM

# ============================================================
# Argument Parsing
# ============================================================

usage() {
  cat << EOF
Uso: $0 [opzioni]

Opzioni:
  (nessuna)         Liberazione porta di emergenza
  --dry-run         Verifica condizioni senza azioni
  --timeout N       Timeout N secondi (default: $TIMEOUT)
  -h, --help        Mostra questo aiuto

EOF
  exit 0
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    --timeout)
      if [ -n "${2:-}" ]; then
        TIMEOUT="$2"
        shift 2
      else
        log ERROR "Opzione --timeout richiede un valore"
        exit 1
      fi
      ;;
    -h|--help)
      usage
      ;;
    *)
      log ERROR "Opzione sconosciuta: $1"
      usage
      ;;
  esac
done

# ============================================================
# Main Execution
# ============================================================

emergency_port_free