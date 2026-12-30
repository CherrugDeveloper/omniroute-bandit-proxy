# AGENTS.md

This file provides guidance to agents when working with code in this repository.

## Critical Non-Obvious Patterns
- `DiscountedUCB1Bandit` uses **0.99 discount per event**; `_rankCache` 30s TTL
- `_sanitizeModelId()` strips duplicated provider prefix **only if sanitized id exists in catalog**
- Fallback chain in `config/bandit.json` **bypasses UCB1** entirely
- `safeWrite` errors are **cooldown-model** (transient, scope: model) - NOT critical
- **5-strike system**: 5 consecutive critical failures (403, 429) → permanent ban (counter resets on success)
- Timeout errors are **transient (cooldown-model)**, NOT critical
- `consecutive_5xx ≥ 5` triggers degraded mode (updated from 3 in v0.53.14)
- Exponential backoff cooldowns: 30s → 2min → 5min → 15min → 30min → 1hr → 2hr → 6hr → 12hr → permanent (10+)
- Training daemon: `TRAIN_MAX_TIMEOUT_SKIP` (default: 3) and `TRAIN_MAX_FAIL_SKIP` (default: 5) env vars control provider skip thresholds
- `recordFeedback()` wraps errorDetails into `{message, status}` so `_classifyError()` always runs
- `models` and `provider_history` stay in sync on bans/cooldowns via `recordFeedback()`
- Production reads `models` + `0.3*models_train` (when `N < 1`)
- Database migrations are additive-only (`ADD COLUMN` in `_migrateDB` - SQLite doesn't support `IF NOT EXISTS`)
- `getSecurityStats()` uses `COUNT(CASE WHEN cooldown_until > ? AND cooldown_until IS NOT NULL THEN 1 END)` - requires passing `now` timestamp