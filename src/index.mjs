import express from "express";
import http from "node:http";
import { createHash } from "node:crypto";
import { info as slogInfo, warn as slogWarn, error as slogError, debug as slogDebug } from "./structured-logger.mjs";
import * as tracker from "./request-tracker.mjs";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import "dotenv/config";
import path from "path";
import { fileURLToPath } from "url";
import { DiscountedUCB1Bandit } from "./bandit.mjs";
import { HealthChecker, sanitizeBaseUrl, buildEndpointUrl } from "./health-check.mjs";
import { Notifier } from "./notifier.mjs";
import { initRegistry, detectProfile, listDiscovered, labelDiscovered, registryStats, registrySignatures, dismissDiscovered, profileMultiplier } from './modes-registry.mjs';
import { createThrottledLogger, isLowValueNoise, buildDenylistRegex, isCorsDebugEnabled, isDebugVerboseEnabled, readDebugVerboseTtlMs, createTtlFlag, isPollingPath, initDenylistFromEnv } from "./log-throttle.mjs";
import fs from "node:fs";
import * as WebSocket from "ws";
import { createPunishmentEvents, formatEventPayload, initializeEventBuffer, getEventCount } from "./events.mjs";
import { getStatsAggregator } from "./stats-aggregator.mjs";
import { initializePrefetch } from "./model-prefetch.mjs";
import { checkPortAvailable, getPortInfo } from "./port-utils.mjs";
EventEmitter.defaultMaxListeners = 50;

// Unhandled rejection handler for diagnostic purposes
process.on('unhandledRejection', (reason, promise) => {
  const ts = new Date().toISOString();
  try {
    slogError(`[${ts}] [FATAL] Unhandled Rejection:`, reason?.message || reason);
    slogError(`[${ts}] [FATAL] Stack:`, reason?.stack);
  } catch (logErr) {
    console.error(`[${ts}] [FATAL] Unhandled Rejection:`, reason?.message || reason);
    console.error(`[${ts}] [FATAL] Stack:`, reason?.stack);
    console.error(`[${ts}] [FATAL] Logger error:`, logErr?.message || logErr);
  }
});

// Aggiungi handler globale per Eccezioni non catturate, se non già presente
process.on('uncaughtException', (error) => {
  const ts = new Date().toISOString();
  try {
    slogError(`[${ts}] [FATAL] Uncaught Exception:`, error?.message || error);
    slogError(`[${ts}] [FATAL] Stack:`, error?.stack);
  } catch (logErr) {
    console.error(`[${ts}] [FATAL] Uncaught Exception:`, error?.message || error);
    console.error(`[${ts}] [FATAL] Stack:`, error?.stack);
    console.error(`[${ts}] [FATAL] Logger error:`, logErr?.message || logErr);
  }
  // Non chiudiamo qui per evitare crash, lasciamo che il processo continui o gestisca l'errore
});

// Pre-compiled regex patterns for static fallback model filtering
// Used in fallback loop to efficiently filter out non-viable fallback models
// These patterns identify non-chat models (image generation, audio, embeddings, etc.)
const NON_CHAT_FALLBACK_PATTERN = /(^|[-_/])(dall-e|stable-diffusion|imagen|sdxl|flux|midjourney|image-generation|playground|aihorde|tts|speech|stt|whisper|voice|audio|embed|embedding|rerank|moderation)([-_/]|$)/i;
const IMAGE_MODEL_FALLBACK_PATTERN = /image/i;
// Define ES module __dirname and __filename at the top (before they are used)
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
slogInfo("[STARTUP] Server loading index.mjs");

// WebSocket server instance and punishment event tracking
let wss = null;
const scriptOutputClients = new Map(); // pid -> Set of WebSocket connections
let statsAggregator = null; // Stats aggregator singleton (real-time statistics from punishment event stream)

// Centralized audit logger for script executions
const auditLogPath = path.join(__dirname, "../scripts/audit.log");
const auditLogger = {
  write: (entry) => {
    const logLine = `[${new Date().toISOString()}] ${JSON.stringify(entry)}\n`;
    try {
      fs.appendFileSync(auditLogPath, logLine);
    } catch (e) {
      slogError("[AUDIT] Failed to write audit log:", e.message);
    }
  }
};

// Broadcast script output to WebSocket clients
function broadcastScriptOutput(pid, data) {
  const clients = scriptOutputClients.get(pid);
  if (clients) {
    for (const ws of clients) {
      if (ws.readyState === WebSocket.WebSocket.OPEN) {
        ws.send(JSON.stringify(data));
      }
    }
  }
}


let server;
const app = express();
app.use((req, res, next) => {
  // R1: this middleware sits upstream of every other layer, so it used to log
  // one line per request — including every dashboard poll.  Opt-in via
  // CORS_DEBUG=true (default: silent).
  if (isCorsDebugEnabled()) {
    slogInfo(`[CORS/DEBUG] Incoming ${req.method} ${req.path} from origin: ${req.headers.origin || 'direct/same-origin'}`);
  }
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, x-api-token");
  res.setHeader("Access-Control-Allow-Credentials", "true");
  if (req.method === "OPTIONS") {
    // Allow WebSocket upgrade requests
    if (req.headers.upgrade && req.headers.upgrade.toLowerCase() === "websocket") {
      return res.sendStatus(204);
    }
    return res.sendStatus(204);
  }
  next();
});
app.use(express.json({ limit: "50mb" }));

/** Model-id fragments that identify an image-generation model. */
const IMAGE_MODEL_PATTERNS = [
  'dall-e', 'stable-diffusion', 'midjourney', 'flux',
  'imagen', 'sdxl', 'sd-xl', 'playground', 'aihorde'
];

/**
 * Strict verb + image-noun adjacency.
 *
 * The previous heuristic ("any ambiguous verb anywhere" + "any image noun anywhere")
 * produced false positives on ordinary coding prompts such as
 * "design the new icon for the app" or "Can you render the scene for me?".
 * Now the noun must directly follow the verb (article + up to 2 adjectives allowed).
 */
const STRICT_IMAGE_INTENT_RE =
  /\b(?:draw|paint|render|visualize|illustrate|sketch|generate|create|make)\s+(?:an?\s+)?(?:[a-z][\w-]*\s+){0,2}?(?:portrait|painting|picture|image|artwork|illustration|landscape|wallpaper|avatar|banner|sunset)\b/i;

export function isImageGenerationRequest(body) {
   // Handle null or undefined body
   if (!body) {
     return false;
   }

   const modelId = body.model ? String(body.model).toLowerCase() : null;
   const isImageModel =
     !!modelId &&
     (IMAGE_MODEL_PATTERNS.some(pattern => modelId.includes(pattern)) || modelId.startsWith('aihorde/'));

   const hasImageParams =
     (body.n !== undefined && typeof body.n === 'number' && body.n > 0) ||
     (body.size && /^\d+x\d+$/.test(body.size)) ||
     (body.response_format && ['b64_json', 'url'].includes(body.response_format));

   // R1 - the requested model is an image-generation model: always an image request.
   if (isImageModel) {
     slogInfo(`[DEBUG] isImageGenerationRequest: image model id (${modelId}) -> true`);
     return true;
   }

   // R2 - image-generation payload shape: a `prompt` without any `messages`.
   if (body.prompt && (!body.messages || body.messages.length === 0)) {
     // Validate image-specific parameters if present
     const hasInvalidImageParams =
       (body.n !== undefined && (typeof body.n !== 'number' || body.n <= 0)) ||
       (body.size && !/^\d+x\d+$/.test(body.size)) ||
       (body.response_format && !['b64_json', 'url'].includes(body.response_format));

     if (hasInvalidImageParams) {
       slogInfo(`[DEBUG] isImageGenerationRequest: prompt without messages but invalid image params -> false`);
       return false;
     }

     // Image-specific parameters (n / size / response_format) confirm the intent.
     if (hasImageParams) {
       slogInfo(`[DEBUG] isImageGenerationRequest: prompt without messages + image params -> true`);
       return true;
     }

     // No model at all: cannot be a routed chat completion -> treat as image request.
     if (!modelId) {
       slogInfo(`[DEBUG] isImageGenerationRequest: prompt without messages and without model -> true`);
       return true;
     }

     // A chat model (gpt-4o, ...) with a `prompt` field and no image params is a
     // regular chat request: NEVER classify it as image generation (false positive).
     slogInfo(`[DEBUG] isImageGenerationRequest: prompt + chat model (${modelId}) without image params -> false (not image gen)`);
     return false;
   }

   // R3 - explicit image generation intent inside the last user message.
   if (Array.isArray(body.messages) && body.messages.length > 0) {
     const lastUserMessage = body.messages
       .filter(m => m.role === 'user')
       .pop();

     if (lastUserMessage && lastUserMessage.content) {
       const content = typeof lastUserMessage.content === 'string'
         ? lastUserMessage.content
         : JSON.stringify(lastUserMessage.content);

       const contentLower = content.toLowerCase();

       const explicitImagePhrases = [
         'generate image', 'create image', 'generate a picture', 'create a picture',
         'make a picture', 'generate picture', 'text to image', 'image from text',
         'create artwork', 'generate artwork', 'make an image', 'generate an image',
         'create an image'
       ];

       if (explicitImagePhrases.some(phrase => contentLower.includes(phrase))) {
         slogInfo(`[DEBUG] isImageGenerationRequest: explicit phrase match: ${contentLower}`);
         return true;
       }

       if (STRICT_IMAGE_INTENT_RE.test(content)) {
         slogInfo(`[DEBUG] isImageGenerationRequest: strict verb+noun intent match: ${contentLower.slice(0, 160)}`);
         return true;
       }
     }
   }

   return false;
 }

export function convertImageGenerationToChatCompletion(imageGenResponse) {
  // Check for missing or empty data array
  if (!imageGenResponse || !imageGenResponse.data || !Array.isArray(imageGenResponse.data) || imageGenResponse.data.length === 0) {
    // Fallback to basic structure if conversion fails
    return {
      id: 'chatcmpl-' + Math.random().toString(36).substr(2, 9),
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: 'image-generation',
      choices: [{
        index: 0,
        message: {
          role: 'assistant',
          content: '[Image generated successfully]'
        },
        finish_reason: 'stop'
      }],
      usage: {
        prompt_tokens: 0,
        completion_tokens: 0,
        total_tokens: 0
      }
    };
  }

  // We know we have at least one element in the data array
  // Extract the first image URL or base64 data
  const firstImage = imageGenResponse.data[0];
  let imageContent = '';

  if (firstImage && firstImage.url) {
    imageContent = firstImage.url;
  } else if (firstImage && firstImage.b64_json) {
    imageContent = `data:image/png;base64,${firstImage.b64_json}`;
  } else {
    imageContent = '[Image generated]';
  }

  return {
    id: 'chatcmpl-' + Math.random().toString(36).substr(2, 9),
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: imageGenResponse.model || 'image-generation',
    choices: [{
      index: 0,
      message: {
        role: 'assistant',
        content: imageContent
      },
      finish_reason: 'stop'
    }],
    usage: {
      prompt_tokens: imageGenResponse.usage?.prompt_tokens || 0,
      completion_tokens: imageGenResponse.usage?.completion_tokens || 0,
      total_tokens: imageGenResponse.usage?.total_tokens || 0
    }
  };
}

// ========================================
// UCB1 SCORE HELPER
// ========================================
/**
 * Compute the UCB1 score for a model (without random tie-breaker).
 * Used for pinned models where we don't want the random noise.
 */
function computeUCB1Score(modelId, bandit, totalObservations, profile) {
  const modelInfo = bandit.getModelInfo(modelId);
  if (!modelInfo) return 0;
  
  const N = modelInfo.N || 0;
  const sum_reward = modelInfo.sum_reward || 0;
  const avgReward = N > 0 ? sum_reward / N : 1.0;
  const avgLatency = modelInfo.avg_latency || 250;
  const baselineLatency = 500;
  const latencyFactor = baselineLatency / Math.max(avgLatency, 100);
  const qualitySpeedScore = avgReward * latencyFactor;
  
  let ucbScore;
  if (N === 0) {
    // Prioritize untested models (N = 0) with high optimistic bonus
    ucbScore = 2.0 * qualitySpeedScore + 0.8 * Math.sqrt(Math.log(totalObservations + 1) / 1);
  } else {
    const explorationBonus = 0.5 * Math.sqrt(Math.log(totalObservations + 1) / N);
    ucbScore = (avgReward + explorationBonus) * qualitySpeedScore;
  }
  
  // Apply profile multiplier (no random tie-breaker for deterministic pinned model scoring)
  const mult = profileMultiplier(profile, modelId);
  return ucbScore * mult;
}

// ========================================
// VALIDAZIONE RISPOSTA
// ========================================
function validateNonStreamResponse(data, opts = {}) {
  const requireTools = opts.requireTools === true;
  if (!data || typeof data !== "object") return "empty response body";

  // Errori espliciti ovunque nel body
  if (data.error) return "body.error: " + (data.error.message || JSON.stringify(data.error).slice(0, 100));
  if (data.code && data.code >= 400) return "body.code: " + data.code;
  if (data.type === "error") return "body.type=error";

  // Struttura choices
  if (!Array.isArray(data.choices) || data.choices.length === 0) return "no choices";

  const ch = data.choices[0];
  if (!ch || !ch.message) return "no message in choice[0]";

  // Contenuto vuoto (né content né tool_calls né reasoning)
  const content = ch.message.content;
  const toolCalls = ch.message.tool_calls;
  const reasoning = ch.message.reasoning_content || ch.message.reasoning;

  const hasText = typeof content === "string" && content.trim().length > 0;
  const hasTools = Array.isArray(toolCalls) && toolCalls.length > 0;
  const hasReasoning = typeof reasoning === "string" && reasoning.trim().length > 0;

  if (!hasText && !hasTools) {
    // Se ha solo reasoning, è un reasoning model troncato (max_tokens)
    if (hasReasoning) return "only reasoning, no content (max_tokens too low?)";
    return "empty content";
  }

  // Finish reason anomali
  const fr = ch.finish_reason;
  if (fr === "content_filter") return "content_filter";
  // "length" è ok se ha contenuto; è solo un warning

    // Rileva "errore" mascherato da risposta normale (200 OK con contenuto di avviso)
  if (typeof content === "string" && /run out of usage|out of credits|quota exceeded|insufficient.*balance|upgrade.*plan/i.test(content)) {
    return "provider-quota-exceeded: " + content.slice(0, 100);
  }
  // === Se la richiesta aveva tools, il modello DEVE aver chiamato almeno un tool ===
  if (requireTools && !hasTools) {
    // Eccezione: se il modello ha esplicitamente rifiutato, non è colpa sua
    const t = (content || "").toLowerCase();
    const legitRefusal = /(non posso|cannot|can't|not able|refuse|sorry.*can't)/i.test(t);
    if (!legitRefusal) {
      return "no-tool-call-but-required (model ignored tools)";
    }
  }

  return null;  // valida
}

function validateStreamAccumulated(raw, opts = {}) {
  const requireTools = opts.requireTools === true;
            // DEBUG risposta stream
            if (requireTools) {
              const toolCallMatches = raw.match(/"tool_calls"/g);
              const toolNames = [...raw.matchAll(/"name"\s*:\s*"([^"]+)"/g)].map(m => m[1]).slice(0, 5);
              slogInfo(`[RESPONSE-STREAM] tool_calls found: ${toolCallMatches?.length || 0} | names: ${toolNames.join(", ")}`);
            }
  if (!raw || raw.length === 0) return "empty stream";
    if (/^\s*data:\s*\{\s*"error"/m.test(raw)) {
      // Estrai la riga data: che contiene "error" — NON la prima riga data: {...}
      // (il primo data: può essere un keepalive con delta vuoto)
      let payload = "";
      for (const line of raw.split("\n")) {
        const t = line.trim();
        if (t.startsWith("data:") && t.includes('"error"')) {
          payload = t.slice(5).trim();
          break;
        }
      }
      if (!payload) payload = raw.slice(0, 2000);

      let innerMessage = "";
      let status = 0;
      let code = "";
      try {
        const parsed = JSON.parse(payload);
        const errObj = parsed.error || {};
        innerMessage = errObj.message || "";
        if (innerMessage && typeof innerMessage.trim !== 'function') {
           slogError(`[DEBUG SSE ERROR] innerMessage is not a string with trim: ${typeof innerMessage}, value: ${JSON.stringify(innerMessage)}`);
           innerMessage = String(innerMessage);
        }
        code = errObj.code || "";
        if (code === "model_shutdown") status = 410;
        else if (code === "model_not_found") status = 400;
        else if (/unknown provider for model|not supported|model_not_found/i.test(innerMessage)) status = 400;
        else if (/does not exist|not found|no longer available/i.test(innerMessage)) status = 404;
        else if (/quota|rate limit/i.test(innerMessage)) status = 429;
      } catch (_) {}
      slogError(`[SSE ERROR RAW] ${payload.slice(0, 600)}`);
      return { reason: "SSE contains error", status, message: innerMessage || payload.slice(0, 500) };
    }
  // Estrai l'ultimo data: {...} utile e verifica se ha contenuto
  const lines = raw.split("\n").filter(l => l.startsWith("data: "));
  if (lines.length === 0) return "no SSE data lines";

  let hasContent = false;
  let hasTools = false;
  for (const line of lines) {
    const json = line.slice(6).trim();
    if (json === "[DONE]") continue;
    try {
      const obj = JSON.parse(json);
      if (obj.error) return "SSE chunk error: " + (obj.error.message || "").slice(0, 100);
      const delta = obj.choices?.[0]?.delta;
      if (!delta) continue;
      if (typeof delta.content === "string" && delta.content.length > 0) hasContent = true;
      if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) hasTools = true;
    } catch {}
  }
  if (requireTools && !hasTools) {
    // Controlla se c'è stato un rifiuto legittimo nel testo accumulato
    const legitRefusal = /(non posso|cannot|can't|not able|refuse)/i.test(raw);
    if (!legitRefusal) {
      return "no-tool-call-but-required (model ignored tools)";
    }
  }

  if (!hasContent && !hasTools) return "stream has no content nor tool_calls";
  return null;  // valida
}
// Compressione d'emergenza: pochi messaggi ma uno è enorme (system/env_details).
// Tronca il messaggio più grande finché il totale scende sotto targetTokens.
function truncateBiggestMessage(body, targetTokens) {
  if (!body || typeof body !== "object") return null;
  const messages = body.messages;
  if (!Array.isArray(messages) || messages.length === 0) return null;

  const msgText = (m) => {
    if (typeof m.content === "string") return m.content;
    if (Array.isArray(m.content)) return m.content.map(p => p?.text || "").join("\n");
    return JSON.stringify(m.content || "");
  };
  const msgTokens = (m) => Math.ceil(msgText(m).length / 3);

  // Trova il messaggio più grande
  let idx = 0;
  for (let k = 1; k < messages.length; k++) {
    if (msgTokens(messages[k]) > msgTokens(messages[idx])) idx = k;
  }
  const big = messages[idx];
  const bigText = msgText(big);
  const bigTokens = msgTokens(big);

  // Se è già piccolo, non c'è nulla da tagliare
  if (bigTokens < 2000) return null;

  // Calcola quanti char tenere: proporzione rispetto al target
  const totalTokens = messages.reduce((s, m) => s + msgTokens(m), 0);
  const keepRatio = Math.max(0.15, Math.min(0.9, targetTokens / Math.max(1, totalTokens)));
  const keepChars = Math.max(2000, Math.ceil(bigText.length * keepRatio));
  const removedChars = bigText.length - keepChars;
  const removedTokens = Math.ceil(removedChars / 3);

  const truncated = bigText.slice(0, keepChars)
    + `\n\n[... troncato: ${removedTokens} token rimossi per limite contesto ...]`;

  const newMsg = Array.isArray(big.content)
    ? { ...big, content: [{ type: "text", text: truncated }] }
    : { ...big, content: truncated };

  const newMessages = messages.slice();
  newMessages[idx] = newMsg;
  const newBody = { ...body, messages: newMessages };
  return { body: newBody, omitted: 0, truncatedBig: true, removedTokens };
}
// ========================================
// CONTEXT COMPRESSION (sliding window per agent di coding)
// ========================================
// Mantiene: system + primo user + ultimi N messaggi.
// Rispetta i confini dei blocchi tool_call/tool result (non li spezza mai).
function compressBody(body, targetTokens) {
  if (!body || typeof body !== "object") return null;
  const messages = body.messages;
  if (!Array.isArray(messages) || messages.length === 0) return null;
  // Con pochi messaggi (2-5), la compressione strutturale non ha nulla da rimuovere.
  // Tronca direttamente il messaggio più grande.
  if (messages.length < 6) {
    return truncateBiggestMessage(body, targetTokens);
  }
  // 1. Prendi system + primo user (parte "fissa")
  const head = [];
  let i = 0;
  while (i < messages.length && messages[i].role === "system") {
    head.push(messages[i]);
    i++;
  }
  if (i < messages.length && messages[i].role === "user") {
    head.push(messages[i]);
    i++;
  }

  // 2. Trova un boundary sicuro per la coda:
  //    non deve iniziare con un "tool" orfano (deve essere user o assistant senza tool_calls pendenti).
  const TAIL_TARGET = 8;
  let tailStart = Math.max(i, messages.length - TAIL_TARGET);
  while (tailStart > i && tailStart < messages.length) {
    const m = messages[tailStart];
    if (m.role === "user" || (m.role === "assistant" && !m.tool_calls)) break;
    tailStart++;
  }
  // Se ci siamo spostati troppo avanti, non è comprimibile in modo sicuro
  if (tailStart >= messages.length - 1) return null;
  if (tailStart <= i) return null;

  // 3. Verifica che head non finisca con un assistant con tool_calls (orfano)
  //    Se sì, rimuovi l'ultimo elemento di head.
  while (head.length > 0 && head[head.length - 1].role === "assistant" && head[head.length - 1].tool_calls) {
    head.pop();
  }

  const tail = messages.slice(tailStart);
  const omitted = tailStart - i;

  const compressed = [
    ...head,
    {
      role: "user",
      content: `[Sistema: ${omitted} messaggi intermedi omessi per ridurre il contesto. Se hai bisogno di dettagli su passaggi precedenti, chiedili esplicitamente.]`
    },
    ...tail
  ];

  const newBody = { ...body, messages: compressed };
  // Verifica dimensione risultante
  // Iterative reduction instead of recursive calls to prevent Maximum call stack size exceeded
  let currentBody = newBody;
  let totalOmitted = omitted;
  let iterations = 0;
  
  while (iterations < 10) {
    const s = JSON.stringify(currentBody);
    const newTokens = Math.ceil(s.length / 3);
    if (newTokens <= targetTokens) break;

    const nextRes = truncateBiggestMessage(currentBody, targetTokens);
    if (!nextRes || !nextRes.body) break;
    currentBody = nextRes.body;
    totalOmitted += (nextRes.omitted || 0);
    iterations++;
  }

  return { body: currentBody, omitted: totalOmitted };
}
// Access log: solo le route API (v1), escludendo metriche e log (che vengono
// pollate ogni secondo dalla dashboard). Esclude anche gli asset statici.
app.use((req, res, next) => {
  if (req.path === "/manifest.json") {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  }
  next();
});

// R4: consolidated throttling helpers (see src/log-throttle.mjs).
// Both the dashboard-stats and the /v1/models log lines use the SAME helper
// factory; only the window differs.  Env var names are preserved.
const MODELS_LOG_THROTTLE_MS = parseInt(process.env.MODELS_LOG_THROTTLE_MS || "60000", 10);
const DASHBOARD_STATS_LOG_INTERVAL_MS = parseInt(process.env.DASHBOARD_STATS_LOG_INTERVAL_MS || "60000", 10);
// R3: throttles the "[DEBUG server] /v1/dashboard/stats serving stats:" line.
const dashboardStatsLogger = createThrottledLogger("dashboard-stats", DASHBOARD_STATS_LOG_INTERVAL_MS);
// R4: throttles the "[API] GET /v1/models ..." line.
const modelsLogger = createThrottledLogger("models", MODELS_LOG_THROTTLE_MS);
// R2: the middleware-level [DASHBOARD_STATS_DEBUG] diagnostic line.
const dashboardStatsDebugLogger = createThrottledLogger("dashboard-stats-debug", DASHBOARD_STATS_LOG_INTERVAL_MS);
// R7: console throttling
const consoleThrottler = createThrottledLogger("console", 1000);

// Single entry point: canonical per-request log + optional verbose body inspection
app.use((req, res, next) => {
  const isApi = req.path.startsWith("/v1/");
  // R5: use consolidated isPollingPath helper from log-throttle.mjs
  const isPolling = isPollingPath(req.path);
  if (req.path === '/v1/dashboard/stats') {
    const { log, message, suppressed } = dashboardStatsDebugLogger.decide(
      `[DASHBOARD_STATS_DEBUG] isApi=${isApi}, isPolling=${isPolling}, condition=${isApi && !isPolling}`
    );
    if (log && (isDebugVerbose() || process.env.DASHBOARD_STATS_DEBUG === 'true')) {
      slogInfo(message + (suppressed > 0 ? ` (soppresse ${suppressed} richieste precedenti)` : ""));
    }
  }
  if (isApi && !isPolling) {
    let suffix = '';
    if (req.method === 'POST' && req.path === '/v1/chat/completions') {
      suffix = req.get('x-source') === 'training' ? ' [TRAIN]' : ' [ZOO]';
    }
    if (isDebugVerbose()) {
      slogInfo(`[DEBUG] Incoming ${req.method} ${req.path}${suffix} source=${req.get('x-source') || '-'} client=${req.ip || req.connection?.remoteAddress || '?'}`);
    } else {
      slogInfo(`[PROXY] ${req.method} ${req.path}${suffix}`);
    }
  }
  next();
});

// API routes must be registered before static middleware to avoid 404s for /v1/* paths
// Static files served after API routes

let bandit;
let banditInitialized = false;

try {
  bandit = new DiscountedUCB1Bandit();
  banditInitialized = true;
  // Wire ring buffer persistence: load recent punishment events from DB into memory on startup
  initializeEventBuffer(bandit);
} catch (err) {
  slogError("[FATAL] Impossibile inizializzare Bandit:", err);
  // Non possiamo chiudere bandit se non è stato creato
  process.exit(1);
}

// Initialize runtime denylist from LOG_BUFFER_DENYLIST env var (overrides DEFAULT_DENYLIST_REGEX)
initDenylistFromEnv();

const notifier = new Notifier({
  urls: (process.env.WEBHOOK_URLS || "").split(",").map(s => s.trim()).filter(Boolean),
  enabled: String(process.env.WEBHOOK_ENABLED || "true").toLowerCase() === "true",
  throttleMs: parseInt(process.env.WEBHOOK_THROTTLE_MS || "300000", 10),
  telegramChatId: process.env.TELEGRAM_CHAT_ID || null
});
bandit.notifier = notifier;

const PORT = process.env.PORT || 8080;
// Parse per-provider health check intervals from environment variable
// Format: "openrouter=180000,groq=600000,nvidia=300000,gemini=300000,mistral=300000"
function parseProviderIntervals(envVar) {
  const intervals = {};
  if (!envVar) return intervals;
  
  const pairs = envVar.split(',');
  for (const pair of pairs) {
    const [provider, interval] = pair.split('=');
    if (provider && interval) {
      const parsed = parseInt(interval.trim(), 10);
      if (!isNaN(parsed) && parsed > 0) {
        intervals[provider.trim()] = parsed;
      }
    }
  }
  return intervals;
}

const providerIntervals = parseProviderIntervals(process.env.HEALTH_CHECK_PROVIDER_INTERVALS_MS);

const healthChecker = new HealthChecker(bandit, {
  baseUrl: sanitizeBaseUrl(process.env.OMNIROUTE_BASE_URL, "http://127.0.0.1:20128/v1"),
  apiKey: process.env.OMNIROUTE_API_KEY || "",
  intervalMs: parseInt(process.env.HEALTH_CHECK_INTERVAL_MS || "300000", 10),
  providerIntervals,
  batchSize: parseInt(process.env.HEALTH_CHECK_BATCH_SIZE || "20", 10),
  timeoutMs: parseInt(process.env.HEALTH_CHECK_TIMEOUT_MS || "15000", 10),
  verbose: String(process.env.HEALTH_CHECK_VERBOSE || "false").toLowerCase() === "true"
});

// ========================================
// AUTH
// ========================================

const DASHBOARD_TOKEN = (process.env.DASHBOARD_TOKEN || process.env.OMNIROUTE_API_KEY || "").trim();
const isPlaceholderToken = !DASHBOARD_TOKEN || DASHBOARD_TOKEN === "your_api_key_here" || DASHBOARD_TOKEN === "YourSecureTokenHere";
const REQUIRE_AUTH = !isPlaceholderToken && DASHBOARD_TOKEN.length > 0;

// Centralized token validation utility
function validateToken(token) {
  if (!token) return false;
  const validDashToken = (process.env.DASHBOARD_TOKEN || "").trim();
  const validApiKey = (process.env.OMNIROUTE_API_KEY || "").trim();
  return token === validDashToken ||
         (validDashToken && token === validDashToken) ||
         (validApiKey && token === validApiKey);
}

function requireAuth(req, res, next) {
  if (!REQUIRE_AUTH) return next();
  const token = req.get("x-api-token") || req.query.token;
  const match = validateToken(token);
  if (isDebugVerbose()) {
    slogInfo(`[DEBUG AUTH] Checking auth for ${req.path}: REQUIRE_AUTH=${REQUIRE_AUTH}, tokenProvided=${Boolean(token)}, match=${match}`);
  }
  if (!match) {
    if (isDebugVerbose()) {
      const validToken = (process.env.DASHBOARD_TOKEN || "").trim() || (process.env.OMNIROUTE_API_KEY || "").trim();
      slogWarn(`[DEBUG server] Unauthorized access attempt to ${req.path}. Token provided: ${Boolean(token)}, expected length: ${validToken.length}, received length: ${token ? token.length : 0}`);
    }
    return res.status(401).json({ error: { message: "Unauthorized" } });
  }
  next();
}

// ========================================
// RING BUFFER PER LOG CIRCOLARI
// ========================================

class RingBuffer {
  constructor(maxSize) {
    this.maxSize = maxSize;
    this.buffer = [];
    this.index = 0;
  }

  push(item) {
    if (this.buffer.length < this.maxSize) {
      this.buffer.push(item);
    } else {
      this.buffer[this.index] = item;
      this.index = (this.index + 1) % this.maxSize;
    }
  }

  getAll() {
    if (this.buffer.length < this.maxSize) {
      return [...this.buffer];
    }
    return [...this.buffer.slice(this.index), ...this.buffer.slice(0, this.index)];
  }

  clear() {
    this.buffer = [];
    this.index = 0;
  }

  replaceLast(item) {
    if (this.buffer.length === 0) return;
    const lastIdx = (this.buffer.length < this.maxSize) ?
                    (this.buffer.length - 1) :
                    ((this.index - 1 + this.maxSize) % this.maxSize);
    this.buffer[lastIdx] = item;
  }

  getLength() {
    return this.buffer.length;
  }
}

const sourceColors = {
  system: "gray",
  ban: "red",
  cooldown: "orange",
  flag: "yellow",
  degraded: "purple",
  training: "blue",
  debug: "cyan",
  zoo: "green",
  proxy: "white"
};

// Maximum number of log entries to keep in the circular buffer
const MAX_LOG_ENTRIES = 500;

const logBuffer = new RingBuffer(MAX_LOG_ENTRIES);

// ========================================
// ACTIVE REQUESTS TRACKER
// ========================================
// Traccia le richieste in corso con: modello scelto, tentativo, tempo, tier
// Toggle debug verbose (in memoria, si resetta al restart)
// R2: seeded from DEBUG_VERBOSE env (default false) and expires after
// DEBUG_VERBOSE_TTL_MS (default 15 min = 900000ms).
const debugFlag = createTtlFlag(
  isDebugVerboseEnabled(),
  readDebugVerboseTtlMs()
);

function isDebugVerbose() {
  return debugFlag.isActive();
}

/**
 * Sanitize error body text before logging to avoid leaking sensitive data
 * (API keys, PII, full stack traces) in console output.
 * Truncates to maxLength and redacts common secret-like patterns.
 */
function sanitizeErrorBody(text, maxLength = 300) {
  if (typeof text !== "string") return String(text ?? "");
  let s = text;
  // Redact potential API keys / tokens (hex-ish, base64-ish, JWT segments)
  s = s.replace(/["'\s:]([A-Za-z0-9_-]{32,})["'\s:]/g, (m) => m.replace(m.slice(1, -1), "REDACTED"));
  s = s.replace(/sk-[A-Za-z0-9]{20,}/g, "sk-REDACTED");
  s = s.replace(/eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "JWT.REDACTED");
  s = s.replace(/bearer\s+[A-Za-z0-9_\-.+/=]+/gi, "Bearer REDACTED");
  return s.length > maxLength ? s.substring(0, maxLength) + "... (truncated)" : s;
}

/**
 * Parse OpenRouter rate limit headers from an HTTP response.
 * Extracts X-RateLimit-Remaining, X-RateLimit-Reset, X-RateLimit-Limit headers
 * and returns an object with remaining calls, reset timestamp (ms), and limit.
 * Returns null if any of the required headers are missing or invalid.
 * 
 * @param {Response} response - The fetch Response object
 * @returns {object|null} - Parsed rate limit info or null
 */
function _parseRateLimitHeaders(response) {
  try {
    const remaining = response.headers.get('X-RateLimit-Remaining');
    const reset = response.headers.get('X-RateLimit-Reset');
    const limit = response.headers.get('X-RateLimit-Limit');
    
    if (remaining === null || reset === null || limit === null) {
      return null;
    }
    
    const remainingNum = parseInt(remaining, 10);
    const resetNum = parseInt(reset, 10);
    const limitNum = parseInt(limit, 10);
    
    // Validate parsed numbers
    if (isNaN(remainingNum) || isNaN(resetNum) || isNaN(limitNum)) {
      return null;
    }
    
    // X-RateLimit-Reset is typically in seconds (Unix timestamp or relative)
    // OpenRouter returns Unix timestamp in seconds, convert to milliseconds
    const resetMs = resetNum < 10000000000 ? resetNum * 1000 : resetNum;
    
    return {
      remaining: remainingNum,
      resetAt: resetMs,
      limit: limitNum
    };
  } catch (e) {
    if (isDebugVerbose()) {
      slogDebug(`[RATE-LIMIT] Error parsing headers: ${e.message}`);
    }
    return null;
  }
}

// Mappa sessionKey → { model, ts }
// Garantisce che la stessa conversazione usi sempre lo stesso modello
// (evita che il bandit cambi modello a metà task, perdendo artifact/tool state)
const sessionModels = new Map();
// Sessione → Map<modelId, failCount>. Un modello che sbaglia 2+ tool call
// nella stessa sessione non viene più ripinnato finché la sessione è attiva.
const sessionBlacklist = new Map();
const SESSION_TTL_MS = 30 * 60 * 1000; // 30 min

function computeSessionKey(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return null;

  // Prendi il system prompt (o, se manca, il primo user message)
  const sys = messages.find(m => m.role === "system");
  const firstUser = messages.find(m => m.role === "user");

  const sysStr = sys
    ? (typeof sys.content === "string" ? sys.content : JSON.stringify(sys.content))
    : "";
  const userStr = firstUser
    ? (typeof firstUser.content === "string" ? firstUser.content : JSON.stringify(firstUser.content))
    : "";

  // 🎯 Usa SOLO il prefisso stabile:
  // - system: primi 800 char (l'header "You are Zoo..." è lì)
  // - user:   primi 300 char (la richiesta originale dell'utente è lì)
  // Tutto ciò che viene dopo è contesto dinamico che cambia ad ogni turno.
  const stableSys  = sysStr.slice(0, 800);
  const stableUser = userStr.slice(0, 300);

  if (!stableSys && !stableUser) return null;

  const hashKey = createHash("md5")
    .update(stableSys + "|" + stableUser)
    .digest("hex")
    .slice(0, 16);

  if (isDebugVerbose()) {
    slogDebug(`[SESSION-HASH] computed key=${hashKey} for prefix sysLen=${stableSys.length} userLen=${stableUser.length}`);
  }

  return hashKey;
}

let requestCounter = 0;
function newRequestId() {
  return `req-${Date.now()}-${++requestCounter}`;
}
// Moltiplicatore reward basato sul tipo di tool chiamato.
// I modelli che rispondono con "ask_followup_question" invece di agire
// prendono reward bassi → UCB1 li declassa.
function computeToolRewardMultiplier(toolNames, hasWrittenInSession) {
  if (!toolNames || toolNames.length === 0) return 0.6;
  const first = String(toolNames[0] || '').toLowerCase();

  if (first === 'ask_followup_question') return 0.5;
  if (first === 'update_todo_list') return 0.8;

  // attempt_completion senza mai aver scritto → conclusione prematura
  if (first === 'attempt_completion') {
    return hasWrittenInSession ? 1.0 : 0.3;
  }

  // Delegare ad un'altra mode è sempre un'azione valida
  if (first === 'new_task') return 1.0;

  // Tool di scrittura/modifica: reward pieno
  const writeTools = ['apply_diff','write_to_file','replace_in_file',
                      'execute_command','insert_content'];
  if (writeTools.includes(first)) return 1.0;

  // Tool di lettura/ricerca: neutro
  const readTools = ['read_file','list_files','search_files','codebase_search'];
  if (readTools.includes(first)) return 1.0;

  return 0.9;
}

// Ritorna true se almeno un assistant message nella history ha chiamato
// un tool di scrittura. Serve per capire se attempt_completion è prematuro.
function sessionHasWritten(messages) {
  const writeTools = new Set(['apply_diff','write_to_file','replace_in_file',
                              'execute_command','insert_content']);
  const msgs = messages || [];

  // Pass 1: raccogli gli id dei tool_call di scrittura
  const writeCallIds = new Set();
  for (const m of msgs) {
    if (m.role !== 'assistant' || !Array.isArray(m.tool_calls)) continue;
    for (const tc of m.tool_calls) {
      const name = (tc.function?.name || tc.name || '').toLowerCase();
      if (writeTools.has(name) && tc.id) writeCallIds.add(tc.id);
    }
  }

  // Fallback legacy: nessun id → comportamento originale (qualsiasi write call → true)
  if (writeCallIds.size === 0) {
    for (const m of msgs) {
      if (m.role !== 'assistant' || !Array.isArray(m.tool_calls)) continue;
      for (const tc of m.tool_calls) {
        const name = (tc.function?.name || tc.name || '').toLowerCase();
        if (writeTools.has(name)) return true;
      }
    }
    return false;
  }

  // Pass 2: cerca i tool_result associati e marca quelli falliti
  const FAIL_RE = /unable to apply all diff|unable to apply any part|no sufficiently similar|edit unsuccessful/i;
  const failedIds = new Set();
  for (const m of msgs) {
    if (m.role !== 'tool') continue;
    const id = m.tool_call_id || m.toolCallId;
    if (!id || !writeCallIds.has(id)) continue;
    const c = typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '');
    if (FAIL_RE.test(c)) failedIds.add(id);
  }

  // True se almeno un write call NON è fallito
  for (const id of writeCallIds) {
    if (!failedIds.has(id)) return true;
  }
  return false;
}
function trackRequestStart(id, meta) {
  tracker.trackRequestStart(id, meta);
}

function trackRequestUpdate(id, patch) {
  tracker.trackRequestUpdate(id, patch);
}

function trackRequestEnd(id) {
  tracker.trackRequestEnd(id);
}

function getActiveRequestsSnapshot() {
  const now = Date.now();
  const allRequests = tracker.getActiveRequestsValues()
    .filter(r => {
      if (!r.model) return true;
      return bandit.isModelAvailable(r.model);
    });

  // Deduplicate by sessionKey: keep only the latest attempt per session
  const sessionMap = new Map();
  const noSessionRequests = [];
  
  for (const r of allRequests) {
    if (r.sessionKey) {
      const existing = sessionMap.get(r.sessionKey);
      if (!existing || r.attempt > existing.attempt) {
        sessionMap.set(r.sessionKey, r);
      }
    } else {
      noSessionRequests.push(r);
    }
  }

  const deduplicated = [...sessionMap.values(), ...noSessionRequests];

  return deduplicated
    .map(r => {
      const info = r.model ? bandit.getModelInfo(r.model) : null;
      const rank = r.model ? bandit.getModelRank(r.model) : null;
      return {
        ...r,
        selectionHistory: r.selectionHistory || [],
        elapsedMs: now - r.startTime,
        elapsedSec: Math.round((now - r.startTime) / 100) / 10,
        N: info?.N ?? null,
        avg: info?.avg ?? null,
        trend: info?.trend ?? 'flat',
        rank,
      };
    }).sort((a, b) => b.startTime - a.startTime);
}

// Ultime richieste completate (per mostrare activity quando idle)
const recentRequests = new RingBuffer(50);

function trackRequestComplete(id, meta) {
  const r = tracker.getRequest(id);
  if (r) {
    const info = r.model ? bandit.getModelInfo(r.model) : null;
    const rank = r.model ? bandit.getModelRank(r.model) : null;
    recentRequests.push({
      ...r,
      ...meta,
      status: r.status || meta?.status || 'success',
      lastError: r.lastError || meta?.lastError || null,
      endedAt: Date.now(),
      durationSec: Math.round((Date.now() - r.startTime) / 100) / 10,
      N: info?.N ?? null,
      avg: info?.avg ?? null,
      trend: info?.trend ?? 'flat',
      rank,
      selectionHistory: r.selectionHistory || bandit.getLastSelectionHistory(),
      triedModels: r.triedModels || []
    });
  }
}

function createLogEntry(message) {
  const timestamp = new Date().toISOString();

  // Determine source and type from message content.
  // NOTE: Punishment events (ban/cooldown/flag/degraded) are intentionally NOT classified here.
  // They are emitted as structured events via logPunishment() in src/events.mjs through the
  // EventEmitter singleton, which is the single source of truth for real-time punishment data.
  // String-parsing here would create drift and duplicate entries in the dashboard.
  let source = 'system';
  let type = null;
  let provider = null;
  let status = null;
  let is_paid = false;

  if (/\[TRAIN\]|\[TRAINING\]|training daemon|train-daemon/i.test(message)) {
    source = 'training';
  } else if (/\[DEBUG\]|debug verbose/i.test(message)) {
    source = 'debug';
  } else if (/\[ZOO\]/i.test(message)) {
    source = 'zoo';
  } else if (/\[SUCCESS\]/i.test(message)) {
    source = 'zoo';
  } else if (/\[UPSTREAM\]|\[FETCH ERR\]|\[STREAM ERR\]|\[STREAM ABORT\]|\[ABORT\]|\[TIMEOUT\]|\[FAILURE\]|\[RETRY\]|\[CONTEXT\]|\[AFFINITY\]|\[FALLBACK\]|\[BANDIT\]|\[ROUTE HANDLER\]|\[API\]|\[CONFIG\]|\[SECURITY\]|\[HEALTH\]|\[DASHBOARD\]|\[MODES\]|\[INIT\]|\[SHUTDOWN\]|\[UNHANDLED\]|\[UNCAUGHT\]|\[FATAL\]/.test(message)) {
    source = 'proxy';
    type = 'proxy_error';
  }

  // Try to extract provider from patterns like "[provider/model]"
  const providerMatch = message.match(/\[([a-z0-9_-]+)\/[a-z0-9_-]+\/?/i);
  if (providerMatch) provider = providerMatch[1];

  // Try to extract HTTP status codes
  const statusMatch = message.match(/\b([45]\d{2})\b/);
  if (statusMatch) status = statusMatch[1];

  // Check for paid-only indicators
  if (/paid-only|is_paid.*1|PAID-ONLY/i.test(message)) is_paid = true;

  // Track active state
  const activeRequests = tracker.getActiveRequestsValues();
  const active = activeRequests.length > 0;
  const activeSec = active ? Math.round(activeRequests.reduce((acc, r) => acc + (Date.now() - r.startTime), 0) / 1000) : 0;
  // This is a rough estimation for elapsedSec based on the newest active request if any
  const elapsedSec = active ? Math.round((Date.now() - activeRequests[0].startTime) / 1000) : 0;
  
  // Use source name as color identifier to match frontend CSS classes (e.g., "zoo", "training", "proxy")
  const color = source;

  return Object.freeze({ timestamp, source, type, provider, status, message, is_paid, active, activeSec, elapsedSec, color });
}

// Module-scoped state for log grouping (replaces global variables to avoid memory leaks)
let _lastLogMessage = null;
let _lastLogTime = 0;
let _logMessageCount = 0;

// R6: ring-buffer denylist — computed ONCE at startup (not per log line) to
// avoid recompiling the RegExp on every pushLog() call.
const logBufferDenylistRegex = buildDenylistRegex(process.env.LOG_BUFFER_DENYLIST);

function pushLog(message) {
   // Low-value polling/debug noise is kept on the terminal but excluded from
   // the ring buffer (unless LOG_BUFFER_DENYLIST overrides).
   if (isLowValueNoise(message, logBufferDenylistRegex)) {
     return;
   }
   // Event grouping: if the same message repeats within 5 seconds, increment counter instead of new log entry
   const now = Date.now();
   if (_lastLogMessage === message && _lastLogTime && (now - _lastLogTime) < 5000) {
      // Same message within 5 seconds, increment counter
      _logMessageCount++;
      // Update the last entry in logBuffer to show the count, but keep immutable history: append new grouped entry
      const groupedMessage = `${message} (x${_logMessageCount + 1})`;
      logBuffer.push(createLogEntry(groupedMessage));
   } else {
      // New message or timeout exceeded, reset counter and log normally
      if (_logMessageCount > 0) {
        // If we had a grouped message, add it with its final count
        const groupedMessage = `${_lastLogMessage} (x${_logMessageCount + 1})`;
        logBuffer.push(createLogEntry(groupedMessage));
      }
      _lastLogMessage = message;
      _logMessageCount = 0;
      _lastLogTime = now;
      logBuffer.push(createLogEntry(message));
   }
 }

// Consolidated request outcome log
function logSuccess(model, dur, opts = {}) {
  const { stream, toolNames, hasWritten, rewardScore, baseReward } = opts;
  const tag = stream ? "[SUCCESS-STREAM]" : "[SUCCESS]";
  slogInfo(`${tag} ${model} in ${dur.toFixed(2)}s ` +
              `(reward: ${(rewardScore || 0).toFixed(3)} = base ${(baseReward || 0).toFixed(3)} ` +
              `x ${(toolNames ? 0.6 : 1).toFixed(1)} tool=${toolNames?.[0] || 'none'} hasWritten=${hasWritten ?? '?'})`);
}

// ========================================
// CONSOLE OVERRIDE CON TRUNCATURA
// ========================================

const originalLog = console.log;
const originalError = console.error;
const originalWarn = console.warn;

function serializeArgs(args) {
  return args.map(arg => {
    if (typeof arg === "string") return arg;
    if (arg instanceof Error) return arg.stack || arg.message;
    try {
      const str = JSON.stringify(arg);
      return str && str.length > 1000 ? str.substring(0, 1000) + "... (truncated)" : str;
    } catch {
      return String(arg);
    }
  }).join(" ");
}

console.log = (...args) => {
  const message = serializeArgs(args);
  const { log, suppressed } = consoleThrottler.decide(message);
  if (log) {
    originalLog(...args);
    if (suppressed > 0) originalLog(`(suppressed ${suppressed} logs)`);
  }
  if (!isLowValueNoise(message, logBufferDenylistRegex)) pushLog(message);
};
console.error = (...args) => {
  const message = serializeArgs(args);
  originalError(...args);
  if (!isLowValueNoise(message, logBufferDenylistRegex)) pushLog("ERROR: " + message);
};
console.warn = (...args) => {
  const message = serializeArgs(args);
  originalWarn(...args);
  if (!isLowValueNoise(message, logBufferDenylistRegex)) pushLog("WARN: " + message);
};

process.on("uncaughtException", (error) => {
  const crashCount = (global.__uncaughtExceptionCount || 0) + 1;
  global.__uncaughtExceptionCount = crashCount;
  slogError(`[UNCAUGHT EXCEPTION #${crashCount}]`, error?.message);
  slogError(`[UNCAUGHT EXCEPTION #${crashCount}] Stack:`, error?.stack);
  slogError(`[UNCAUGHT EXCEPTION #${crashCount}] Name:`, error?.name);
  slogError(`[UNCAUGHT EXCEPTION #${crashCount}] Code:`, error?.code);
  slogError(`[UNCAUGHT EXCEPTION #${crashCount}] Timestamp:`, new Date().toISOString());
  // Non terminare il processo: un errore in una singola richiesta non deve uccidere l'intero proxy.
  // L'errore viene loggato e il server continua a funzionare.
  // Se si tratta di un errore critico (es. EADDRINUSE), il server.on("error") gestirà l'uscita.
});

// ========================================
// MIDDLEWARE
// ========================================

app.use((req, res, next) => {
  if (req.method === "POST" && req.path.includes("/chat/completions")) {
    if (!req.body || typeof req.body !== "object") {
      slogWarn(`[API] 400 Error: Invalid request body from ${req.ip || req.connection?.remoteAddress}`);
      // Don't insert into request_logs here - started_at will be set after model selection
      bandit._incrMeta("totalRequests");
      bandit.recordRequestError(400, "Invalid request body");
      return res.status(400).json({ error: { message: "Invalid request body" } });
    }
    if (!req.body.messages && !req.body.prompt && !req.body.model) {
      slogWarn(`[API] 400 Error: Missing required fields from ${req.ip || req.connection?.remoteAddress}`);
      // Don't insert into request_logs here - started_at will be set after model selection
      bandit._incrMeta("totalRequests");
      bandit.recordRequestError(400, "Missing required fields");
      return res.status(400).json({ error: { message: "Missing required fields" } });
    }
  }
  next();
});

// ========================================
// ROUTES
// ========================================

app.get("/readiness", (req, res) => res.json({ ok: true }));

app.get("/", (req, res) => {
  const query = req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";
  res.redirect("/dashboard" + query);
});

app.get("/dashboard", (req, res) => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  res.sendFile(path.join(__dirname, "../public/dashboard.html"));
});
app.get('/v1/debug/status', requireAuth, (req, res) => {
  res.json({ verbose: debugFlag.isEnabled() });
});
app.get('/v1/version', (req, res) => {
  try {
    let version = 'dev';
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
      if (pkg.version) version = 'v' + pkg.version;
    } catch {}
    try {
      const changelog = fs.readFileSync(path.join(__dirname, '..', 'CHANGELOG.md'), 'utf8');
      const m = changelog.match(/^##\s+\[?(v[\d.]+)\]?/m);
      if (m && m[1]) version = m[1];
    } catch {}
    res.json({ version });
  } catch {
    res.json({ version: 'dev' });
  }
});
app.get('/v1/changelog', (req, res) => {
  try {
    const content = fs.readFileSync(path.join(__dirname, '..', 'CHANGELOG.md'), 'utf8');
    res.json({ changelog: content });
  } catch {
    res.json({ changelog: '# Changelog\n\nNessun changelog disponibile.' });
  }
});
app.post('/v1/debug/toggle', requireAuth, express.json(), (req, res) => {
  const desired = req.body?.verbose;
  const next = typeof desired === 'boolean' ? desired : !debugFlag.isEnabled();
  debugFlag.set(next);
  slogInfo(`[DEBUG] verbose=${debugFlag.isEnabled()}`);
  res.json({ verbose: debugFlag.isEnabled() });
});

// ========================================
// DEBUG ENDPOINTS
// ========================================

// POST /v1/debug/reset-model/:id - Reset all metrics for a single model
app.post('/v1/debug/reset-model/:id', requireAuth, (req, res) => {
  const modelId = req.params.id;
  try {
    bandit.resetModel(modelId);
    slogInfo(`[DEBUG] reset model: ${modelId}`);
    res.json({ success: true, model: modelId });
  } catch (e) {
    slogError(`[DEBUG] reset model error: ${e.message}`);
    res.status(500).json({ error: e.message });
  }
});

// POST /v1/debug/reset-history - Clear unified history (punishment events and old logs)
// Also resets provider_history and syncs catalog from OmniRoute
app.post('/v1/debug/reset-history', requireAuth, async (req, res) => {
  try {
    await bandit.resetUnifiedHistory();
    recentRequests.clear();
    slogInfo('[DEBUG] reset unified history');
    res.json({ success: true });
  } catch (e) {
    slogError(`[DEBUG] reset history error: ${e.message}`);
    res.status(500).json({ error: e.message });
  }
});

// GET /v1/debug/providers - Get all providers with optional filters
app.get('/v1/debug/providers', requireAuth, (req, res) => {
  try {
    const providers = bandit.getAllProviders();
    const statusFilter = req.query.status;
    
    let filtered = providers;
    if (statusFilter) {
      filtered = providers.filter((p) => {
        const now = Date.now();
        switch (statusFilter) {
          case 'active':
          case 'available':
            return !p.cooldown_until || p.cooldown_until <= now;
          case 'cooldown':
          case 'temporarily_banned':
            return p.cooldown_until && p.cooldown_until > now;
          case 'permanent_banned':
          case 'banned':
            return p.permanent === 1;
          case 'needs_attention':
            return p.needs_attention === 1;
          default:
            return true;
        }
      });
    }
    
    res.json({ providers: filtered });
  } catch (e) {
    slogError(`[API] Errore /v1/debug/providers: ${e.message}`);
    res.status(500).json({ error: e.message });
  }
});

// GET /v1/debug/models - Get all models with optional filters
app.get('/v1/debug/models', requireAuth, (req, res) => {
  try {
    const models = bandit.getAllModels();
    const filters = {
      status: req.query.status,
      provider: req.query.provider,
      minN: req.query.minN ? parseInt(req.query.minN) : undefined,
      search: req.query.search
    };
    
    let filtered = models;
    
    // Apply status filter
    if (filters.status) {
      const now = Date.now();
      filtered = filtered.filter((m) => {
        switch (filters.status) {
          case 'active':
          case 'available':
            return !m.cooldown_until || m.cooldown_until <= now;
          case 'cooldown':
          case 'temporarily_banned':
            return m.cooldown_until && m.cooldown_until > now;
          case 'permanent_banned':
          case 'banned':
            return m.permanent === 1;
          case 'degraded':
            return m.degraded === 1;
          default:
            return true;
        }
      });
    }
    
    // Apply provider filter
    if (filters.provider) {
      filtered = filtered.filter((m) => m.provider === filters.provider);
    }
    
    // Apply minN filter
    if (filters.minN !== undefined) {
      filtered = filtered.filter((m) => (m.N || 0) >= filters.minN);
    }
    
    // Apply search filter
    if (filters.search) {
      const searchLower = filters.search.toLowerCase();
      filtered = filtered.filter((m) => m.id.toLowerCase().includes(searchLower));
    }
    
    res.json({ models: filtered });
  } catch (e) {
    slogError(`[API] Errore /v1/debug/models: ${e.message}`);
    res.status(500).json({ error: e.message });
  }
});

// Simple in-memory cache with TTL for status endpoints
const statusCache = new Map();
const STATUS_CACHE_TTL_MS = 5000;
function getCachedStatus(key) {
  const entry = statusCache.get(key);
  if (entry && Date.now() - entry.timestamp < STATUS_CACHE_TTL_MS) {
    return entry.data;
  }
  statusCache.delete(key);
  return null;
}
function setCachedStatus(key, data) {
  statusCache.set(key, { data, timestamp: Date.now() });
}

app.get('/v1/config/status', requireAuth, (req, res) => {
  const cached = getCachedStatus('config/status');
  if (cached) return res.json(cached);
  const data = {
    pricingFilter: bandit.pricingFilter,
    excludeThinking: bandit.excludeThinking,
    exploitOnly: bandit.exploitOnly
  };
  setCachedStatus('config/status', data);
  res.json(data);
});

app.post('/v1/config/pricing-filter', requireAuth, express.json(), (req, res) => {
  const { filter } = req.body;
  try {
    bandit.setPricingFilter(filter);
    slogInfo(`[CONFIG] pricingFilter set to ${filter}`);
    res.json({ pricingFilter: bandit.pricingFilter });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/v1/config/toggle-bool', requireAuth, express.json(), (req, res) => {
  const { flag, enabled } = req.body;
  if (typeof enabled !== 'boolean') {
    return res.status(400).json({ error: 'Invalid enabled value' });
  }

  switch (flag) {
    case 'excludeThinking': bandit.excludeThinking = enabled; break;
    case 'exploitOnly': bandit.exploitOnly = enabled; break;
    default: return res.status(400).json({ error: 'Invalid flag' });
  }
  
  slogInfo(`[CONFIG] ${flag} set to ${enabled}`);
  res.json({ [flag]: bandit[flag] });
});

app.get('/v1/training/status', requireAuth, (req, res) => {
  try {
    const cached = getCachedStatus('training/status');
    if (cached) return res.json(cached);
    const data = bandit.getTrainingStatus();
    setCachedStatus('training/status', data);
    res.json(data);
  } catch (e) {
    slogError("[API] Errore /v1/training/status:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// Check if training daemon process is running (based on PID file)
app.get('/v1/training/daemon-status', requireAuth, (req, res) => {
  try {
    const cached = getCachedStatus('training/daemon-status');
    if (cached) return res.json(cached);
    const pidFile = path.join(__dirname, "../.train-daemon.pid");
    let isRunning = false;
    let pid = null;
    
    if (fs.existsSync(pidFile)) {
      const pidContent = fs.readFileSync(pidFile, 'utf8').trim();
      pid = parseInt(pidContent, 10);
      if (!isNaN(pid)) {
        try {
          process.kill(pid, 0);
          isRunning = true;
        } catch (e) {
          isRunning = false;
        }
      }
    }
    
    const data = {
      isRunning,
      pid: isRunning ? pid : null,
      pidFileExists: fs.existsSync(pidFile)
    };
    setCachedStatus('training/daemon-status', data);
    res.json(data);
  } catch (e) {
    slogError("[API] Errore /v1/training/daemon-status:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// Stream training.log live (like tail -f)
app.get('/v1/training/log-stream', requireAuth, (req, res) => {
  try {
    const logFile = path.join(__dirname, "../training.log");
    
    // Set headers for streaming
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    
    if (!fs.existsSync(logFile)) {
      res.write('Log file not found yet. Waiting for training daemon to start...\n');
    }
    
    // Get initial file size to start from end
    let lastSize = 0;
    try {
      const stats = fs.statSync(logFile);
      lastSize = Math.max(0, stats.size - 10000); // Start from last 10KB
    } catch (e) {
      lastSize = 0;
    }
    
    // Track file size to detect truncation/rotation
    let lastKnownSize = lastSize;
    
    let fd = null;
    let isClosed = false;
    
    const readAndSend = () => {
      if (isClosed) return;
      
      try {
        if (!fs.existsSync(logFile)) {
          return;
        }
        
        const stats = fs.statSync(logFile);
        
        // Detect truncation/rotation: if current size < lastSize, file was reset
        if (stats.size < lastSize) {
          lastSize = 0;
          lastKnownSize = 0;
          slogInfo(`[LOG-STREAM] Log file truncated/rotated, resetting read position to 0`);
        }
        
        if (stats.size > lastSize) {
          if (fd === null) {
            fd = fs.openSync(logFile, 'r');
          }
          
          const buffer = Buffer.alloc(stats.size - lastSize);
          const bytesRead = fs.readSync(fd, buffer, 0, buffer.length, lastSize);
          if (bytesRead > 0) {
            const chunk = buffer.subarray(0, bytesRead).toString('utf8');
            res.write(chunk);
          }
          lastSize = stats.size;
          lastKnownSize = stats.size;
        }
      } catch (e) {
        // Ignore errors, will retry
      }
    };
    
    // Send initial chunk
    readAndSend();
    
    // Poll for new content every 500ms
    const interval = setInterval(readAndSend, 500);
    
    // Clean up on client disconnect
    req.on('close', () => {
      isClosed = true;
      clearInterval(interval);
      if (fd !== null) {
        try { fs.closeSync(fd); } catch (e) {}
      }
    });
    
  } catch (e) {
    slogError("[API] Errore /v1/training/log-stream:", sanitizeErrorBody(e.message));
    if (!res.headersSent) {
      res.status(500).json({ error: sanitizeErrorBody(e.message) });
    }
  }
});

app.get('/v1/modes', requireAuth, (req, res) => {
  res.json({ stats: registryStats(), discovered: listDiscovered() });
});
app.post('/v1/modes/label', requireAuth, express.json(), (req, res) => {
  const { sig, name, profile } = req.body || {};
  const r = labelDiscovered(sig, name, profile);
  res.status(r.ok ? 200 : 400).json(r);
});
app.get('/v1/modes/signatures', requireAuth, (req, res) => {
  res.json({ signatures: registrySignatures() });
});
app.delete('/v1/modes/discovered/:sig', requireAuth, (req, res) => {
  const ok = dismissDiscovered(req.params.sig);
  res.status(ok ? 200 : 404).json({ ok });
});

app.delete('/v1/sessions/:key', requireAuth, (req, res) => {
  const key = req.params.key;
  const existed = sessionModels.delete(key);
  res.json({ deleted: existed, key });
});

app.get("/v1/metrics", requireAuth, (req, res) => {
  try {
    res.json(bandit.getMetrics());
  } catch (e) {
    slogError("[API] Errore /v1/metrics:", e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get("/v1/dashboard/stats", requireAuth, (req, res) => {
  try {
    const stats = bandit.getDashboardStats();
    const { log, message, suppressed } = dashboardStatsLogger.decide(
      `[DEBUG server] /v1/dashboard/stats serving stats: ${JSON.stringify({
        totalRequests: stats.totalRequests,
        totalObservations: stats.totalObservations,
        modelsActive: stats.modelsActive,
        totalModels: stats.totalModels
      })}`
    );
    if (log) {
      slogInfo(message + (suppressed > 0 ? ` (soppresse ${suppressed} richieste precedenti)` : ""));
    }
    res.json(stats);
  } catch (e) {
    slogError("[API] Errore /v1/dashboard/stats:", e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get("/v1/consideration", requireAuth, (req, res) => {
  try {
    res.json({ consideration: bandit.getLastSelectionHistory() });
  } catch (e) {
    slogError("[API] Errore /v1/consideration:", e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get("/v1/consideration-logs", requireAuth, (req, res) => {
  try {
    res.json({ consideration: bandit.getLastSelectionHistory() });
  } catch (e) {
    slogError("[API] Errore /v1/consideration-logs:", e.message);
    res.status(500).json({ error: e.message });
  }
});


app.get("/v1/dashboard/security", requireAuth, (req, res) => {
  try {
    res.json(bandit.getSecurityStats());
  } catch (e) {
    slogError("[API] Errore /v1/dashboard/security:", e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get("/v1/models", requireAuth, (req, res) => {
  try {
    const source = req.query.source || "prod";
    const filters = {
      provider: req.query.provider,
      status: req.query.status,
      minN: req.query.minN !== undefined ? parseInt(req.query.minN) : undefined,
      minAvg: req.query.minAvg !== undefined ? parseFloat(req.query.minAvg) : undefined,
      search: req.query.search,
      limit: req.query.limit !== undefined ? parseInt(req.query.limit) : undefined
    };
    const models = bandit.getModels(source, filters);

    let shouldLog = true;
    if (source === 'train' && models.length === 0) {
      const trainingStatus = bandit.getTrainingStatus();
      if (!trainingStatus.isTraining) {
        shouldLog = false;
      }
    }

    if (shouldLog) {
      const { log, message, suppressed } = modelsLogger.decide(
        `[API] GET /v1/models source=${source} results=${models.length}`
      );
      if (log) {
        slogInfo(message + (suppressed > 0 ? ` (soppresse ${suppressed} richieste precedenti)` : ""));
      }
    }

    res.json({ data: models });
  } catch (e) {
    slogError("[API] Errore /v1/models:", e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get("/v1/models/summary", requireAuth, (req, res) => {
  try {
    const source = req.query.source || "prod";
    const summary = bandit.getModelsSummary(source);
    res.json(summary);
  } catch (e) {
    slogError("[API] Errore /v1/models/summary:", e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get("/v1/models/performance", requireAuth, (req, res) => {
  try {
    const models = bandit.getModelsPerformance();
    res.json(models);
  } catch (e) {
    slogError("[API] Errore /v1/models/performance:", e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get("/v1/models/capabilities", requireAuth, (req, res) => {
  try {
    const models = bandit.getModelsCapabilities();
    res.json(models);
  } catch (e) {
    slogError("[API] Errore /v1/models/capabilities:", e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get("/v1/providers", requireAuth, (req, res) => {
  try {
    const providers = bandit.getProviders();
    res.json(providers);
  } catch (e) {
    slogError("[API] Errore /v1/providers:", e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get("/v1/quota", requireAuth, (req, res) => {
  try {
    const quotaData = bandit.quota.snapshot();
    res.json({ quota: quotaData });
  } catch (e) {
    slogError("[API] Errore /v1/quota:", e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get("/v1/provider/quota/:providerId", requireAuth, (req, res) => {
  try {
    const providerId = req.params.providerId;
    const quotaData = bandit.quota.snapshotForProvider(providerId);
    
    if (!quotaData) {
      return res.status(404).json({ error: `Provider '${providerId}' not found` });
    }
    
    res.json({ quota: quotaData });
  } catch (e) {
    slogError("[API] Errore /v1/provider/quota:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /v1/provider/quota/sync/:providerId - Sync quota from provider's API
// This endpoint makes a lightweight request to fetch rate limit headers and updates the database
app.get("/v1/provider/quota/sync/:providerId", requireAuth, async (req, res) => {
  try {
    const providerId = req.params.providerId;
    
    // Get provider configuration (base URL and API key from environment)
    let baseUrl = null;
    let apiKey = null;
    
    if (providerId === 'openrouter') {
      // Sync via the configured OmniRoute proxy: GET {OMNIROUTE_BASE_URL}/models
      // with the proxy token (OMNIROUTE_API_KEY). Do NOT rewrite localhost to
      // https://openrouter.ai: that host serves /api/v1/* (not /v1/*, which 404s
      // as HTML) and rejects the proxy token on /api/v1/key (401).
      // syncProviderQuota() normalizes an openrouter.ai baseUrl to /api/v1 and
      // only calls /api/v1/key directly when the key is a real sk-or-… key.
      baseUrl = sanitizeBaseUrl(process.env.OMNIROUTE_BASE_URL, "http://127.0.0.1:20128/v1");
      apiKey = process.env.OMNIROUTE_API_KEY || "";
    } else {
      return res.status(400).json({
        error: `Provider '${providerId}' does not support quota sync via API headers`
      });
    }
    
    if (!baseUrl) {
      return res.status(400).json({ error: `No base URL configured for provider '${providerId}'` });
    }
    
    const result = await bandit.quota.syncProviderQuota(providerId, {
      baseUrl,
      apiKey
    });
    
    res.json(result);
  } catch (e) {
    slogError("[API] Errore /v1/provider/quota/sync:", e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get("/v1/sessions", requireAuth, (req, res) => {
  const now = Date.now();
  const sessions = Array.from(sessionModels.entries()).map(([k, v]) => ({
    key: k.slice(0, 8),
    model: v.model,
    ageSec: Math.round((now - v.ts) / 1000)
  }));
  res.json({ count: sessions.length, sessions });
});

app.get("/v1/health-check/status", requireAuth, (req, res) => {
  res.json(healthChecker.getStatus());
});

app.get("/v1/logs", requireAuth, (req, res) => {
  try {
    res.json(logBuffer.getAll());
  } catch (e) {
    slogError("[API] Errore /v1/logs:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// Endpoint per il training daemon: quante richieste Zoo sono in-flight adesso?
// Non protetto da auth: il daemon gira in locale su 127.0.0.1.
app.get("/v1/inflight", (req, res) => {
  res.json({ count: tracker.getActiveRequestsCount(), ts: Date.now() });
});

app.get("/v1/active", requireAuth, (req, res) => {
  try {
    const requests = getActiveRequestsSnapshot();

    // Derive errorType for active requests from status/lastError
    const requestsWithErrorType = requests.map(r => {
      let errorType = null;
      if (r.lastError) {
        const codeMatch = String(r.lastError).match(/^\[?(\d{3})\]?/);
        if (codeMatch) errorType = codeMatch[1];
        else if (String(r.lastError).includes('timeout')) errorType = 'timeout';
        else if (String(r.lastError).includes('429') || String(r.lastError).includes('rate')) errorType = '429';
        else if (String(r.lastError).includes('403') || String(r.lastError).includes('forbidden')) errorType = '403';
        else if (String(r.lastError).includes('503') || String(r.lastError).includes('overload')) errorType = '503';
      }
      return { ...r, errorType };
    });

    // Get recent requests from in-memory buffer, or fall back to database
    let recent = recentRequests.getAll();
    if (recent.length < 10) {
      // Buffer too small or empty - query database for recent completed requests
      const dbRecent = bandit.db.prepare(`
        SELECT id, started_at as timestamp, ended_at, status_code, error_message, model, provider
        FROM request_logs
        WHERE ended_at IS NOT NULL
        ORDER BY started_at DESC
        LIMIT 50
      `).all().map(r => {
        let errorType = null;
        if (r.status_code >= 400) errorType = String(r.status_code);
        if (r.error_message && String(r.error_message).includes('timeout')) errorType = 'timeout';
        if (r.error_message && (String(r.error_message).includes('429') || String(r.error_message).includes('rate'))) errorType = '429';
        if (r.error_message && (String(r.error_message).includes('403') || String(r.error_message).includes('forbidden'))) errorType = '403';
        if (r.error_message && (String(r.error_message).includes('503') || String(r.error_message).includes('overload'))) errorType = '503';
        return {
          ...r,
          timestamp: r.timestamp,  // Map started_at to timestamp for dashboard compatibility
          endedAt: r.ended_at,
          statusCode: r.status_code,
          errorMessage: r.error_message,
          errorType,
          // Derived fields for display
          status: r.status_code >= 400 ? (r.status_code >= 500 ? 'error' : 'client_error') : 'success',
          statusLabel: r.status_code === 403 ? 'forbidden' : (r.status_code === 429 ? 'rate_limit' : (r.status_code >= 500 ? 'server_error' : (r.status_code >= 400 ? 'client_error' : 'success')))
        };
      });
      
      // Merge: prefer in-memory buffer, supplement with DB
      if (dbRecent.length > 0) {
        recent = [...recent, ...dbRecent].slice(-50);
      }
    }

    // Derive errorType for recent requests that don't have one yet
    const recentWithErrorType = recent.map(r => {
      if (r.errorType) return r;
      let errorType = null;
      if (r.lastError) {
        const codeMatch = String(r.lastError).match(/^\[?(\d{3})\]?/);
        if (codeMatch) errorType = codeMatch[1];
        else if (String(r.lastError).includes('timeout')) errorType = 'timeout';
        else if (String(r.lastError).includes('429') || String(r.lastError).includes('rate')) errorType = '429';
        else if (String(r.lastError).includes('403') || String(r.lastError).includes('forbidden')) errorType = '403';
        else if (String(r.lastError).includes('503') || String(r.lastError).includes('overload')) errorType = '503';
      } else if (r.statusCode >= 400) {
        errorType = String(r.statusCode);
      }
      return { ...r, errorType };
    });
    
    // Get recent punishment events from database
    const punishmentEvents = bandit.getRecentPunishmentEvents(20);
    
    res.json({
      count: requests.length,
      requests: requestsWithErrorType,
      recent: recentWithErrorType.slice(-3),  // ultime 3
      punishmentEvents: punishmentEvents
    });
  } catch (e) {
    slogError("[API] Errore /v1/active:", e.message);
    res.status(500).json({ error: e.message });
  }
});

app.post("/v1/reset/model/:id", requireAuth, (req, res) => {
  try {
    bandit.resetModel(req.params.id);
    res.json({ ok: true });
  } catch (e) {
    slogError("[API] Errore reset model:", e.message);
    res.status(500).json({ error: e.message });
  }
});

app.post("/v1/block/model/:id", requireAuth, (req, res) => {
  try {
    const ok = bandit.blockModel(req.params.id);
    res.json({ ok });
  } catch (e) {
    slogError("[API] Errore block model:", e.message);
    res.status(500).json({ error: e.message });
  }
});

app.post("/v1/unblock/model/:id", requireAuth, (req, res) => {
  try {
    const ok = bandit.unblockModel(req.params.id);
    res.json({ ok });
  } catch (e) {
    slogError("[API] Errore unblock model:", e.message);
    res.status(500).json({ error: e.message });
  }
});

app.post("/v1/reset/counters", requireAuth, (req, res) => {
  try {
    bandit.resetGlobalCounters();
    recentRequests.clear();
    res.json({ ok: true });
  } catch (e) {
    slogError("[API] Errore reset counters:", e.message);
    res.status(500).json({ error: e.message });
  }
});

app.post("/v1/reset/training", requireAuth, (req, res) => {
  try {
    bandit.resetTrainingStatus();
    res.json({ ok: true });
  } catch (e) {
    slogError("[API] Errore reset training:", e.message);
    res.status(500).json({ error: e.message });
  }
});

app.post("/v1/reset/provider/:p", requireAuth, (req, res) => {
  try {
    bandit.resetProvider(req.params.p);
    res.json({ ok: true });
  } catch (e) {
    slogError("[API] Errore reset provider:", e.message);
    res.status(500).json({ error: e.message });
  }
});

app.post("/v1/reset/model", requireAuth, (req, res) => {
  try {
    const models = bandit.getAllModels ? bandit.getAllModels() : [];
    for (const m of models) {
      bandit.resetModel(m.id);
    }
    // Reset only models box data: models + models_train tables.
    // Clear all provider attention flags so the dashboard "Config" count
    // (modelsAttention) returns to 0 after a global model reset.
    // Cooldowns, bans, and provider-level metrics are intentionally NOT touched
    // here — use /v1/reset/provider for provider-scoped resets.
    bandit.clearAllProviderAttention();
    // Reset punishment_events to clear punishment history
    bandit.resetPunishmentEvents();
    // Reset global counters and request logs
    bandit.resetGlobalCounters();
    res.json({ ok: true, count: models.length });
  } catch (e) {
    slogError("[API] Errore reset tutti i modelli:", e.message);
    res.status(500).json({ error: e.message });
  }
});

app.post("/v1/reset/provider", requireAuth, (req, res) => {
  try {
    const providers = bandit.getAllProviders ? bandit.getAllProviders() : [];
    for (const p of providers) {
      bandit.resetProvider(p.provider);
    }
    res.json({ ok: true, count: providers.length });
  } catch (e) {
    slogError("[API] Errore reset tutti i provider:", e.message);
    res.status(500).json({ error: e.message });
  }
});

app.post("/v1/provider/retry/:p", requireAuth, (req, res) => {
  try {
    const ok = bandit.clearProviderAttention(req.params.p);
    res.json({ ok });
  } catch (e) {
    slogError("[API] Errore retry provider:", e.message);
    res.status(500).json({ error: e.message });
  }
});

app.post("/v1/reset/top-model", requireAuth, (req, res) => {
  try {
    const result = bandit.resetTopModel();
    if (result.ok) {
      res.json(result);
    } else {
      res.status(404).json({ error: result.error });
    }
  } catch (e) {
    slogError("[API] Errore reset top model:", e.message);
    res.status(500).json({ error: e.message });
  }
});

app.post("/v1/reset/config", requireAuth, (req, res) => {
  try {
    // Clear all provider attention flags (config state) without touching cooldowns/bans.
    // This allows the user to manually unblock models that are stuck in "config" state.
    bandit.clearAllProviderAttention();
    res.json({ ok: true });
  } catch (e) {
    slogError("[API] Errore reset config:", e.message);
    res.status(500).json({ error: e.message });
  }
});

app.post("/v1/reset/history", requireAuth, async (req, res) => {
  try {
    // Clear unified history: punishment events, old request logs, and in-memory buffers
    // Reset provider history to clear all attention flags, cooldowns, bans
    // Sync catalog from OmniRoute to ensure models are correctly recognized
    await bandit.resetUnifiedHistory();
    recentRequests.clear();
    // Additional resets requested for complete stats/logs reset
    await bandit.resetTrainingStatus();
    bandit.resetTopModel();
    res.json({ ok: true, training_reset: true, top_model_reset: true });
  } catch (e) {
    slogError("[API] Errore reset history:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// ========================================
// SYNC MODELS ENDPOINT
// ========================================

app.post("/v1/sync/models", requireAuth, async (req, res) => {
  try {
    const result = await bandit.fetchAndSyncModels();
    const catalogCount = bandit.db?.prepare("SELECT COUNT(*) as count FROM catalog").get()?.count || 0;
    res.json({ ok: true, catalogCount });
  } catch (e) {
    slogError("[API] Errore sync models:", e.message);
    res.status(500).json({ error: e.message });
  }
});

app.post("/v1/provider/ignore/:p", requireAuth, (req, res) => {
  try {
    const ok = bandit.ignoreProvider(req.params.p);
    res.json({ ok });
  } catch (e) {
    slogError("[API] Errore ignore provider:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// ========================================
// SCRIPT MANAGER ENDPOINTS
// ========================================

app.get("/v1/scripts", requireAuth, (req, res) => {
  try {
    const scriptsDir = path.join(__dirname, "../scripts");
    const files = fs.readdirSync(scriptsDir);
    const scripts = files
      .filter(f => f.endsWith('.mjs') || f.endsWith('.sh'))
      .map(f => {
        const fullPath = path.join(scriptsDir, f);
        const stats = fs.statSync(fullPath);
        return {
          name: f,
          path: fullPath,
          size: stats.size,
          modified: stats.mtime.toISOString(),
          isExecutable: (stats.mode & 0o111) !== 0,
          type: f.endsWith('.mjs') ? 'javascript' : 'shell'
        };
      });
    res.json({ scripts });
  } catch (e) {
    slogError("[API] Errore lettura script:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// ========================================
// PORT CONFLICT DETECTION ENDPOINTS
// ========================================

app.get("/v1/port/check", requireAuth, async (req, res) => {
  try {
    const port = parseInt(req.query.port) || 8080;
    const result = await checkPortAvailable(port);
    res.json(result);
  } catch (e) {
    slogError("[API] Errore check port:", e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get("/v1/port/info", requireAuth, async (req, res) => {
  try {
    const port = parseInt(req.query.port) || 8080;
    const info = await getPortInfo(port);
    res.json(info);
  } catch (e) {
    slogError("[API] Errore get port info:", e.message);
    res.status(500).json({ error: e.message });
  }
});

app.post("/v1/scripts/execute", requireAuth, express.json(), (req, res) => {
  try {
    const { scriptPath, args = [] } = req.body || {};
    if (!scriptPath) {
      return res.status(400).json({ error: "scriptPath richiesto" });
    }

    // Validazione del percorso per prevenire path traversal
    const scriptsDir = path.join(__dirname, "../scripts");
    const normalizedPath = path.normalize(scriptPath);
    const absolutePath = path.join(scriptsDir, normalizedPath);

    if (!absolutePath.startsWith(scriptsDir)) {
      return res.status(403).json({ error: "Percorso non autorizzato" });
    }

    if (!fs.existsSync(absolutePath)) {
      return res.status(404).json({ error: "Script non trovato" });
    }

    // Esecuzione dello script
    const isShell = absolutePath.endsWith('.sh');

    let child;
    if (isShell) {
      const escapedArgs = args.map(arg => `"${String(arg).replace(/"/g, '\\"')}"`).join(' ');
      const fullCmd = `bash "${absolutePath}" ${escapedArgs}`;
      child = spawn(fullCmd, {
        cwd: scriptsDir,
        stdio: ["pipe", "pipe", "pipe"],
        shell: true
      });
    } else {
      child = spawn("node", [absolutePath, ...args], {
        cwd: scriptsDir,
        stdio: ["pipe", "pipe", "pipe"]
      });
    }
            const cmdName = isShell ? 'bash' : 'node';
            const output = {
              pid: child.pid,
              command: `${cmdName} ${absolutePath} ${args.join(' ')}`,
              startTime: Date.now(),
              status: "running"
            };
    
            // Audit log: script execution started
            auditLogger.write({
              action: "script_execute_start",
              scriptPath: absolutePath,
              args,
              pid: child.pid,
              user: req.user || req.ip
            });
    
            let stdoutData = "";
            let stderrData = "";
    
            const writeOutputFile = () => {
              const outputFile = path.join(scriptsDir, `.script-output-${child.pid}.json`);
              const currentOutput = {
                ...output,
                stdout: stdoutData,
                stderr: stderrData,
                endTime: output.endTime || Date.now(),
                duration: (output.endTime || Date.now()) - output.startTime
              };
              try {
                fs.writeFileSync(outputFile, JSON.stringify(currentOutput, null, 2));
                // Broadcast via WebSocket
                broadcastScriptOutput(child.pid, { type: "output", data: currentOutput });
              } catch (err) {
                slogError("[API] Errore scrittura output script in tempo reale:", err.message);
              }
            };
    
            child.stdout?.on("data", (data) => {
              stdoutData += data.toString();
              writeOutputFile();
            });
    
            child.stderr?.on("data", (data) => {
              stderrData += data.toString();
              writeOutputFile();
            });
    
            child.on("close", (code) => {
              output.status = "completed";
              output.exitCode = code;
              output.stdout = stdoutData;
              output.stderr = stderrData;
              output.endTime = Date.now();
              output.duration = output.endTime - output.startTime;
    
              // Salva l'output in un file per riferimento
              const outputFile = path.join(scriptsDir, `.script-output-${child.pid}.json`);
              fs.writeFileSync(outputFile, JSON.stringify(output, null, 2));
    
              // Audit log: script execution completed
              auditLogger.write({
                action: "script_execute_complete",
                scriptPath: absolutePath,
                pid: child.pid,
                exitCode: code,
                duration: output.duration
              });
    
              // Final broadcast via WebSocket
              broadcastScriptOutput(child.pid, { type: "complete", data: output });
            });
    
            res.json(output);
      } catch (e) {
        slogError("[API] Errore esecuzione script:", e.message);
    
        // Audit log: script execution failed
        auditLogger.write({
          action: "script_execute_error",
          scriptPath: typeof scriptPath !== 'undefined' ? scriptPath : (req?.body?.scriptPath || 'unknown'),
          args: typeof args !== 'undefined' ? args : (req?.body?.args || []),
          error: e.message,
          user: req?.user || req?.ip
        });
    
        res.status(500).json({ error: e.message });
      }
    });

app.get("/v1/scripts/output/:pid", requireAuth, (req, res) => {
  try {
    const { pid } = req.params;
    const scriptsDir = path.join(__dirname, "../scripts");
    const outputFile = path.join(scriptsDir, `.script-output-${pid}.json`);

    if (!fs.existsSync(outputFile)) {
      return res.status(404).json({ error: "Output script non trovato" });
    }

    const output = JSON.parse(fs.readFileSync(outputFile, "utf8"));
    res.json(output);
  } catch (e) {
    slogError("[API] Errore lettura output script:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// ========================================
// PROXY ENDPOINTS
// ========================================

app.post("/v1/images/generations", async (req, res) => {
  const requestId = newRequestId();
  const { prompt, model, n, size, response_format, user } = req.body || {};

  if (!prompt) {
    return res.status(400).json({ error: { message: "Prompt is required" } });
  }

  trackRequestStart(requestId, {
    source: "zoo",
    model: model || null,
    status: "starting",
    clientIp: req.ip || req.connection?.remoteAddress || "?"
  });

  res.once("finish", () => { trackRequestComplete(requestId); trackRequestEnd(requestId); });
  res.once("close", () => { trackRequestComplete(requestId); trackRequestEnd(requestId); });

  // Increment totalRequests counter but don't insert into request_logs yet
  bandit._incrMeta("totalRequests");

  try {
    const selected = await bandit.selectModel(new Set(), 0, false, true, true); // FIX: requireImageGeneration=true
    // Record started_at AFTER model selection to exclude selection time from latency
    bandit.recordRequestStarted(selected, bandit._getProvider(selected));

    if (!selected) {
      const errMsg = "No image generation models available";
      slogWarn(`[API] 503 Error: ${errMsg}`);
      trackRequestUpdate(requestId, { status: "error-503", lastError: errMsg });
      return res.status(503).json({ error: { message: errMsg } });
    }

    // TODO: Implement upstream call and response formatting
    res.status(501).json({ error: { message: "Not implemented yet" } });
  } catch (e) {
    slogError("[API] Errore images/generations:", e.message);
    res.status(500).json({ error: { message: e.message } });
  }
});

app.post(["/v1/chat/completions", "/chat/completions"], async (req, res) => {
  // Top-level try/catch to prevent uncaught exceptions from crashing the process
  try {
    const { stream } = req.body || {};
    const requestId = newRequestId();

    // === Session key per affinity (compute early for trackRequestStart) ===
    let sessionKey = computeSessionKey(req.body?.messages);

    trackRequestStart(requestId, {
      source: (req.get("x-source") === "training") ? "training" :
              (req.get("x-source") === "changelog") ? "changelog" : "zoo",
      model: null,
      attempt: 0,
      stream: !!stream,
      status: "starting",
      clientIp: req.ip || req.connection?.remoteAddress || "?",
      sessionKey
    });

    // Cleanup a fine richiesta (success, error, disconnect)
    res.once("finish", () => { trackRequestComplete(requestId); trackRequestEnd(requestId); });
    res.once("close", () => { trackRequestComplete(requestId); trackRequestEnd(requestId); });
    const baseUrl = sanitizeBaseUrl(process.env.OMNIROUTE_BASE_URL, "http://127.0.0.1:20128/v1");
    const apiKey = process.env.OMNIROUTE_API_KEY;

    // Increment totalRequests counter but don't insert into request_logs yet
    // started_at will be set after model selection to exclude selection time from latency
    bandit._incrMeta("totalRequests");
    // === Image generation requests are not allowed via chat completions ===
    if (isImageGenerationRequest(req.body)) {
      const errMsg = "Image generation requests are not supported via chat completions endpoint. Use /v1/images/generations instead.";
      slogWarn(`[API] 400 Error: ${errMsg}`);
      // DIAGNOSTIC: dump the offending payload shape to identify the false-positive trigger
      slogWarn(`[DIAG-IMGGEN] model=${req.body?.model} keys=${JSON.stringify(Object.keys(req.body || {}))} hasPrompt=${!!req.body?.prompt} hasMessages=${Array.isArray(req.body?.messages) ? req.body.messages.length : "none"} n=${JSON.stringify(req.body?.n)} size=${JSON.stringify(req.body?.size)} response_format=${JSON.stringify(req.body?.response_format)}`);
      if (Array.isArray(req.body?.messages) && req.body.messages.length > 0) {
        const lastUser = req.body.messages.filter(m => m.role === "user").pop();
        slogWarn(`[DIAG-IMGGEN] lastUserContent=${JSON.stringify(String(lastUser?.content || "").slice(0, 300))}`);
      }
      bandit.recordRequestError(400, errMsg, req.body?.model || null, null);
      trackRequestUpdate(requestId, { status: "error-400", lastError: errMsg, model: req.body?.model || null });
      return res.status(400).json({
        error: {
          message: errMsg,
          type: "unsupported_request",
          status: 400
        }
      });
    }
  // === Stima token e (eventuale) auto-compress del contesto ===
  let estimatedTokens = bandit.estimateTokens(req.body);
  // Hard cap: se il contesto stimato supera 150k token, rifiuta
  const MAX_CONTEXT_TOKENS = parseInt(process.env.MAX_CONTEXT_TOKENS || "150000");
  // Timeout proporzionale: contesti grandi → prefill più lungo.
  // Scala linearmente (100k = 2x, 200k+ = 3x, cap 3x).
  // Clamp to minimum 1ms to prevent TimeoutNegativeWarning
  // Increased default from 20000ms to 60000ms to accommodate slower models like qwen3-coder-next
  const baseTimeoutEnv = Math.max(1, parseInt(process.env.UPSTREAM_TIMEOUT_MS) || 60000);
  // Timeout dinamico: base su env, poi affinato per modello gratuito dopo selezione
  const baseTimeout = baseTimeoutEnv;
  const tokenScale = Math.max(1, Math.min(3, Math.ceil((estimatedTokens || 0) / 100000)));
  const upstreamTimeoutMs = baseTimeout * tokenScale;
  if (tokenScale > 1 && isDebugVerbose()) {
    slogInfo(`[TIMEOUT] scala ${tokenScale}x → ${upstreamTimeoutMs}ms (tokens=${estimatedTokens})`);
  }
  const autoCompress = String(req.get("x-auto-compress") || "").toLowerCase() === "true";
  if (isDebugVerbose()) slogInfo(`[CONTEXT] autoCompress=${autoCompress} header="${req.get("x-auto-compress") || "<assente>"}" tokens=${estimatedTokens} maxCatalog=${bandit.maxCatalogInput()}`);

    // === MAX_CONTEXT_TOKENS check (con compress d'emergenza se autoCompress) ===
    if (estimatedTokens > MAX_CONTEXT_TOKENS) {
      if (autoCompress) {
        const compressed = compressBody(req.body, MAX_CONTEXT_TOKENS - 500);
        if (compressed && compressed.body) {
          const newTokens = bandit.estimateTokens(compressed.body);
          slogInfo(`[CONTEXT] Globale ${estimatedTokens} > ${MAX_CONTEXT_TOKENS} → compresso a ${newTokens}`);
          req.body = compressed.body;
          estimatedTokens = newTokens;
        }
      }
      if (estimatedTokens > MAX_CONTEXT_TOKENS) {
        const errMsg = `Context too large (${estimatedTokens} tokens). Max ${MAX_CONTEXT_TOKENS}. Compress or start new chat.`;
        slogWarn(`[REJECT] Contesto ${estimatedTokens} > ${MAX_CONTEXT_TOKENS} → 413`);
        bandit.recordRequestError(413, errMsg, req.body?.model || null, null);
        trackRequestUpdate(requestId, { status: "error-413", lastError: errMsg, model: req.body?.model || null });
        return res.status(413).json({
          error: {
            message: `Context too large (${estimatedTokens} tokens). Max ${MAX_CONTEXT_TOKENS}. Compress or start new chat.`,
            type: "context_too_large",
            status: 413
          }
        });
      }
    }
  // Debug sessione
  const sessionDebug = {
    user: req.body?.user || null,
    ip: req.ip || req.connection?.remoteAddress || "?",
    ua: (req.get("user-agent") || "").substring(0, 40),
    convHeader: req.get("x-conversation-id") || req.get("x-session-id") || null,
    firstMsgHash: req.body?.messages?.[0]?.content?.substring?.(0, 60) || null
  };
  if (isDebugVerbose()) slogInfo(`[SESSION] ${JSON.stringify(sessionDebug)}`);
  const maxCatalog = bandit.maxCatalogInput();

  if (autoCompress && maxCatalog > 0 && estimatedTokens > maxCatalog) {
    slogInfo(`[CONTEXT] Richiesta ${estimatedTokens} token > max catalogo ${maxCatalog}, tentativo di compressione`);
    const compressed = compressBody(req.body, maxCatalog);
    if (compressed) {
      req.body = compressed.body;
      estimatedTokens = bandit.estimateTokens(req.body);
      slogInfo(`[CONTEXT] Compresso: ${compressed.omitted} messaggi rimossi, ora ${estimatedTokens} token`);
    } else {
      slogWarn(`[CONTEXT] Compressione non possibile, procedo con contesto originale`);
    }
  }
  // Header x-force-model: bypassa UCB1 al primo tentativo (per training manuale)
  const forceModel = (req.get("x-force-model") || "").trim();
  const feedbackSource = (req.get("x-source") || "").toLowerCase() === "training" ? "training" : "prod";
  // Initialize attempt counter before session affinity code that references it
  let attempt = 0;
  let allSelectionHistory = [];
  const fallbackTried = new Set();
  // === Session key per affinity (already computed earlier for trackRequestStart) ===
  if (sessionKey) {
    const sys = req.body?.messages?.find(m => m.role === "system");
    const usr = req.body?.messages?.find(m => m.role === "user");
    const sysPreview = (typeof sys?.content === "string" ? sys.content : JSON.stringify(sys?.content || "")).slice(0, 120);
    const usrPreview = (typeof usr?.content === "string" ? usr.content : JSON.stringify(usr?.content || "")).slice(0, 80);
    if (isDebugVerbose()) slogInfo(`[SESSION-KEY] ${sessionKey.slice(0,8)} | sys="${sysPreview}" | usr="${usrPreview}"`);
  }

  // === MODE / PROFILE ===
  const sysMsg = req.body?.messages?.find(m => m.role === 'system');
  const sysText = typeof sysMsg?.content === 'string'
    ? sysMsg.content
    : Array.isArray(sysMsg?.content)
      ? sysMsg.content.map(c => typeof c === 'string' ? c : c.text || '').join('')
      : '';
  const modeResult = detectProfile(sysText);
  // === STRUGGLING DETECTION ===
  // Guarda gli ultimi 8 messaggi (user + assistant), esclude l'ultimo
  // <environment_details> che è sempre presente.
  const allMsgs = req.body?.messages || [];
  const lastMsgs = allMsgs.slice(-8);
  let isStruggling = false;
  let strugglingReason = '';
  for (const m of lastMsgs) {
    const c = typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '');
    // Salta l'ultimo messaggio con environment_details
    if (/<environment_details>/i.test(c) && /Current Time/i.test(c)) continue;
    if (/edit unsuccessful|no sufficiently similar|repetition limit|unable to apply all diff|apply_diff.{0,50}(fail|error|unsuccessful)/i.test(c)) {
      isStruggling = true; strugglingReason = 'apply_diff fail'; break;
    }
    const isToolMessage = m.role === 'tool' || m.role === 'function' || m.tool_call_id || m.name === 'tool';
    if (isToolMessage) {
      if (/tool (execution )?failed|tool.{0,20}(error|abort)|"status"\s*:\s*"(error|failed)"|"is_error"\s*:\s*true/i.test(c)) {
        isStruggling = true; strugglingReason = 'tool failed'; break;
      }
    }
    if (/<error>[\s\S]{0,300}<\/(error|tool_result)>/i.test(c) && (isToolMessage || /tool_result|tool_call/i.test(c))) {
      isStruggling = true; strugglingReason = 'tool error'; break;
    }
    if (/"status"\s*:\s*"error"/i.test(c) && (isToolMessage || /tool_result/i.test(c))) {
      isStruggling = true; strugglingReason = 'status error'; break;
    }
  }
  if (isStruggling) {
    slogInfo(`[AFFINITY] Attempt ${attempt}: ⚠ Session struggling (${strugglingReason})`);
  }
    // === LOOP DETECTION: 3+ ask_followup_question consecutivi negli assistant ===
    let isAskLoop = false;
    let loopModelHint = '';
    {
      const assistants = allMsgs.filter(m => m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0);
      const last3 = assistants.slice(-3);
      if (last3.length === 3) {
        const allAsks = last3.every(m => m.tool_calls.every(tc => {
          const name = (tc.function?.name || tc.name || '').toLowerCase();
          return name === 'ask_followup_question';
        }));
        if (allAsks) {
          isAskLoop = true;
          loopModelHint = 'ask_followup_question×3';
          slogInfo(`[AFFINITY] Attempt ${attempt}: ⚠ Loop detected: 3 ask_followup_question consecutivi → changing model`);
        }
      }
    }
  if (isDebugVerbose()) {
    const lastMsg = allMsgs[allMsgs.length - 1];
    const lastContent = lastMsg?.content
      ? (typeof lastMsg.content === 'string' ? lastMsg.content : JSON.stringify(lastMsg.content))
      : '<none>';
    const asstTcCount = allMsgs.filter(m => m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0).length;
    const toolResultCount = allMsgs.filter(m => {
      const c = typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '');
      return /<tool_result>/i.test(c);
    }).length;
    if (isDebugVerbose()) slogInfo(`[MSGS] total=${allMsgs.length} asst_tc=${asstTcCount} tool_result_msgs=${toolResultCount} lastRole=${lastMsg?.role} lastContent="${lastContent.slice(0, 250).replace(/\n/g, ' ')}"`);
  }
  // === MSGS-ERR: dump diagnostico ===
  if (isDebugVerbose()) {
    const rolesSummary = {};
    for (const mm of allMsgs) rolesSummary[mm.role] = (rolesSummary[mm.role] || 0) + 1;
    slogInfo(`[MSGS] total=${allMsgs.length} roles=${JSON.stringify(rolesSummary)}`);

    // Ultimi 3 messaggi role:tool — mostro il loro contenuto
    const toolMsgs = allMsgs.filter(m => m.role === 'tool');
    const lastTools = toolMsgs.slice(-3);
    for (let i = 0; i < lastTools.length; i++) {
      const tm = lastTools[i];
      const c = typeof tm.content === 'string' ? tm.content : JSON.stringify(tm.content || '');
      const preview = c.slice(0, 300).replace(/\n/g, ' ');
      slogInfo(`[MSGS-TOOL#${i + 1}] name=${tm.name || '?'} content="${preview}"`);
    }
  }

  const profile = modeResult.profile;
  if (modeResult.mode) {
    if (isDebugVerbose()) slogInfo(`[MODE] ${modeResult.mode} → profile=${profile} (${modeResult.source}${modeResult.sig ? ' sig=' + modeResult.sig.slice(0,8) : ''})`);
  } else if (modeResult.source === 'unknown') {
    if (isDebugVerbose()) slogInfo(`[MODE] unknown → registrata per labeling (sig=${modeResult.sig.slice(0,8)})`);
  }

  if (forceModel) {
    if (isDebugVerbose()) slogInfo(`[FORCE] Modello forzato: ${forceModel}`);
  }

  const excluded = new Set();
  // requireTools: richiede tool calls SOLO se:
  //   1. la richiesta ha tools
  //   2. il system prompt NON è di summarization (Zoo Code summarizza il contesto senza tool)
  const hasTools = Array.isArray(req.body?.tools) && req.body.tools.length > 0;
  const firstMsg = req.body?.messages?.[0]?.content || "";
  const firstMsgStr = typeof firstMsg === "string" ? firstMsg : JSON.stringify(firstMsg);
  const isSummarization = /summariz|summariz|condense|context.*compress|riassunt/i.test(firstMsgStr.slice(0, 500));
  const requireTools = hasTools && !isSummarization;

  // Detect vision requests with image blocks in messages
  const hasImageBlocks = Array.isArray(req.body?.messages) && req.body.messages.some(msg => {
    if (!msg.content) return false;
    if (typeof msg.content === 'string') return false;
    if (Array.isArray(msg.content)) {
      return msg.content.some(part => part.type === 'image_url' || part.type === 'image');
    }
    return false;
  });
  const requireVision = !!hasImageBlocks;

  if (hasTools && isSummarization) {
    slogInfo(`[TOOLS] Richiesta di summarization rilevata → rimuovo tools dal body`);
    // Per summarization, il modello deve rispondere con TESTO.
    // Se gli passiamo i tools, tende a chiamarli anche se non serve.
    delete req.body.tools;
    delete req.body.tool_choice;
    delete req.body.parallel_tool_calls;
  }
  if (requireTools) {
    slogInfo(`[TOOLS] Richiesta con ${req.body.tools.length} tools → solo modelli tool-capable`);
  }
  const cooledDownThisRequest = new Set();
  let controller = null;
  let model;  // <-- FIX: declare model before while loop (used at line 1272)
  // Timer streaming — dichiarati fuori da if(stream) così il catch esterno può accedervi
  // Clamp to minimum 1ms to prevent TimeoutNegativeWarning
  const STREAM_IDLE_MS = Math.max(1, parseInt(process.env.STREAM_IDLE_MS || "300000", 10));
  const isSummarizer = (profile === 'summarizer');
  const STREAM_MAX_MS = Math.max(1, parseInt(process.env.STREAM_MAX_MS || (isSummarizer ? "60000" : "600000"), 10));
  const STREAM_DRAIN_MS = Math.max(1, parseInt(process.env.STREAM_DRAIN_MS || "30000", 10));
  let idleTimer = null;
  let hardCapTimer = null;
  let lastMeaningfulByte = Date.now();
  let timeoutHandle = null;
  let retryDelay = 0; // Exponential backoff delay in milliseconds

  // Cleanup function - defined early so it's available in all catch blocks
  const cleanup = () => {
    if (timeoutHandle) { clearTimeout(timeoutHandle); timeoutHandle = null; }
    if (controller) { controller.abort(); controller = null; }
  };

  const providerCount = bandit.getProviderCount();
  const maxAttempts = forceModel ? 1 : Math.min(50, providerCount * 2 + 10);
  const startedAt = Date.now();
  const MAX_TOTAL_MS = parseInt(process.env.MAX_TOTAL_MS) || 10 * 60 * 1000;
  // Circuit breaker: contatore fallimenti per provider in questa richiesta.
  // Al 3° fail, mette in cooldown il provider (5 min) → il while salta i suoi modelli.
  const providerFailCount = new Map();
  const PROVIDER_FAIL_THRESHOLD = 10;

  function noteProviderFail(modelId, errorType = 'unknown') {
    const prov = modelId.split('/')[0];
    const n = (providerFailCount.get(prov) || 0) + 1;
    providerFailCount.set(prov, n);

    // Only trigger provider-level cooldown for hard/persistent errors, NOT for
    // timeouts, fetch errors, or transient 429s. Those should only affect the
    // specific model (cooldown-model), not the entire provider.
    const isHardError = ['auth', '401', '403', '404', '410', 'permanent', 'ban', 'misconfigured'].some(k =>
      String(errorType).toLowerCase().includes(k)
    );

    if (n === PROVIDER_FAIL_THRESHOLD && isHardError) {
      slogInfo(`[BANDIT] Provider ${prov} ha fallito ${n} volte in questa richiesta (errore hard: ${errorType}) → cooldown 5min`);
      try {
        bandit._forceProviderCooldown(prov, 5 * 60 * 1000, "cascade-fail");
        cooledDownThisRequest.add(prov);
      } catch (_) {}
    } else if (n === PROVIDER_FAIL_THRESHOLD) {
      slogInfo(`[BANDIT] Provider ${prov} ha fallito ${n} volte in questa richiesta (errore transitorio: ${errorType}) → solo model-level cooldown, nessun provider cooldown`);
    }

    // Update consecutive failures in database for circuit breaker ONLY for hard errors
    // Transient errors (timeouts, fetch errors, 429s) should not trigger circuit breaker
    if (isHardError) {
      try {
        bandit._updateConsecutiveProviderFailures(prov, n);
      } catch (e) {
        slogError(`[BANDIT] Errore aggiornamento consecutive failures per provider ${prov}: ${e.message}`);
      }
    }
  }

  let clientDisconnected = false;
  res.once("close", () => {
    if (!res.writableEnded) {
      clientDisconnected = true;
      cleanup();
    }
  });

  let retriesExhausted = false;
  let lastErrorStatus = null;
  let lastErrorBody = null;
  let lastErrorModel = null;
  let lastErrorCategory = null;
  while (++attempt <= maxAttempts) {
    if (attempt >= maxAttempts) {
      retriesExhausted = true;
    }
    if (clientDisconnected) {
      slogInfo(`[BANDIT] Client disconnesso, stop retry (dopo ${attempt - 1} tentativi)`);
      cleanup();
      if (!res.writableEnded) {
        return res.status(499).json({
          error: {
            message: "Client disconnected during request processing",
            status: 499,
            type: "client_disconnected"
          }
        });
      }
      return;
    }

    // Trigger fallback if retries are exhausted for felo/* models
    if (retriesExhausted && model?.startsWith('felo/')) {
      const fallbackModels = bandit.getFallbackModels();
      if (fallbackModels.length > 0) {
        const fallbackModel = fallbackModels[0];
          if (fallbackTried.has(fallbackModel) || !bandit.isModelAvailable(fallbackModel, 0, false, true)) {
            slogError(`[FALLBACK] ${fallbackModel} non disponibile o già tentato → 503`);
            trackRequestUpdate(requestId, { status: "error-503", lastError: "No models available", model });
            cleanup();
            return res.status(503).json({ error: { message: "No models available", status: 503 } });
          }
          fallbackTried.add(fallbackModel);
        slogInfo(`[FALLBACK] Attempt ${attempt}: Fallback to ${fallbackModel} due to retries exhausted for ${model}`);
        model = fallbackModel;
        retriesExhausted = false; // Reset flag after fallback
      } else {
        slogError(`[FALLBACK] Attempt ${attempt}: No fallback models configured`);
        trackRequestUpdate(requestId, { status: "error-503", lastError: "No models available", model });
        cleanup();
        return res.status(503).json({ error: { message: "No models available", status: 503 } });
      }
    }
    if (Date.now() - startedAt > MAX_TOTAL_MS) {
      slogWarn(`[BANDIT] Limite tempo totale (${MAX_TOTAL_MS}ms) raggiunto dopo ${attempt} tentativi`);
      trackRequestUpdate(requestId, { status: "error-504", lastError: "Gateway timeout: nessun modello disponibile in tempo utile", model });
      cleanup();
      return res.status(504).json({ error: { message: "Gateway timeout: nessun modello disponibile in tempo utile", status: 504 } });
    }

    if (attempt === 1 && forceModel) {
      if (!bandit.isModelAvailable(forceModel)) {
        trackRequestUpdate(requestId, { status: "error-404", lastError: `Modello forzato ${forceModel} non disponibile in catalogo`, model: forceModel });
        cleanup();
        return res.status(404).json({
          error: { message: `Modello forzato ${forceModel} non disponibile in catalogo`, status: 404 }
        });
      }
      model = forceModel;
  } else {
  // === SESSION AFFINITY DISABLE CHECK ===
  // Disabilita session affinity finché monitored models count < catalog models count
  // Monitored models = models in the `models` table (learned/observed models)
  // Catalog models = total models in catalog table
  // This ensures we only enable affinity when we have enough models monitored
  // Optimized: single query instead of two separate COUNT queries
  const counts = bandit.db.prepare("SELECT SUM(CASE WHEN t='models' THEN 1 ELSE 0 END) as monitored, SUM(CASE WHEN t='catalog' THEN 1 ELSE 0 END) as catalog FROM (SELECT 'models' as t FROM models UNION ALL SELECT 'catalog' as t FROM catalog)").get();
  const monitoredCount = counts.monitored;
  const catalogCount = counts.catalog;
  if (monitoredCount < catalogCount) {
    sessionKey = null;
    slogInfo(`[AFFINITY DISABLE] Monitored models (${monitoredCount}) < catalog models (${catalogCount}), bypassing session affinity`);
  }

  // === SESSION AFFINITY ===
  // Se la sessione è struggling, rimuovi il pin per riselezionare
  // Se la sessione è struggling, penalizza il modello pinnato E rimuovi il pin
  if ((isStruggling || isAskLoop) && sessionKey) {
    const entry = sessionModels.get(sessionKey);
    if (entry) {
      // Accumula fail nella blacklist di sessione (Nuanced approach: persistent or severe errors only)
      let bl = sessionBlacklist.get(sessionKey);
      if (!bl) { bl = new Map(); sessionBlacklist.set(sessionKey, bl); }
      let record = bl.get(entry.model);
      if (!record || typeof record === 'number') {
        const prevFails = typeof record === 'number' ? record : 0;
        record = { fails: prevFails, severe: false, lastReason: '' };
        bl.set(entry.model, record);
      }
      record.fails += 1;
      const reason = isAskLoop ? `loop ${loopModelHint}` : (strugglingReason || 'struggling');
      record.lastReason = reason;

      // Mark severe if status 400/404/422 or severe error
      if (isAskLoop || /status 400|status 404|status 422|context window|validation/i.test(reason)) {
        record.severe = true;
      }

      slogInfo(`[AFFINITY] Attempt ${attempt}: Unpin ${entry.model} (${reason}, fails=${record.fails}) → exclude and select another`);
      excluded.add(entry.model);       // Force UCB1 to choose another
      sessionModels.delete(sessionKey);

      // Ban only if persistent (fails >= 3) or severe (status 400, 422, loop, etc.)
      const isBanned = isAskLoop || record.severe || record.fails >= 3;
      if (isBanned) {
        slogInfo(`[AFFINITY] Attempt ${attempt}: 🚫 ${entry.model} BANNED in session ${sessionKey.slice(0,8)} (reason: ${reason}, fails: ${record.fails}, severe: ${record.severe})`);
      } else {
        // Cascade guard: model not yet banned but failing - log for visibility
        slogInfo(`[AFFINITY] Attempt ${attempt}: ⚠️ ${entry.model} struggling (fails=${record.fails}/3, reason=${reason}) - excluded for this request`);
      }
    }
  }
  let pinnedEntry = null;
  if (sessionKey) {
    const entry = sessionModels.get(sessionKey);
    if (entry && (Date.now() - entry.ts) < SESSION_TTL_MS) {
      pinnedEntry = entry;              // ← l'OGGETTO, non .model
    } else if (entry) {
      sessionModels.delete(sessionKey); // scaduto
    }
  }

  // Aggiungi al set di esclusione i modelli bannati in questa sessione (fails >= 3 or severe) PRIMA di validare il pin
  if (sessionKey) {
    const bl = sessionBlacklist.get(sessionKey);
    if (bl) {
      for (const [modelId, record] of bl) {
        const isBanned = typeof record === 'number' ? record >= 3 : (record.severe || record.fails >= 3);
        if (isBanned) excluded.add(modelId);
      }
    }
  }

  const pinnedMaxInput = pinnedEntry ? bandit.getModelMaxInput(pinnedEntry.model) : 0;
    const pinnedTokenCapacityValid = !pinnedEntry || pinnedMaxInput <= 0 || estimatedTokens <= pinnedMaxInput;
  
    // Check if pinned model supports vision when required (need to verify before using pinned model)
    let pinnedSupportsVision = true;
    if (pinnedEntry && requireVision) {
      const visionInfo = bandit.db.prepare(
        `SELECT supports_vision FROM catalog WHERE id = ?`
      ).get(pinnedEntry.model);
      pinnedSupportsVision = visionInfo && visionInfo.supports_vision === 1;
    }
  
    const pinnedValid = pinnedEntry
      && !excluded.has(pinnedEntry.model)
      && bandit.isModelAvailable(pinnedEntry.model, estimatedTokens)
      && pinnedTokenCapacityValid
      && pinnedSupportsVision;
  
    if (pinnedValid) {
        model = pinnedEntry.model;
        pinnedEntry.ts = Date.now();        // rinnova TTL (sliding)
        slogInfo(`[AFFINITY] ↻ ${model} (sessione ${sessionKey.slice(0, 8)})`);
        // Populate selection history for pinned model to show in dashboard unified table
        // The pinned model is "selected" via session affinity, so record it as such
        if (model) {
          try {
            const modelInfo = bandit.getModelInfo(model, bandit);
            const provider = bandit._getProvider(model);
            // Use totalObservations from bandit for consistent scoring (matches selectModel logic)
            const totalObs = bandit._getMeta("totalObservations") || 0;
            const computedScore = computeUCB1Score(model, bandit, totalObs, profile);
            allSelectionHistory.push({
              id: model,
              provider: provider,
              status: 'selected',
              reason: 'session_affinity',
              tier: 'session',
              N: modelInfo?.N || 0,
              sum_reward: modelInfo?.sum_reward || 0,
              avg_reward: modelInfo?.avg_reward || 0,
              avg_latency: modelInfo?.avg_latency || 250,
              score: computedScore
            });
          } catch (e) {
            // If we can't get model info, still record the selection
            allSelectionHistory.push({
              id: model,
              provider: 'session-pinned',
              status: 'selected',
              reason: 'session_affinity'
            });
          }
        }
      } else {
      if (pinnedEntry && requireVision && !pinnedSupportsVision) {
        slogInfo(`[AFFINITY] ✗ pin ${pinnedEntry.model} rimosso (vision required but model lacks vision support)`);
        sessionModels.delete(sessionKey);
        excluded.add(pinnedEntry.model);
      }
      if (pinnedEntry && !pinnedTokenCapacityValid) {
        slogInfo(`[AFFINITY] ✗ pin ${pinnedEntry.model} rimosso (token capacity insufficient: tokens=${estimatedTokens} > max=${pinnedMaxInput})`);
        sessionModels.delete(sessionKey);
        excluded.add(pinnedEntry.model);
      }
      if (requireVision) {
        slogInfo(`[VISION] Richiesta con image blocks → solo modelli vision-capable`);
      }
      const selResult = await bandit.selectModel(excluded, estimatedTokens, requireTools, false, requireVision, profile, cooledDownThisRequest);
      model = selResult;
      if (selResult && bandit.lastSelectionHistory) {
        allSelectionHistory.push(...bandit.lastSelectionHistory);
      }
  
      // FIX: skip models that are in cooldown / banned / failed in this request
      if (model && !bandit.isModelAvailable(model, estimatedTokens)) {
        slogInfo(`[BANDIT] Attempt ${attempt}: Model ${model} not available (cooldown/banned) → exclude and continue`);
        excluded.add(model);
        continue;
      }
      if (model && sessionKey) {
        sessionModels.set(sessionKey, { model, ts: Date.now() });
        if (sessionModels.size > 10000) {
          const firstKey = sessionModels.keys().next().value;
          sessionModels.delete(firstKey);
          sessionBlacklist.delete(firstKey);
        }
        slogInfo(`[AFFINITY] ⊕ pin ${model} (sessione ${sessionKey.slice(0, 8)})`);
      }
    }
  }

// Record started_at AFTER model selection to exclude selection time from latency
if (model) {
  try {
    bandit.recordRequestStarted(model, bandit._getProvider(model));
  } catch (err) {
    slogError(`[CRASH] recordRequestStarted failed: ${err.message}`, err.stack);
    // Continue without recording - this shouldn't crash the server
  }
}

trackRequestUpdate(requestId, {
  model,
  attempt,
  triedModels: Array.from(excluded),
  selectionHistory: allSelectionHistory,
  sessionKey
});
    if (!model) {
      slogWarn(`[BANDIT] Attempt ${attempt}: selectModel returned null - no models available or filtering exhausted all models (requireTools=${requireTools}, requireVision=${requireVision}, tokens=${estimatedTokens}, excluded=${excluded.size})`);
      try {
        await notifier.notify("system.no_models", "Nessun modello disponibile: tutti in cooldown/ban o needs_attention", {
          estimatedTokens,
          attempt
        });
      } catch (err) {
        slogError(`[NOTIFIER] Failed to send no_models notification: ${err.message}`);
      }

      // Check if fallback models are available
            const fallbackModels = bandit.getFallbackModels();
            if (fallbackModels.length > 0) {
              // Pre-load catalog info for all fallback models (single query, avoids N+1 problem)
              const catalogStmt = bandit.db.prepare(
                `SELECT id, supports_tools, supports_vision, supports_chat, supports_image_generation, supports_audio_generation, capability FROM catalog WHERE id IN (?)`
              );
              const catalogInfo = new Map();
              for (const model of fallbackModels) {
                const info = catalogStmt.get(model);
                if (info) catalogInfo.set(model, info);
              }
      
              let selectedFallbackModel = null;
      
              // Pass 1: standard check (available with tokens, tools if required, not image gen, not tried)
              for (const fallbackModel of fallbackModels) {
                // Skip if already tried
                if (fallbackTried.has(fallbackModel)) {
                  slogInfo(`[FALLBACK] Skipping fallback model ${fallbackModel}: already tried`);
                  continue;
                }
      
                // Check if model is available (passing estimatedTokens for token capacity check, bypassCooldown=true)
                if (!bandit.isModelAvailable(fallbackModel, estimatedTokens, false, true)) {
                  slogInfo(`[FALLBACK] Skipping fallback model ${fallbackModel}: not available in catalog/status or exceeds token limit`);
                  continue;
                }
      
                // Check if model supports tools when required
                if (requireTools) {
                  const modelInfo = catalogInfo.get(fallbackModel);
                  if (!modelInfo || modelInfo.supports_tools !== 1) {
                    slogInfo(`[FALLBACK] Skipping fallback model ${fallbackModel}: does not support tools (required)`);
                    continue;
                  }
                }
      
                // Check if model supports vision when required
                if (requireVision) {
                  const modelInfoVision = catalogInfo.get(fallbackModel);
                  if (!modelInfoVision || modelInfoVision.supports_vision !== 1) {
                    slogInfo(`[FALLBACK] Skipping fallback model ${fallbackModel}: does not support vision (required)`);
                    continue;
                  }
                }
      
                // Check if model supports chat and is not an image/audio/embedding/non-chat model
                const modelInfoCap = catalogInfo.get(fallbackModel);
                const lowerFallbackId = fallbackModel.toLowerCase();
                const isNonChatFallback = (modelInfoCap && (modelInfoCap.supports_chat === 0 || modelInfoCap.capability !== 'chat_completion' || modelInfoCap.supports_image_generation === 1 || modelInfoCap.supports_audio_generation === 1)) ||
                  lowerFallbackId.startsWith('aihorde/') || lowerFallbackId.includes('aihorde') ||
                  NON_CHAT_FALLBACK_PATTERN.test(lowerFallbackId) ||
                  IMAGE_MODEL_FALLBACK_PATTERN.test(lowerFallbackId);
                if (isNonChatFallback) {
                  slogInfo(`[FALLBACK] Skipping fallback model ${fallbackModel}: non-chat / image / audio / embedding model`);
                  continue;
                }
      
                // Model passes all checks
                selectedFallbackModel = fallbackModel;
                break;
              }

        // Pass 2: if requireTools=true and Pass 1 found nothing, relax tool requirement for fallback models
                if (!selectedFallbackModel && requireTools) {
                  slogInfo(`[FALLBACK] Pass 2: Relaxing tool requirement for fallback models (requireTools=true)`);
                  for (const fallbackModel of fallbackModels) {
                    if (fallbackTried.has(fallbackModel)) continue;
                    if (!bandit.isModelAvailable(fallbackModel, estimatedTokens, false, true)) continue;
        
                    // Check if model supports vision when required
                    if (requireVision) {
                      const modelInfoVision = catalogInfo.get(fallbackModel);
                      if (!modelInfoVision || modelInfoVision.supports_vision !== 1) {
                        continue;
                      }
                    }
        
                    const modelInfoCap = catalogInfo.get(fallbackModel);
                    const lowerFallbackId = fallbackModel.toLowerCase();
                    const isNonChatFallback = (modelInfoCap && (modelInfoCap.supports_chat === 0 || modelInfoCap.capability !== 'chat_completion' || modelInfoCap.supports_image_generation === 1 || modelInfoCap.supports_audio_generation === 1)) ||
                      lowerFallbackId.startsWith('aihorde/') || lowerFallbackId.includes('aihorde') ||
                      NON_CHAT_FALLBACK_PATTERN.test(lowerFallbackId) ||
                      IMAGE_MODEL_FALLBACK_PATTERN.test(lowerFallbackId);
                    if (isNonChatFallback) continue;
        
                    slogWarn(`[FALLBACK] Emergency relaxation: bypassing tool requirement for fallback model ${fallbackModel}`);
                    selectedFallbackModel = fallbackModel;
                    break;
                  }
                }

        // Pass 3: Final emergency fallback tier across all fallback models (ignoring token limits and tool requirements, but strictly excluding image/non-chat models)
                if (!selectedFallbackModel) {
                  slogWarn(`[FALLBACK] Pass 3: Final emergency fallback tier across all fallback models`);
                  for (const fallbackModel of fallbackModels) {
                    if (fallbackTried.has(fallbackModel)) continue;
        
                    // Check if model is available (not banned/cooldown)
                    if (!bandit.isModelAvailable(fallbackModel, estimatedTokens)) {
                      slogInfo(`[FALLBACK] Pass 3: Skipping unavailable fallback model ${fallbackModel}`);
                      continue;
                    }
        
                    // Check if model supports vision when required
                    if (requireVision) {
                      const modelInfoVision = catalogInfo.get(fallbackModel);
                      if (!modelInfoVision || modelInfoVision.supports_vision !== 1) {
                        slogInfo(`[FALLBACK] Pass 3: Skipping fallback model ${fallbackModel}: no vision support (required)`);
                        continue;
                      }
                    }
        
                    const modelInfoCap = catalogInfo.get(fallbackModel);
                    const lowerFallbackId = fallbackModel.toLowerCase();
                    const isNonChatFallback = (modelInfoCap && (modelInfoCap.supports_chat === 0 || modelInfoCap.capability !== 'chat_completion' || modelInfoCap.supports_image_generation === 1 || modelInfoCap.supports_audio_generation === 1)) ||
                      lowerFallbackId.startsWith('aihorde/') || lowerFallbackId.includes('aihorde') ||
                      NON_CHAT_FALLBACK_PATTERN.test(lowerFallbackId) ||
                      IMAGE_MODEL_FALLBACK_PATTERN.test(lowerFallbackId);
                    if (isNonChatFallback) {
                      slogInfo(`[FALLBACK] Pass 3: Skipping non-chat/image fallback model ${fallbackModel}`);
                      continue;
                    }
        
                    slogWarn(`[FALLBACK] Final emergency fallback tier: picking fallback model ${fallbackModel}`);
                    selectedFallbackModel = fallbackModel;
                    break;
                  }
                }

        // Pass 4: Absolute last resort fallback (reset fallbackTried and pick first non-chat fallback model)
                if (!selectedFallbackModel && fallbackModels.length > 0) {
                  slogWarn(`[FALLBACK] Pass 4: Resetting fallbackTried and picking suitable non-chat fallback model`);
                  fallbackTried.clear();
                  for (const fallbackModel of fallbackModels) {
                    // Check if model is available (not banned/cooldown)
                    if (!bandit.isModelAvailable(fallbackModel, estimatedTokens)) {
                      slogInfo(`[FALLBACK] Pass 4: Skipping unavailable fallback model ${fallbackModel}`);
                      continue;
                    }
        
                    // Check if model supports vision when required
                    if (requireVision) {
                      const modelInfoVision = catalogInfo.get(fallbackModel);
                      if (!modelInfoVision || modelInfoVision.supports_vision !== 1) {
                        slogInfo(`[FALLBACK] Pass 4: Skipping fallback model ${fallbackModel}: no vision support (required)`);
                        continue;
                      }
                    }
        
                    const modelInfoCap = catalogInfo.get(fallbackModel);
                    const lowerFallbackId = fallbackModel.toLowerCase();
                    const isNonChatFallback = (modelInfoCap && (modelInfoCap.supports_chat === 0 || modelInfoCap.capability !== 'chat_completion' || modelInfoCap.supports_image_generation === 1 || modelInfoCap.supports_audio_generation === 1)) ||
                      lowerFallbackId.startsWith('aihorde/') || lowerFallbackId.includes('aihorde') ||
                      NON_CHAT_FALLBACK_PATTERN.test(lowerFallbackId) ||
                      IMAGE_MODEL_FALLBACK_PATTERN.test(lowerFallbackId);
                    if (isNonChatFallback) {
                      slogInfo(`[FALLBACK] Pass 4: Skipping non-chat/image fallback model ${fallbackModel}`);
                      continue;
                    }
                    selectedFallbackModel = fallbackModel;
                    break;
                  }
                }

        if (selectedFallbackModel) {
          fallbackTried.add(selectedFallbackModel);
          slogInfo(`[FALLBACK] Attempt ${attempt}: Fallback to ${selectedFallbackModel} due to no available models (filtering exhausted all models)`);
          model = selectedFallbackModel;
        } else {
          slogError(`[FALLBACK] Attempt ${attempt}: All fallback options are exhausted / no suitable fallback models found (requireTools=${requireTools}, requireVision=${requireVision}, tried=${Array.from(fallbackTried).join(', ')})`);
          trackRequestUpdate(requestId, { status: "error-503", lastError: "No models available (filtering exhausted all models, fallback options exhausted)", model });
          cleanup();
          return res.status(503).json({ error: { message: "No models available (filtering exhausted all models, fallback options exhausted)", status: 503 } });
        }
      } else {
        slogError(`[FALLBACK] Attempt ${attempt}: No fallback models configured (no models available, filtering exhausted all models)`);
        trackRequestUpdate(requestId, { status: "error-503", lastError: "No models available (no fallback models configured)", model });
        cleanup();
        return res.status(503).json({ error: { message: "No models available (no fallback models configured)", status: 503 } });
      }
    }

    if (isDebugVerbose()) slogInfo(`[BANDIT] Selezionato ${model} (tentativo ${attempt}) - source=${feedbackSource}`);

    // === AUTO-COMPRESS per il modello specifico ===
    let requestBody = req.body;
    if (autoCompress) {
      const modelMaxInput = bandit.getModelMaxInput(model);   // nuovo metodo
      if (modelMaxInput > 0 && estimatedTokens > modelMaxInput) {
        slogInfo(`[CONTEXT] Richiesta ${estimatedTokens} tok > ${model} max ${modelMaxInput} tok → comprimo`);
        const compressed = compressBody(req.body, modelMaxInput - 500);
        if (compressed) {
          requestBody = compressed.body;
          const newTokens = bandit.estimateTokens(requestBody);
          slogInfo(`[CONTEXT] Compresso: ${compressed.omitted} messaggi rimossi, ora ${newTokens} tok`);
          estimatedTokens = newTokens;
        } else {
          slogWarn(`[CONTEXT] Compressione impossibile per ${model}, salto`);
          // Se il modello che ha fallito era il pin della sessione → unpin
          if (sessionKey) {
            const entry = sessionModels.get(sessionKey);
            if (entry && entry.model === model) {
              slogInfo(`[AFFINITY] ✗ pin ${model} fallito → unpin`);
              sessionModels.delete(sessionKey);
            }
          }
          noteProviderFail(model, 'compression');
          excluded.add(model);
          continue;
        }
      }
    }
    // === ZOO MODE: clamp output limit to the remaining context window ===
    // The selected model's input ceiling (catalog limit, possibly lowered by
    // the learned dynamic limit) minus the estimated input tokens is the
    // space left for the reply. An explicitly requested output limit above
    // that space is reduced; when the client omitted it, nothing is added
    // and the provider default applies. Training requests are untouched.
    if (feedbackSource !== 'training') {
      const zooClamp = bandit.clampOutputTokensToContext(requestBody, model, estimatedTokens);
      if (zooClamp.effectiveMax > 0 && zooClamp.remaining <= 0) {
        slogWarn(`[CONTEXT] ${model} spazio residuo ${zooClamp.remaining} (max ${zooClamp.effectiveMax}, stimati ${estimatedTokens}) -> salto modello`);
        if (sessionKey) {
          const entry = sessionModels.get(sessionKey);
          if (entry && entry.model === model) {
            slogInfo(`[AFFINITY] pin ${model} senza spazio residuo -> unpin`);
            sessionModels.delete(sessionKey);
          }
        }
        noteProviderFail(model, 'context-window-exceeded');
        excluded.add(model);
        continue;
      }
      if (zooClamp.clamped) {
        requestBody = zooClamp.body;
        slogInfo(`[ZOO] ${model} limite output ridotto a ${zooClamp.remaining} (max contesto ${zooClamp.effectiveMax}, stimati ${estimatedTokens})`);
      }
    }
      // Sanitizza i messaggi, rimuovi campi reasoning non supportati, e rimuovi tools se il modello non li supporta
      const modelSupportsTools = bandit.db.prepare(`SELECT supports_tools FROM catalog WHERE id = ?`).get(model)?.supports_tools === 1;
      if (!modelSupportsTools && requestBody?.tools) {
        requestBody = { ...requestBody };
        delete requestBody.tools;
        delete requestBody.tool_choice;
        delete requestBody.parallel_tool_calls;
      }

      if (Array.isArray(requestBody?.messages)) {
        requestBody = {
          ...requestBody,
          messages: requestBody.messages.map(m => {
            if (!m || typeof m !== "object") return m;
            const copy = { ...m };
            if (copy.role === "assistant") {
              delete copy.reasoning_details;
              delete copy.reasoning_content;
              delete copy.reasoning;
            }
            if (copy.content === null || copy.content === undefined) {
              copy.content = "";
            }
            return copy;
          })
        };
      }
    trackRequestUpdate(requestId, {
      model,
      attempt,
      status: "fetching",
    });
    const start = Date.now();
    controller = new AbortController();

    timeoutHandle = setTimeout(() => {
      slogWarn(`[TIMEOUT] ${model} superato timeout (${upstreamTimeoutMs}ms)`);
      controller.abort();
    }, upstreamTimeoutMs);

    try {
      const headers = { "Content-Type": "application/json" };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

      const endpointUrl = buildEndpointUrl(baseUrl, "/chat/completions");
      const r = await fetch(endpointUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({ ...requestBody, model, stream: !!stream }),
        signal: controller.signal
      });

      clearTimeout(timeoutHandle);
      timeoutHandle = null;
      const dur = (Date.now() - start) / 1000;

      if (!r.ok || r.status === 499) {
        const txt = await r.text().catch(() => "");
        if (isDebugVerbose()) {
          slogError(`[DIAGNOSTIC] Upstream failure response: status=${r.status}, model=${model}, bodySnippet=${txt.substring(0, 200)}`);
        }
        slogError(`[UPSTREAM ${r.status}] ${model}: ${sanitizeErrorBody(txt.substring(0, 200))}`);
        
        // Record provider quota info from rate limit headers (for both success and error responses)
        const provider = bandit._getProvider(model);
        const isPaid = bandit.isModelPaid(model);
        bandit.quota.recordCall(provider, isPaid);
        
        // Parse and record rate limit headers from OpenRouter (also for error responses like 429)
        const rateLimitInfoError = _parseRateLimitHeaders(r);
        if (rateLimitInfoError) {
          slogDebug(`[RATE-LIMIT] Provider ${provider}: remaining=${rateLimitInfoError.remaining}, resetAt=${new Date(rateLimitInfoError.resetAt).toISOString()}, limit=${rateLimitInfoError.limit} (error response)`);
          if (rateLimitInfoError.remaining === 0 || rateLimitInfoError.resetAt > Date.now()) {
            bandit.quota.recordQuotaExhausted(provider, rateLimitInfoError.resetAt, 'rate-limit-header', isPaid);
          }
        }
        
        const feedback = bandit.recordFeedback(model, false, 0, { message: txt, status: r.status }, { source: feedbackSource, estimatedTokens });
        slogInfo(`[BANDIT-CONSEQUENCE] recordFeedback | model=${model} success=false status=${r.status} source=${feedbackSource} category=${feedback.category || 'UNKNOWN'}`);

        // Track last error status for final response
        lastErrorStatus = r.status;
        lastErrorBody = txt;
        lastErrorModel = model;
        lastErrorCategory = feedback?.category;

        // Check if this is a model-not-found error (404 or specific patterns)
        // These errors are NOT retryable - the model simply doesn't exist
        const isModelNotFound = r.status === 404 ||
          /catalog mismatch|unknown model|model_not_found|does not exist|not found|no longer available|not available|invalid model|not available in active live catalog/i.test(txt);
        if (isModelNotFound) {
          slogError(`[FATAL] Model ${model} not found (status ${r.status}). Not retrying - returning 404 to client.`);
          // Update request tracker BEFORE returning so the dashboard shows the correct error status
          trackRequestUpdate(requestId, { status: `error-${r.status}`, lastError: txt.slice(0, 200), model });
          cleanup();
          return res.status(404).json({
            error: {
              message: `Modello ${model} non disponibile: ${txt.substring(0, 200)}`,
              status: 404,
              type: "invalid_request_error"
            }
          });
        }

        // 410 model shutdown (end of life) - model is permanently dead, exclude from retries
        if (r.status === 410 || /model_shutdown|model is gone|end of life/i.test(txt)) {
          slogError(`[FATAL] Model ${model} is end-of-life (status ${r.status}). Excluding from retries - returning 410 to client.`);
          if (sessionKey) {
            sessionModels.delete(sessionKey);
            slogInfo(`[AFFINITY] ✗ pin ${model} rimosso (model end-of-life, status 410)`);
          }
          excluded.add(model);
          trackRequestUpdate(requestId, { status: `error-${r.status}`, lastError: txt.slice(0, 200), model });
          cleanup();
          return res.status(410).json({
            error: {
              message: `Modello ${model} non più disponibile (end-of-life): ${txt.substring(0, 200)}`,
              status: 410,
              type: "invalid_request_error"
            }
          });
        }

        if (sessionKey) {
          const entry = sessionModels.get(sessionKey);
          if (entry && entry.model === model) {
            sessionModels.delete(sessionKey);
            slogInfo(`[AFFINITY] ✗ pin ${model} rimosso (upstream error status ${r.status})`);
          }
        }

        // Parse Retry-After header for 429 errors
        let retryAfter = 0;
        if (r.status === 429) {
          const retryAfterHeader = r.headers.get('Retry-After');
          if (retryAfterHeader) {
            retryAfter = parseInt(retryAfterHeader, 10) * 1000; // Convert to milliseconds
            slogInfo(`[RETRY] Retry-After header: ${retryAfterHeader}s → ${retryAfter}ms`);
          }
        }

        // 413 / 429 / ITPM / TPM / Request too large / tokens per minute: il modello ha superato il limite di token o TPM.
        // Rimuovi il pin e mark severe in sessionBlacklist per evitare di riprovare lo stesso modello.
        if (r.status === 413 || r.status === 429 || /ITPM|tokens?\s*per\s*minute|TPM|input tokens per minute|Request too large|Requested \d+.*Limit \d+|Limit \d+.*Requested \d+/i.test(txt)) {
          if (sessionKey) {
            sessionModels.delete(sessionKey);
            let bl = sessionBlacklist.get(sessionKey);
            if (!bl) { bl = new Map(); sessionBlacklist.set(sessionKey, bl); }
            let record = bl.get(model);
            if (!record || typeof record === 'number') {
              record = { fails: (typeof record === 'number' ? record : 0) + 1, severe: true, lastReason: 'tpm-exceeded' };
            } else {
              record.severe = true;
              record.fails += 1;
              record.lastReason = 'tpm-exceeded';
            }
            bl.set(model, record);
            slogInfo(`[AFFINITY] 🚫 model ${model} bannato in sessione ${sessionKey.slice(0, 8)} (TPM/413 limit exceeded, status=${r.status})`);
          }
        }

        // 400 / Context window exceeded: il modello non può gestire il contesto.
        // Rimuovi il pin per evitare di riprovare lo stesso modello al prossimo turno.
        if (r.status === 400 && /context window|input tokens.*exceed|too large.*context/i.test(txt)) {
          if (sessionKey) {
            const entry = sessionModels.get(sessionKey);
            if (entry && entry.model === model) {
              sessionModels.delete(sessionKey);
              slogInfo(`[AFFINITY] ✗ pin ${model} rimosso (context window exceeded)`);
            }
          }
        }

        // Exponential backoff for 429 errors (only for felo/* models)
            if (r.status === 429 && model?.startsWith('felo/')) {
              const baseDelay = Math.max(retryAfter, retryDelay);
              const exponentialFactor = Math.pow(2, attempt - 1);
              retryDelay = Math.min(baseDelay * exponentialFactor, 60000); // Cap at 60 seconds
              slogInfo(`[RETRY] Attempt ${attempt}: 429 Error for ${model}. Retrying in ${retryDelay}ms (Retry-After: ${retryAfter}ms, exponential factor: ${exponentialFactor}x)`);
              await new Promise(resolve => setTimeout(resolve, retryDelay));
            }

        noteProviderFail(model, `status-${r.status}`);
        excluded.add(model);
        slogInfo(`[FAILURE] Attempt ${attempt}: ${model} failed with status ${r.status}. Error: ${txt.slice(0, 100)}`);
        trackRequestUpdate(requestId, { status: `error-${r.status}`, lastError: txt.slice(0, 100) });
        slogInfo(`[BANDIT-CONSEQUENCE] recordFeedback | model=${model} success=false status=${r.status} source=${feedbackSource}`);
        continue;
      }

      if (stream) {
        const reader = r.body.getReader();
        const dec = new TextDecoder();

        let firstChunkResult;
        try {
          firstChunkResult = await reader.read();
        } catch (e) {
          slogError(`[STREAM READ ERR] ${model}: ${e.message}`);
          bandit.recordFeedback(model, false, 0, { message: e.message }, { source: feedbackSource });
          slogInfo(`[BANDIT-CONSEQUENCE] recordFeedback | model=${model} success=false error=${e.message} source=${feedbackSource}`);
          noteProviderFail(model, 'stream-read-error');
          excluded.add(model);
          try { reader.cancel().catch(() => {}); } catch (_) {}
          continue;
        }

        if (firstChunkResult.done) {
          slogError(`[STREAM EMPTY] ${model}: empty stream received`);
          bandit.recordFeedback(model, false, 0, { message: "empty stream" }, { source: feedbackSource });
          slogInfo(`[BANDIT-CONSEQUENCE] recordFeedback | model=${model} success=false error=empty stream source=${feedbackSource}`);
          noteProviderFail(model, 'empty-stream');
          excluded.add(model);
          try { reader.cancel().catch(() => {}); } catch (_) {}
          continue;
        }

        const firstChunkText = dec.decode(firstChunkResult.value, { stream: true });
        if (firstChunkText.includes('"error"') || firstChunkText.includes('"code"') || firstChunkText.includes('rate_limit') || firstChunkText.includes('exceeded')) {
          slogError(`[STREAM ERR] ${model}: ${sanitizeErrorBody(firstChunkText.substring(0, 200))}`);
          bandit.recordFeedback(model, false, 0, { message: firstChunkText }, { source: feedbackSource });
          slogInfo(`[BANDIT-CONSEQUENCE] recordFeedback | model=${model} success=false error=stream error source=${feedbackSource}`);
          noteProviderFail(model, 'stream-error');
          excluded.add(model);
          try { reader.cancel().catch(() => {}); } catch (_) {}
          continue;
        }

        // Se gli header sono già stati inviati (stream già aperto), non possiamo ritentare
        if (res.headersSent) {
          slogError(`[RETRY BLOCKED] headers già inviati per ${model}, stream chiuso`);
          bandit.recordFeedback(model, false, 0, { message: "stream already started" }, { source: feedbackSource });
          noteProviderFail(model, 'stream-already-started');
          excluded.add(model);
          cleanup();
          try { res.end(); } catch (_) {}
          return;
        }

        res.setHeader("Content-Type", "text/event-stream");
        res.setHeader("Cache-Control", "no-cache");
        res.setHeader("Connection", "keep-alive");

        // Record API call for rate limiting (streaming response - headers already sent)
        const provider = bandit._getProvider(model);
        const isPaid = bandit.isModelPaid(model);
        bandit.quota.recordCall(provider, isPaid);
        
        // Parse and record rate limit headers from OpenRouter
        const rateLimitInfoStream = _parseRateLimitHeaders(r);
        if (rateLimitInfoStream) {
          slogDebug(`[RATE-LIMIT] Provider ${provider}: remaining=${rateLimitInfoStream.remaining}, resetAt=${new Date(rateLimitInfoStream.resetAt).toISOString()}, limit=${rateLimitInfoStream.limit}`);
          if (rateLimitInfoStream.remaining === 0 || rateLimitInfoStream.resetAt > Date.now()) {
            bandit.quota.recordQuotaExhausted(provider, rateLimitInfoStream.resetAt, 'rate-limit-header', isPaid);
          }
        }

        // Helper to safely write to response and detect client disconnect
        const safeWrite = (data) => {
          if (clientDisconnected || res.writableEnded) {
            throw new Error('client-disconnected');
          }
          const ok = res.write(data);
          if (!ok) {
            // Buffer full, wait for drain with timeout to prevent hanging forever on backpressure
            return new Promise((resolve, reject) => {
              const onDrain = () => {
                clearTimeout(drainTimeout);
                res.off('drain', onDrain);
                res.off('error', onError);
                res.off('close', onClose);
                resolve(true);
              };
              const onError = (err) => {
                clearTimeout(drainTimeout);
                res.off('drain', onDrain);
                res.off('error', onError);
                res.off('close', onClose);
                reject(err);
              };
              const onClose = () => {
                clearTimeout(drainTimeout);
                res.off('drain', onDrain);
                res.off('error', onError);
                res.off('close', onClose);
                reject(new Error('client-disconnected'));
              };
              const drainTimeout = setTimeout(() => {
                res.off('drain', onDrain);
                res.off('error', onError);
                res.off('close', onClose);
                slogError(`[BACKPRESSURE] ${model}: drain timeout after ${STREAM_DRAIN_MS}ms, aborting write`);
                reject(new Error('drain-timeout'));
              }, STREAM_DRAIN_MS);
              res.once('drain', onDrain);
              res.once('error', onError);
              res.once('close', onClose);
            });
          }
          return Promise.resolve(true);
        };

        let streamFailed = false;
        let streamStarted = true;
        let firstChunk = false;
        let accumulated = firstChunkText;
        await safeWrite(firstChunkText);
        hardCapTimer = setTimeout(() => {
          slogError(`[TIMEOUT] ${model}: stream superato hard cap ${STREAM_MAX_MS/1000}s → abort`);
          slogError(`[HARDCAP] timer fired, controller.signal.aborted=${controller?.signal?.aborted}, STREAM_MAX_MS=${STREAM_MAX_MS}`);
          try {
            if (controller && !controller.signal.aborted) {
              controller.abort(new Error('stream-hard-cap'));
            }
          } catch (e) { slogError(`[HARDCAP] abort failed: ${e.message}`); }
          try { reader.cancel().catch(() => {}); } catch (_) {}
        }, STREAM_MAX_MS);
        if (hardCapTimer.unref) hardCapTimer.unref();
        // Idle timeout: scatta solo se NESSUN CONTENUTO REALE per N sec.
        // I ping SSE (`: keep-alive\n\n`) NON resettano il timer.
        const resetIdle = () => {
          if (idleTimer) clearTimeout(idleTimer);
          idleTimer = setTimeout(() => {
            const elapsed = Math.round((Date.now() - lastMeaningfulByte) / 1000);
            slogError(`[TIMEOUT] ${model}: stream idle ${elapsed}s senza contenuto → abort`);
            try {
              if (controller && !controller.signal.aborted) {
                controller.abort(new Error('stream-idle-timeout'));
              }
            } catch (e) { slogError(`[TIMEOUT] abort failed: ${e.message}`); }
            try { reader.cancel().catch(() => {}); } catch (_) {}
          }, STREAM_IDLE_MS);
          if (idleTimer.unref) idleTimer.unref();
        };
        // Un chunk è "utile" solo se contiene contenuto reale.
        // Ping/commenti SSE iniziano con `:` e vanno ignorati.
        const isMeaningfulChunk = (c) => {
          const stripped = c.replace(/^:\s*.*$/gm, '').replace(/\s+/g, '');
          return stripped.length > 0;
        };
        resetIdle();

        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            if (value) {
              const chunk = dec.decode(value, { stream: true });

              // Reset idle timer on ANY chunk (including SSE keepalive pings) per AGENTS.md
              resetIdle();
              if (isMeaningfulChunk(chunk)) {
                lastMeaningfulByte = Date.now();
              }

              if (firstChunk && (chunk.includes('"error"') || chunk.includes('"code"'))) {
                streamFailed = true;
                slogError(`[STREAM ERR] ${model}: ${sanitizeErrorBody(chunk.substring(0, 200))}`);
                await safeWrite(`data: ${JSON.stringify({ error: "Stream error" })}\n\n`);
                break;
              }
              firstChunk = false;
              streamStarted = true;
              accumulated += chunk;
              await safeWrite(chunk);
            }
          }
          if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
          if (hardCapTimer) { clearTimeout(hardCapTimer); hardCapTimer = null; }
          if (!streamFailed && streamStarted) {
            // validazione
            const streamInvalid = validateStreamAccumulated(accumulated, { requireTools });
            if (requireTools) {
              const tcMatches = accumulated.match(/"tool_calls"/g);
              slogInfo(`[RESPONSE-STREAM] ${model} | tool_calls found: ${tcMatches?.length || 0}`);
            }
              if (streamInvalid) {
                const details = (typeof streamInvalid === "object" && streamInvalid !== null)
                  ? streamInvalid
                  : { message: String(streamInvalid) };
                // Add status code to errorDetails for proper error classification
                if (!details.status) {
                  details.status = r.status;
                }
                const displayMsg = details.message || details.reason || String(streamInvalid);
                slogError(`[STREAM INVALID] ${model}: ${displayMsg}`);
                bandit.recordFeedback(model, false, 0, details, { source: feedbackSource });
                slogInfo(`[BANDIT-CONSEQUENCE] recordFeedback | model=${model} success=false error=stream-invalid source=${feedbackSource}`);
                
                // FIX: Invalidate session affinity if model returns 404 "model does not exist" error
                // This prevents the session from being pinned to a non-existent model
                if (sessionKey && (details.status === 404 || /does not exist|model_not_found|model does not exist/i.test(displayMsg))) {
                  slogInfo(`[AFFINITY] Invalidating session ${sessionKey.slice(0,8)} due to model-not-found error for ${model}`);
                  sessionModels.delete(sessionKey);
                  sessionBlacklist.delete(sessionKey);
                }
                
                // Header già inviati: NON possiamo cambiare modello.
                // Chiudiamo lo stream con un errore e usciamo.
                try {
                  await safeWrite(`data: ${JSON.stringify({ error: { message: "Stream invalid: " + displayMsg } })}\n\n`);
                  await safeWrite(`data: [DONE]\n\n`);
                } catch (_) {}
                cleanup();
                try { res.end(); } catch (_) {}
                return;
              }

            const baseReward = Math.max(0, 1.0 - (dur / 30));
            // Estrai i nomi dei tool chiamati dallo stream accumulato
            const streamToolNames = [...accumulated.matchAll(/"name"\s*:\s*"([^"]+)"/g)].map(m => m[1]);
            const hasWritten = sessionHasWritten(req.body?.messages);
            const mult = computeToolRewardMultiplier(streamToolNames, hasWritten);
            const rewardScore = baseReward * mult;
            bandit.recordFeedback(model, true, rewardScore, null, { source: feedbackSource });
            logSuccess(model, dur, { stream: true, toolNames: streamToolNames, hasWritten, rewardScore, baseReward });
            trackRequestUpdate(requestId, { status: "success", lastDurationSec: dur });
          } else if (streamFailed) {
            bandit.recordFeedback(model, false, 0, { message: "stream error" }, { source: feedbackSource });
            // Header già inviati → non si può ritentare
            cleanup();
            try { res.end(); } catch (_) {}
            return;
          }

          res.end();
          cleanup();
          return;
        } catch (e) {
          slogError(`[STREAM ABORT] ${model}: ${e.message}`);
          // Skip bandit feedback for client disconnects/aborts - these are not model failures
          const isClientDisconnect = e.name === 'AbortError' ||
                                     e.message.includes('client-disconnected') ||
                                     e.message.includes('abort') ||
                                     e.message.includes('AbortError') ||
                                     e.message.includes('stream-idle-timeout') ||
                                     e.message.includes('stream-hard-cap');
          if (!isClientDisconnect) {
            if (sessionKey) {
              const entry = sessionModels.get(sessionKey);
              if (entry && entry.model === model) {
                sessionModels.delete(sessionKey);
                slogInfo(`[AFFINITY] ✗ pin ${model} rimosso (stream abort/error)`);
              }
            }
            bandit.recordFeedback(model, false, 0, { message: e.message }, { source: feedbackSource });
            slogInfo(`[BANDIT-CONSEQUENCE] recordFeedback | model=${model} success=false error=stream abort source=${feedbackSource}`);
            noteProviderFail(model, 'stream-abort');
            excluded.add(model);
          } else {
            slogInfo(`[BANDIT] Skipping model punishment for client disconnect`);
          }
          reader.cancel().catch(() => {});
          if (!res.writableEnded) res.end();
          continue;
        }
      } else {
        const data = await r.json();

        // === VALIDAZIONE RISPOSTA ===
        const invalidReason = validateNonStreamResponse(data, { requireTools });
        // DEBUG: log risposta modello (solo se ha tools)
        if (requireTools) {
          const msg = data.choices?.[0]?.message;
          const tc = msg?.tool_calls;
          const content = msg?.content;
          if (isDebugVerbose()) {
            slogInfo(`[RESPONSE] ${model} | tool_calls: ${tc?.length || 0} | content: ${(content || "").substring(0, 100)} ${tc && tc.length > 0 ? `tool chiamati: ${tc.map(t => t.function?.name).join(", ")}` : ''}`);
          }
        }
        if (invalidReason) {
          slogError(`[APP ERR] ${model}: ${invalidReason}`);
          if (sessionKey) {
            const entry = sessionModels.get(sessionKey);
            if (entry && entry.model === model) {
              sessionModels.delete(sessionKey);
              slogInfo(`[AFFINITY] ✗ pin ${model} rimosso (response invalidation)`);
            }
          }
          // Pass status code to recordFeedback for proper error classification
          const errorDetails = typeof invalidReason === 'object' && invalidReason !== null
            ? { ...invalidReason, status: r.status }
            : { message: invalidReason, status: r.status };
          bandit.recordFeedback(model, false, 0, errorDetails, { source: feedbackSource });
          slogInfo(`[BANDIT-CONSEQUENCE] recordFeedback | model=${model} success=false error=validation source=${feedbackSource}`);
          noteProviderFail(model, 'response-validation');
          excluded.add(model);
          continue;
        }

        const baseReward = Math.max(0, 1.0 - (dur / 30));
        const respToolNames = (data.choices?.[0]?.message?.tool_calls || []).map(tc => tc.function?.name).filter(Boolean);
        const hasWritten = sessionHasWritten(req.body?.messages);
        const mult = computeToolRewardMultiplier(respToolNames, hasWritten);
        const rewardScore = baseReward * mult;
        bandit.recordFeedback(model, true, rewardScore, null, { source: feedbackSource });
        logSuccess(model, dur, { stream: false, toolNames: respToolNames, hasWritten, rewardScore, baseReward });
        trackRequestUpdate(requestId, { status: "success", lastDurationSec: dur });
        
        // Record API call for rate limiting (non-streaming response)
        const provider = bandit._getProvider(model);
        const isPaid = bandit.isModelPaid(model);
        bandit.quota.recordCall(provider, isPaid);
        
        // Parse and record rate limit headers from OpenRouter
        const rateLimitInfo = _parseRateLimitHeaders(r);
        if (rateLimitInfo) {
          slogDebug(`[RATE-LIMIT] Provider ${provider}: remaining=${rateLimitInfo.remaining}, resetAt=${new Date(rateLimitInfo.resetAt).toISOString()}, limit=${rateLimitInfo.limit}`);
          if (rateLimitInfo.remaining === 0 || rateLimitInfo.resetAt > Date.now()) {
            bandit.quota.recordQuotaExhausted(provider, rateLimitInfo.resetAt, 'rate-limit-header', isPaid);
          }
        }
        
        cleanup();
        return res.json(data);
      }
    } catch (e) {
      if (timeoutHandle) { clearTimeout(timeoutHandle); timeoutHandle = null; }

      if (sessionKey) {
        const entry = sessionModels.get(sessionKey);
        if (entry && entry.model === model) {
          sessionModels.delete(sessionKey);
          slogInfo(`[AFFINITY] ✗ pin ${model} rimosso (fetch error / timeout)`);
        }
      }

      // === CONNECTION ERROR CLASSIFICATION ===
      // Helper functions to classify different types of connection errors
      const isTimeoutError = (err) => {
        if (!err) return false;
        const msg = String(err.message || err).toLowerCase();
        const name = String(err.name || '').toLowerCase();
        return name === 'aborterror' && msg.includes('timeout') ||
               msg.includes('timeout') ||
               msg.includes('timed out') ||
               msg.includes('etimedout');
      };
      
      const isClientDisconnect = (err) => {
        if (!err) return false;
        const msg = String(err.message || err).toLowerCase();
        return err.name === 'AbortError' && (
          msg.includes('abort') ||
          msg.includes('client-disconnected') ||
          msg.includes('client disconnect') ||
          msg.includes('stream-idle-timeout') ||
          msg.includes('stream-hard-cap')
        );
      };
      
      const isNetworkError = (err) => {
        if (!err) return false;
        const msg = String(err.message || err).toLowerCase();
        const networkCodes = ['econnrefused', 'econnreset', 'enotfound', 'eaddrnotavail', 'ehostunreach', 'enetworkunreachable', 'eaddravail', 'epipe', 'econnaborted'];
        return networkCodes.some(code => msg.includes(code)) ||
               err.code && networkCodes.includes(String(err.code).toLowerCase());
      };
      
      // Detailed diagnostic helper for network error classification
      // Provides specific diagnosis for router, DNS, provider issues
      const getNetworkErrorDiagnosis = (err) => {
        if (!err) return "connection error";
        const code = (err.code || "").toLowerCase();
        const msg = String(err.message || "").toLowerCase();
        
        // Network port/daemon issues - ECONNREFUSED
        if (code === 'econnrefused') {
          return "Porta di rete non aperta (router/DNS/provider down o servizio non in ascolto)";
        }
        
        // DNS resolution failure - ENOTFOUND
        if (code === 'enotfound') {
          return "DNS non risolve (problema configurazione DNS o dominio non esistente)";
        }
        
        // Address unavailable - EADDRNOTAVAIL
        if (code === 'eaddrnotavail') {
          return "Indirizzo IP non disponibile (configurazione rete o interfaccia di rete)";
        }
        
        // Host unreachable - EHOSTUNREACH
        if (code === 'ehostunreach') {
          return "Host remoto non raggiungibile (provider down, firewall, o rete non configurata)";
        }
        
        // Network unreachable - ENETWORKUNREACHABLE
        if (code === 'enetworkunreachable') {
          return "Rete non raggiungibile (problema di routing o configurazione gateway)";
        }
        
        // Connection reset - ECONNRESET
        if (code === 'econnreset') {
          return "Connessione resetata (provider che chiude la connessione o firewall)";
        }
        
        // Pipe error - EPIPE
        if (code === 'epipe') {
          return "Errore pipe (connessione chiusa improvvisamente)";
        }
        
        // Connection aborted - ECONNABORTED
        if (code === 'econnaborted') {
          return "Connessione abortita (timeout o interruzione durante handshake)";
        }
        
        // Generic network error
        if (code) {
          return `Errore rete: ${code}`;
        }
        
        // Message-based detection
        if (msg.includes('getaddrinfo')) {
          return "DNS non risolve (errosi getaddrinfo)";
        }
        if (msg.includes('network') || msg.includes('network error')) {
          return "Errore di rete generale";
        }
        
        return "Errore di connessione non classificato";
      };
      
      const isStreamTimeout = (err) => {
        if (!err) return false;
        const msg = String(err.message || err).toLowerCase();
        return msg.includes('stream-idle-timeout') || msg.includes('stream-hard-cap');
      };

      // Detailed error logging with classification
      if (isClientDisconnect(e)) {
        if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
        slogError(`[CLIENT DISCONNECT] ${model}: client disconnected during request`);
        slogInfo(`[ERROR DETAILS] connectionType=client_disconnect, message="${e.message}", upstreamUrl=${baseUrl}, durationMs=${Math.round(Date.now() - start)}, attempt=${attempt}`);
        // Skip bandit feedback for client disconnects/aborts - these are not model failures
        slogInfo(`[BANDIT] Skipping model punishment for client disconnect`);
      } else if (isTimeoutError(e)) {
        if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
        slogError(`[TIMEOUT] ${model}: upstream request timed out`);
        slogInfo(`[ERROR DETAILS] connectionType=timeout, message="${e.message}", upstreamUrl=${baseUrl}, durationMs=${Math.round(Date.now() - start)}, timeoutMs=${upstreamTimeoutMs}, attempt=${attempt}`);
        bandit.recordFeedback(model, false, 0, { message: e.message, timeout: true }, { source: feedbackSource });
        slogInfo(`[BANDIT-CONSEQUENCE] recordFeedback | model=${model} success=false error=timeout source=${feedbackSource}`);
      } else if (isStreamTimeout(e)) {
        if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
        slogError(`[STREAM TIMEOUT] ${model}: stream idle/hard-cap timeout`);
        slogInfo(`[ERROR DETAILS] connectionType=stream_timeout, message="${e.message}", upstreamUrl=${baseUrl}, durationMs=${Math.round(Date.now() - start)}, STREAM_MAX_MS=${STREAM_MAX_MS}, attempt=${attempt}`);
        bandit.recordFeedback(model, false, 0, { message: e.message, streamTimeout: true }, { source: feedbackSource });
        slogInfo(`[BANDIT-CONSEQUENCE] recordFeedback | model=${model} success=false error=stream_timeout source=${feedbackSource}`);
      } else if (isNetworkError(e)) {
        if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
        const diagnosis = getNetworkErrorDiagnosis(e);
        slogError(`[NETWORK ERROR] ${model}: connection failure to upstream - DIAGNOSIS: ${diagnosis}`);
        slogInfo(`[ERROR DETAILS] connectionType=network_error, errorCode=${e.code || 'unknown'}, diagnosis="${diagnosis}", message="${e.message}", upstreamUrl=${baseUrl}, durationMs=${Math.round(Date.now() - start)}, attempt=${attempt}`);
        bandit.recordFeedback(model, false, 0, { message: e.message, networkError: true, errorCode: e.code, diagnosis }, { source: feedbackSource });
        slogInfo(`[BANDIT-CONSEQUENCE] recordFeedback | model=${model} success=false error=network_error diagnosis="${diagnosis}" source=${feedbackSource}`);
      } else {
        if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
        slogError(`[FETCH ERR] ${model}: ${e.message}`);
        slogInfo(`[ERROR DETAILS] connectionType=fetch_error, message="${e.message}", upstreamUrl=${baseUrl}, durationMs=${Math.round(Date.now() - start)}, attempt=${attempt}`);
        bandit.recordFeedback(model, false, 0, { message: e.message }, { source: feedbackSource });
        slogInfo(`[BANDIT-CONSEQUENCE] recordFeedback | model=${model} success=false error=fetch error source=${feedbackSource}`);
      }
      noteProviderFail(model, 'fetch-error');
      excluded.add(model);
    }
  }

  cleanup();
  // Improve error response using category if available
  const finalStatus = lastErrorStatus || 502;
  let finalMessage = lastErrorBody ? lastErrorBody.substring(0, 200) : `${attempt - 1} tentativi esauriti su ${maxAttempts}`;
  if (lastErrorCategory === 'TRANSIENT') {
    finalMessage = `[Temporary Availability Issue] ${finalMessage}`;
  } else if (lastErrorCategory === 'PERMANENT') {
    finalMessage = `[Permanent Failure] ${finalMessage}`;
  }

  res.status(finalStatus).json({ error: { message: finalMessage, status: finalStatus, category: lastErrorCategory } });
    } catch (error) {
      slogError("[ROUTE HANDLER] Unhandled exception in /v1/chat/completions:", error?.message || error);
      slogError("[ROUTE HANDLER] Stack:", error?.stack || String(error));
      // Send error response to client instead of crashing the server
      cleanup();
      res.status(500).json({
        error: {
          message: "Internal server error",
          type: "server_error",
          status: 500
        }
      });
    }
});

// Serve static files from public directory (manifest, icons, etc.)
app.use(express.static(path.join(__dirname, "../public")));

// WebSocket upgrade handler - must be registered on the HTTP server
export function handleUpgrade(request, socket, head) {
  if (request.headers.upgrade && request.headers.upgrade.toLowerCase() === "websocket") {
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit("connection", ws, request);
    });
  } else {
    socket.destroy();
  }
}

// SPA fallback for non-API routes (e.g. dashboard tab refresh)
app.get("*", (req, res, next) => {
  if (req.path.startsWith("/v1/")) {
    return next();
  }
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  res.sendFile(path.join(__dirname, "../public/dashboard.html"));
});

// ========================================
// ERROR HANDLERS GLOBALI
// ========================================

let unhandledRejectionCount = 0;
process.on("unhandledRejection", (reason) => {
  unhandledRejectionCount++;
  const msg = reason?.message || reason?.stack || String(reason);
  slogError(`[UNHANDLED REJECTION #${unhandledRejectionCount}]`, msg);
  // Non terminiamo il processo: un errore in una richiesta non deve uccidere il proxy.
  // Se gli errori sono troppi (>20 in 60s), allora c'è un bug serio → crash pulito.
  if (unhandledRejectionCount > 20) {
    slogError("[FATAL] Troppi unhandled rejection, disabilito ulteriore gestione per evitare crash loop");
    // process.exit(1) rimosso: un singolo errore non deve uccidere il proxy
    unhandledRejectionCount = 0; // reset per consentire il continuo funzionamento
  }
  // Reset contatore dopo 60s senza errori
  setTimeout(() => { unhandledRejectionCount = 0; }, 60000).unref();
});


process.on("SIGTERM", () => {
  healthChecker.stop();
  slogInfo(`[SHUTDOWN] SIGTERM ricevuto alle ${new Date().toISOString()}, chiusura graceful...`);
  bandit.close();
  if (server) {
    const timeout = setTimeout(() => {
      slogError("[SHUTDOWN] Chiusura graceful scaduta (30s), forzo l'uscita");
      process.exit(1);
    }, 30000);

    // Chiude forzatamente le connessioni attive per velocizzare il rilascio della porta
    if (typeof server.closeAllConnections === 'function') {
      slogInfo("[SHUTDOWN] Chiusura di tutte le connessioni attive...");
      server.closeAllConnections();
    } else if (typeof server.closeIdleConnections === 'function') {
      server.closeIdleConnections();
    }

    server.close(() => {
      clearTimeout(timeout);
      slogInfo(`[SHUTDOWN] Server chiuso correttamente alle ${new Date().toISOString()}`);
      process.exit(0);
    });
  } else {
    process.exit(0);
  }
});

process.on("SIGINT", () => {
  healthChecker.stop();
  slogInfo(`[SHUTDOWN] SIGINT ricevuto alle ${new Date().toISOString()}, chiusura graceful...`);
  bandit.close();
  if (server) {
    const timeout = setTimeout(() => {
      slogError("[SHUTDOWN] Chiusura graceful scaduta (30s), forzo l'uscita");
      process.exit(1);
    }, 30000);

    // Chiude forzatamente le connessioni attive per velocizzare il rilascio della porta
    if (typeof server.closeAllConnections === 'function') {
      slogInfo("[SHUTDOWN] Chiusura di tutte le connessioni attive...");
      server.closeAllConnections();
    } else if (typeof server.closeIdleConnections === 'function') {
      server.closeIdleConnections();
    }

    server.close(() => {
      clearTimeout(timeout);
      slogInfo(`[SHUTDOWN] Server chiuso correttamente alle ${new Date().toISOString()}`);
      process.exit(0);
    });
  } else {
    process.exit(0);
  }
});

// ========================================
// STARTUP
// ========================================

async function startServer() {
  slogInfo(`[STARTUP] startServer() invocato | PID=${process.pid} | Timestamp=${new Date().toISOString()}`);

  // Inizializza il registry (necessario per il proxy)
  slogInfo(`[STARTUP] Step 2/10: initRegistry()`);
  try {
    initRegistry();
    slogInfo(`[STARTUP] ✓ initRegistry() completato`);
  } catch (regErr) {
    slogError(`[STARTUP] ✗ initRegistry() fallito:`, regErr.message);
  }
  
  // SO_REUSEPORT deve essere impostato PRIMA del bind, non dopo
  // Usa listen con opzioni oggetto per abilitare reusePort al momento del bind
  server = http.createServer(app);
  slogInfo(`[STARTUP] Step 3/10: HTTP server creato`);

  let serverCrashCount = 0;
  server.on("error", (err) => {
    serverCrashCount++;
    slogError(`[STARTUP][SERVER_ERROR #${serverCrashCount}] code=${err.code} message=${err.message} port=${PORT} host=127.0.0.1`);
    if (err.code === "EADDRINUSE") {
      slogError(`[STARTUP][FATAL #${serverCrashCount}] Porta ${PORT} già in uso. Un'altra istanza è probabilmente ancora attiva.`);
      process.exit(1);
    } else {
      // Non chiudere il processo per errori non critici: un singolo errore non deve uccidere il proxy.
      // Se gli errori sono troppi (>5 in breve tempo), allora c'è un bug serio → crash pulito.
      if (serverCrashCount > 5) {
        slogError(`[STARTUP][FATAL #${serverCrashCount}] Troppi errori server, disabilito ulteriore gestione per evitare crash loop`);
        process.exit(1);
      }
      // Reset contatore dopo 30s senza errori
      setTimeout(() => { serverCrashCount = 0; }, 30000).unref();
    }
  });

  slogInfo(`[STARTUP] Step 4/10: Prima di server.listen() su 127.0.0.1:${PORT}`);
  await new Promise((resolve, reject) => {
    server.listen({
      port: PORT,
      host: "127.0.0.1",
      reusePort: false
    }, () => {
      slogInfo(`[STARTUP] ✓ Step 5/10: server.listen() completato`);
      resolve();
    });
    server.on("error", (err) => {
      slogError(`[STARTUP] ✗ server.listen() fallito:`, err.message, err.code);
      reject(err);
    });
  });
  slogInfo(`[STARTUP] Step 6/10: Dopo server.listen(), inizializzo event buffer`);

  // Initialize event buffer from database (for dashboard display)
  slogInfo(`[STARTUP] Step 7/10: initializeEventBuffer(bandit)`);
  initializeEventBuffer(bandit);
  slogInfo(`[STARTUP] ✓ Event buffer initialized with ${getEventCount()} events from database`);

  // Initialize WebSocket server for real-time script output streaming and punishment events
  slogInfo(`[STARTUP] Step 8/10: Inizializzo WebSocket server`);
  wss = new WebSocket.WebSocketServer({ noServer: true });
  slogInfo(`[STARTUP] Step 9/10: WebSocket server inizializzato, creo punishment events`);

  // Set up punishment event emitter to broadcast to dashboard clients
  const punishmentEvents = createPunishmentEvents();

  // Initialize stats aggregator singleton
  slogInfo(`[STARTUP] Step 9.5/10: Inizializzo stats aggregator`);
  statsAggregator = getStatsAggregator();
  slogInfo(`[STARTUP] Step 10/10: Configuro WebSocket connection handler`);
  slogInfo(`[STARTUP] Step 10/10: Configuro WebSocket connection handler`);
  const punishmentEventClients = new Set();

  punishmentEvents.on('event', (event) => {
    const payload = formatEventPayload(event);
    punishmentEventClients.forEach(ws => {
      if (ws.readyState === WebSocket.WebSocket.OPEN) {
        ws.send(JSON.stringify(payload));
      }
    });
    // Update real-time statistics aggregator
    statsAggregator._processEvent(event);
  });

  slogInfo(`[STARTUP] Configuro handler WebSocket connection`);
  wss.on("connection", (ws, req) => {
    const path = req.url || '';

    // Handle punishment events endpoint - validate token
    if (path === '/v1/events/punishment' || path.startsWith('/v1/events/punishment?')) {
      // Extract token from query parameter
      const url = new URL(path, `http://${req.headers.host}`);
      const token = url.searchParams.get('token') || '';

      if (!validateToken(token)) {
        slogError(`[WS] Punishment WS token validation failed: provided token`);
        ws.close();
        return;
      }

      punishmentEventClients.add(ws);
      slogInfo(`[WS] Client connesso per eventi di punizione (totale: ${punishmentEventClients.size})`);

      ws.on("close", () => {
        punishmentEventClients.delete(ws);
        slogInfo(`[WS] Client disconnesso dagli eventi di punizione (totale: ${punishmentEventClients.size})`);
      });

      ws.on("error", (err) => {
        slogError(`[WS] Errore connessione per eventi di punizione:`, err.message);
        punishmentEventClients.delete(ws);
      });
      return;
    }

    // Handle script output endpoint
    const pid = path.split("/")[1];
    if (pid) {
      if (!scriptOutputClients.has(pid)) {
        scriptOutputClients.set(pid, new Set());
      }
      scriptOutputClients.get(pid).add(ws);
      slogInfo(`[WS] Client connesso per script PID ${pid} (totale: ${scriptOutputClients.get(pid).size})`);

      ws.on("close", () => {
        if (scriptOutputClients.has(pid)) {
          scriptOutputClients.get(pid).delete(ws);
          if (scriptOutputClients.get(pid).size === 0) {
            scriptOutputClients.delete(pid);
          }
          slogInfo(`[WS] Client disconnesso per script PID ${pid}`);
        }
      });

      ws.on("error", (err) => {
        slogError(`[WS] Errore connessione per PID ${pid}:`, err.message);
      });
    }
  });

  // Register WebSocket upgrade handler
  server.on("upgrade", handleUpgrade);

  slogInfo(`[DASHBOARD] ✓ Dashboard disponibile su http://127.0.0.1:${PORT}/dashboard`);
  slogInfo(`[WebSocket] ✓ WebSocket server attivo su ws://127.0.0.1:${PORT}/ws`);
  slogInfo(`[CONFIG] Timeout upstream: ${process.env.UPSTREAM_TIMEOUT_MS || 60000}ms`);
  if (!REQUIRE_AUTH) {
    slogWarn("[SECURITY] DASHBOARD_TOKEN non configurato: le API di controllo sono esposte senza autenticazione");
  } else {
    slogInfo("[SECURITY] Auth attiva sulle API di controllo");
  }

  // Health check parte DOPO che il server è in ascolto
  slogInfo("[STARTUP] Inizializzazione Health Checker...");
  if (String(process.env.HEALTH_CHECK_ENABLED || "true").toLowerCase() === "true") {
    healthChecker.start();
    slogInfo("[STARTUP] Health Checker avviato");
  } else {
    slogInfo("[HEALTH] Health check disabilitato (HEALTH_CHECK_ENABLED=false)");
  }
  // Cleanup sessioni scadute ogni 5 min
  setInterval(() => {
    const now = Date.now();
    let removed = 0;
    for (const [k, v] of sessionModels.entries()) {
      if (now - v.ts > SESSION_TTL_MS) {
        sessionModels.delete(k);
        sessionBlacklist.delete(k); // pulisci anche la blacklist
        removed++;
      }
    }
    if (removed > 0) slogInfo(`[AFFINITY] Cleanup: rimosse ${removed} sessioni scadute`);
  }, 5 * 60 * 1000).unref();
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  startServer().catch(err => {
    slogError("[FATAL] Impossibile avviare server:", err);
    if (banditInitialized && bandit && typeof bandit.close === 'function') {
      bandit.close();
    }
    process.exit(1);
  });
}

export { sessionModels, sessionBlacklist, SESSION_TTL_MS, computeSessionKey, compressBody, truncateBiggestMessage };
