# Debug Mode — OmniRoute Bandit Proxy AGENTS.md

Non-obvious, project-specific guidance for debugging.

## Error Classification & Punishment
- `config/bandit.json` maps `safeWrite|cannot access safeWrite|safeWrite before initialization|safeWrite is not initialized` to **cooldown-model** (transient, scope: model) — NOT critical.
- **5-strike system**: 5 consecutive critical failures (403, 429) → permanent ban. Counter resets on success.
- Timeout errors are **transient (cooldown-model)**, NOT critical.
- `consecutive_5xx ≥ 5` triggers degraded mode (updated from 3 in v0.53.14).
- Exponential backoff cooldowns: 30s → 2min → 5min → 15min → 30min → 1hr → 2hr → 6hr → 12hr → permanent (10+).
- Training daemon: `TRAIN_MAX_TIMEOUT_SKIP` (default: 3) and `TRAIN_MAX_FAIL_SKIP` (default: 5) env vars control provider skip thresholds.
- Structured logger: `LOG_LEVEL` env var (alias of `STRUCTURED_LOG_LEVEL`) accepts `debug|info|warn|error`.
- Network errors (`ECONNREFUSED`, `ENOTFOUND`/DNS, `ECONNRESET`, `ENETUNREACH`, `EHOSTDOWN`, 500/507) are transient `cooldown-model` (v0.53.59), NOT critical — do not diagnose them as bans.
- Unmatched errors hit the fuzzy fallback in `_classifyError()` (keywords + status-aware cooldown 15s/30s/60s); `classification-fallback` never counts toward the 5-strike ban.
- Every classified error is persisted to `punishment_events` by `recordFeedback()` — query it before assuming the dashboard history is broken.

## Database & State
- `better-sqlite3`; migrations are additive-only (`ADD COLUMN` in `_migrateDB`).
- `models` and `provider_history` tables stay in sync on bans/cooldowns via `recordFeedback()`: model bans update `provider_history.needs_attention`/`permanent`; model cooldowns update `provider_history.cooldown_until`.
- `recordFeedback()` wraps non-object errorDetails into `{message, status}` so `_classifyError()` always runs.

## Proxy & Sessions
- `SESSION_TTL_MS` = 30m; `STREAM_IDLE_MS` = 60s (resets on any chunk/heartbeat).
- Fallback chain in `config/bandit.json` **bypasses UCB1**.

## Server Resilience
- `uncaughtException` does **NOT** exit the process (v0.53.38) — it only logs (crash counter, timestamp, name/code, stack). `ERR_CONNECTION_REFUSED` on refresh is therefore NOT caused by a single request exception; only `server.on("error")` (EADDRINUSE) exits.
- `unhandledRejection` is non-fatal; counter resets after 60s.

## Quota
- Provider-level quota with atomic minute+day window check; background roller runs every 60s even without requests.