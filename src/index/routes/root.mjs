// Root Routes Module
// Extracted from src/index.mjs - root and dashboard endpoints

import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function setupRootRoutes(app) {
  // GET /readiness
  app.get("/readiness", (req, res) => res.json({ ok: true }));

  // GET /
  app.get("/", (req, res) => {
    const query = req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";
    res.redirect("/dashboard" + query);
  });

  // GET /dashboard
  app.get("/dashboard", (req, res) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.sendFile(path.join(__dirname, "../../../public/dashboard.html"));
  });
}

export { setupRootRoutes };