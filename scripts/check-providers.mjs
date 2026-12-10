import Database from "better-sqlite3";

const db = new Database("bandit.db");

const providers = ["nvidia", "mmcode", "no-think", "opencode-zen", "unc", "uncloseai"];
const stmt = db.prepare(`
  SELECT provider, cooldown_until, permanent, needs_attention, attention_reason 
  FROM provider_history 
  WHERE provider IN (${providers.map(() => "?").join(",")})
`);

const rows = stmt.all(...providers);
console.log("Providers auth-expired status:");
rows.forEach(r => {
  console.log(JSON.stringify({
    provider: r.provider,
    cooldown_until: r.cooldown_until,
    permanent: r.permanent,
    needs_attention: r.needs_attention,
    attention_reason: r.attention_reason
  }, null, 2));
});

db.close();