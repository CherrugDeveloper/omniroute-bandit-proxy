#!/usr/bin/env node
/**
 * Comprehensive Reset Script
 * 
 * Performs a complete state reset for the OmniRoute Bandit Proxy:
 * - Resets ALL model bans, cooldowns, degraded status, and failure counters
 * - Resets ALL provider cooldowns, circuit breakers, attention flags, and failure counters
 * - Clears punishment events history
 * - Resets global counters
 * 
 * Usage: node scripts/reset-all.mjs [--dry-run]
 */

import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbPath = process.env.DATABASE_PATH || path.join(__dirname, "../bandit.db");
const DRY_RUN = process.argv.includes("--dry-run");

if (!fs.existsSync(dbPath)) {
  console.error(`Database not found at ${dbPath}`);
  process.exit(1);
}

const db = new Database(dbPath);

console.log("=== COMPREHENSIVE RESET SCRIPT ===\n");
console.log(`Database: ${dbPath}`);
console.log(`Mode: ${DRY_RUN ? "DRY RUN (no changes will be made)" : "LIVE RESET"}\n`);

const now = Date.now();

// ============================================
// 1. DISPLAY CURRENT STATE
// ============================================
console.log("=== BEFORE RESET ===\n");

const modelsBefore = db.prepare("SELECT COUNT(*) as count FROM models").get();
const modelsPermanentlyBanned = db.prepare("SELECT COUNT(*) as count FROM models WHERE permanent = 1").get();
const modelsOnCooldown = db.prepare("SELECT COUNT(*) as count FROM models WHERE cooldown_until > 0").get();
const modelsDegraded = db.prepare("SELECT COUNT(*) as count FROM models WHERE degraded = 1").get();

console.log("Models Status:");
console.log(`  Total models: ${modelsBefore.count}`);
console.log(`  Permanently banned: ${modelsPermanentlyBanned.count}`);
console.log(`  On cooldown: ${modelsOnCooldown.count}`);
console.log(`  Degraded: ${modelsDegraded.count}`);

const providersBefore = db.prepare("SELECT COUNT(*) as count FROM provider_history").get();
const providersBanned = db.prepare("SELECT COUNT(*) as count FROM provider_history WHERE permanent = 1").get();
const providersOnCooldown = db.prepare("SELECT COUNT(*) as count FROM provider_history WHERE cooldown_until > 0").get();
const providersOnCircuitBreaker = db.prepare("SELECT COUNT(*) as count FROM provider_history WHERE circuit_breaker_until > 0").get();
const providersNeedsAttention = db.prepare("SELECT COUNT(*) as count FROM provider_history WHERE needs_attention = 1").get();

console.log("\nProvider Status:");
console.log(`  Total providers: ${providersBefore.count}`);
console.log(`  Permanently banned: ${providersBanned.count}`);
console.log(`  On cooldown: ${providersOnCooldown.count}`);
console.log(`  On circuit breaker: ${providersOnCircuitBreaker.count}`);
console.log(`  Needs attention: ${providersNeedsAttention.count}`);

const punishmentEvents = db.prepare("SELECT COUNT(*) as count FROM punishment_events").get();
const totalRequests = db.prepare("SELECT value FROM meta WHERE key = 'totalRequests'").get();
const totalObservations = db.prepare("SELECT value FROM meta WHERE key = 'totalObservations'").get();

console.log("\nGlobal State:");
console.log(`  Punishment events: ${punishmentEvents.count}`);
console.log(`  Total requests: ${totalRequests ? totalRequests.value : 0}`);
console.log(`  Total observations: ${totalObservations ? totalObservations.value : 0}`);

// ============================================
// 2. PERFORM RESETS
// ============================================
if (DRY_RUN) {
  console.log("\n=== DRY RUN - No changes will be made ===");
  console.log("\nThe following operations would be performed:");
  console.log("  - UPDATE models SET permanent=0, degraded=0, cooldown_until=0, consecutive_5xx=0, consecutive_critical_failures=0, banned_since=0, total_failures=0");
  console.log("  - UPDATE provider_history SET fails=0, cooldown_until=0, permanent=0, needs_attention=0, pointer=0, consecutive_failures=0, circuit_breaker_until=0, attention_reason='', attention_message='', total_failures=0");
  console.log("  - DELETE FROM punishment_events");
  console.log("  - UPDATE meta SET value=0 WHERE key IN ('totalRequests', 'totalObservations')");
  console.log("  - DELETE FROM request_logs WHERE ended_at IS NOT NULL");
  process.exit(0);
}

console.log("\n=== PERFORMING RESETS ===\n");

// 2a. Reset ALL models - remove bans, cooldowns, degraded status, and reset counters
console.log("Resetting all models...");
const modelResetStmt = db.prepare(`
  UPDATE models 
  SET 
    permanent = 0,
    degraded = 0,
    degraded_since = 0,
    cooldown_until = 0,
    consecutive_5xx = 0,
    consecutive_critical_failures = 0,
    banned_since = 0,
    total_failures = 0,
    fails = 0
`);
const modelResult = modelResetStmt.run();
console.log(`  ✓ Reset ${modelResult.changes} models (removed bans, cooldowns, degraded status, and reset counters)`);

// 2b. Reset ALL provider history - remove all punishments and attention flags
console.log("\nResetting all provider history...");
const providerResetStmt = db.prepare(`
  UPDATE provider_history 
  SET 
    fails = 0,
    cooldown_until = 0,
    permanent = 0,
    needs_attention = 0,
    pointer = 0,
    consecutive_failures = 0,
    circuit_breaker_until = 0,
    last_success_time = 0,
    attention_reason = '',
    attention_message = '',
    total_failures = 0,
    group_free_failures = 0,
    group_paid_failures = 0,
    group_free_cooldown_until = 0,
    group_paid_cooldown_until = 0
`);
const providerResult = providerResetStmt.run();
console.log(`  ✓ Reset ${providerResult.changes} providers (removed all cooldowns, bans, and attention flags)`);

// 2c. Clear all punishment events
console.log("\nClearing punishment events...");
const punishmentResult = db.prepare("DELETE FROM punishment_events").run();
console.log(`  ✓ Cleared ${punishmentResult.changes} punishment events`);

// 2d. Reset global counters
console.log("\nResetting global counters...");
db.prepare("UPDATE meta SET value = 0 WHERE key = 'totalRequests'").run();
db.prepare("UPDATE meta SET value = 0 WHERE key = 'totalObservations'").run();
console.log(`  ✓ Reset totalRequests and totalObservations counters`);

// 2e. Clear old request logs to reset unified history view
console.log("\nClearing old request logs...");
const logsResult = db.prepare("DELETE FROM request_logs WHERE ended_at IS NOT NULL AND ended_at < ?").run(now - 24 * 3600000);
console.log(`  ✓ Cleared ${logsResult.changes} old request logs (older than 24h)`);

// ============================================
// 3. VERIFY RESULTS
// ============================================
console.log("\n=== AFTER RESET ===\n");

const modelsAfter = db.prepare("SELECT COUNT(*) as count FROM models").get();
const modelsPermanentlyBannedAfter = db.prepare("SELECT COUNT(*) as count FROM models WHERE permanent = 1").get();
const modelsOnCooldownAfter = db.prepare("SELECT COUNT(*) as count FROM models WHERE cooldown_until > 0").get();
const modelsDegradedAfter = db.prepare("SELECT COUNT(*) as count FROM models WHERE degraded = 1").get();

console.log("Models Status:");
console.log(`  Total models: ${modelsAfter.count}`);
console.log(`  Permanently banned: ${modelsPermanentlyBannedAfter.count}`);
console.log(`  On cooldown: ${modelsOnCooldownAfter.count}`);
console.log(`  Degraded: ${modelsDegraded.count} (should be 0)`);

const providersAfter = db.prepare("SELECT COUNT(*) as count FROM provider_history").get();
const providersBannedAfter = db.prepare("SELECT COUNT(*) as count FROM provider_history WHERE permanent = 1").get();
const providersOnCooldownAfter = db.prepare("SELECT COUNT(*) as count FROM provider_history WHERE cooldown_until > 0").get();
const providersOnCircuitBreakerAfter = db.prepare("SELECT COUNT(*) as count FROM provider_history WHERE circuit_breaker_until > 0").get();
const providersNeedsAttentionAfter = db.prepare("SELECT COUNT(*) as count FROM provider_history WHERE needs_attention = 1").get();

console.log("\nProvider Status:");
console.log(`  Total providers: ${providersAfter.count}`);
console.log(`  Permanently banned: ${providersBannedAfter.count}`);
console.log(`  On cooldown: ${providersOnCooldownAfter.count}`);
console.log(`  On circuit breaker: ${providersOnCircuitBreakerAfter.count}`);
console.log(`  Needs attention: ${providersNeedsAttentionAfter.count}`);

const punishmentEventsAfter = db.prepare("SELECT COUNT(*) as count FROM punishment_events").get();
const totalRequestsAfter = db.prepare("SELECT value FROM meta WHERE key = 'totalRequests'").get();
const totalObservationsAfter = db.prepare("SELECT value FROM meta WHERE key = 'totalObservations'").get();

console.log("\nGlobal State:");
console.log(`  Punishment events: ${punishmentEventsAfter.count}`);
console.log(`  Total requests: ${totalRequestsAfter ? totalRequestsAfter.value : 0}`);
console.log(`  Total observations: ${totalObservationsAfter ? totalObservationsAfter.value : 0}`);

db.close();

console.log("\n=== RESET COMPLETE ===");
console.log("\nNext steps:");
console.log("1. Verify the catalog is populated: node scripts/check-db.mjs");
console.log("2. Check for any remaining issues: node scripts/inspect-summary.mjs");
console.log("3. Restart the proxy service to apply changes");
console.log("4. Monitor the dashboard for recovery");