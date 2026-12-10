import Database from "better-sqlite3";

const db = new Database("bandit.db", { readonly: true });
const now = Date.now();

const providers = ['no-think', 'opencode-zen', 'nvidia', 'gemini', 'groq'];

console.log("Modelli per provider con cooldown o permanent ban:");
providers.forEach(p => {
  const stmt = db.prepare(`
    SELECT COUNT(*) as count
    FROM models
    WHERE provider = ? AND (cooldown_until > ? OR permanent = 1)
  `);
  const result = stmt.get([p, now]);
  
  const stmt2 = db.prepare(`
    SELECT id, cooldown_until, permanent, consecutive_critical_failures
    FROM models
    WHERE provider = ? AND (cooldown_until > ? OR permanent = 1)
    ORDER BY cooldown_until DESC
    LIMIT 5
  `);
  const models = stmt2.all([p, now]);
  
  console.log(`\n${p}:`);
  console.log(`  Modelli in cooldown/ban: ${result.count}`);
  if (models.length > 0) {
    console.log("  Top modelli problematici:");
    models.forEach(m => {
      console.log(`    - ${m.id}: cooldown=${m.cooldown_until > now ? 'SÌ' : 'NO'}, permanent=${m.permanent}, failures=${m.consecutive_critical_failures}`);
    });
  }
});

db.close();