// Admin Routes Module
// Extracted from src/index.mjs - admin/reset endpoints

import { requireAuth } from '../middleware.mjs';
import { error as slogError } from '../../structured-logger.mjs';
import { getBandit } from '../bandit-instance.mjs';
import { recentRequests } from '../request-state.mjs';

function setupAdminRoutes(app) {
  const bandit = getBandit();
  // POST /v1/reset/model/:id
  app.post("/v1/reset/model/:id", requireAuth, (req, res) => {
    try {
      bandit.resetModel(req.params.id);
      res.json({ ok: true });
    } catch (e) {
      slogError("[API] Errore reset model:", e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // POST /v1/block/model/:id
  app.post("/v1/block/model/:id", requireAuth, (req, res) => {
    try {
      const ok = bandit.blockModel(req.params.id);
      res.json({ ok });
    } catch (e) {
      slogError("[API] Errore block model:", e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // POST /v1/unblock/model/:id
  app.post("/v1/unblock/model/:id", requireAuth, (req, res) => {
    try {
      const ok = bandit.unblockModel(req.params.id);
      res.json({ ok });
    } catch (e) {
      slogError("[API] Errore unblock model:", e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // POST /v1/reset/counters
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

  // POST /v1/reset/training
  app.post("/v1/reset/training", requireAuth, (req, res) => {
    try {
      bandit.resetTrainingStatus();
      res.json({ ok: true });
    } catch (e) {
      slogError("[API] Errore reset training:", e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // POST /v1/reset/provider/:p
  app.post("/v1/reset/provider/:p", requireAuth, (req, res) => {
    try {
      bandit.resetProvider(req.params.p);
      res.json({ ok: true });
    } catch (e) {
      slogError("[API] Errore reset provider:", e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // POST /v1/reset/model (reset all models)
  app.post("/v1/reset/model", requireAuth, (req, res) => {
    try {
      const models = bandit.getAllModels ? bandit.getAllModels() : [];
      for (const m of models) {
        bandit.resetModel(m.id);
      }
      bandit.clearAllProviderAttention();
      bandit.resetPunishmentEvents();
      bandit.resetGlobalCounters();
      res.json({ ok: true, count: models.length });
    } catch (e) {
      slogError("[API] Errore reset tutti i modelli:", e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // POST /v1/reset/provider (reset all providers)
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

  // POST /v1/provider/retry/:p
  app.post("/v1/provider/retry/:p", requireAuth, (req, res) => {
    try {
      const ok = bandit.clearProviderAttention(req.params.p);
      res.json({ ok });
    } catch (e) {
      slogError("[API] Errore retry provider:", e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // POST /v1/reset/top-model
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

  // POST /v1/reset/config
  app.post("/v1/reset/config", requireAuth, (req, res) => {
    try {
      bandit.clearAllProviderAttention();
      res.json({ ok: true });
    } catch (e) {
      slogError("[API] Errore reset config:", e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // POST /v1/reset/history
  app.post("/v1/reset/history", requireAuth, async (req, res) => {
    try {
      await bandit.resetUnifiedHistory();
      recentRequests.clear();
      await bandit.resetTrainingStatus();
      bandit.resetTopModel();
      res.json({ ok: true, training_reset: true, top_model_reset: true });
    } catch (e) {
      slogError("[API] Errore reset history:", e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // POST /v1/sync/models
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

  // POST /v1/provider/ignore/:p
  app.post("/v1/provider/ignore/:p", requireAuth, (req, res) => {
    try {
      const ok = bandit.ignoreProvider(req.params.p);
      res.json({ ok });
    } catch (e) {
      slogError("[API] Errore ignore provider:", e.message);
      res.status(500).json({ error: e.message });
    }
  });
}

export { setupAdminRoutes };
