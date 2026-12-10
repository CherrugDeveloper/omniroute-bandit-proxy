import Database from "better-sqlite3";

const db = new Database("bandit.db");

// Provider to reset - includes all providers with auth-expired, attention flags, or cooldown
// NOTE: no-think e opencode-zen potrebbero richiedere aggiornamento credenziali se tornano in stato auth-expired
const providersToReset = ['nvidia', 'mmcode', 'no-think', 'opencode-zen', 'unc', 'uncloseai', 'openrouter', 'xao', 'xai-oauth', 'groq', 'gemini', 'cfp', 'cxa', 'dva'];

console.log("Resetting provider attention flags and cooldowns...");

const stmt = db.prepare(`
  UPDATE provider_history
  SET needs_attention = 0,
      attention_reason = '',
      attention_message = '',
      quota_resets_at = 0,
      quota_reason = '',
      cooldown_until = 0
  WHERE provider = ?
`);

for (const provider of providersToReset) {
  const info = stmt.run(provider);
  console.log(`Provider ${provider}: ${info.changes} rows updated`);
}

console.log("\nVerification:");
const checkStmt = db.prepare("SELECT provider, needs_attention, attention_reason, quota_resets_at, cooldown_until FROM provider_history WHERE provider IN (?)");

providersToReset.forEach(provider => {
  const result = checkStmt.get(provider);
  if (result) {
    console.log(`${result.provider}: needs_attention=${result.needs_attention}, attention_reason='${result.attention_reason}', cooldown_until=${result.cooldown_until}`);
  } else {
    console.log(`${provider}: NOT FOUND in provider_history`);
  }
});

console.log("\nReset complete!");
db.close();
