#!/usr/bin/env bash
# ============================================================
# restart-safe.sh - Riavvio sicuro del servizio omniroute-bandit-proxy
# VERSIONE DASHBOARD: Bypass completo systemd, riavvio diretto del processo Node.js
# 
# Questo script è progettato per essere chiamato direttamente dal dashboard
# tramite l'API /v1/scripts/execute, bypassando systemd che altrimenti
# ucciderebbe lo script con SIGKILL.
# ============================================================
# Uso:
#   ./scripts/restart-safe.sh                  # restart diretto + refresh dashboard
#   ./scripts/restart-safe.sh -f               # restart + follow logs
#   ./scripts/restart-safe.sh --no-refresh     # restart senza refresh browser
#   ./scripts/restart-safe.sh -n               # alias per --no-refresh
#   ./scripts/restart-safe.sh --dry-run        # verifica senza restart
#   ./scripts/restart-safe.sh --timeout N     # timeout N secondi
#   ./scripts/restart-safe.sh --verbose       # output dettagliato
#   ./scripts/restart-safe.sh --help          # mostra questo aiuto
# ============================================================

set -euo pipefail

# Configuration
SERVICE_NAME="omniroute-bandit-proxy"
HOST="127.0.0.1"
PORT="8080"
DASHBOARD_URL="http://127.0.0.1:8080/dashboard"
WORK_DIR="/home/marco/Workspace_vscode/omniroute-bandit-proxy"
PID_FILE="${WORK_DIR}/.omniroute-daemon.pid"
LOG_FILE="${WORK_DIR}/omniroute-daemon.log"
NO_REFRESH=false
DRY_RUN=false
VERBOSE=false
TIMEOUT=60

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

  if [ "$VERBOSE" = true ] || [ "$level" != "DEBUG" ]; then
    printf "${color}[%s] [%s] %s${NC}\n" "$timestamp" "$level" "$message"
  fi
}

# Error handler
error_exit() {
  local message="$1"
  log ERROR "$message"
  exit 1
}

# ============================================================
# Port Management Functions
# ============================================================

free_port_immediately() {
  log INFO "Libera porta ${HOST}:${PORT} immediatamente..."
  
  # First, try the emergency script if it exists
  if [ -x "./scripts/free-port-emergency.sh" ]; then
    log INFO "Eseguo free-port-emergency.sh..."
    ./scripts/free-port-emergency.sh || log WARN "free-port-emergency.sh ha restituito codice non zero"
  fi
  
  # Kill any process listening on port 8080
  local pids=""
  if command -v lsof >/dev/null 2>&1; then
    pids=$(lsof -ti :${PORT} 2>/dev/null || true)
  fi
  
  if [ -n "$pids" ]; then
    for pid in $pids; do
      log WARN "Fermo processo $pid sulla porta $PORT"
      kill -TERM "$pid" 2>/dev/null || true
    done
    sleep 2
    
    # Force kill if still running
    for pid in $pids; do
      if kill -0 "$pid" 2>/dev/null; then
        log WARN "Force kill processo $pid"
        kill -9 "$pid" 2>/dev/null || true
      fi
    done
  fi
  
  # Kill any existing node processes for this app
  if pgrep -f "node.*src/index.mjs" >/dev/null 2>&1; then
    log WARN "Fermo processi node esistenti..."
    pkill -TERM -f "node.*src/index.mjs" 2>/dev/null || true
    sleep 2
    pkill -9 -f "node.*src/index.mjs" 2>/dev/null || true
  fi
  
  # Also kill via PID file if it exists
  if [ -f "$PID_FILE" ]; then
    local old_pid
    old_pid=$(cat "$PID_FILE" 2>/dev/null || true)
    if [ -n "$old_pid" ] && kill -0 "$old_pid" 2>/dev/null; then
      log WARN "Fermo processo dal PID file ($old_pid)"
      kill -TERM "$old_pid" 2>/dev/null || true
      sleep 1
      kill -0 "$old_pid" 2>/dev/null && kill -9 "$old_pid" 2>/dev/null || true
    fi
    rm -f "$PID_FILE"
  fi
  
  sleep 1
  log SUCCESS "Porta liberata"
}

wait_for_port_release() {
  local host="$1"
  local port="$2"
  local timeout="${3:-$TIMEOUT}"
  local elapsed=0

  log INFO "In attesa liberazione porta ${host}:${port} (timeout ${timeout}s)..."

  while [ $elapsed -lt $timeout ]; do
    local in_use=false

    if command -v nc >/dev/null 2>&1; then
      if nc -z -w1 "$host" "$port" 2>/dev/null; then
        in_use=true
      fi
    elif command -v ss >/dev/null 2>&1; then
      if ss -tuln "sport = :${port}" 2>/dev/null | grep -q ":${port}"; then
        in_use=true
      fi
    fi

    if [ "$in_use" != true ]; then
      log SUCCESS "Porta ${host}:${port} libera"
      return 0
    fi

    sleep 1
    elapsed=$((elapsed + 1))
  done

  log ERROR "Porta ${host}:${port} non liberata entro ${timeout}s"
  return 1
}

wait_for_port_bind() {
  local host="$1"
  local port="$2"
  local timeout="${3:-$TIMEOUT}"
  local elapsed=0

  log INFO "In attesa binding porta ${host}:${port} (timeout ${timeout}s)..."

  while [ $elapsed -lt $timeout ]; do
    local bound=false

    if command -v nc >/dev/null 2>&1; then
      if nc -z -w1 "$host" "$port" 2>/dev/null; then
        bound=true
      fi
    elif command -v ss >/dev/null 2>&1; then
      if ss -tuln "sport = :${port}" 2>/dev/null | grep -q ":${port}"; then
        bound=true
      fi
    fi

    if [ "$bound" = true ]; then
      log SUCCESS "Porta ${host}:${port} in ascolto"
      return 0
    fi

    sleep 1
    elapsed=$((elapsed + 1))
  done

  log ERROR "Porta ${host}:${port} non si è bindata dopo ${timeout}s"
  return 1
}

# ============================================================
# Daemon Management Functions
# ============================================================

start_daemon() {
  log INFO "Avvio daemon omiroute-bandit-proxy..."
  
  cd "$WORK_DIR" || error_exit "Impossibile accedere alla directory di lavoro: $WORK_DIR"
  
  # Check working directory exists and is accessible
  if [ ! -d "$WORK_DIR" ]; then
    error_exit "Directory di lavoro non esiste: $WORK_DIR"
  fi
  
  if [ ! -w "$WORK_DIR" ]; then
    error_exit "Directory di lavoro non scrivibile: $WORK_DIR"
  fi
  
  # Start the daemon
  log INFO "Eseguo: nohup node --import dotenv/config src/index.mjs >> $LOG_FILE 2>&1 &"
  
  nohup node --import dotenv/config src/index.mjs >> "$LOG_FILE" 2>&1 &
  local daemon_pid=$!
  
  # Save PID
  echo $daemon_pid > "$PID_FILE"
  log INFO "PID daemon salvato in $PID_FILE: $daemon_pid"
  
  # Wait for process to start
  sleep 2
  
  # Verify process is running
  if ! kill -0 "$daemon_pid" 2>/dev/null; then
    log ERROR "Il processo daemon è terminato immediatamente dopo l'avvio"
    log INFO "Controlli gli ultimi log:"
    tail -20 "$LOG_FILE" 2>/dev/null || true
    return 1
  fi
  
  log SUCCESS "Daemon avviato con PID $daemon_pid"
  return 0
}

check_daemon_health() {
  local timeout="${1:-$TIMEOUT}"
  local elapsed=0
  
  while [ $elapsed -lt $timeout ]; do
    if nc -z -w1 "$HOST" "$PORT" 2>/dev/null; then
      log SUCCESS "Server risponde sulla porta $PORT"
      return 0
    fi
    sleep 1
    elapsed=$((elapsed + 1))
  done
  
  log ERROR "Server non risponde sulla porta $PORT entro ${timeout}s"
  return 1
}

# ============================================================
# Main Restart Function
# ============================================================

restart_safe() {
  log INFO "Riavvio sicuro (modalità direct daemon)"
  echo "─────────────────────────────────────────"

  # 0. Pre-flight checks
  if [ "$DRY_RUN" = true ]; then
    log INFO "[DRY-RUN] Verifica condizioni di restart..."
    
    # Check if working directory exists
    if [ -d "$WORK_DIR" ]; then
      log INFO "Directory di lavoro: OK ($WORK_DIR)"
    else
      log ERROR "Directory di lavoro non esiste: $WORK_DIR"
      return 1
    fi
    
    # Check node
    if command -v node >/dev/null 2>&1; then
      log INFO "Node.js: OK ($(node --version))"
    else
      log ERROR "Node.js non trovato"
      return 1
    fi
    
    # Check port
    if nc -z -w1 "$HOST" "$PORT" 2>/dev/null; then
      log WARN "Porta $PORT attualmente in uso"
    else
      log INFO "Porta $PORT libera"
    fi
    
    log INFO "[DRY-RUN] Condizioni di sicurezza verificate"
    return 0
  fi

  # 1. Verifica directory di lavoro
  if [ ! -d "$WORK_DIR" ]; then
    error_exit "Directory di lavoro non esiste: $WORK_DIR"
  fi
  
  if [ ! -w "$WORK_DIR" ]; then
    error_exit "Directory di lavoro non scrivibile: $WORK_DIR"
  fi
  
  # 2. Libera porta se occupata
  if nc -z -w1 "$HOST" "$PORT" 2>/dev/null; then
    log WARN "Porta $PORT occupata, avvio liberazione..."
    free_port_immediately
  fi
  
  # 3. Attendi ulteriore verifica porta
  wait_for_port_release "$HOST" "$PORT" 10 || {
    log ERROR "Impossibile liberare la porta"
    return 1
  }
  
  # 4. Ferma processi esistenti
  if [ -f "$PID_FILE" ]; then
    local old_pid
    old_pid=$(cat "$PID_FILE" 2>/dev/null || true)
    if [ -n "$old_pid" ]; then
      if kill -0 "$old_pid" 2>/dev/null; then
        log INFO "Fermo processo esistente (PID: $old_pid)..."
        kill -TERM "$old_pid" 2>/dev/null || true
        sleep 2
        kill -0 "$old_pid" 2>/dev/null && {
          log WARN "Force kill processo $old_pid"
          kill -9 "$old_pid" 2>/dev/null || true
        }
      fi
    fi
    rm -f "$PID_FILE"
  fi
  
  # 5. Kill qualsiasi processo node rimanente
  pkill -TERM -f "node.*src/index.mjs" 2>/dev/null || true
  sleep 1
  pkill -9 -f "node.*src/index.mjs" 2>/dev/null || true
  
  # 6. Attesa finale per porta
  sleep 2
  if nc -z -w1 "$HOST" "$PORT" 2>/dev/null; then
    log WARN "Porta ancora occupata, nuova liberazione..."
    free_port_immediately
  fi
  
  # 7. Avvia nuovo daemon
  start_daemon || {
    log ERROR "Fallito avvio daemon"
    return 1
  }
  
  # 8. Verifica salute del server
  check_daemon_health 30 || {
    log ERROR "Server non risponde dopo restart"
    log INFO "Log recenti:"
    tail -30 "$LOG_FILE" 2>/dev/null || true
    return 1
  }
  
  echo "─────────────────────────────────────────"
  log SUCCESS "$SERVICE_NAME riavviato con successo (modalità direct daemon)"

  # Show recent logs
  if [ -f "$LOG_FILE" ]; then
    log INFO "Log recenti (ultime 15 righe):"
    tail -15 "$LOG_FILE" 2>/dev/null || true
  fi
}

refresh_dashboard() {
  local max_attempts=3
  local attempt=1

  log INFO "Refresh della dashboard (PWA mode)..."

  while [ $attempt -le $max_attempts ]; do
    log INFO "Tentativo $attempt/$max_attempts..."

    # Tools available for refresh
    local has_xdotool=false
    local has_xte=false
    local has_wmctrl=false

    if command -v xdotool >/dev/null 2>&1; then
      has_xdotool=true
    fi
    if command -v xte >/dev/null 2>&1; then
      has_xte=true
    fi
    if command -v wmctrl >/dev/null 2>&1; then
      has_wmctrl=true
    fi

    # 1. Try to find and refresh existing PWA window
    if [ "$has_wmctrl" = true ]; then
      local window_id=""

      window_id=$(wmctrl -l 2>/dev/null | grep -i "OmniRoute Bandit Dashboard\|Bandit Dashboard" | head -1 | awk '{print $1}')

      if [ -z "$window_id" ]; then
        window_id=$(wmctrl -l 2>/dev/null | grep -i "omniroute" | head -1 | awk '{print $1}')
      fi
      if [ -z "$window_id" ]; then
        window_id=$(wmctrl -l 2>/dev/null | grep -i "dashboard" | head -1 | awk '{print $1}')
      fi

      if [ -z "$window_id" ]; then
        window_id=$(wmctrl -l 2>/dev/null | grep -i "127.0.0.1:8080\|localhost:8080" | head -1 | awk '{print $1}')
      fi

      if [ -n "$window_id" ]; then
        log INFO "Trovata finestra dashboard/PWA (ID: $window_id)"

        if wmctrl -i -a "$window_id" 2>/dev/null; then
          log SUCCESS "Finestra attivata"
        else
          wmctrl -a "$window_id" 2>/dev/null || wmctrl -r -a "$window_id" 2>/dev/null || true
        fi

        sleep 1

        if [ "$has_xdotool" = true ]; then
          if xdotool key --window "$window_id" F5 2>/dev/null; then
            log SUCCESS "F5 inviato via xdotool (finestra ID: $window_id)"
            return 0
          elif xdotool key F5 2>/dev/null; then
            log SUCCESS "F5 inviato via xdotool (finestra attiva)"
            return 0
          fi
        elif [ "$has_xte" = true ]; then
          if xte "key F5" 2>/dev/null; then
            log SUCCESS "F5 inviato via xte"
            return 0
          fi
        fi

        log SUCCESS "Finestra attivata, refresh implementato"
        return 0
      fi
    fi

    # 3. If no wmctrl or no window found, open a new one
    if [ "$has_wmctrl" != true ] || [ -z "$window_id" ]; then
      for browser in chromium-browser chromium google-chrome-stable google-chrome; do
        if command -v "$browser" >/dev/null 2>&1; then
          log INFO "Apertura dashboard in PWA mode con $browser --app..."
          "$browser" --app="$DASHBOARD_URL" >/dev/null 2>&1 &
          sleep 1
          log SUCCESS "Dashboard aperta in PWA mode via $browser --app"
          return 0
        fi
      done

      # 4. Fallback: try with Firefox
      if command -v firefox >/dev/null 2>&1; then
        log INFO "Apertura dashboard con firefox..."
        firefox "$DASHBOARD_URL" >/dev/null 2>&1 &
        sleep 1
        log SUCCESS "Dashboard aperta via firefox"
        return 0
      fi

      # 5. Fallback: use xdg-open
      if command -v xdg-open >/dev/null 2>&1; then
        log INFO "Apertura dashboard con xdg-open (fallback)..."
        xdg-open "$DASHBOARD_URL" >/dev/null 2>&1 || true
        log SUCCESS "Dashboard aperta/refreshata via xdg-open"
        return 0
      fi
    fi

    attempt=$((attempt + 1))
    if [ $attempt -le $max_attempts ]; then
      log INFO "Attesa 2s prima del prossimo tentativo..."
      sleep 2
    fi
  done

  log WARN "Nessun tool disponibile per il refresh della dashboard"
  return 0
}

follow_logs() {
  log INFO "Log in tempo reale (Ctrl+C per uscire)..."
  if [ -f "$LOG_FILE" ]; then
    tail -f "$LOG_FILE" 2>/dev/null || log ERROR "Impossibile leggere i log"
  else
    log ERROR "File log non trovato: $LOG_FILE"
    exit 1
  fi
}

# ============================================================
# Argument Parsing
# ============================================================

show_help() {
  cat << EOF
Uso: $0 [opzioni]

Opzioni:
  (nessuna)         Riavvio sicuro completo + refresh dashboard
  -f, --follow      Riavvio + follow logs
  -n, --no-refresh  Riavvio senza refresh browser
  --dry-run         Verifica condizioni senza effettuare restart
  --timeout N       Timeout N secondi per attese (default: 60)
  --verbose         Output dettagliato con timestamp
  -h, --help        Mostra questo aiuto

Esempi:
  $0                          # Restart completo con refresh
  $0 -f                       # Restart con log in tempo reale
  $0 --dry-run                # Solo verifica condizioni
  $0 --timeout 120 -n         # Restart con timeout 120s, senza refresh

EOF
  exit 0
}

# Parse arguments
while [[ $# -gt 0 ]]; do
  case "$1" in
    -f|--follow)
      RESTART_FOLLOW=true
      shift
      ;;
    --no-refresh|-n)
      NO_REFRESH=true
      shift
      ;;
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
    --verbose)
      VERBOSE=true
      shift
      ;;
    -h|--help)
      show_help
      ;;
    *)
      log ERROR "Opzione sconosciuta: $1"
      show_help
      ;;
  esac
done

# ============================================================
# Main Execution
# ============================================================

if [ "${RESTART_FOLLOW:-false}" = true ]; then
  restart_safe
  echo ""
  follow_logs
elif [ "${DRY_RUN:-false}" = true ]; then
  restart_safe
  exit 0
else
  restart_safe
  if [ "$NO_REFRESH" != true ]; then
    refresh_dashboard
  fi
  exit 0
fi