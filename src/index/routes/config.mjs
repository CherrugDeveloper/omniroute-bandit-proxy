// Config Routes Module
// Extracted from src/index.mjs - configuration endpoints

import { requireAuth } from '../middleware.mjs';
import express from 'express';
import { info as slogInfo } from '../../structured-logger.mjs';
import { getBandit } from '../bandit-instance.mjs';

// Assuming getCachedStatus and setCachedStatus are imported or defined here or in a shared util
// For now, assume they are part of the context or moved to a shared config helper.
// They need to be accessible.

function setupConfigRoutes(app, { getCachedStatus, setCachedStatus }) {
  const bandit = getBandit();
  // GET /v1/config/status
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

  // POST /v1/config/pricing-filter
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

  // POST /v1/config/toggle-bool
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
}

export { setupConfigRoutes };
