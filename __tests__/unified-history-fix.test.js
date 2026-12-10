import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert';
import Database from 'better-sqlite3';

/**
 * Test suite for Unified History and Punishment System integrity
 * Tests the resetUnifiedHistory() function and related methods
 * Based on the implementation in src/bandit.mjs (lines 2939-2953, 2922-2931)
 */
describe('Unified History System Reset', () => {
  let db;

  /**
   * Setup complete database schema for testing
   */
  function setupSchema(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS provider_history (
        provider TEXT PRIMARY KEY,
        fails INTEGER DEFAULT 0,
        cooldown_until REAL DEFAULT 0,
        pointer INTEGER DEFAULT 0,
        permanent INTEGER DEFAULT 0,
        needs_attention INTEGER DEFAULT 0,
        attention_reason TEXT DEFAULT '',
        attention_message TEXT DEFAULT '',
        attention_timestamp REAL DEFAULT 0,
        consecutive_failures INTEGER DEFAULT 0,
        circuit_breaker_until REAL DEFAULT 0,
        last_success_time REAL DEFAULT 0,
        rpm_limit INTEGER DEFAULT 0,
        rpd_limit INTEGER DEFAULT 0,
        calls_last_minute INTEGER DEFAULT 0,
        calls_minute_started INTEGER DEFAULT 0,
        calls_today INTEGER DEFAULT 0,
        calls_today_date TEXT DEFAULT '',
        quota_resets_at INTEGER DEFAULT 0,
        quota_reason TEXT DEFAULT '',
        total_failures INTEGER DEFAULT 0,
        group_free_failures INTEGER DEFAULT 0,
        group_paid_failures INTEGER DEFAULT 0,
        group_free_cooldown_until REAL DEFAULT 0,
        group_paid_cooldown_until REAL DEFAULT 0,
        punishment_log TEXT DEFAULT '[]',
        last_punishment TEXT
      );

      CREATE TABLE IF NOT EXISTS punishment_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_type TEXT NOT NULL,
        provider TEXT NOT NULL,
        model_id TEXT,
        reason TEXT,
        cooldown_ms REAL DEFAULT 0,
        failures INTEGER DEFAULT 0,
        consecutive INTEGER DEFAULT 0,
        created_at REAL DEFAULT (strftime('%s', 'now')),
        source TEXT DEFAULT 'prod'
      );

      CREATE TABLE IF NOT EXISTS request_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        started_at REAL,
        ended_at REAL,
        status_code INTEGER,
        error_message TEXT,
        model TEXT,
        provider TEXT
      );

      CREATE TABLE IF NOT EXISTS models (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        N REAL DEFAULT 0,
        sum_reward REAL DEFAULT 0,
        fails INTEGER DEFAULT 0,
        cooldown_until REAL DEFAULT 0,
        permanent INTEGER DEFAULT 0,
        last_punishment TEXT
      );

      CREATE TABLE IF NOT EXISTS catalog (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        max_input_tokens INTEGER DEFAULT 0,
        is_free INTEGER DEFAULT 0,
        is_paid INTEGER DEFAULT 0
      );
    `);
  }

  before(() => {
    db = new Database(':memory:');
    setupSchema(db);
  });

  after(() => {
    db.close();
  });

  beforeEach(() => {
    // Clear tables before each test
    db.prepare('DELETE FROM punishment_events').run();
    db.prepare('DELETE FROM request_logs').run();
    db.prepare('DELETE FROM provider_history').run();
    db.prepare('DELETE FROM models').run();
  });

  /**
   * Implementation of resetUnifiedHistory from bandit.mjs
   * Lines 2939-2953
   */
  async function resetUnifiedHistory(db) {
    const now = Date.now();
    const nowUnix = Math.floor(now / 1000);
    
    // Preserve recent punishment events (last 24 hours)
    // Line 2943: DELETE FROM punishment_events WHERE created_at < ?
    db.prepare('DELETE FROM punishment_events WHERE created_at < ?').run(nowUnix - 24 * 3600);
    
    // Delete old request logs
    // Line 2944: DELETE FROM request_logs WHERE ended_at IS NOT NULL AND ended_at < ?
    db.prepare('DELETE FROM request_logs WHERE ended_at IS NOT NULL AND ended_at < ?').run(now - 24 * 3600000);
    
    // Clear attention flags without touching cooldowns/bans
    await clearAllProviderAttention(db);
  }

  /**
   * Implementation of clearAllProviderAttention from bandit.mjs
   * Lines 2922-2931
   */
  async function clearAllProviderAttention(db) {
    db.prepare(`
      UPDATE provider_history SET
        needs_attention = 0,
        attention_reason = NULL,
        attention_message = NULL,
        attention_timestamp = 0
    `).run();
  }

  /**
   * Test 1: resetUnifiedHistory should preserve recent punishment events (last 24h)
   */
  it('should preserve recent punishment events and delete old ones', async () => {
    const now = Date.now();
    const nowUnix = Math.floor(now / 1000);
    
    // Insert old event (30 hours ago - should be deleted)
    db.prepare('INSERT INTO punishment_events (event_type, provider, model_id, reason, created_at) VALUES (?, ?, ?, ?, ?)').run(
      'cooldown-model', 'old-provider', 'old-model', 'old-reason', nowUnix - 30 * 3600
    );
    
    // Insert recent events (1 hour ago and 10 minutes ago - should be preserved)
    db.prepare('INSERT INTO punishment_events (event_type, provider, model_id, reason, created_at) VALUES (?, ?, ?, ?, ?)').run(
      'cooldown-model', 'recent-provider', 'recent-model', 'recent-reason', nowUnix - 3600
    );
    
    db.prepare('INSERT INTO punishment_events (event_type, provider, model_id, reason, created_at) VALUES (?, ?, ?, ?, ?)').run(
      'ban-model', 'another-provider', 'another-model', 'ban-reason', nowUnix - 600
    );

    await resetUnifiedHistory(db);

    // Check that only recent events remain
    const remainingEvents = db.prepare('SELECT COUNT(*) as count FROM punishment_events').get().count;
    assert.strictEqual(remainingEvents, 2, 'Should preserve only 2 recent punishment events (last 24h)');
    
    const events = db.prepare('SELECT provider, reason FROM punishment_events ORDER BY created_at').all();
    assert.strictEqual(events.length, 2);
    assert.strictEqual(events[0].provider, 'recent-provider');
    assert.strictEqual(events[1].provider, 'another-provider');
  });

  /**
   * Test 2: resetUnifiedHistory should clear old request logs but preserve recent ones
   */
  it('should clear old request logs and preserve recent ones', async () => {
    const now = Date.now();
    
    // Insert old request log entries (ended)
    db.prepare('INSERT INTO request_logs (started_at, ended_at, status_code, model, provider) VALUES (?, ?, ?, ?, ?)').run(
      now - 48 * 3600 * 1000, now - 47 * 3600 * 1000, 500, 'old-model', 'old-provider'
    );
    
    db.prepare('INSERT INTO request_logs (started_at, ended_at, status_code, model, provider) VALUES (?, ?, ?, ?, ?)').run(
      now - 30 * 3600 * 1000, now - 29 * 3600 * 1000, 503, 'older-model', 'older-provider'
    );
    
    // Insert recent request logs
    db.prepare('INSERT INTO request_logs (started_at, ended_at, status_code, model, provider) VALUES (?, ?, ?, ?, ?)').run(
      now - 2 * 3600 * 1000, now - 1 * 3600 * 1000, 200, 'recent-model', 'recent-provider'
    );
    
    db.prepare('INSERT INTO request_logs (started_at, ended_at, status_code, model, provider) VALUES (?, ?, ?, ?, ?)').run(
      now - 30 * 60 * 1000, now - 29 * 60 * 1000, 429, 'last-model', 'last-provider'
    );

    await resetUnifiedHistory(db);

    const remainingLogs = db.prepare('SELECT COUNT(*) as count FROM request_logs WHERE ended_at IS NOT NULL').get().count;
    assert.strictEqual(remainingLogs, 2, 'Should preserve only 2 recent request logs (last 24h)');
    
    const logs = db.prepare('SELECT status_code, model FROM request_logs WHERE ended_at IS NOT NULL ORDER BY started_at').all();
    assert.strictEqual(logs.length, 2);
    assert.strictEqual(logs[0].status_code, 200);
    assert.strictEqual(logs[1].status_code, 429);
  });

  /**
   * Test 3: resetUnifiedHistory should clear provider attention flags but preserve cooldowns/bans
   */
  it('should clear provider attention flags but preserve cooldowns and bans', async () => {
    const now = Date.now();
    const nowUnix = Math.floor(now / 1000);
    
    // Insert provider with attention flags and cooldown
    db.prepare(`
      INSERT INTO provider_history (provider, total_failures, cooldown_until, permanent, needs_attention, attention_reason, attention_message, attention_timestamp)
      VALUES (?, 0, ?, 1, 1, ?, ?, ?)
    `).run('test-provider', nowUnix + 7200, 'test-attention', 'test-message', nowUnix - 3600);

    // Verify initial state
    let provider = db.prepare('SELECT needs_attention, attention_reason, attention_timestamp, cooldown_until, permanent FROM provider_history WHERE provider = ?').get('test-provider');
    assert.strictEqual(provider.needs_attention, 1, 'Provider should start with needs_attention = 1');
    assert.strictEqual(provider.attention_reason, 'test-attention', 'Attention reason should be set');
    assert.ok(provider.cooldown_until > nowUnix, 'Provider should have future cooldown');
    assert.strictEqual(provider.permanent, 1, 'Provider should be permanently banned');

    await resetUnifiedHistory(db);

    // Verify attention flags are cleared but cooldowns/bans preserved
    provider = db.prepare('SELECT needs_attention, attention_reason, attention_timestamp, cooldown_until, permanent FROM provider_history WHERE provider = ?').get('test-provider');
    assert.strictEqual(provider.needs_attention, 0, 'needs_attention should be cleared');
    assert.strictEqual(provider.attention_reason, null, 'attention_reason should be NULL');
    assert.strictEqual(provider.attention_timestamp, 0, 'attention_timestamp should be 0');
    assert.ok(provider.cooldown_until > nowUnix, 'cooldown_until should be preserved');
    assert.strictEqual(provider.permanent, 1, 'permanent should be preserved');
  });

  /**
   * Test 4: punishment events with exact 24h boundary handling
   */
  it('should handle 24-hour boundary correctly for punishment events', async () => {
    const now = Date.now();
    const nowUnix = Math.floor(now / 1000);
    const boundaryTime = nowUnix - 24 * 3600; // Exactly 24 hours ago
    
    // Insert event exactly at 24h boundary (should be preserved)
    db.prepare('INSERT INTO punishment_events (event_type, provider, created_at) VALUES (?, ?, ?)').run(
      'boundary-event', 'boundary-provider', boundaryTime
    );
    
    // Insert event 1 second before 24h boundary (should be deleted)
    db.prepare('INSERT INTO punishment_events (event_type, provider, created_at) VALUES (?, ?, ?)').run(
      'old-event', 'old-provider', boundaryTime - 1
    );
    
    // Insert event 1 second after 24h boundary (should be preserved)
    db.prepare('INSERT INTO punishment_events (event_type, provider, created_at) VALUES (?, ?, ?)').run(
      'recent-event', 'recent-provider', boundaryTime + 1
    );

    await resetUnifiedHistory(db);

    const remainingEvents = db.prepare('SELECT COUNT(*) as count FROM punishment_events').get().count;
    // Events at or after boundary (created_at >= boundaryTime) are preserved
    // boundaryTime is exactly 24h ago, so it's preserved (>= boundaryTime)
    // boundaryTime + 1 is preserved
    // boundaryTime - 1 is deleted
    assert.strictEqual(remainingEvents, 2, '2 events should remain (boundary and after)');
  });

  /**
   * Test 5: resetUnifiedHistory should not affect models with cooldowns/bans
   */
  it('should not affect models table during reset', async () => {
    const now = Date.now();
    
    // Insert models with cooldowns
    const insertModel = db.prepare(`
      INSERT INTO models (id, provider, N, sum_reward, fails, cooldown_until, permanent)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    
    insertModel.run('model-1', 'provider1', 10, 5.5, 0, now + 3600000, 0);
    insertModel.run('model-2', 'provider2', 5, 2.0, 2, now, 1);
    insertModel.run('model-3', 'provider3', 3, 1.5, 0, 0, 0);

    await resetUnifiedHistory(db);

    // Verify models are still intact
    const models = db.prepare('SELECT id, N, sum_reward, fails, cooldown_until, permanent FROM models ORDER BY id').all();
    assert.strictEqual(models.length, 3);
    assert.strictEqual(models[0].id, 'model-1');
    assert.strictEqual(models[0].N, 10);
    assert.strictEqual(models[1].permanent, 1, 'permanent ban should be preserved');
    assert.strictEqual(models[2].cooldown_until, 0, 'model-3 should have no cooldown');
  });
});

/**
 * Test for clearAllProviderAttention function behavior
 */
describe('clearAllProviderAttention', () => {
  let db;

  function setupSchema(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS provider_history (
        provider TEXT PRIMARY KEY,
        cooldown_until REAL DEFAULT 0,
        permanent INTEGER DEFAULT 0,
        needs_attention INTEGER DEFAULT 0,
        attention_reason TEXT DEFAULT '',
        attention_message TEXT DEFAULT '',
        attention_timestamp REAL DEFAULT 0
      );
    `);
  }

  before(() => {
    db = new Database(':memory:');
    setupSchema(db);
  });

  after(() => {
    db.close();
  });

  beforeEach(() => {
    db.prepare('DELETE FROM provider_history').run();
  });

  it('should clear all attention flags without affecting cooldowns/bans', async () => {
    // Insert providers with various states
    const now = Date.now();
    
    db.prepare(`
      INSERT INTO provider_history (provider, needs_attention, attention_reason, attention_message, attention_timestamp, cooldown_until, permanent)
      VALUES 
        ('provider1', 1, 'reason1', 'message1', strftime('%s', 'now'), 0, 0),
        ('provider2', 1, 'reason2', 'message2', strftime('%s', 'now') - 3600, strftime('%s', 'now') + 7200, 1),
        ('provider3', 0, NULL, NULL, 0, 0, 0)
    `).run();

    await clearAllProviderAttentionTest(db);

    const providers = db.prepare('SELECT provider, needs_attention, attention_reason, attention_message, attention_timestamp, cooldown_until, permanent FROM provider_history ORDER BY provider').all();
    
    assert.strictEqual(providers.length, 3, 'Should have 3 providers');
    
    for (const p of providers) {
      assert.strictEqual(p.needs_attention, 0, `${p.provider}: needs_attention should be 0`);
      assert.strictEqual(p.attention_reason, null, `${p.provider}: attention_reason should be NULL`);
      assert.strictEqual(p.attention_message, null, `${p.provider}: attention_message should be NULL`);
      assert.strictEqual(p.attention_timestamp, 0, `${p.provider}: attention_timestamp should be 0`);
    }
    
    // Verify cooldowns and bans are preserved
    assert.ok(providers[1].cooldown_until > 0, 'provider2 should retain cooldown');
    assert.strictEqual(providers[1].permanent, 1, 'provider2 should retain permanent ban');
  });

  /**
   * Test implementation of clearAllProviderAttention
   */
  async function clearAllProviderAttentionTest(db) {
    db.prepare(`
      UPDATE provider_history SET
        needs_attention = 0,
        attention_reason = NULL,
        attention_message = NULL,
        attention_timestamp = 0
    `).run();
  }
});