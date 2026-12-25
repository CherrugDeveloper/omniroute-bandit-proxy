-- Migration script to add missing columns to models tables
-- Run this script if you encounter SQL errors about missing columns
-- Compatible with SQLite (which doesn't support IF NOT EXISTS in ALTER TABLE ADD COLUMN)

-- Add columns needed for model stats and punishment tracking
-- Each ALTER TABLE will fail if column already exists, which is safe (idempotente)

-- models table migrations
ALTER TABLE models ADD COLUMN needs_attention INTEGER DEFAULT 0;

-- provider_history table migrations (quota limit groups support)
ALTER TABLE provider_history ADD COLUMN calls_last_minute_free INTEGER DEFAULT 0;
ALTER TABLE provider_history ADD COLUMN calls_minute_started_free INTEGER DEFAULT 0;
ALTER TABLE provider_history ADD COLUMN calls_today_free INTEGER DEFAULT 0;
ALTER TABLE provider_history ADD COLUMN calls_today_date_free TEXT DEFAULT '';
ALTER TABLE provider_history ADD COLUMN calls_last_minute_paid INTEGER DEFAULT 0;
ALTER TABLE provider_history ADD COLUMN calls_minute_started_paid INTEGER DEFAULT 0;
ALTER TABLE provider_history ADD COLUMN calls_today_paid INTEGER DEFAULT 0;
ALTER TABLE provider_history ADD COLUMN calls_today_date_paid TEXT DEFAULT '';
ALTER TABLE provider_history ADD COLUMN quota_resets_at_free INTEGER DEFAULT 0;
ALTER TABLE provider_history ADD COLUMN quota_reason_free TEXT DEFAULT '';
ALTER TABLE provider_history ADD COLUMN quota_resets_at_paid INTEGER DEFAULT 0;
ALTER TABLE provider_history ADD COLUMN quota_reason_paid TEXT DEFAULT '';

-- models_train table migrations
ALTER TABLE models_train ADD COLUMN fails INTEGER DEFAULT 0;
ALTER TABLE models_train ADD COLUMN cooldown_until INTEGER DEFAULT 0;
ALTER TABLE models_train ADD COLUMN permanent INTEGER DEFAULT 0;
ALTER TABLE models_train ADD COLUMN degraded INTEGER DEFAULT 0;
ALTER TABLE models_train ADD COLUMN consecutive_5xx INTEGER DEFAULT 0;
ALTER TABLE models_train ADD COLUMN dynamic_max_tokens INTEGER DEFAULT 0;
ALTER TABLE models_train ADD COLUMN total_latency REAL DEFAULT 0;
ALTER TABLE models_train ADD COLUMN avg_latency REAL DEFAULT 0;
ALTER TABLE models_train ADD COLUMN success_rate REAL DEFAULT 1.0;

-- Note: SQLite doesn't support IF NOT EXISTS in ALTER TABLE ADD COLUMN
-- This script is designed to be run multiple times safely - errors on existing columns are ignored

-- Alternative: Run individual commands and ignore errors:
-- sqlite3 bandit.db "ALTER TABLE models ADD COLUMN needs_attention INTEGER DEFAULT 0;" 2>/dev/null || true
-- sqlite3 bandit.db "ALTER TABLE models_train ADD COLUMN fails INTEGER DEFAULT 0;" 2>/dev/null || true
-- etc.