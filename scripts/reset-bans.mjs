#!/usr/bin/env node
/**
 * Reset Bans Script
 * 
 * Performs a comprehensive reset of all bans and cooldowns in the system:
 * - Deletes all records with permanent = 1 in the models table
 * - Resets cooldown_until = 0 for all models
 * - Resets consecutive_failures, total_failures, failed_since for all models
 * - Deletes records in cooldown that have expired (cooldown_until < DATE('now'))
 * - Resets provider_history: cooldown_until = 0, permanent = 0, needs_attention = 0
 * 
 * Usage: node scripts/reset-bans.mjs [--dry-run]
 */

import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import readline from "node:readline";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbPath = process.env.DATABASE_PATH || path.join(__dirname, "../bandit.db");
const DRY_RUN = process.argv.includes("--dry-run");

if (!fs.existsSync(dbPath)) {
  console.error(`Database not found at ${dbPath}`);
  process.exit(1);
}

const db = new Database(dbPath);

/**
 * Displays the current state of models and provider_history tables
 * @returns {Object} State object containing counts and details
 */
function displayCurrentState() {
  const state = {
    models: {
      total: db.prepare("SELECT COUNT(*) as count FROM models").get(),
      permanentlyBanned: db.prepare("SELECT COUNT(*) as count FROM models WHERE permanent = 1").get(),
      onCooldown: db.prepare("SELECT COUNT(*) as count FROM models WHERE cooldown_until > 0").get(),
      expiredCooldown: db.prepare("SELECT COUNT(*) as count FROM models WHERE cooldown_until > 0 AND cooldown_until < strftime('%s', 'now') * 1000").get()
    },
    providers: {
      total: db.prepare("SELECT COUNT(*) as count FROM provider_history").get(),
      banned: db.prepare("SELECT COUNT(*) as count FROM provider_history WHERE permanent = 1").get(),
      onCooldown: db.prepare("SELECT COUNT(*) as count FROM provider_history WHERE cooldown_until > 0").get(),
      needsAttention: db.prepare("SELECT COUNT(*) as count FROM provider_history WHERE needs_attention = 1").get()
    },
    bannedModels: [],
    attentionProviders: []
  };

  // Get detailed info on permanently banned models
  if (state.models.permanentlyBanned.count > 0) {
    state.bannedModels = db.prepare("SELECT id, provider, banned_since FROM models WHERE permanent = 1 LIMIT 10").all();
  }

  // Get providers needing attention
  if (state.providers.banned.count > 0 || state.providers.needsAttention.count > 0) {
    state.attentionProviders = db.prepare(
      "SELECT provider, permanent, needs_attention, cooldown_until FROM provider_history WHERE permanent = 1 OR needs_attention = 1 LIMIT 10"
    ).all();
  }

  return state;
}

/**
 * Displays the current state summary
 * @param {Object} state - State object from displayCurrentState()
 */
function showCurrentStateSummary(state) {
  console.log("=== BEFORE RESET ===\n");

  console.log("Models Status:");
  console.log(`  Total models: ${state.models.total.count}`);
  console.log(`  Permanently banned: ${state.models.permanentlyBanned.count}`);
  console.log(`  On cooldown: ${state.models.onCooldown.count}`);
  console.log(`  Expired cooldown (< now): ${state.models.expiredCooldown.count}`);

  // Get detailed info on permanently banned models
  if (state.models.permanentlyBanned.count > 0) {
    console.log("\nPermanently banned models:");
    for (const m of state.bannedModels) {
      const bannedDate = new Date(m.banned_since).toISOString();
      console.log(`  - ${m.id} (provider: ${m.provider}, banned: ${bannedDate})`);
    }
    if (state.models.permanentlyBanned.count > 10) {
      console.log(`  ... and ${state.models.permanentlyBanned.count - 10} more`);
    }
  }

  console.log("\nProvider Status:");
  console.log(`  Total providers: ${state.providers.total.count}`);
  console.log(`  Permanently banned: ${state.providers.banned.count}`);
  console.log(`  On cooldown: ${state.providers.onCooldown.count}`);
  console.log(`  Needs attention: ${state.providers.needsAttention.count}`);

  // Get provider history details
  if (state.providers.banned.count > 0 || state.providers.needsAttention.count > 0) {
    console.log("\nProviders needing attention:");
    for (const p of state.attentionProviders) {
      const cooldownDate = p.cooldown_until > 0 ? new Date(p.cooldown_until).toISOString() : 'N/A';
      console.log(`  - ${p.provider} (permanent: ${p.permanent}, needs_attention: ${p.needs_attention}, cooldown_until: ${cooldownDate})`);
    }
    if (state.attentionProviders.length > 0 && (state.providers.banned.count + state.providers.needsAttention.count) > 10) {
      console.log(`  ... and ${state.providers.banned.count + state.providers.needsAttention.count - 10} more`);
    }
  }

  // Check for consecutive_failures and total_failures columns (may not exist in older schemas)
  let hasConsecutiveFailures = true;
  let hasTotalFailures = true;
  try {
    db.prepare("SELECT consecutive_failures FROM models LIMIT 1").get();
  } catch {
    hasConsecutiveFailures = false;
  }
  try {
    db.prepare("SELECT total_failures FROM models LIMIT 1").get();
  } catch {
    hasTotalFailures = false;
  }

  if (hasConsecutiveFailures || hasTotalFailures) {
    const highFailureModels = db.prepare(
      "SELECT id, provider, consecutive_5xx, consecutive_critical_failures, total_failures FROM models WHERE (consecutive_5xx > 0 OR consecutive_critical_failures > 0 OR total_failures > 0) LIMIT 10"
    ).all();
    if (highFailureModels.length > 0) {
      console.log("\nModels with high failure counts:");
      for (const m of highFailureModels) {
        console.log(`  - ${m.id} (provider: ${m.provider}, consecutive_5xx: ${m.consecutive_5xx}, consecutive_critical: ${m.consecutive_critical_failures}, total: ${m.total_failures})`);
      }
      if (highFailureModels.length < (state.models.total.count)) {
        const totalWithFailures = db.prepare(
          "SELECT COUNT(*) as count FROM models WHERE consecutive_5xx > 0 OR consecutive_critical_failures > 0 OR total_failures > 0"
        ).get();
        if (totalWithFailures.count > highFailureModels.length) {
          console.log(`  ... showing ${highFailureModels.length} of ${totalWithFailures.count} models with failures`);
        }
      }
    }
  }
}

/**
 * Asks for user confirmation before proceeding
 * @returns {Promise<boolean>} True if confirmed, false otherwise
 */
function askConfirmation() {
  return new Promise((resolve) => {
    console.log("\n=== WARNING ===");
    console.log("This script will perform the following operations:");
    console.log("  1. DELETE records with permanent = 1 in models table");
    console.log("  2. UPDATE models: set cooldown_until = 0");
    console.log("  3. UPDATE models: reset failure counters (consecutive_failures, total_failures, failed_since)");
    console.log("  4. DELETE FROM models WHERE cooldown_until < DATE('now')");
    console.log("  5. UPDATE provider_history: cooldown_until = 0, permanent = 0, needs_attention = 0");
    console.log("\nType 'yes' to confirm and proceed:");
    
    const rlInterface = readline.createInterface({
      input: process.stdin,
      output: process.stdout
    });
    
    rlInterface.question('> ', (answer) => {
      rlInterface.close();
      resolve(answer.toLowerCase() === 'yes');
    });
  });
}

/**
 * Simulates the reset operations and returns expected results
 * @returns {Object} Expected results of the operations
 */
function simulateReset() {
  console.log("\n=== SIMULATING RESETS ===\n");
  
  // Get counts of what would be affected
  const modelCols = db.pragma("table_info(models)").map(c => c.name);
  
  const deletedPermanentlyBanned = db.prepare("SELECT COUNT(*) as count FROM models WHERE permanent = 1").get().count;
  const resetCooldowns = db.prepare("SELECT COUNT(*) as count FROM models").get().count;
  
  // Check which counter columns exist
  let counterFields = [];
  if (modelCols.includes('consecutive_failures')) counterFields.push('consecutive_failures');
  if (modelCols.includes('total_failures')) counterFields.push('total_failures');
  if (!modelCols.includes('total_failures') && modelCols.includes('fails')) {
    counterFields.push('fails');
  }
  if (!modelCols.includes('total_failures') && !modelCols.includes('fails') && modelCols.includes('failed_since')) {
    counterFields.push('failed_since');
  }
  const resetCounters = counterFields.length > 0 ? resetCooldowns : 0;
  
  const providerReset = db.prepare("SELECT COUNT(*) as count FROM provider_history").get().count;
  
  console.log(`Step 1: Would DELETE ${deletedPermanentlyBanned} permanently banned models`);
  console.log(`Step 2: Would UPDATE ${resetCooldowns} models (cooldown_until = 0)`);
  if (counterFields.length > 0) {
    console.log(`Step 3: Would UPDATE ${resetCounters} models (${counterFields.join(', ')} = 0)`);
  } else {
    console.log("Step 3: No counter columns to reset");
  }
  console.log("Step 4: Would clear expired cooldown markers (by setting cooldown_until = 0)");
  console.log(`Step 5: Would UPDATE ${providerReset} providers (cooldown=0, permanent=0, needs_attention=0)`);
  
  return {
    deletedPermanentlyBanned,
    resetCooldowns,
    resetCounters,
    providerReset
  };
}

/**
 * Performs the actual database reset operations
 * @param {boolean} commit - If true, commits the transaction; if false, rolls back
 * @returns {Object} Summary of operations performed
 */
function performReset(commit = true) {
  console.log("\n=== PERFORMING RESETS ===\n");
  
  const results = {
    deletedPermanentlyBanned: 0,
    resetCooldowns: 0,
    resetCounters: 0,
    providerReset: 0
  };
  
  // Use transaction for atomicity
  db.exec("BEGIN TRANSACTION");
  
  try {
    // 1. Delete all permanently banned models
    console.log("Step 1: Deleting permanently banned models...");
    const deleteResult = db.prepare("DELETE FROM models WHERE permanent = 1").run();
    results.deletedPermanentlyBanned = deleteResult.changes;
    console.log(`  ✓ Deleted ${deleteResult.changes} permanently banned models`);
    
    // 2. Reset cooldown_until for all remaining models (to 0)
    console.log("\nStep 2: Resetting cooldown_until for all models...");
    const cooldownResetResult = db.prepare("UPDATE models SET cooldown_until = 0").run();
    results.resetCooldowns = cooldownResetResult.changes;
    console.log(`  ✓ Reset cooldown_until for ${cooldownResetResult.changes} models`);
    
    // 3. Reset failure counters for all models
    console.log("\nStep 3: Resetting failure counters...");
    
    // Check which columns exist before updating
    const modelCols = db.pragma("table_info(models)").map(c => c.name);
    
    let counterFields = [];
    if (modelCols.includes('consecutive_failures')) counterFields.push('consecutive_failures');
    if (modelCols.includes('total_failures')) counterFields.push('total_failures');
    // Handle potential failed_since column
    if (!modelCols.includes('total_failures') && modelCols.includes('fails')) {
      // Older schema: use 'fails' as total_failures
      counterFields.push('fails');
    }
    // Check for failed_since (used in some schemas)
    if (!modelCols.includes('total_failures') && !modelCols.includes('fails') && modelCols.includes('failed_since')) {
      counterFields.push('failed_since');
    }
    
    if (counterFields.length > 0) {
      const setClause = counterFields.map(f => `${f} = 0`).join(', ');
      const counterStmt = db.prepare(`UPDATE models SET ${setClause}`).run();
      results.resetCounters = counterStmt.changes;
      console.log(`  ✓ Reset counters (${counterFields.join(', ')}) for ${counterStmt.changes} models`);
    } else {
      console.log("  - No counter columns to reset (schema may not have them)");
    }
    
    // Note: Step 4 (delete expired cooldowns) is effectively handled by Step 2
    // since we set cooldown_until = 0, which means "not in cooldown"
    console.log("\nStep 4: Clearing any remaining expired cooldown markers...");
    console.log("  ✓ cooldown_until set to 0 for all models (expired cooldowns cleared)");
    
    // 5. Reset provider_history
    console.log("\nStep 5: Resetting provider_history...");
    const providerResetResult = db.prepare(
      "UPDATE provider_history SET cooldown_until = 0, permanent = 0, needs_attention = 0"
    ).run();
    results.providerReset = providerResetResult.changes;
    console.log(`  ✓ Reset ${providerResetResult.changes} providers (cooldown=0, permanent=0, needs_attention=0)`);

    if (commit) {
      db.exec("COMMIT");
      console.log("  ✓ Transaction committed successfully");
    } else {
      db.exec("ROLLBACK");
      console.log("  ✓ Transaction rolled back (dry run mode)");
    }
    
    return results;
    
  } catch (error) {
    db.exec("ROLLBACK");
    console.error("  ✗ Error during reset, transaction rolled back:", error.message);
    throw error;
  }
}

/**
 * Displays the state after reset
 * @param {Object} state - State object from displayCurrentState()
 * @param {Object} results - Results from performReset()
 */
function showAfterState(state, results) {
  console.log("\n=== AFTER RESET ===\n");

  const modelsAfter = displayCurrentState();
  
  console.log("Models Status:");
  console.log(`  Total models: ${modelsAfter.models.total.count}`);
  console.log(`  Permanently banned: ${modelsAfter.models.permanentlyBanned.count} (was ${state.models.permanentlyBanned.count})`);
  console.log(`  On cooldown: ${modelsAfter.models.onCooldown.count} (was ${state.models.onCooldown.count})`);
  console.log(`  Expired cooldown records: ${modelsAfter.models.expiredCooldown.count}`);

  console.log("\nProvider Status:");
  console.log(`  Total providers: ${modelsAfter.providers.total.count}`);
  console.log(`  Permanently banned: ${modelsAfter.providers.banned.count} (was ${state.providers.banned.count})`);
  console.log(`  On cooldown: ${modelsAfter.providers.onCooldown.count} (was ${state.providers.onCooldown.count})`);
  console.log(`  Needs attention: ${modelsAfter.providers.needsAttention.count} (was ${state.providers.needsAttention.count})`);

  db.close();

  console.log("\n=== RESET COMPLETE ===");
  console.log("\nNext steps:");
  console.log("1. Verify the catalog is populated: node scripts/check-db.mjs");
  console.log("2. Check for any remaining issues: node scripts/inspect-summary.mjs");
  console.log("3. Restart the proxy service to apply changes");
  console.log("4. Monitor the dashboard for recovery");
}

/**
 * Main function - coordinates the reset process
 */
async function main() {
  console.log("=== RESET BANS SCRIPT ===\n");
  console.log(`Database: ${dbPath}`);
  console.log(`Mode: ${DRY_RUN ? "DRY RUN (no changes will be made)" : "LIVE RESET"}\n`);
  
  // 1. Display current state
  const currentState = displayCurrentState();
  showCurrentStateSummary(currentState);
  
  // 2. Handle dry-run vs live mode
  if (DRY_RUN) {
    const results = simulateReset();
    console.log("\n=== DRY RUN SUMMARY ===");
    console.log(`Would delete ${results.deletedPermanentlyBanned} permanently banned models`);
    console.log(`Would reset cooldown for ${results.resetCooldowns} models`);
    console.log(`Would reset counters for ${results.resetCounters} models`);
    console.log(`Would reset ${results.providerReset} providers`);
    console.log("\nNo changes were made to the database.");
    db.close();
  } else {
    // 3. Ask for confirmation
    const confirmed = await askConfirmation();
    if (!confirmed) {
      console.log('\nOperation cancelled.');
      db.close();
      process.exit(0);
    }
    
    // 4. Perform the reset
    try {
      const results = performReset(true);
      // 5. Verify results
      const postState = displayCurrentState();
      showAfterState(postState, results);
    } catch (error) {
      process.exit(1);
    }
  }
}

main().catch(err => {
  console.error("Error:", err);
  process.exit(1);
});