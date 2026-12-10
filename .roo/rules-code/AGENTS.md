# Code Mode — OmniRoute Bandit Proxy AGENTS.md

Non-obvious, project-specific guidance for code changes.

## Bandit Algorithm
- `DiscountedUCB1Bandit` uses **0.99 discount per event**; `_rankCache` 30s TTL.
- `_sanitizeModelId()` strips a duplicated provider prefix (e.g. `mistral/mistral-x` → `mistral-x`) only if the sanitized id exists in `catalog`; otherwise returns the original id so it can be tracked/banned.

## Error Classification & Punishment
- `config/bandit.json` pattern order matters — first match wins; Playwright/Cloudflare 502/503 must precede generic `5xx|server-error`.
- `safeWrite|cannot access safeWrite|safeWrite before initialization|safeWrite is not initialized` → **cooldown-model** (transient, scope: model) — NOT critical.
- **5-strike system**: 5 consecutive critical failures (403, 429) → permanent ban. Counter resets on success. `safeWrite` errors are NOT critical.
- Timeout errors are **transient (cooldown-model)**, NOT critical.
- `consecutive_5xx ≥ 5` triggers degraded mode (updated from 3 in v0.53.14).
- Exponential backoff cooldowns: 30s → 2min → 5min → 15min → 30min → 1hr → 2hr → 6hr → 12hr → permanent (10+).
- Training daemon: `TRAIN_MAX_TIMEOUT_SKIP` (default: 3) and `TRAIN_MAX_FAIL_SKIP` (default: 5) env vars control provider skip thresholds.
- Structured logger: `LOG_LEVEL` env var (alias of `STRUCTURED_LOG_LEVEL`) accepts `debug|info|warn|error`.
- Cascade ban guard: paid-group-ban UPDATE includes `AND permanent = 0`.
- Cascade guard skip list also covers capability-based rejections (`non_chat_model_excluded`, `no_tools_support`, `max_input_tokens_exceeded`, `exclude_thinking`, `dynamic_max_tokens_exceeded`) so capability mismatches never trigger cooldowns.
- Emergency rejection countermeasure downgraded from `ban-model` to `cooldown-model` (300000ms).

## Database
- `better-sqlite3`; migrations are additive-only (`ADD COLUMN` in `_migrateDB`).
- **Performance Indexes**: `idx_models_consecutive_critical_failures`, `idx_models_is_paid`, `idx_models_provider_paid`, `idx_provider_history_needs_attention`
- Isolated `models_train` table; production reads `models` + `0.3*models_train` (when `N < 1`).
- `models` and `provider_history` stay in sync on bans/cooldowns via `recordFeedback()`.
- `recordFeedback()` wraps non-object errorDetails into `{message, status}` so `_classifyError()` always runs.
- **Group Punishment Columns**: `provider_history` includes `attention_timestamp`, `group_free_failures`, `group_paid_failures`, `group_free_cooldown_until`, `group_paid_cooldown_until`

## Proxy & Sessions
- `SESSION_TTL_MS` = 30m; `STREAM_IDLE_MS` = 60s (resets on any chunk/heartbeat).
- Token estimation = 4 chars/token.
- Fallback chain in `config/bandit.json` **bypasses UCB1**.

## Profile Bias
- `profileMultiplier` applies to UCB1 score; multipliers stack.

## Cascade Ban Prevention
- 5-strike paid-group-ban sets only `needs_attention = 1` on provider_history (NOT `permanent = 1`)
- Model-not-found pattern: bare 404 status alone does not trigger permanent ban
- 403 key-limit-exceeded pattern requires specific phrases (lifetime limit, total limit, never resets, etc.)

## Model-Not-Found Classification (v0.53.34)
- Pattern order in config/bandit.json is critical - first match wins
- "Model not found in active live catalog" errors → `cooldown-model` (5 minutes, transient) in transientErrors
- "catalog mismatch" errors → `ban-model` (24 hours, permanent) in permanentErrors
- `consecutiveCriticalFailuresForBan` should be 5 (matches 5-strike system)

## Bash Scripts
- **Port 8080 Conflicts**: Always run `./scripts/free-port-emergency.sh` before restarting if port 8080 is in use (service may be hung)
- **Service Restart**: Use `./scripts/restart-safe.sh` for safe restarts with port cleanup; `-f` to follow logs; `--no-refresh`/`-n` to skip dashboard refresh; `--dry-run` for verification
- Both scripts require `bash -n` syntax check before use
- Scripts use color-coded logging with timestamps for debugging
- `--dry-run` mode performs verification without executing restart operations
- `--timeout N` allows configurable timeout for port operations

## SQL & Statement Handling (Critical)
- SQL queries with placeholders (`?`) MUST pass values to `stmt.get(params)` or `stmt.all(params)` - missing parameters cause "Too few parameter values were provided" errors
- `getSecurityStats()` uses `COUNT(CASE WHEN cooldown_until > ? AND cooldown_until IS NOT NULL THEN 1 END)` - requires passing `now` timestamp
- SQLite does NOT support `IF NOT EXISTS` in `ALTER TABLE ADD COLUMN` - use plain `ALTER TABLE table ADD COLUMN col type`

## Context Window & Output Clamp (v0.53.57)
- `max_input_tokens` (catalog) is an INPUT ceiling — never copy it into `max_tokens`/`max_completion_tokens` (output fields); providers reject oversized output limits.
- Zoo Mode clamp in `src/index.mjs` (after per-model auto-compress, before sanitize): `bandit.clampOutputTokensToContext(requestBody, model, estimatedTokens)`; effective ceiling = `getEffectiveMaxInput()` = min positive of catalog limit and learned `dynamic_max_tokens`. Only clamps output limits the client actually sent (adds none when omitted); remaining <= 0 skips the model (unpin + exclude + `noteProviderFail(model, 'context-window-exceeded')`, non-hard error).
- Training requests (`x-source: training` -> `feedbackSource === 'training'`) bypass the clamp entirely.
- `getModels()` exposes `max_input_tokens` and `context_length` (same value) so Zoo Code can size its context dynamically; the upstream request body cannot inform the client.