import Database from "better-sqlite3";

const db = new Database("bandit.db", { readonly: true });
const now = Date.now();

try {
  // Count models available for training (not banned, not in cooldown, provider not in cooldown/punishment)
  const rows = db.prepare(`
    SELECT COUNT(*) as count
    FROM catalog c
    LEFT JOIN models m ON c.id = m.id
    LEFT JOIN provider_history p ON c.provider = p.provider
    WHERE (m.permanent IS NULL OR m.permanent = 0)
    AND (m.cooldown_until IS NULL OR m.cooldown_until < ?)
    AND (p.permanent IS NULL OR p.permanent = 0)
    AND (p.cooldown_until IS NULL OR p.cooldown_until < ?)
    AND (p.needs_attention IS NULL OR p.needs_attention = 0)
  `).all(now, now);

  console.log("Modelli disponibili per training:", rows[0].count);

  // Show provider statuses
  const providerRows = db.prepare(`
    SELECT provider, needs_attention, permanent, cooldown_until 
    FROM provider_history 
    WHERE needs_attention = 1 OR permanent = 1 OR cooldown_until > ?
  `).all(now);

  console.log("\nProvider con problemi:", providerRows.length);
  providerRows.forEach(r => {
    const cooldown = r.cooldown_until > now ? `cooldown: ${(r.cooldown_until - now)/1000}s` : 'nessun cooldown';
    console.log(`  - ${r.provider}: needs_attention=${r.needs_attention}, permanent=${r.permanent}, ${cooldown}`);
  });

} finally {
  db.close();
}