#!/usr/bin/env node
// ============================================================
// train-daemon.mjs - Warm-up continuo del bandit in round-robin
// ============================================================
// Gira in background, testa un modello alla volta, cicla
// all'infinito sul catalogo finché non riceve SIGTERM/SIGINT.
//
// NON logga per-model: gli esiti sono visibili in dashboard (Live Logs).
//
// Env:
//   PROXY              URL del proxy (default: http://127.0.0.1:8080)
//   DB                 Path SQLite (default: ./bandit.db)
//   PROVIDER           Filtra per provider (default: tutti)
//   DELAY_MS           Pausa tra richieste (default: 2000)
//   TIMEOUT_MS         Timeout richiesta (default: 60000)
//   CYCLE_DELAY        Pausa tra un ciclo e il successivo (default: 30000)
//   SKIP_TESTED        true/false - salta modelli già in `models` (default: false)
//   MAX_INPUT          Filtra solo modelli con max_input_tokens >= N (default: 0)
//   PROMPT             Prompt di test (default: "Rispondi solo con: ok")
//   TRAIN_MAX_TIMEOUT_SKIP  Max timeout consecutivi per skip provider (default: 3)
//   TRAIN_MAX_FAIL_SKIP     Max fail consecutivi per skip provider (default: 5)
//   TRAIN_EXCLUDE_PROVIDERS Comma-separated list of providers to exclude from training (e.g., "no-think,opencode-zen,nvidia")
// ============================================================

import Database from "better-sqlite3";
import { setTimeout as sleep } from "node:timers/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PROXY       = process.env.PROXY       || "http://127.0.0.1:8080";
const DB_PATH     = process.env.DB          || path.join(__dirname, "..", "bandit.db");
const PROVIDER    = process.env.PROVIDER    || "";
const DELAY_MS    = parseInt(process.env.DELAY_MS   || "2000", 10);
const TIMEOUT_MS  = parseInt(process.env.TIMEOUT_MS || "60000", 10);
const CYCLE_DELAY = parseInt(process.env.CYCLE_DELAY|| "30000", 10);
const SKIP_TESTED = String(process.env.SKIP_TESTED || "false").toLowerCase() === "true";
const MAX_INPUT   = parseInt(process.env.MAX_INPUT  || "0", 10);
const PROMPT      = process.env.PROMPT      || "Rispondi solo con: ok";
const EXCLUDE_PROVIDERS = String(process.env.EXCLUDE_PROVIDERS || "")
  .split(",")
  .map(s => s.trim())
  .filter(Boolean);
// Provider esclusi SOLO dal training (openrouter: 20 RPM / 1000 RPD con 800+ modelli)
const TRAIN_EXCLUDE_PROVIDERS = String(process.env.TRAIN_EXCLUDE_PROVIDERS || "")
  .split(",")
  .map(s => s.trim())
  .filter(Boolean);
// Soglie configurabili per skip provider durante il training
const TRAIN_MAX_TIMEOUT_SKIP = parseInt(process.env.TRAIN_MAX_TIMEOUT_SKIP || "3", 10);
const TRAIN_MAX_FAIL_SKIP    = parseInt(process.env.TRAIN_MAX_FAIL_SKIP    || "5", 10);
let running = true;
let currentModel = null;
let cycle = 0;
let cycleStats = { totalOk: 0, totalFail: 0, cycleOk: 0, cycleFail: 0, cycleStart: 0 };
let lastStatusUpdate = 0;
const STATUS_UPDATE_INTERVAL = 5000; // Update status every 5 seconds


const INFLIGHT_URL = `${PROXY}/v1/inflight`;
const ZOO_WAIT_MS = parseInt(process.env.ZOO_WAIT_MS || "3000", 10);

const ZOO_MAX_WAIT_MS = parseInt(process.env.ZOO_MAX_WAIT_MS || "60000", 10); // cap 60s

async function waitForZoo() {
  const start = Date.now();
  while (running) {
    if (Date.now() - start > ZOO_MAX_WAIT_MS) {
      log(`  ⚠ Zoo busy da >${ZOO_MAX_WAIT_MS/1000}s, procedo comunque (1 test, poi ritorno in attesa)`);
      return 'forced';
    }
    try {
      const r = await fetch(INFLIGHT_URL, { signal: AbortSignal.timeout(2000) });
      if (!r.ok) return 'ok';
      const { count } = await r.json();
      if (count === 0) return 'ok';
      log(`  ⏸ Zoo ha ${count} richieste in-flight, aspetto ${ZOO_WAIT_MS}ms...`);
    } catch {
      return 'ok';
    }
    await sleep(ZOO_WAIT_MS).catch(() => {});
  }
  return 'ok';
}

function log(...args) {
  const t = new Date().toLocaleTimeString();
  console.log(`[${t}]`, ...args);
}

function updateTrainingStatus(totalOk = 0, totalFail = 0, cycleNum = 0) {
  if (!running) return;
  const now = Date.now();
  const isTraining = currentModel !== null ? 1 : 0;
  const executionTime = cycleStats.cycleStart > 0 ? now - cycleStats.cycleStart : 0;
  const calledModels = totalOk + totalFail;
  const okStatus = totalOk;
  const errorStatus = totalFail;
  const statusMessage = isTraining ? `Training - Cycle ${cycleNum} - OK=${okStatus} FAIL=${errorStatus}` : 'Idle';
  
  try {
    const db = new Database(DB_PATH, { readonly: false });
    db.prepare(`
      INSERT INTO models_train (id, provider, sum_reward, N, last_used_index, isTraining, executionTime, calledModels, okStatus, errorStatus, statusMessage, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        isTraining = excluded.isTraining,
        executionTime = excluded.executionTime,
        calledModels = excluded.calledModels,
        okStatus = excluded.okStatus,
        errorStatus = excluded.errorStatus,
        statusMessage = excluded.statusMessage,
        updated_at = excluded.updated_at,
        last_used_index = excluded.last_used_index
    `).run('train-daemon', '', 0, 0, cycleNum, isTraining ? 1 : 0, executionTime, calledModels, okStatus, errorStatus, statusMessage, now);
    db.close();
  } catch (e) {
    console.error(`[${new Date().toLocaleTimeString()}] Error updating training status:`, e.message);
  }
}

function shutdown(signal) {
  if (!running) return;
  running = false;
  log(`Ricevuto ${signal}, termino dopo la richiesta in corso...`);
  if (currentModel) log(`(richiesta pendente su ${currentModel})`);
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT",  () => shutdown("SIGINT"));

function loadModels() {
  const db = new Database(DB_PATH, { readonly: true });
  try {
    const where = ["1=1"];
    if (PROVIDER) where.push(`c.provider = '${PROVIDER.replace(/'/g, "''")}'`);

    if (EXCLUDE_PROVIDERS.length > 0) {
      const list = EXCLUDE_PROVIDERS.map(p => `'${p.replace(/'/g, "''")}'`).join(",");
      where.push(`c.provider NOT IN (${list})`);
    }
    if (TRAIN_EXCLUDE_PROVIDERS.length > 0) {
      const list = TRAIN_EXCLUDE_PROVIDERS.map(p => `'${p.replace(/'/g, "''")}'`).join(",");
      where.push(`c.provider NOT IN (${list})`);
    }
    where.push("(p.needs_attention IS NULL OR p.needs_attention = 0)");
    where.push("(p.permanent IS NULL OR p.permanent = 0)");
    where.push("(m.permanent IS NULL OR m.permanent = 0)");
    where.push("(p.cooldown_until IS NULL OR p.cooldown_until < " + Date.now() + ")");
    where.push("(m.cooldown_until IS NULL OR m.cooldown_until < " + Date.now() + ")");
    if (MAX_INPUT > 0) where.push(`c.max_input_tokens >= ${MAX_INPUT}`);
    if (SKIP_TESTED) where.push("c.id NOT IN (SELECT id FROM models)");
    if (String(process.env.ONLY_FREE || "false").toLowerCase() === "true") {
      where.push("c.is_free = 1");
    }
    if (String(process.env.EXCLUDE_PAID || "false").toLowerCase() === "true") {
      where.push("(m.is_paid IS NULL OR m.is_paid = 0)");
    }
        // Skip pattern non-chat (sicurezza lato client)
    // Skip pattern non-chat (sicurezza lato client)
    // Escludi modelli non-chat (FIM, audio, vision-only)
    where.push("c.id NOT LIKE '%fim%'");
    where.push("c.id NOT LIKE '%voxtral%'");
    where.push("c.id NOT LIKE '%whisper%'");
    where.push("c.id NOT LIKE '%audio%'");
    where.push("c.id NOT LIKE '%riva-translate%'");
    where.push("c.id NOT LIKE '%nvidia/parse%'");
    where.push("c.id NOT LIKE '%:batch%'");
    where.push("c.id NOT LIKE '%tts%'");
    where.push("c.id NOT LIKE '%lyria%'");
    where.push("c.id NOT LIKE '%-parse-%'");

    // Skip pattern openrouter problematici (403/timeout cronico)
    where.push("c.id NOT LIKE 'openrouter/~%'");
    where.push("c.id NOT LIKE 'openrouter/thinkingmachines/%'");
    where.push("c.id NOT LIKE 'openrouter/sakana/%'");
    where.push("c.id NOT LIKE 'openrouter/relace/%'");

    const rows = db.prepare(`
      SELECT c.id
      FROM catalog c
      LEFT JOIN models m ON c.id = m.id
      LEFT JOIN provider_history p ON c.provider = p.provider
      WHERE ${where.join(" AND ")}
      ORDER BY RANDOM()
    `).all();
    return rows.map(r => r.id);
  } finally {
    db.close();
  }
}

const skippedProviders = new Set();

// Tracking timeout per provider con backoff esponenziale
const timeoutTrackingByProvider = {};
const retryAttemptsByProvider = {};

function getProviderBackoffMs(provider) {
  const attempts = retryAttemptsByProvider[provider] || 0;
  // Backoff: 30s → 2min → 5min → 15min → 30min → 1hr → 2hr → 6hr → 12hr → permanent (10+)
  const backoffLevels = [30000, 120000, 300000, 900000, 1800000, 3600000, 7200000, 21600000, 43200000, 86400000];
  return backoffLevels[Math.min(attempts, backoffLevels.length - 1)];
}

function logAbortInfo(message, isTimeout = false, abortReason = "") {
  const t = new Date().toLocaleTimeString();
  const type = isTimeout ? "⏱️ TIMEOUT" : "🛑 ABORT";
  console.log(`[${t}] ${type} ${message}${abortReason ? ` - ${abortReason}` : ''}`);
}

async function testModel(model) {
  // Estrai il provider dal modello per il tracking
  const provider = model.split("/")[0];
  
  // Aggiorna i contatori timeout per provider
  timeoutTrackingByProvider[provider] = timeoutTrackingByProvider[provider] || 0;
  retryAttemptsByProvider[provider] = retryAttemptsByProvider[provider] || 0;
  
  const controller = new AbortController();
  let timedOut = false;
  let abortReason = "";
  const startTime = Date.now();
  
  // Log prima dell'inizio della richiesta
  logAbortInfo(`Inizio test model ${model} (provider: ${provider}, timeout: ${TIMEOUT_MS}ms)`);
  
  const timer = setTimeout(() => {
    timedOut = true;
    abortReason = `Timeout dopo ${TIMEOUT_MS}ms`;
    controller.abort(new Error(abortReason));
  }, TIMEOUT_MS);
  
  try {
    const r = await fetch(`${PROXY}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-force-model": model, "x-source": "training" },
      body: JSON.stringify({
        model: "any",
        messages: [{ role: "user", content: PROMPT }],
        stream: false,
        max_tokens: 64
      }),
      signal: controller.signal
    });
    await r.text().catch(() => "");
    const duration = Date.now() - startTime;
    
    // Reset del contatore timeout se la richiesta ha successo
    if (timeoutTrackingByProvider[provider] > 0) {
      logAbortInfo(`Provider ${provider} ha ricevuto risposta dopo ${duration}ms - reset timeout counter`);
    }
    timeoutTrackingByProvider[provider] = 0;
    retryAttemptsByProvider[provider] = 0;
    
    logAbortInfo(`Richiesta completata in ${duration}ms per ${model} - status=${r.status}`);
    return { ok: r.ok, status: r.status, duration };
  } catch (e) {
    const duration = Date.now() - startTime;
    const errorMessage = String(e.message || e);
    
    // Verifica se l'abort è stato causato da timeout o da altro motivo
    if (controller.signal.aborted) {
      if (timedOut) {
        // Abort causato da timeout
        timeoutTrackingByProvider[provider] = (timeoutTrackingByProvider[provider] || 0) + 1;
        const timeoutCount = timeoutTrackingByProvider[provider];
        const backoffMs = getProviderBackoffMs(provider);
        
        logAbortInfo(`TIMEOUT per ${model} dopo ${TIMEOUT_MS}ms (${duration}ms total)`, true,
          `timeout #${timeoutCount} per provider, backoff ${Math.round(backoffMs/1000)}s`);
        
        // Se 2 timeout consecutivi, aggiungi a skippedProviders
        if (timeoutCount >= 2) {
          skippedProviders.add(model);
          logAbortInfo(`Provider ${provider}: 2 timeout consecutivi, modello ${model} aggiunto a skippedProviders`, true);
        }
        
        // Se abbastanza timeout, aggiungi anche il provider al cooldown
        if (timeoutCount >= TRAIN_MAX_TIMEOUT_SKIP && !skippedProviders.has("COOLDOWN:" + provider)) {
          skippedProviders.add("COOLDOWN:" + provider);
          logAbortInfo(`Provider ${provider}: ${TRAIN_MAX_TIMEOUT_SKIP} timeout consecutivi (totale), skip per questo ciclo`, true);
        }
      } else {
        // Abort manuale (es. shutdown) - include il motivo reale
        const shutdownReason = abortReason || (e.name === 'AbortError' ? 'shutdown' : errorMessage);
        logAbortInfo(`Abort per ${model} dopo ${duration}ms`, false,
          `motivo: ${shutdownReason || 'signal aborted'}`);
      }
    } else {
      // Errore diverso da abort
      logAbortInfo(`Errore per ${model} dopo ${duration}ms`, false, errorMessage);
    }
    
    return { 
      ok: false, 
      status: 0, 
      error: String(e.message || e),
      duration: duration
    };
  } finally {
    clearTimeout(timer);
  }
}

function isProviderFlagged(provider) {
  const db = new Database(DB_PATH, { readonly: true });
  try {
    const row = db.prepare(
      "SELECT needs_attention, permanent FROM provider_history WHERE provider = ?"
    ).get(provider);
    return !!(row && (Number(row.needs_attention) || Number(row.permanent)));
  } catch {
    return false;
  } finally {
    db.close();
  }
}

async function main() {
  log("=================================================");
  log("Train daemon avviato");
  log(`  Proxy:        ${PROXY}`);
  log(`  DB:           ${DB_PATH}`);
  log(`  Provider:     ${PROVIDER || "<tutti>"}`);
  log(`  Delay:        ${DELAY_MS}ms`);
  log(`  Cycle delay:  ${CYCLE_DELAY}ms`);
  log(`  Timeout:      ${TIMEOUT_MS}ms`);
  log(`  Skip tested:  ${SKIP_TESTED}`);
  log(`  Max input:    ${MAX_INPUT}`);
  log(`  Exclude:      ${EXCLUDE_PROVIDERS.length > 0 ? EXCLUDE_PROVIDERS.join(", ") : "<nessuno>"}`);
  log(`  PID:          ${process.pid}`);
  log("  (gli esiti per-model sono visibili sulla dashboard)");
  log("=================================================");

  let cycle = 0;
  let totalOk = 0, totalFail = 0;
  let consecutive404 = 0;

  // Initial status update
  updateTrainingStatus(totalOk, totalFail, cycle);

  while (running) {
    cycle++;
    cycleStats.cycleStart = Date.now();
    cycleStats.cycleOk = 0;
    cycleStats.cycleFail = 0;
    const models = loadModels();
    log(`--- Ciclo #${cycle}: ${models.length} modelli da testare ---`);

    if (models.length === 0) {
      // Log dettagliato per capire perché non ci sono modelli disponibili
      try {
        const db = new Database(DB_PATH, { readonly: true });
        const totalCatalog = db.prepare("SELECT COUNT(*) as count FROM catalog").get().count;
        const flaggedProviders = db.prepare(`
          SELECT provider, needs_attention, permanent, cooldown_until
          FROM provider_history
          WHERE needs_attention = 1 OR permanent = 1 OR cooldown_until > ?
        `).all(Date.now());
        const permanentlyBannedModels = db.prepare("SELECT COUNT(*) as count FROM models WHERE permanent = 1").get().count;
        const expiredCooldowns = db.prepare("SELECT COUNT(*) as count FROM models WHERE cooldown_until > ? AND cooldown_until < ?").all(Date.now(), Date.now() + 60000);
        
        log(`  🔍 Analisi modelli non disponibili:`);
        log(`     - Totali nel catalogo: ${totalCatalog}`);
        log(`     - Modelli permanentmente bannati: ${permanentlyBannedModels}`);
        log(`     - Provider con problems: ${flaggedProviders.length}`);
        if (flaggedProviders.length > 0) {
          for (const fp of flaggedProviders) {
            const cooldownInfo = fp.cooldown_until > Date.now()
              ? `cooldown fino a ${(fp.cooldown_until - Date.now())/1000}s`
              : 'nessun cooldown';
            log(`       • ${fp.provider}: needs_attention=${fp.needs_attention}, permanent=${fp.permanent}, ${cooldownInfo}`);
          }
        }
        db.close();
      } catch (e) {
        log(`     Warning: Impossibile leggere lo stato database: ${e.message}`);
      }
      log(`  ⏳ Aspetto ${CYCLE_DELAY}ms prima del prossimo ciclo...`);
      await sleep(CYCLE_DELAY).catch(() => {});
      continue;
    }

    let ok = 0, fail = 0;
    const failCountByProvider = {};
    const timeoutCountByProvider = {};
    skippedProviders.clear();

    for (const model of models) {
      if (!running) break;

      const provider = model.split("/")[0];

      if (skippedProviders.has(model)) continue;
      if (skippedProviders.has(provider)) continue;
      if (skippedProviders.has("COOLDOWN:" + provider)) continue;
      const zooState = await waitForZoo();
      // Ricontrolla: il provider potrebbe essere andato in cooldown durante il ciclo
      if (isProviderFlagged(provider)) {
        skippedProviders.add("COOLDOWN:" + provider);
        log(`  → provider ${provider} flagged durante il ciclo, skip`);
        continue;
      }
      if (!running) break;
      const forcedDelay = zooState === 'forced' ? 8000 : DELAY_MS;

      // Check se provider è stato aggiunto a skippedProviders per timeout
      if (skippedProviders.has("COOLDOWN:" + provider)) {
        log(`  → provider ${provider} in cooldown (timeout), skip`);
        continue;
      }

      currentModel = model;
      log(`  → test ${model}`);
      const result = await testModel(model);
      log(`  ← status=${result.status} ok=${result.ok}${result.error ? ' err=' + result.error : ''}${result.duration ? ' dur=' + result.duration + 'ms' : ''}`);
      currentModel = null;

      if (result.ok) {
        ok++; totalOk++;
        cycleStats.cycleOk++;
        cycleStats.totalOk++;
        consecutive404 = 0;
        failCountByProvider[provider] = 0;
        // Reset timeout tracking al successo
        timeoutTrackingByProvider[provider] = 0;
        retryAttemptsByProvider[provider] = 0;
      } else {
        fail++; totalFail++;
        cycleStats.cycleFail++;
        cycleStats.totalFail++;
        // Timeout (0) → skippa il modello E conta verso il provider (configurabile via TRAIN_MAX_TIMEOUT_SKIP)
        if (result.status === 0) {
          skippedProviders.add(model);
          timeoutCountByProvider[provider] = (timeoutCountByProvider[provider] || 0) + 1;
          if (timeoutCountByProvider[provider] >= TRAIN_MAX_TIMEOUT_SKIP && !skippedProviders.has("COOLDOWN:" + provider)) {
            skippedProviders.add("COOLDOWN:" + provider);
            log(`  → provider ${provider}: ${TRAIN_MAX_TIMEOUT_SKIP} timeout consecutivi, skip per questo ciclo`);
          }
        } else {
          // 5xx/404/403 → conta verso il provider
          failCountByProvider[provider] = (failCountByProvider[provider] || 0) + 1;

          if (result.status >= 500) {
            skippedProviders.add(model);
          }

          if (result.status === 404) {
            consecutive404++;
            skippedProviders.add(model);
            // 404 is a transient error per config/bandit.json - apply 2min cooldown, NOT permanent ban
            // FIX: Removed permanent ban for 404 to align with transient error classification
            try {
              const db = new Database(DB_PATH, { readonly: false });
              const cooldownMs = 120000; // 2 minutes, matches config/bandit.json transient-404
              const cooldownUntil = Date.now() + cooldownMs;
              db.prepare(`
                INSERT OR IGNORE INTO models (id, provider, permanent, banned_since, N, sum_reward, fails, cooldown_until, last_used_index)
                VALUES (?, ?, 0, 0, 0, 0, 1, ?, 0)
              `).run(model, provider, cooldownUntil);
              db.prepare(`
                UPDATE models SET
                  fails = fails + 1,
                  cooldown_until = CASE WHEN cooldown_until = 0 OR cooldown_until < ? THEN ? ELSE cooldown_until END
                WHERE id = ?
              `).run(cooldownUntil, cooldownUntil, model);
              db.close();
              log(`  ⏳ Modello ${model} restituito 404: applicato cooldown 2min (transient error, non ban permanente)`);
            } catch (e) {
              // ignore db error
            }
          } else {
            consecutive404 = 0;
          }
        }
      }

      // Skip provider SOLO dopo N fail dello stesso provider in questo ciclo (configurabile via TRAIN_MAX_FAIL_SKIP)
      if (failCountByProvider[provider] >= TRAIN_MAX_FAIL_SKIP && !skippedProviders.has("COOLDOWN:" + provider)) {
        skippedProviders.add("COOLDOWN:" + provider);
        log(`  → provider ${provider} ha fallito ${TRAIN_MAX_FAIL_SKIP} volte, skip per questo ciclo`);
      }

      // Se troppi 404 di fila → pausa
      if (consecutive404 >= 10) {
        log(`  → ${consecutive404} 404 di fila, pausa 60s`);
        await sleep(60000);
        consecutive404 = 0;
      }
    }

    log(`--- Ciclo #${cycle} chiuso: OK=${ok} FAIL=${fail} (totale: OK=${totalOk} FAIL=${totalFail}) ---`);
    updateTrainingStatus(totalOk, totalFail, cycle);
    if (running) {
      log(`Pausa ${CYCLE_DELAY}ms prima del prossimo ciclo...`);
      // Update status periodically during the long inter-cycle pause to keep daemon "alive"
      const pauseStart = Date.now();
      while (running && Date.now() - pauseStart < CYCLE_DELAY) {
        const remaining = CYCLE_DELAY - (Date.now() - pauseStart);
        const sleepChunk = Math.min(5000, remaining); // Update every 5 seconds
        await sleep(sleepChunk).catch(() => {});
        if (running) updateTrainingStatus(totalOk, totalFail, cycle);
      }
    }
  }

  // Final status update on shutdown
  running = false;
  updateTrainingStatus(totalOk, totalFail, cycle);
  log("=================================================");
  log(`Train daemon terminato. Totale: OK=${totalOk} FAIL=${totalFail}`);
  log("=================================================");
}

main().catch(e => {
  // DIAGNOSTIC: log full error details to validate AbortError crash hypothesis
  console.error("Errore fatale:", e);
  console.error("[TRAIN-DIAG] name=%s message=%s stack=%s", e?.name, e?.message, e?.stack);
  process.exit(1);
});