// Module: src/index/logging.mjs
// Extracted logging system from src/index.mjs

import { createTtlFlag, isDebugVerboseEnabled, readDebugVerboseTtlMs, buildDenylistRegex, isLowValueNoise, createThrottledLogger } from '../log-throttle.mjs';
import { info as slogInfo, warn as slogWarn, error as slogError, debug as slogDebug } from '../structured-logger.mjs';
import * as tracker from '../request-tracker.mjs';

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
  clear() { this.buffer = []; this.index = 0; }
  getLength() { return this.buffer.length; }
}

const sourceColors = {
  system: "gray", ban: "red", cooldown: "orange", flag: "yellow",
  degraded: "purple", training: "blue", debug: "cyan", zoo: "green", proxy: "white"
};

const MAX_LOG_ENTRIES = 500;
const logBuffer = new RingBuffer(MAX_LOG_ENTRIES);

const debugFlag = createTtlFlag(isDebugVerboseEnabled(), readDebugVerboseTtlMs());
function isDebugVerbose() { return debugFlag.isActive(); }

/**
 * Sanitize error body text before logging
 */
function sanitizeErrorBody(text, maxLength = 300) {
  if (typeof text !== "string") return String(text ?? "");
  let s = text;
  s = s.replace(/["'\s:]([A-Za-z0-9_-]{32,})["'\s:]/g, (m) => m.replace(m.slice(1, -1), "REDACTED"));
  s = s.replace(/sk-[A-Za-z0-9]{20,}/g, "sk-REDACTED");
  s = s.replace(/eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "JWT.REDACTED");
  s = s.replace(/bearer\s+[A-Za-z0-9_\-.+/=]+/gi, "Bearer REDACTED");
  return s.length > maxLength ? s.substring(0, maxLength) + "... (truncated)" : s;
}

function _parseRateLimitHeaders(response) {
  try {
    const remaining = response.headers.get('X-RateLimit-Remaining');
    const reset = response.headers.get('X-RateLimit-Reset');
    const limit = response.headers.get('X-RateLimit-Limit');
    if (remaining === null || reset === null || limit === null) return null;
    const remainingNum = parseInt(remaining, 10);
    const resetNum = parseInt(reset, 10);
    const limitNum = parseInt(limit, 10);
    if (isNaN(remainingNum) || isNaN(resetNum) || isNaN(limitNum)) return null;
    const resetMs = resetNum < 10000000000 ? resetNum * 1000 : resetNum;
    return { remaining: remainingNum, resetAt: resetMs, limit: limitNum };
  } catch (e) {
    if (isDebugVerbose()) {
      slogDebug(`[RATE-LIMIT] Error parsing headers: ${e.message}`);
    }
    return null;
  }
}

function createLogEntry(message) {
  const timestamp = new Date().toISOString();
  let source = 'system', type = null, provider = null, status = null, is_paid = false;
  if (/\[TRAIN\]|\[TRAINING\]|training daemon|train-daemon/i.test(message)) source = 'training';
  else if (/\[DEBUG\]|debug verbose/i.test(message)) source = 'debug';
  else if (/\[ZOO\]/i.test(message)) source = 'zoo';
  else if (/\[SUCCESS\]/i.test(message)) source = 'zoo';
  else if (/\[UPSTREAM\]|\[FETCH ERR\]|\[STREAM ERR\]|\[STREAM ABORT\]|\[ABORT\]|\[TIMEOUT\]|\[FAILURE\]|\[RETRY\]|\[CONTEXT\]|\[AFFINITY\]|\[FALLBACK\]|\[BANDIT\]|\[ROUTE HANDLER\]|\[API\]|\[CONFIG\]|\[SECURITY\]|\[HEALTH\]|\[DASHBOARD\]|\[MODES\]|\[INIT\]|\[SHUTDOWN\]|\[UNHANDLED\]|\[UNCAUGHT\]|\[FATAL\]/i.test(message)) { source = 'proxy'; type = 'proxy_error'; }
  const providerMatch = message.match(/\[([a-z0-9_-]+)\/[a-z0-9_-]+\/?/i);
  if (providerMatch) provider = providerMatch[1];
  const statusMatch = message.match(/\b([45]\d{2})\b/);
  if (statusMatch) status = statusMatch[1];
  if (/paid-only|is_paid.*1|PAID-ONLY/i.test(message)) is_paid = true;
  const activeRequests = tracker.getActiveRequestsValues();
  const active = activeRequests.length > 0;
  const activeSec = active ? Math.round(activeRequests.reduce((acc, r) => acc + (Date.now() - r.startTime), 0) / 1000) : 0;
  const elapsedSec = active ? Math.round((Date.now() - activeRequests[0].startTime) / 1000) : 0;
  const color = source;
  return Object.freeze({ timestamp, source, type, provider, status, message, is_paid, active, activeSec, elapsedSec, color });
}

// Module-scoped state for log grouping
let _lastLogMessage = null, _lastLogTime = 0, _logMessageCount = 0;
const logBufferDenylistRegex = buildDenylistRegex(process.env.LOG_BUFFER_DENYLIST);

function pushLog(message) {
  if (isLowValueNoise(message, logBufferDenylistRegex)) return;
  const now = Date.now();
  if (_lastLogMessage === message && _lastLogTime && (now - _lastLogTime) < 5000) {
    _logMessageCount++;
    const groupedMessage = `${message} (x${_logMessageCount + 1})`;
    logBuffer.push(createLogEntry(groupedMessage));
  } else {
    if (_logMessageCount > 0) {
      const groupedMessage = `${_lastLogMessage} (x${_logMessageCount + 1})`;
      logBuffer.push(createLogEntry(groupedMessage));
    }
    _lastLogMessage = message; _logMessageCount = 0; _lastLogTime = now;
    logBuffer.push(createLogEntry(message));
  }
}

function logSuccess(model, dur, opts = {}) {
  const { stream } = opts;
  const tag = stream ? "[SUCCESS-STREAM]" : "[SUCCESS]";
  slogInfo(`${tag} ${model} in ${dur.toFixed(2)}s (reward: ${(opts.rewardScore || 0).toFixed(3)} = base ${(opts.baseReward || 0).toFixed(3)} x ${(opts.toolNames ? 0.6 : 1).toFixed(1)} tool=${opts.toolNames?.[0] || 'none'} hasWritten=${opts.hasWritten ?? '?'})`);
}

// R4: throttles the "[DEBUG server] /v1/dashboard/stats serving stats:" line.
const MODELS_LOG_THROTTLE_MS = parseInt(process.env.MODELS_LOG_THROTTLE_MS || "60000", 10);
const DASHBOARD_STATS_LOG_INTERVAL_MS = parseInt(process.env.DASHBOARD_STATS_LOG_INTERVAL_MS || "60000", 10);
const dashboardStatsLogger = createThrottledLogger("dashboard-stats", DASHBOARD_STATS_LOG_INTERVAL_MS);
// R4: throttles the "[API] GET /v1/models ..." line.
const modelsLogger = createThrottledLogger("models", MODELS_LOG_THROTTLE_MS);
// R2: the middleware-level [DASHBOARD_STATS_DEBUG] diagnostic line.
const dashboardStatsDebugLogger = createThrottledLogger("dashboard-stats-debug", DASHBOARD_STATS_LOG_INTERVAL_MS);

export { RingBuffer, sourceColors, MAX_LOG_ENTRIES, logBuffer, isDebugVerbose, sanitizeErrorBody, _parseRateLimitHeaders, createLogEntry, pushLog, logSuccess, debugFlag, dashboardStatsLogger, modelsLogger, dashboardStatsDebugLogger };
