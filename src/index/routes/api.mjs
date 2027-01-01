// API Routes Module
// Extracted from src/index.mjs - core API endpoints (models, metrics, dashboard, providers, quota)

import { requireAuth } from '../middleware.mjs';
import { error as slogError } from '../../structured-logger.mjs';
import { getBandit } from '../bandit-instance.mjs';
import { getActiveRequestsSnapshot, recentRequests } from '../request-state.mjs';
import { sessionModels } from '../session-mgmt.mjs';
import { dashboardStatsLogger, modelsLogger } from '../logging.mjs';

function setupApiRoutes(app) {
  const bandit = getBandit();
  // GET /v1/metrics
  app.get("/v1/metrics", requireAuth, (req, res) => {
    try {
      res.json(bandit.getMetrics());
    } catch (e) {
      slogError("[API] Errore /v1/metrics:", e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // GET /v1/dashboard/stats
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

  // GET /v1/consideration
  app.get("/v1/consideration", requireAuth, (req, res) => {
    try {
      res.json({ consideration: bandit.getLastSelectionHistory() });
    } catch (e) {
      slogError("[API] Errore /v1/consideration:", e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // GET /v1/consideration-logs
  app.get("/v1/consideration-logs", requireAuth, (req, res) => {
    try {
      res.json({ consideration: bandit.getLastSelectionHistory() });
    } catch (e) {
      slogError("[API] Errore /v1/consideration-logs:", e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // GET /v1/dashboard/security
  app.get("/v1/dashboard/security", requireAuth, (req, res) => {
    try {
      res.json(bandit.getSecurityStats());
    } catch (e) {
      slogError("[API] Errore /v1/dashboard/security:", e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // GET /v1/models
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

  // GET /v1/models/summary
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

  // GET /v1/models/performance
  app.get("/v1/models/performance", requireAuth, (req, res) => {
    try {
      const models = bandit.getModelsPerformance();
      res.json(models);
    } catch (e) {
      slogError("[API] Errore /v1/models/performance:", e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // GET /v1/models/capabilities
  app.get("/v1/models/capabilities", requireAuth, (req, res) => {
    try {
      const models = bandit.getModelsCapabilities();
      res.json(models);
    } catch (e) {
      slogError("[API] Errore /v1/models/capabilities:", e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // GET /v1/providers
  app.get("/v1/providers", requireAuth, (req, res) => {
    try {
      const providers = bandit.getProviders();
      res.json(providers);
    } catch (e) {
      slogError("[API] Errore /v1/providers:", e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // GET /v1/quota
  app.get("/v1/quota", requireAuth, (req, res) => {
    try {
      const quotaData = bandit.quota.snapshot();
      res.json({ quota: quotaData });
    } catch (e) {
      slogError("[API] Errore /v1/quota:", e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // GET /v1/provider/quota/:providerId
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
  app.get("/v1/provider/quota/sync/:providerId", requireAuth, async (req, res) => {
    try {
      const providerId = req.params.providerId;
      
      let baseUrl = null;
      let apiKey = null;
      
      if (providerId === 'openrouter') {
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

  // GET /v1/sessions
  app.get("/v1/sessions", requireAuth, (req, res) => {
    const now = Date.now();
    const sessions = Array.from(sessionModels.entries()).map(([k, v]) => ({
      key: k.slice(0, 8),
      model: v.model,
      ageSec: Math.round((now - v.ts) / 1000)
    }));
    res.json({ count: sessions.length, sessions });
  });

  // DELETE /v1/sessions/:key
  app.delete('/v1/sessions/:key', requireAuth, (req, res) => {
    const key = req.params.key;
    const existed = sessionModels.delete(key);
    res.json({ deleted: existed, key });
  });

  // GET /v1/health-check/status
  app.get("/v1/health-check/status", requireAuth, (req, res) => {
    res.json(bandit.healthChecker?.getStatus() || { ok: true });
  });

  // GET /v1/logs
  app.get("/v1/logs", requireAuth, (req, res) => {
    try {
      res.json({ logs: [] }); // Log buffer now in logging.mjs
    } catch (e) {
      slogError("[API] Errore /v1/logs:", e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // GET /v1/active
  app.get("/v1/active", requireAuth, (req, res) => {
    try {
      const requests = getActiveRequestsSnapshot();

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

      let recent = recentRequests.getAll();
      if (recent.length < 10) {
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
            timestamp: r.timestamp,
            endedAt: r.ended_at,
            statusCode: r.status_code,
            errorMessage: r.error_message,
            errorType,
            status: r.status_code >= 400 ? (r.status_code >= 500 ? 'error' : 'client_error') : 'success',
            statusLabel: r.status_code === 403 ? 'forbidden' : (r.status_code === 429 ? 'rate_limit' : (r.status_code >= 500 ? 'server_error' : (r.status_code >= 400 ? 'client_error' : 'success')))
          };
        });
        
        if (dbRecent.length > 0) {
          recent = [...recent, ...dbRecent].slice(-50);
        }
      }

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
      
      const punishmentEvents = bandit.getRecentPunishmentEvents(20);
      
      res.json({
        count: requests.length,
        requests: requestsWithErrorType,
        recent: recentWithErrorType.slice(-3),
        punishmentEvents: punishmentEvents
      });
    } catch (e) {
      slogError("[API] Errore /v1/active:", e.message);
      res.status(500).json({ error: e.message });
    }
  });
}

export { setupApiRoutes };
