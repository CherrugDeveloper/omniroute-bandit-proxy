// Debug Routes Module
// Extracted from src/index.mjs - debug endpoints

import { requireAuth } from '../middleware.mjs';
import express from 'express';
import { info as slogInfo, error as slogError } from '../../structured-logger.mjs';
import { getBandit } from '../bandit-instance.mjs';
import { recentRequests } from '../request-state.mjs';
import { debugFlag } from '../logging.mjs';

function setupDebugRoutes(app) {
  const bandit = getBandit();
  // GET /v1/debug/status
  app.get('/v1/debug/status', requireAuth, (req, res) => {
    res.json({ verbose: debugFlag.isEnabled() });
  });

  // POST /v1/debug/toggle
  app.post('/v1/debug/toggle', requireAuth, express.json(), (req, res) => {
    const desired = req.body?.verbose;
    const next = typeof desired === 'boolean' ? desired : !debugFlag.isEnabled();
    debugFlag.set(next);
    slogInfo(`[DEBUG] verbose=${debugFlag.isEnabled()}`);
    res.json({ verbose: debugFlag.isEnabled() });
  });

  // POST /v1/debug/reset-model/:id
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

  // POST /v1/debug/reset-history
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

  // GET /v1/debug/providers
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
            default:
              return true;
          }
        });
      }
      res.json({ providers: filtered });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // GET /v1/debug/models
  app.get('/v1/debug/models', requireAuth, (req, res) => {
    try {
      const models = bandit.getAllModels();
      res.json({ models });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });
}

export { setupDebugRoutes };
