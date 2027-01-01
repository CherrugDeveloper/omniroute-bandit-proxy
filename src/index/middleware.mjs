// Middleware Module
// Extracted from src/index.mjs - CORS, request logging, body validation, auth

import { info as slogInfo, warn as slogWarn } from "../structured-logger.mjs";
import { isCorsDebugEnabled, isPollingPath, isDebugVerboseEnabled } from "../log-throttle.mjs";

// ========================================
// AUTH
// ========================================

const DASHBOARD_TOKEN = (process.env.DASHBOARD_TOKEN || process.env.OMNIROUTE_API_KEY || "").trim();
const isPlaceholderToken = !DASHBOARD_TOKEN || DASHBOARD_TOKEN === "your_api_key_here" || DASHBOARD_TOKEN === "YourSecureTokenHere";
const REQUIRE_AUTH = !isPlaceholderToken && DASHBOARD_TOKEN.length > 0;

/**
 * Centralized token validation utility.
 * Accepts either DASHBOARD_TOKEN or OMNIROUTE_API_KEY.
 */
function validateToken(token) {
  if (!token) return false;
  const validDashToken = (process.env.DASHBOARD_TOKEN || "").trim();
  const validApiKey = (process.env.OMNIROUTE_API_KEY || "").trim();
  return token === validDashToken ||
         (validDashToken && token === validDashToken) ||
         (validApiKey && token === validApiKey);
}

/**
 * Express middleware enforcing authentication on control APIs.
 * Reads token from `x-api-token` header or `?token=` query parameter.
 */
function requireAuth(req, res, next) {
  if (!REQUIRE_AUTH) return next();
  const token = req.get("x-api-token") || req.query.token;
  const match = validateToken(token);
  if (isDebugVerboseEnabled()) {
    slogInfo(`[DEBUG AUTH] Checking auth for ${req.path}: REQUIRE_AUTH=${REQUIRE_AUTH}, tokenProvided=${Boolean(token)}, match=${match}`);
  }
  if (!match) {
    if (isDebugVerboseEnabled()) {
      const validToken = (process.env.DASHBOARD_TOKEN || "").trim() || (process.env.OMNIROUTE_API_KEY || "").trim();
      slogWarn(`[DEBUG server] Unauthorized access attempt to ${req.path}. Token provided: ${Boolean(token)}, expected length: ${validToken.length}, received length: ${token ? token.length : 0}`);
    }
    return res.status(401).json({ error: { message: "Unauthorized" } });
  }
  next();
}

// ========================================
// CORS
// ========================================

/**
 * CORS middleware. When CORS_DEBUG=true, logs every incoming request.
 */
function corsMiddleware(req, res, next) {
  if (isCorsDebugEnabled()) {
    slogInfo(`[CORS/DEBUG] Incoming ${req.method} ${req.path} from origin: ${req.headers.origin || 'direct/same-origin'}`);
  }
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, x-api-token");
  if (req.method === "OPTIONS") {
    // Allow WebSocket upgrade requests
    if (req.headers.upgrade && req.headers.upgrade.toLowerCase() === "websocket") {
      return res.sendStatus(204);
    }
    return res.sendStatus(204);
  }
  next();
}

// ========================================
// MANIFEST CACHE
// ========================================

/**
 * Prevent caching of the PWA manifest.
 */
function manifestNoCacheMiddleware(req, res, next) {
  if (req.path === "/manifest.json") {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  }
  next();
}

// ========================================
// REQUEST LOGGING
// ========================================

/**
 * Create a per-request logging middleware.
 * Logs only API routes (/v1/*) that are not dashboard polling endpoints.
 * @param {Object} loggers - { dashboardStatsDebugLogger, isDebugVerbose }
 */
function createRequestLogMiddleware(loggers) {
  const { dashboardStatsDebugLogger, isDebugVerbose } = loggers;
  return (req, res, next) => {
    const isApi = req.path.startsWith("/v1/");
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
  };
}

// ========================================
// BODY VALIDATION
// ========================================

/**
 * Validate chat/completions request body.
 * @param {Object} bandit - Bandit instance for meta recording
 */
function createBodyValidationMiddleware(bandit) {
  return (req, res, next) => {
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
  };
}

export {
  REQUIRE_AUTH,
  validateToken,
  requireAuth,
  corsMiddleware,
  manifestNoCacheMiddleware,
  createRequestLogMiddleware,
  createBodyValidationMiddleware
};