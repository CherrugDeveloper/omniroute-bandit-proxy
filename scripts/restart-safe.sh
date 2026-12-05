#!/usr/bin/env bash
# ============================================================
# restart-safe.sh - Riavvio sicuro del servizio omniroute-bandit-proxy
# Evita race condition su porta 8080 e conflitti PID
# Supporta autenticazione tramite impronta digitale o riconoscimento facciale
# (configurato in /etc/pam.d/sudo tramite pam_exec face-auth)
# ============================================================
# Uso:
#   ./scripts/restart-safe.sh                  # restart sicuro completo + refresh dashboard
#   ./scripts/restart-safe.sh -f               # restart + follow logs
#   ./scripts/restart-safe.sh --no-refresh     # restart senza refresh browser
#   ./scripts/restart-safe.sh -n               # alias per --no-refresh
#   ./scripts/restart-safe.sh --dry-run        # verifica senza restart
#   ./scripts/restart-safe.sh --timeout N      # timeout N secondi
#   ./scripts/restart-safe.sh --verbose        # output dettagliato
#   ./scripts/restart-safe.sh --help           # mostra questo aiuto
# ============================================================

set -euo pipefail

# Configuration
SERVICE="omniroute-bandit-proxy.service"
HOST="127.0.0.1"
PORT="8080"
DASHBOARD_URL="http://127.0.0.1:8080/dashboard"
NO_REFRESH=false
DRY_RUN=false
VERBOSE=false
TIMEOUT=60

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
# Privilege Functions
# ============================================================

run_systemctl() {
  if [ "$NEED_SUDO" = true ]; then
    # Try systemctl --user first (for user-level services)
    if systemctl --user "$@" 2>/dev/null; then
      return 0
    fi
    # Fall back to sudo systemctl
    if sudo systemctl "$@" 2>/dev/null; then
      return 0
    fi
  else
    if systemctl "$@" 2>/dev/null; then
      return 0
    fi
  fi
  return 1
}

run_journalctl() {
  if [ "$NEED_SUDO" = true ]; then
    # Try journalctl --user first (for user-level services)
    if journalctl --user "$@" 2>/dev/null; then
      return 0
    fi
    # Fall back to sudo journalctl
    if sudo journalctl "$@" 2>/dev/null; then
      return 0
    fi
  else
    if journalctl "$@" 2>/dev/null; then
      return 0
    fi
  fi
  return 1
}

# ============================================================
# Port Management Functions
# ============================================================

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
    elif command -v lsof >/dev/null 2>&1; then
      if lsof -i :${port} >/dev/null 2>&1; then
        in_use=true
      fi
    fi

    if [ "$in_use" != true ]; then
      log SUCCESS "Porta ${host}:${port} libera"
      return 0
    fi

    # After 5 seconds of waiting, automatically trigger emergency port freeing if port is still occupied
    if [ $elapsed -eq 5 ]; then
      log WARN "Porta ${host}:${port} ancora occupata dopo 5s, avvio liberazione forzata automatica..."
      if [ -x "./scripts/free-port-emergency.sh" ]; then
        ./scripts/free-port-emergency.sh 2>/dev/null || true
      else
        if command -v lsof >/dev/null 2>&1; then
          local procs
          procs=$(lsof -i :${port} -t 2>/dev/null || true)
          for pid in $procs; do
            kill -TERM "$pid" 2>/dev/null || true
          done
        fi
        pkill -f "node.*src/index.mjs" 2>/dev/null || true
      fi
    fi

    sleep 1
    elapsed=$((elapsed + 1))
  done

  # Timeout reached: execute aggressive force-kill
  log WARN "Timeout ${timeout}s raggiunto per liberazione porta ${host}:${port}, eseguo force-kill aggressivo..."
  if [ -x "./scripts/free-port-emergency.sh" ]; then
    ./scripts/free-port-emergency.sh 2>/dev/null || true
  fi
  pkill -9 -f "node.*src/index.mjs" 2>/dev/null || true
  pkill -9 -f "omniroute-bandit-proxy" 2>/dev/null || true

  sleep 2
  if command -v nc >/dev/null 2>&1 && nc -z -w1 "$host" "$port" 2>/dev/null; then
    log ERROR "ERRORE CRITICO: Impossibile liberare la porta ${host}:${port}"
    return 1
  else
    log SUCCESS "Porta ${host}:${port} forzatamente liberata"
    return 0
  fi
}

wait_for_port_bind() {
  local host="$1"
  local port="$2"
  local timeout="${3:-$TIMEOUT}"
  local elapsed=0

  log INFO "In attesa binding porta ${host}:${port} (timeout ${timeout}s)..."

  while [ $elapsed -lt $timeout ]; do
    local bound=false
    local detection_method=""

    # Fallback 1: nc check (connection test)
    if command -v nc >/dev/null 2>&1; then
      if nc -z -w1 "$host" "$port" 2>/dev/null; then
        bound=true
        detection_method="nc"
      fi
    fi

    # Fallback 2: ss check (socket listening with node process)
    if [ "$bound" != true ] && command -v ss >/dev/null 2>&1; then
      if ss -tulnpe "sport = :${port}" 2>/dev/null | grep -q "node"; then
        bound=true
        detection_method="ss"
      elif ss -tuln "sport = :${port}" 2>/dev/null | grep -q ":${port}"; then
        bound=true
        detection_method="ss (socket only)"
      fi
    fi

    # Fallback 3: lsof check (process listening)
    if [ "$bound" != true ] && command -v lsof >/dev/null 2>&1; then
      if lsof -i :${port} -sTCP:LISTEN 2>/dev/null | grep -q "node"; then
        bound=true
        detection_method="lsof (node)"
      elif lsof -i :${port} 2>/dev/null | grep -q "LISTEN"; then
        bound=true
        detection_method="lsof"
      fi
    fi

    if [ "$bound" = true ]; then
      log SUCCESS "Porta ${host}:${port} in ascolto (rilevato via $detection_method)"
      # Verify PID of node process listening
      if command -v ss >/dev/null 2>&1; then
        local node_pid
        node_pid=$(ss -tulnpe "sport = :${port}" 2>/dev/null | grep node | grep -oP 'pid=\K[0-9]+' | head -1 || true)
        if [ -n "$node_pid" ]; then
          log INFO "PID processo node: $node_pid"
        fi
      fi
      return 0
    fi

    # Diagnostic log every 10 seconds
    if [ $((elapsed % 10)) -eq 0 ] && [ $elapsed -gt 0 ]; then
      log DEBUG "... $elapsed/${timeout}s trascorsi, porta non ancora bindata"
    fi

    sleep 1
    elapsed=$((elapsed + 1))
  done

  log ERROR "Porta ${host}:${port} non si è bindata dopo ${timeout}s"
  log INFO "Diagnostica:"
  if command -v ss >/dev/null 2>&1; then
    log INFO "  ss -tulnpe sport = :${port}:"
    ss -tulnpe "sport = :${port}" 2>/dev/null || log INFO "    (nessun output o comando non disponibile)"
  fi
  if command -v lsof >/dev/null 2>&1; then
    log INFO "  lsof -i :${port}:"
    lsof -i :${port} 2>/dev/null || log INFO "    (nessun output o comando non disponibile)"
  fi
  return 1
}

# ============================================================
# Service Status Functions
# ============================================================

wait_for_service_active() {
  local timeout=30
  local elapsed=0

  while [ $elapsed -lt $timeout ]; do
    if run_systemctl is-active --quiet "$SERVICE"; then
      return 0
    fi
    sleep 1
    elapsed=$((elapsed + 1))
  done

  return 1
}

verify_service_exists() {
  if ! run_systemctl list-unit-files "$SERVICE" >/dev/null 2>&1; then
    log ERROR "Servizio $SERVICE non esiste"
    log INFO "Verifica con: sudo systemctl list-unit-files | grep omniroute"
    return 1
  fi
  return 0
}

# ============================================================
# Main Restart Function
# ============================================================

restart_safe() {
  log INFO "Riavvio sicuro $SERVICE"
  echo "─────────────────────────────────────────"

  # 0. Pre-flight checks
  if [ "$DRY_RUN" = true ]; then
    log INFO "[DRY-RUN] Verifica condizioni di restart..."
    verify_service_exists || return 1

    # Check if service is stopped
    if run_systemctl is-active --quiet "$SERVICE"; then
      log INFO "Servizio attualmente in esecuzione"
    else
      log INFO "Servizio non attivo"
    fi

    # Check port
    if command -v nc >/dev/null 2>&1; then
      if nc -z -w1 "$HOST" "$PORT" 2>/dev/null; then
        log WARN "Porta $PORT attualmente in uso"
      else
        log INFO "Porta $PORT libera"
      fi
    fi

    log INFO "[DRY-RUN] Condizioni di sicurezza verificate"
    return 0
  fi

  # Verify service exists
  verify_service_exists || return 1

  # 0.5. Liberazione proattiva della porta se occupata (evita ERR_CONNECTION_REFUSED al refresh)
  if command -v nc >/dev/null 2>&1; then
    if nc -z -w1 "$HOST" "$PORT" 2>/dev/null; then
      log WARN "Porta $PORT occupata, avvio liberazione proattiva prima del restart..."
      if [ -x "./scripts/free-port-emergency.sh" ]; then
        ./scripts/free-port-emergency.sh || log WARN "free-port-emergency.sh ha restituito codice non zero, continuo comunque"
      fi
    fi
  fi

  # 1. Reset failed state and ensure no active restart job
  log INFO "Reset failed state..."
  run_systemctl reset-failed "$SERVICE" 2>/dev/null || true

  # Wait for no active restart job
  local job_wait=0
  while [ $job_wait -lt 30 ]; do
    if [ "$NEED_SUDO" = true ]; then
      if ! sudo systemctl list-jobs --no-legend 2>/dev/null | grep -q "$SERVICE"; then
        break
      fi
    else
      if ! systemctl list-jobs --no-legend 2>/dev/null | grep -q "$SERVICE"; then
        break
      fi
    fi
    sleep 1
    job_wait=$((job_wait + 1))
  done

  # 2. Get current PID BEFORE stop
  local current_pid=""
  if [ "$NEED_SUDO" = true ]; then
    current_pid=$(sudo systemctl show -p MainPID "$SERVICE" 2>/dev/null | cut -d= -f2 || echo "0")
  else
    current_pid=$(systemctl show -p MainPID "$SERVICE" 2>/dev/null | cut -d= -f2 || echo "0")
  fi
  if [ -n "$current_pid" ] && [ "$current_pid" != "0" ] && [ "$current_pid" != "" ]; then
    log INFO "PID attuale: $current_pid"
  else
    log INFO "Nessun PID attivo rilevato"
    current_pid=""
  fi

  # 3. STOP
  log INFO "Arresto servizio..."
  if ! run_systemctl stop "$SERVICE"; then
    log WARN "systemctl stop fallito, provo kill forzato..."
    run_systemctl kill -s SIGTERM "$SERVICE" 2>/dev/null || true
    sleep 2
  fi

  # 3b. Wait for service inactive
  log INFO "Attendi stato inactive..."
  local inactive_wait=0
  while run_systemctl is-active --quiet "$SERVICE" && [ $inactive_wait -lt 60 ]; do
    sleep 1
    inactive_wait=$((inactive_wait + 1))
  done
  if run_systemctl is-active --quiet "$SERVICE"; then
    log WARN "Servizio ancora attivo dopo attesa"
    log INFO "Tentativo diagnostica stato:"
    run_systemctl status "$SERVICE" --no-pager 2>/dev/null | head -20 || true
  else
    log SUCCESS "Servizio inattivo"
  fi

  # 4. Wait for PID termination (if we had a PID)
  if [ -n "$current_pid" ]; then
    local pid_wait=0
    while [ $pid_wait -lt 60 ]; do
      if ! kill -0 "$current_pid" 2>/dev/null; then
        log SUCCESS "PID $current_pid terminato"
        break
      fi
      sleep 1
      pid_wait=$((pid_wait + 1))
    done
  fi

  # 5. Wait for port release
  wait_for_port_release "$HOST" "$PORT" || {
    log ERROR "Impossibile liberare la porta"
    return 1
  }

  # 6. Verify no node process listening on port
  log INFO "Verifica nessun processo node in ascolto su ${HOST}:${PORT}..."
  local node_check=0
  while [ $node_check -lt 10 ]; do
    local listening=false
    if command -v ss >/dev/null 2>&1; then
      if ss -tulnpe "sport = :${PORT}" 2>/dev/null | grep -q "node"; then
        listening=true
      fi
    elif command -v lsof >/dev/null 2>&1; then
      if lsof -i :${PORT} -sTCP:LISTEN 2>/dev/null | grep -q "node"; then
        listening=true
      fi
    fi
    if [ "$listening" != true ]; then
      log SUCCESS "Nessun processo node in ascolto"
      break
    fi
    sleep 1
    node_check=$((node_check + 1))
  done

  # 7. Verify WorkingDirectory
  log INFO "Verifica WorkingDirectory del servizio..."
  local working_dir=""
  working_dir=$(run_systemctl show -p WorkingDirectory --value "$SERVICE" 2>/dev/null) || working_dir=""
  if [ -z "$working_dir" ] || [ "$working_dir" = " " ]; then
    log ERROR "Impossibile recuperare WorkingDirectory da systemd"
    log INFO "Il servizio potrebbe non essere configurato correttamente"
    return 1
  fi
  log INFO "WorkingDirectory configurata: $working_dir"

  if [ ! -d "$working_dir" ]; then
    log ERROR "ERRORE CRITICO: WorkingDirectory non esiste"
    log INFO "Directory: $working_dir"
    log INFO "Il servizio systemd non può avviare senza WorkingDirectory valida"
    log INFO "Soluzione: creare la directory o correggere il file systemd"
    return 1
  fi

  if [ ! -w "$working_dir" ]; then
    log ERROR "ERRORE CRITICO: WorkingDirectory non scrivibile"
    log INFO "Directory: $working_dir"
    log INFO "Permessi attuali: $(ls -ld "$working_dir" | awk '{print $1}')"
    log INFO "Il servizio non può scrivere nella WorkingDirectory"
    log INFO "Soluzione: correggere i permessi della directory (chmod 755)"
    return 1
  fi

  if [ ! -x "$working_dir" ]; then
    log ERROR "ERRORE CRITICO: WorkingDirectory non accessibile"
    log INFO "Directory: $working_dir"
    log INFO "Permessi attuali: $(ls -ld "$working_dir" | awk '{print $1}')"
    log INFO "Il servizio non può accedere alla WorkingDirectory"
    log INFO "Soluzione: correggere i permessi della directory"
    return 1
  fi

  log SUCCESS "WorkingDirectory valida e scrivibile: $working_dir"

  # 8. START
  log INFO "Avvio servizio..."
  if ! run_systemctl start "$SERVICE"; then
    log ERROR "ERRORE: Avvio servizio fallito"
    return 1
  fi

  # Check service status with gradual waiting and CHDIR error parsing
  local service_state=""
  local service_substate=""
  local check_attempt=0
  local max_checks=5

  while [ $check_attempt -lt $max_checks ]; do
    sleep 2
    service_state=$(run_systemctl show -p ActiveState --value "$SERVICE" 2>/dev/null) || service_state="unknown"
    service_substate=$(run_systemctl show -p SubState --value "$SERVICE" 2>/dev/null) || service_substate="unknown"
    log INFO "Stato servizio: $service_state ($service_substate) [tentativo $((check_attempt+1))/$max_checks]"

    if [ "$service_state" = "active" ]; then
      log SUCCESS "Servizio attivo"
      break
    elif [ "$service_state" = "failed" ]; then
      log ERROR "ERRORE: Servizio entrato in stato FAILED"
      log INFO "Log errori (ultimi 30 righe):"
      run_journalctl -u "$SERVICE" -n 30 --no-pager 2>/dev/null || journalctl -u "$SERVICE" -n 30 --no-pager 2>/dev/null || true

      # Parsing specifico errori CHDIR
      log INFO "Analisi errori CHDIR..."
      local chdir_errors
      chdir_errors=$(run_journalctl -u "$SERVICE" -n 100 --no-pager 2>/dev/null | grep -i "chdir\|cannot change directory\|working directory" || true)
      if [ -n "$chdir_errors" ]; then
        log ERROR "ERRORE CHDIR RILEVATO!"
        log INFO "Dettagli errore:"
        echo "$chdir_errors"
        echo ""
        log INFO "Diagnostica WorkingDirectory:"
        local wd
        wd=$(run_systemctl show -p WorkingDirectory --value "$SERVICE" 2>/dev/null) || wd="N/A"
        log INFO "  WorkingDirectory configurata: $wd"
        if [ -n "$wd" ] && [ "$wd" != "N/A" ]; then
          log INFO "  Esistenza directory: $([ -d "$wd" ] && echo "ESISTE" || echo "NON ESISTE")"
          log INFO "  Permessi directory: $(ls -ld "$wd" 2>/dev/null || echo "Non accessibile")"
          log INFO "  Utente servizio: $(run_systemctl show -p User --value "$SERVICE" 2>/dev/null || echo "root/system")"
        fi
        log INFO "Soluzione: verificare che la WorkingDirectory esista e sia accessibile"
      fi

      log INFO "Stato dettagliato:"
      run_systemctl status "$SERVICE" --no-pager 2>/dev/null || true
      return 1
    fi

    # For non-terminal states, increment counter and continue waiting
    check_attempt=$((check_attempt + 1))

    # If service is still inactive/dead, it might be starting, continue to wait
    if [ "$service_state" = "inactive" ] || [ "$service_state" = "unknown" ]; then
      if [ $check_attempt -lt $max_checks ]; then
        log DEBUG "Servizio non ancora attivo, attesa ulteriore 2s..."
        continue
      fi
    elif [ "$service_state" = "activating" ] || [ "$service_state" = "active" ]; then
      # Service is starting or active, just wait a bit more
      if [ $check_attempt -lt $max_checks ]; then
        log DEBUG "Servizio in stato $service_state, attesa ulteriore 2s..."
        continue
      fi
    fi
  done

  # Final verification if service didn't start
  if [ "$service_state" != "active" ] && [ "$service_state" != "activating" ] && [ "$service_state" != "failed" ]; then
    log WARN "Servizio non partito dopo $max_checks tentativi, stato $service_state ($service_substate)"
    log INFO "systemctl start ha restituito successo ma servizio non è attivo"
    log INFO "Log errori (ultimi 30 righe):"
    run_journalctl -u "$SERVICE" -n 30 --no-pager 2>/dev/null || journalctl -u "$SERVICE" -n 30 --no-pager 2>/dev/null || true
    log INFO "Stato dettagliato:"
    run_systemctl status "$SERVICE" --no-pager 2>/dev/null || true
  fi

  # Small sleep before checking bind
  sleep 2

  # 9. Wait for service to be fully active (with tolerance)
  if ! wait_for_service_active; then
    log WARN "Servizio non segnala active entro 30s"
    log INFO "Verifica stato attuale:"
    local current_state
    local current_substate
    current_state=$(run_systemctl show -p ActiveState --value "$SERVICE" 2>/dev/null) || current_state="unknown"
    current_substate=$(run_systemctl show -p SubState --value "$SERVICE" 2>/dev/null) || current_substate="unknown"
    log INFO "Stato: $current_state ($current_substate)"
    log INFO "Log recenti (ultime 20 righe):"
    run_journalctl -u "$SERVICE" -n 20 --no-pager 2>/dev/null || journalctl -u "$SERVICE" -n 20 --no-pager 2>/dev/null || true
    log INFO "Verifica se porta è bindata comunque..."
  fi

  # 10. Wait for port bind
  wait_for_port_bind "$HOST" "$PORT" || {
    log ERROR "Porta non bindata"
    return 1
  }

  # 11. Verify node process is actually listening on port
  log INFO "Verifica processo node in ascolto sulla porta..."
  local node_verified=false
  if command -v ss >/dev/null 2>&1; then
    if ss -tulnpe "sport = :${PORT}" 2>/dev/null | grep -q "node"; then
      node_verified=true
      local node_pid
      node_pid=$(ss -tulnpe "sport = :${PORT}" 2>/dev/null | grep node | grep -oP 'pid=\K[0-9]+' | head -1 || true)
      log SUCCESS "Processo node verificato (PID: $node_pid) in ascolto su ${HOST}:${PORT}"
    fi
  elif command -v lsof >/dev/null 2>&1; then
    if lsof -i :${PORT} -sTCP:LISTEN 2>/dev/null | grep -q "node"; then
      node_verified=true
      local node_pid
      node_pid=$(lsof -i :${PORT} -sTCP:LISTEN 2>/dev/null | grep node | awk '{print $2}' | head -1 || true)
      log SUCCESS "Processo node verificato (PID: $node_pid) in ascolto su ${HOST}:${PORT}"
    fi
  fi

  if [ "$node_verified" != true ]; then
    log WARN "WARNING: Porta bindata ma processo node non verificato con ss/lsof"
  fi

  echo "─────────────────────────────────────────"
  log SUCCESS "$SERVICE riavviato con successo"

  # Show recent logs (last hour to avoid historical logs)
  run_journalctl -u "$SERVICE" -n 15 --no-pager 2>/dev/null || journalctl -u "$SERVICE" -n 15 --no-pager 2>/dev/null || true

  # Refresh dashboard after backend restart (if not disabled)
  if [ "$NO_REFRESH" != true ]; then
    refresh_dashboard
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
      # Search for windows with various title patterns (PWA title = manifest name)
      # Patterns ordered by probability of success
      local window_id=""

      # First search for specific manifest name (PWA standalone title)
      window_id=$(wmctrl -l 2>/dev/null | grep -i "OmniRoute Bandit Dashboard\|Bandit Dashboard" | head -1 | awk '{print $1}')

      # If not found, search more generic patterns
      if [ -z "$window_id" ]; then
        window_id=$(wmctrl -l 2>/dev/null | grep -i "omniroute" | head -1 | awk '{print $1}')
      fi
      if [ -z "$window_id" ]; then
        window_id=$(wmctrl -l 2>/dev/null | grep -i "dashboard" | head -1 | awk '{print $1}')
      fi

      # Also search by URL (useful for regular browser tab)
      if [ -z "$window_id" ]; then
        window_id=$(wmctrl -l 2>/dev/null | grep -i "127.0.0.1:8080\|localhost:8080" | head -1 | awk '{print $1}')
      fi

      if [ -n "$window_id" ]; then
        log INFO "Trovata finestra dashboard/PWA (ID: $window_id)"

        # Activate the window using wmctrl
        if wmctrl -i -a "$window_id" 2>/dev/null; then
          log SUCCESS "Finestra attivata"
        else
          # Fallback: try with name instead of ID
          wmctrl -a "$window_id" 2>/dev/null || wmctrl -r -a "$window_id" 2>/dev/null || true
        fi

        sleep 1  # Longer wait for activation confirmation

        # 2. Send F5 for refresh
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

        # If we found and activated the window, consider refresh complete
        # (even without F5, the browser will handle reload when it regains focus)
        log SUCCESS "Finestra attivata, refresh implementato"
        return 0
      fi
    fi

    # 3. If no wmctrl or no window found, open a new one
    # Fallback: open in PWA mode - prefer Chromium first
    for browser in chromium-browser chromium google-chrome-stable google-chrome; do
      if command -v "$browser" >/dev/null 2>&1; then
        log INFO "Apertura dashboard in PWA mode con $browser --app..."
        "$browser" --app="$DASHBOARD_URL" >/dev/null 2>&1 &
        sleep 1  # Brief wait for browser to start
        log SUCCESS "Dashboard aperta in PWA mode via $browser --app"
        return 0
      fi
    done

    # 4. Fallback: try with Firefox (doesn't support --app, but opens in minimal window)
    if command -v firefox >/dev/null 2>&1; then
      log INFO "Apertura dashboard con firefox..."
      firefox "$DASHBOARD_URL" >/dev/null 2>&1 &
      sleep 1
      log SUCCESS "Dashboard aperta via firefox"
      return 0
    fi

    # 5. Fallback: use xdg-open (last resort, opens in default browser)
    if command -v xdg-open >/dev/null 2>&1; then
      log INFO "Apertura dashboard con xdg-open (fallback)..."
      xdg-open "$DASHBOARD_URL" >/dev/null 2>&1 || true
      log SUCCESS "Dashboard aperta/refreshata via xdg-open"
      return 0
    fi

    attempt=$((attempt + 1))
    if [ $attempt -le $max_attempts ]; then
      log INFO "Attesa 2s prima del prossimo tentativo..."
      sleep 2
    fi
  done

  # 6. No tool available: don't fail, just warn
  log WARN "Nessun tool disponibile per il refresh della dashboard (wmctrl/browser/xdg-open non trovati)"
  return 0
}

follow_logs() {
  log INFO "Log live (Ctrl+C per uscire)"
  run_journalctl -u "$SERVICE" -f 2>/dev/null || journalctl -u "$SERVICE" -f 2>/dev/null || {
    log ERROR "Impossibile leggere i log"
    exit 1
  }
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
  exit 0
fi