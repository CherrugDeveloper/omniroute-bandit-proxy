// Modes Routes Module
// Extracted from src/index.mjs - modes management endpoints

import { requireAuth } from '../middleware.mjs';
import express from 'express';
import { registryStats, listDiscovered, registrySignatures, dismissDiscovered, labelDiscovered, profileMultiplier } from '../../modes-registry.mjs';
import { info as slogInfo, error as slogError } from '../../structured-logger.mjs';

function setupModesRoutes(app) {
  // GET /v1/modes
  app.get('/v1/modes', requireAuth, (req, res) => {
    res.json({ stats: registryStats(), discovered: listDiscovered() });
  });

  // POST /v1/modes/label
  app.post('/v1/modes/label', requireAuth, express.json(), (req, res) => {
    const { sig, name, profile } = req.body || {};
    const r = labelDiscovered(sig, name, profile);
    res.status(r.ok ? 200 : 400).json(r);
  });

  // GET /v1/modes/signatures
  app.get('/v1/modes/signatures', requireAuth, (req, res) => {
    res.json({ signatures: registrySignatures() });
  });

  // DELETE /v1/modes/discovered/:sig
  app.delete('/v1/modes/discovered/:sig', requireAuth, (req, res) => {
    const ok = dismissDiscovered(req.params.sig);
    res.status(ok ? 200 : 404).json({ ok });
  });
}

export { setupModesRoutes };
