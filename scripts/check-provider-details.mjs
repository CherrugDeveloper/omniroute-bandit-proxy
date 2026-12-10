import Database from "better-sqlite3";

const db = new Database("bandit.db", { readonly: true });
const now = Date.now();

const providers = ['nvidia', 'mmcode', 'no-think', 'opencode-zen', 'unc', 'uncloseai', 'groq', 'gemini'];

console.log("Dettaglio provider problematici:");
providers.forEach(p => {
  const stmt = db.prepare(`
    SELECT provider, needs_attention, permanent, cooldown_until, attention_reason
    FROM provider_history 
    WHERE provider = ?
  `);
  const row = stmt.get(p);
  
  if (row) {
    const cooldown = row.cooldown_until > now ? `cooldown: ${(row.cooldown_until - now)/1000}s` : 'nessun cooldown';
    console.log(`\n${p}:`);
    console.log(`  needs_attention: ${row.needs_attention}`);
    console.log(`  permanent: ${row.permanent}`);
    console.log(`  attention_reason: '${row.attention_reason || ''}'`);
    console.log(`  ${cooldown}`);
  } else {
    console.log(`\n${p}: NON TROVATO in provider_history`);
  }
});

// Show all providers with problems
console.log("\n\n=== Tutti i provider con problemi ===");
const allProblems = db.prepare(`
  SELECT provider, needs_attention, permanent, cooldown_until, attention_reason
  FROM provider_history 
  WHERE needs_attention = 1 OR permanent = 1 OR cooldown_until > ?
  ORDER BY provider
`).all(now);

allProblems.forEach(r => {
  const cooldown = r.cooldown_until > now ? `cooldown: ${(r.cooldown_until - now)/1000}s` : 'nessun cooldown';
  console.log(JSON.stringify({
    provider: r.provider,
    needs_attention: r.needs_attention,
    permanent: r.permanent,
    attention_reason: r.attention_reason || '',
    status: cooldown
  }));
});

db.close();