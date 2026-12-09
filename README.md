# OmniRoute Bandit Proxy

A high-performance, multi-armed bandit (MAB) reverse proxy for LLM traffic. This system optimizes model selection by balancing exploration (discovering better models) and exploitation (using the best-performing model) using the Discounted UCB1 algorithm.

## 🚀 Features

- **Discounted UCB1 Algorithm**: Dynamically ranks models based on success rates, with a discount factor to prioritize recent performance.
- **Dynamic Model Selection**: Automatically routes requests to the best available model while occasionally exploring others.
- **Automated Punishment System**:
  - **Exponential Backoff**: Models that fail are put on cooldown with increasing durations.
  - **5-Strike Rule**: 5 consecutive critical failures (403/429) lead to a permanent ban.
  - **Group Punishment**: Threshold-based punishment across free/paid model pools (below threshold punishes only the failing model, above threshold punishes the entire pool) with exponential backoff cooldowns.
  - **Cascade Guards**: Prevents simultaneous banning of entire provider groups; skips ALL punishment when a provider is already on cooldown/circuit/auth-expired or when rejection is due to capability mismatches (non-chat models, no tools support, token limits exceeded, thinking excluded, dynamic max tokens exceeded) to avoid cascade effects.
  - **Model-Not-Found Classification**: 400 errors indicating a model is not found in the active live catalog (including "invalid model", "does not exist", "no longer available") are classified as `ban-model` (PERMANENT) instead of `cooldown-model` (TRANSIENT), preventing repeated attempts on unavailable models.
- **Real-time Dashboard**: PWA-enabled interface for monitoring metrics, logs, provider health, and bandit rankings.
- **Comprehensive Data Export**: New "📋 Copia Tutti" button in the Unified History panel allows exporting all dashboard data (metrics, models, providers, logs, training status, and unified history) in structured TSV format for analysis and reporting.
- **Quick Action Reset**: "🗑️ Reset All Stats & Logs" button in the Quick Actions bar for resetting all counters, punishment events, and request history.
- **Toast Feedback**: All reset buttons execute immediately with centered toast notifications providing feedback (no confirmation dialogs).

### v0.53.54 - 2026-12-09

#### Fixed
- **Dashboard**: Standardized Quick Actions bar across all dashboard tabs to be pinned at the bottom aligned with the Floating Action Button (FOB), matching the Live Logs tab layout without requiring scrolling

### v0.53.53 - 2026-12-08

#### Fixed
- **Dashboard Structure**: Corrected unclosed `tab-scripts` container tag and cleaned up residual duplicate Quick Action action bars across tabs (Performance, Capabilities, Scripts) in `public/dashboard.html`, ensuring all 10 tab containers are properly balanced first-level sibling elements in the DOM

### v0.53.52 - 2026-12-08

#### Changed
- **Dashboard**: Moved quick action bar from top to bottom of all dashboard tabs for consistent placement with Logs tab layout; added missing quick action bar in Train tab

### v0.53.51 - 2026-12-08

#### Added
- **Dashboard**: Added quick action bar at the bottom of all dashboard tabs (Logs, Models, Train, Modes, Providers, Scripts, Performance, Capabilities, Security, Consideration) for consistent access to Start Daemon, Stop Daemon, Log Training, Restart & Refresh, Reset All Stats & Logs, and Mode: Prod actions

#### Fixed
- **public/dashboard.html**: Fixed authentication error "providers.map is not a function" by replacing `fetch()` calls with `apiFetch()` in switchTab() for performance/capabilities tabs and renderPerformanceTab(), renderCapabilitiesTab(), renderSecurityTab() functions to include the `x-api-token` header in all API requests

### v0.53.50 - 2026-12-08

#### Fixed
- **bandit.mjs**: Fixed SQL error "Too few parameter values were provided" in `getSecurityStats()` by passing `now` timestamp to `stmt.get()` for the `cooldown_until > ?` query parameter
- **scripts/add-columns-migrations.sql**: Fixed SQLite compatibility by removing unsupported `IF NOT EXISTS` clause from `ALTER TABLE ADD COLUMN` statements
- **Database**: Added `needs_attention` column to `models` table to support Security tab functionality

### v0.53.49 - 2026-12-07

#### Added
- **API Endpoints**: Added `/v1/dashboard/security` endpoint for dashboard Security tab
- **bandit.mjs**: Added `getSecurityStats()` method to return cooldown_count, banned_count, and attention_count for the Security tab

#### Fixed
- **public/dashboard.html**: Fixed `currentTab is not defined` error in `renderTrainAll()` function by properly initializing the variable in `switchTab()`
- **public/dashboard.html**: Changed `console.error` to `console.debug` for AbortError handling in `fetchActive()` - AbortError is expected behavior when switching dashboard tabs and should not be logged as errors
- **bandit.mjs**: Fixed HTTP 500 error in `/v1/models?source=train` endpoint by adding missing SQL column replacements (`total_latency`, `avg_latency`, `success_rate`) when querying `models_train` table
- **bandit.mjs**: Added `0 AS total_latency`, `0 AS avg_latency`, and `1.0 AS success_rate` defaults for train source queries since `models_train` table lacks these columns

### v0.53.48 - 2026-12-07

#### Added
- **API Endpoints**: Added `/v1/models/performance` and `/v1/models/capabilities` endpoints for dashboard Performance and Capabilities tabs
- **bandit.mjs**: Added `getModelsPerformance()` method to return models with UCB1 scores and performance metrics for the Performance tab
- **bandit.mjs**: Added `getModelsCapabilities()` method to return models with their capabilities (image_generation, vision, function_calling, reasoning, web_search) and supported modes
- **bandit.mjs**: Added `_detectModelMode()` helper method to detect model mode based on naming patterns

#### Fixed
- **config/bandit.json**: Fixed 404 pattern to match exact status 404 only (was matching "not found" strings too broadly)
- **config/bandit.json**: Reduced cooldown for upstream-error (502/503/504) from 60000ms to 60000ms for better transient error handling
- **Pattern order**: Ensured Playwright/Cloudflare 502/503 patterns precede generic 5xx patterns for correct classification

### v0.53.47 - 2026-12-07

#### Fixed
- **System Recovery**: Complete system recovery from critical failure state with all models punished
- **scripts/reset-all.mjs**: Added comprehensive system reset script for database cleanup, ban removal, and provider state recovery
- **bandit.mjs**: Added missing SQL parameter handling to prevent constraint violations in punishment queries
- **Database**: Fixed missing SQL parameters in punishment_events queries to prevent constraint errors

### v0.53.46 - 2026-12-07

#### Performance
- **bandit.mjs**: Eliminated N+1 query pattern in `filterModels()` by pre-loading provider history info into a Map for O(1) lookup instead of N separate database queries
- **bandit.mjs**: Added global pre-compiled regex constants (`THINKING_MODEL_PATTERN`, `NON_CHAT_MODEL_PATTERN`, `IMAGE_GEN_MODEL_PATTERN`, `AUDIO_MODEL_PATTERN`, `NON_CHAT_TOKEN_PATTERN`) for efficient model filtering
- **bandit.mjs**: Updated `selectModel()` to use `_getStmt()` for all SQL queries including `catalog_models`, `db_models`, and the provider history UPDATE statement

#### Fixed
- **request-tracker.mjs**: Replaced Array.shift() with FastCircularBuffer (RecentRequestBuffer class) for O(1) push and expiration operations instead of O(n)
- **bandit.mjs**: Completed `close()` method with proper cleanup of all caches (`_stmtCache`, `_regexCache`, `_lastReward`, `_rankCache`, `_summaryCache`) and database connection closure

### v0.53.45 - 2026-12-07

#### Performance
- **bandit.mjs**: Added `_getStmt()` method for SQL prepared statement caching, reducing database query planning overhead for repeated queries in `getModelsSummary()`, `getModels()`, and `getProviders()`
- **bandit.mjs**: Updated `getModelsSummary()` to use statement cache with dynamic keys based on source and configuration flags (excludePaid, onlyFree, excludeThinking)
- **bandit.mjs**: Updated `getModels()` to use statement cache with keys based on filter parameters
- **bandit.mjs**: Updated `getProviders()` to use statement cache for its fixed query

### v0.53.43 - 2026-12-06

#### Performance
- **events.mjs**: Replaced Array with custom FastCircularBuffer implementation for O(1) event history operations
- **request-tracker.mjs**: Replaced Array with FastCircularBuffer for recent requests tracking, O(1) push and expiration operations
- **request-tracker.mjs**: Restored Array-based implementation with shift() operations (tests failed with O(1) index optimization)
- **stats-aggregator.mjs**: Replaced Array with FastCircularBuffer for event history, O(1) push operations
- **index.mjs**: Pre-compiled regex patterns (`NON_CHAT_FALLBACK_PATTERN`, `IMAGE_MODEL_FALLBACK_PATTERN`) at module level to avoid repeated RegExp construction in fallback loop
- **index.mjs**: Optimized affinity model count queries to single UNION ALL query instead of two separate COUNT queries

#### Changed
- **events.mjs**: Refactored event buffer from simple Array to optimized circular buffer implementation
- **request-tracker.mjs**: Refactored recent requests buffer from Array.shift() to FastCircularBuffer with O(1) operations
- **stats-aggregator.mjs**: Refactored event history from Array.unshift() to FastCircularBuffer with O(1) push

#### Additional Optimizations
- **provider-quota.mjs**: Added `_getTableSchema()` method with 60-second TTL cache for SQLite pragma table_info calls, reducing database metadata queries
- **bandit.mjs**: Added `_getCachedRegex()` method with LRU cache (max 100 entries) for error classification regex patterns, with automatic eviction to prevent memory leaks

### v0.53.42 - 2026-12-06

#### Performance
- **bandit.mjs**: Added 30-second cache for `getModelsSummary()` results, reducing database query load for repeated calls with the same source parameter
- **bandit.mjs**: Implemented global regex cache in `classifyError()` function, pre-compiling and reusing regex patterns to avoid repeated RegExp object construction on each error classification

#### Fixed
- Added statement cache infrastructure (`_stmtCache`, `_regexCache`) in constructor for future SQL statement reuse optimization

### v0.53.41 - 2026-12-06

#### Fixed
- **train-daemon.mjs**: fixed 404 error handling to align with `config/bandit.json` — 404 errors are now treated as transient errors with 2-minute cooldown instead of permanent bans, preventing unintended model bans when catalog sync fails or temporarily unavailable models return 404 during training

### v0.53.38 - 2026-12-05

#### Fixed
- **index.mjs**: removed `process.exit(1)` from `uncaughtException` handler — a single unhandled exception in a request no longer kills the entire proxy server, preventing `ERR_CONNECTION_REFUSED` on dashboard refresh
- **restart-safe.sh**: complete rewrite to bypass systemd entirely and restart Node.js process directly via `nohup` — prevents systemd from killing the script with SIGKILL and eliminates port 8080 conflicts caused by dashboard refresh

### v0.53.36 - 2026-12-04

#### Fixed
- **bandit.mjs**: removed debug timeout in getMetrics() and exception handler for cleaner error handling
- **train-daemon.mjs**: improved timeout logging to include actual shutdown reason

### v0.53.35 - 2026-12-03

#### Changed
- **Dashboard**: Updated "Restart & Refresh" quick action to close browser tab and open PWA/dashboard in new tab after service restart (instead of simple location.reload), providing a clean PWA refresh experience

#### v0.53.34 - 2026-12-03

#### Changed
- **Error Classification**: Improved error classification patterns for model-not-found errors in `config/bandit.json`. Added specific transient pattern for "Model not found in active live catalog" with 5-minute cooldown, added permanent pattern for "catalog mismatch" errors with 24-hour ban. Adjusted `consecutiveCriticalFailuresForBan` threshold from 7 to 5 to align with 5-strike system for critical failures (403, 429).

### v0.53.33 - 2026-11-30

#### Fixed
- **WebSocket Server Initialization**: Moved WebSocket server initialization outside `server.listen()` callback to correct indentation and prevent duplicate event handler registration
- **Startup Log Order**: Moved startup log after all imports for proper logging sequence

#### Added
- **Event Buffer Initialization**: Added `initializeEventBuffer(bandit)` call at startup to pre-populate event buffer from database for dashboard display

### v0.53.32 - 2026-11-29

#### Added
- **WebSocket Reconnect Logic**: Added exponential backoff reconnect for punishment events with max 5 attempts (3s → 6s → 12s → 24s → 48s, max 15min)
- **Token Validation**: Enhanced `authHeaders()` with token sanitization (alphanumeric + dash/underscore/dot, max 512 chars) and protection against header injection
- **Accessibility**: Added ARIA labels for punishment events table (`role="row"`, `aria-label` per colonne) for screen reader support
- **Duplicate Prevention**: Added duplicate event detection in WebSocket punishment handler to prevent race conditions

#### Changed
- **Dynamic Polling**: Optimized script output polling with AbortController for clean request cancellation and adaptive intervals
- **Token Refresh**: Added `refreshToken()` helper function for token re-validation from multiple sources

### v0.53.31 - 2026-11-29

#### Fixed
- **Debug Statements**: Removed debug console.log statements and replaced with structured logger calls (slogInfo/slogWarn/slogError)
- **Token Validation**: Unified token validation logic into a single `validateToken()` function for DASHBOARD_TOKEN and OMNIROUTE_API_KEY handling
- **Database Query Optimization**: Optimized fallback model catalog queries by consolidating 3 separate SELECT statements into a single indexed query with in-memory caching, reducing N+1 query pattern
- **Code Style**: Corrected indentation in spawn callback function (8 spaces to 6 spaces for consistency)

#### Changed
- **Refactored Query Pattern**: Consolidated catalog queries for fallback models using a single prepared statement with IN clause and Map-based caching

### v0.53.30 - 2026-11-29

#### Added
- **Database Indexes**: Added performance indexes for `models` and `provider_history` tables: `idx_models_consecutive_critical_failures`, `idx_models_is_paid`, `idx_models_provider_paid`, `idx_provider_history_needs_attention`
- **Schema Consolidation**: Added missing columns (`attention_timestamp`, `group_free_failures`, `group_paid_failures`, `group_free_cooldown_until`, `group_paid_cooldown_until`) to `provider_history` table definition in `_initDB()` for cleaner schema initialization without migrations

#### Changed
- **Database Schema**: Consolidated provider_history table columns into initial schema definition, eliminating future migrations for group punishment columns

### v0.53.29 - 2026-11-26
- **Fixed**: `quickAction()` and `executeScript()` now set `isRestartInProgress = true` before executing restart scripts, silencing all background pollers to prevent `ERR_CONNECTION_REFUSED` flood during backend restart
- **Fixed**: `quickAction()` and `executeScript()` catch blocks now call `reloadAfterRestart()` when a restart script encounters a connection error (backend already down), ensuring the page reloads even when the initial fetch fails

### v0.53.28 - 2026-11-26
- **Fixed**: `resetAllStatsAndLogs()` now also resets top model statistics via `POST /v1/reset/top-model` — previously only counters, history, and unified history were reset
- **Fixed**: `pollScriptOutput()` now detects connection-refused errors during restart and stops polling so `reloadAfterRestart()` can execute — previously the page was stuck in an infinite `ERR_CONNECTION_REFUSED` loop
- **Fixed**: `reloadAfterRestart()` now detects PWA standalone mode and unregisters the service worker before reload for a clean PWA restart
- **Fixed**: Cascade fix for provider misconfiguration — when >= 80% of a provider's models are in cooldown with `provider-misconfigured`, applies `cooldown-provider` instead of per-model `cooldown-model`
- **Fixed**: Group failure counter now only increments for critical failures — transient errors no longer trigger group punishment
- **Fixed**: 403 key-limit pattern now requires specific phrases instead of bare `status === 403`
- **Changed**: Increased group punishment thresholds (`freeGroupThreshold`: 7→15, `paidGroupThreshold`: 5→10)

### v0.53.26 - 2026-11-25
- **Fixed**: Unified history now renders `punishmentEvents` from `/v1/active` — historical punishment events were previously ignored, leaving the unified table empty until new WebSocket events arrived
- **Fixed**: Cascade guard now skips punishment for `model_permanent_ban` and `provider_permanent_ban`, preventing cascade punishment storms across provider groups
- **Fixed**: HTTP 410 (end-of-life) model shutdown handling — EOL models are excluded from retries and return 410 to the client immediately

### v0.53.25 - 2026-11-25
- **Fixed**: `provider-misconfigured` errors (Playwright, ENOENT, transport not configured) now classify as `cooldown-model` (60s, scope model) instead of `cooldown-provider` (30min, scope provider), preventing a single model's misconfiguration from nuking the entire provider pool
- **Fixed**: `devin_agentic_error` / `Historical tool_use references undeclared tool` split from `unsupported_image_block` permanent pattern — tool-capability errors now treated as transient `cooldown-model` (60s) instead of permanent `ban-model`

### v0.53.24 - 2026-11-25
- **Fixed**: Removed `"status": 400` from model-not-found transient error pattern in `config/bandit.json` so that hardcoded classification in `_classifyError()` can properly distinguish between catalog mismatch (permanent ban) and generic model-not-found (transient cooldown)
- **Fixed**: `_classifyError()` now correctly classifies specific catalog mismatch messages (`catalog mismatch`, `active live catalog empty`, `no models available`) as `ban-model` (PERMANENT) while generic model-not-found errors fall through to `cooldown-model` (TRANSIENT) with 300s cooldown
- **Fixed**: `_isCriticalFailure()` updated with same logic to keep 5-strike counter consistent with ban classification
- **Test**: Updated `model-not-found-classification.test.js` to reflect critical vs transient model-not-found error handling

### v0.53.23-patch - 2026-11-25
- **Fixed**: Reset operations now fully sync catalog from OmniRoute after clearing provider_history, preventing "already_tried" model rejection after restart/reset
- **Fixed**: `refresh_dashboard()` in restart-safe.sh now properly detects and activates existing PWA window (title contains "OmniRoute Bandit Dashboard" or "Bandit Dashboard") before attempting to send F5 refresh
- **Fixed**: `fetchAndSyncModels()` now bypasses `_sanitizeModelId()` catalog-existence check during sync to prevent "chicken-and-egg" bug where catalog was emptied before validation, resulting in 0 models inserted despite 1030+ models retrieved from OmniRoute

### v0.53.22 Definitive Restart & Refresh
- **Definitive F5 Refresh**: Improved `reloadAfterRestart()` with retry logic (3 attempts with increasing delays) and better health check handling to ensure the dashboard is definitively reloaded with F5 after service restart
- **Enhanced Script Refresh**: `refresh_dashboard()` in restart-safe.sh now tries `chromium-browser` before `google-chrome`, uses proper `wmctrl -i` flag for window ID activation, and improves window detection patterns for PWA windows

### v0.53.21 Group Punishment & Free Model Recognition
- **Group Punishment**: Added threshold-based group-level punishment for free/paid model pools. When a model fails below the configured threshold (free: 5, paid: 3), only the individual model is punished. When failures exceed the threshold, the entire free or paid pool is punished with exponential backoff cooldowns (cooldown multiplier: 2.0, escalation step: 24h).
- **Group Cooldowns**: New database columns (`group_free_failures`, `group_paid_failures`, `group_free_cooldown_until`, `group_paid_cooldown_until`) track group-level punishment state; new methods `_getGroupCooldownMs()`, `_getGroupFreeCooldownMs()`, `_getGroupPaidCooldownMs()` compute escalating cooldowns.
- **Free Model Recognition**: Enhanced `isFreeModel()` with multiple naming patterns (`:free`, `-free`, `free-`, `free:`, `gratis`, `no-cost`, `trial`, `community`, `lite`, `basic`, `starter`, `hobby`, `dev`, `sandbox`, `test`, `demo`, `preview`, `beta`, `alpha`, `experimental`, `open`, `public`, `unlimited`) and provider-specific indicators (OpenRouter `is_free` flag, provider free tiers).
- **Improved Continuity**: Adjusted punishment thresholds (`consecutiveCriticalFailuresForBan: 5`, `circuitBreakerThreshold: 3`, `circuitBreakerCooldownMs: 120000`, `maxTotalFailuresBeforePermanentBan: 10`) to ensure smooth operation with 1000+ models and ~20 providers while maintaining coding agent continuity.

### v0.53.20 Bug Fixes & Improvements
- **Fixed `_sanitizeModelId()`**: Now returns null when model ID not found in catalog, preventing "model='b'" errors in logs and queries.
- **Fixed variable reference bug**: Removed premature `model` usage before assignment in timeout calculation (line 2157).
- **Exponential backoff for rate limit 413**: Added tracking columns `tpm_exceeded_count` and `tpm_last_exceeded` to database; cooldown increases progressively (30s → 1min → 2min → 4min → 8min → 16min → 32min → 64min → 128min → 256min).
- **Cache invalidation**: Added `invalidateRankCache()` method to clear rank cache when model state changes.
- **403 error classification**: Added specific pattern for "access denied", "permission denied", "forbidden", "insufficient permissions", "not authorized" with 60s cooldown.
- **Dynamic timeout**: Timeout now uses `UPSTREAM_TIMEOUT_MS` environment variable as base value instead of hardcoded 60000ms.
- **Enhanced fallback scoring**: `scoreFallbackModel()` now includes provider health metrics (fails, cooldown, needs_attention) in scoring calculation.

### v0.53.19 Top Model Reset API
- **Top Model Reset endpoint**: New `POST /v1/reset/top-model` endpoint allows resetting the top model (model with the highest average reward). Added `getTopModelId()` method that returns the model with highest `sum_reward / N` ratio (with `N >= 1`) among available models, and `resetTopModel()` method that resets the top model's statistics and clears provider attention flags.

### v0.53.17 Training Daemon & Debug Enhancements
- **Timeout tracking with exponential backoff**: Added `timeoutTrackingByProvider` and `retryAttemptsByProvider` objects for provider-level timeout monitoring. The `getProviderBackoffMs()` function implements exponential backoff (30s → 2min → 5min → 15min → 30min → 1hr → 2hr → 6hr → 12hr → permanent).
- **Abort/timeout logging**: New `logAbortInfo()` function provides structured logging for abort/timeout events in the training daemon.
- **Training daemon improvements**: Enhanced `testModel()` with timeout counter reset on success and better handling of timeout vs manual abort scenarios.
- **Model prefetch initialization**: Added `initializePrefetch()` import from `model-prefetch.mjs` for improved model loading.
- **Debug API endpoints**: New endpoints added: `/v1/debug/reset-model/:id`, `/v1/debug/reset-history`, `/v1/debug/providers` (with filters), `/v1/debug/models` (with filters).
- **Detailed log level**: Added new `detailed` log level (level 50) for detailed punishment/debug logging.
- **Request tracker timeout cleanup**: Added `MAX_TIMEOUT_MS = 60000` and improved `pushRecent()` to remove expired entries from the ring buffer.
- **Recent requests buffer**: Reduced `MAX_RECENT_REQUESTS` from 100 to 50.

### v0.53.16 Database Schema Alignment
- **Schema initialization fix**: Extended `_initDB()` schema to include all columns required by the test suite, ensuring test independence from migration scripts. Added 14 new columns to `provider_history` table (circuit_breaker_until, cooldown_until, needs_attention, attention_reason, attention_message, consecutive_failures, last_success_time, rpm_limit, rpd_limit, calls_last_minute, calls_minute_started, calls_today, calls_today_date, quota_resets_at) and 1 column to `models` table (dynamic_max_tokens).
- **Syntax fix in `_migrateDB()`**: Resolved missing closing brace `}` for `if (!hasConsecutiveCriticalFailures)` block and removed duplicate code that was causing potential runtime errors.

### v0.53.15 Dashboard Data Export
- **Error Classification**: Distinguishes between transient (retryable) and permanent errors via configurable patterns.
- **Training Mode**: Supports isolated training datasets to refine model rankings before production use.

## 🛠 Architecture

The proxy sits between the client and multiple LLM providers. It manages a local SQLite database to track model failures, success rates, and cooldowns.

- **Bandit Core**: Implements the UCB1 logic and manages the state of the `models` table.
- **Punishment Engine**: Monitors response status codes and applies cooldowns/bans.
- **Proxy Layer**: Handles HTTP requests, token estimation, and provider-specific API calls.
- **Event System**: Streams real-time punishment and status events to the dashboard via WebSockets.

### v0.53.14 Logging & Training Tuning
- **Cooldown comment fix**: Corrected `_getModelCooldownMs` comment to match the actual cooldown array (30s → 2min → 5min → 15min → 30min → 1hr → 2hr → 6hr → 12hr → permanent at 10+ failures).
- **Degradation threshold**: Increased `degradationThreshold` from 3 to 5 in `config/bandit.json` to prevent premature degradation on transient 5xx errors.
- **Training daemon env vars**: Added `TRAIN_MAX_TIMEOUT_SKIP` (default: 3) and `TRAIN_MAX_FAIL_SKIP` (default: 5) to configure provider skip thresholds during training cycles.
- **Log level control**: Added `LOG_LEVEL` env var (alias of `STRUCTURED_LOG_LEVEL`) accepting `debug|info|warn|error` to control the minimum log level emitted by the structured logger.

### v0.53.13 Unified History Reset & Config State Fix
- **Config state cascade fix**: Generic 502/503/504 errors are now classified as `cooldown-model` with `upstream-error` reason (TRANSIENT) instead of `provider-misconfigured` (PERMANENT). This prevents the cascade where all models of a provider were incorrectly pushed into "config" state.
- **Cooldown-model punishment refinement**: Regular cooldowns no longer set `needs_attention = 1` on provider_history. Config state is now only triggered by genuine user-intervention errors (auth-expired, anti-abuse, safeWrite-init-error).
- **Unified history reset**: New `resetUnifiedHistory()` method and `POST /v1/reset/history` endpoint to clear stuck punishment events and old request logs. Dashboard now has a "🗑️ Reset" button in the Unified History panel.
- **Log denylist fix**: Removed `PROXY` from default log denylist so real proxy access logs reach the dashboard Logs tab. Added runtime override via `LOG_BUFFER_DENYLIST` env var.
- **Dashboard responsiveness**: Increased polling intervals (main loop 1s→2s, fetchLogs/fetchActive/fetchConsideration 5s→10s) and added `requestIdleCallback` for DOM updates to keep UI responsive during polling.
- **Activity buffer**: Increased `recentRequests` RingBuffer from 5 to 50 entries for better activity visibility when idle.

### v0.53.12-0.53.11 Client Disconnect Handling
- **HTTP 499 status code**: Added proper handling for client disconnect during request processing. When a client disconnects (status 499), the proxy now returns a structured error response instead of crashing or leaving the request hanging.

### v0.53.10 Cascade Ban Prevention & Timeout Increase
- **5-strike paid-group-ban isolation**: The 5-strike rule for paid models now sets only `needs_attention = 1` on `provider_history` (not `permanent = 1`), isolating the ban to the individual model and preventing cascade bans across the entire provider group.
- **Permanent ban escalation isolation**: When a model escalates to permanent ban via `totalFailures`, the provider is now flagged with `needs_attention = 1` only (not `permanent = 1`), preventing provider-wide cascade bans.
- **Model-not-found classification refinement**: Removed `"not found"` from the model-not-found pattern — a 404 status alone no longer triggers a permanent ban; such errors fall through to transient classifications (cooldown-model).
- **403 key-limit-exceeded pattern fix**: Removed `"403|"` from the permanent error pattern for key-limit-exceeded — a bare 403 status is no longer a trigger for permanent `ban-provider`; the pattern now requires specific phrases (lifetime limit, total limit, never resets, etc.).
- **Upstream timeout increase**: Default `UPSTREAM_TIMEOUT_MS` increased from 20,000ms to 60,000ms to accommodate slower models (e.g., `qwen3-coder-next`).
- **Restart script `--no-refresh` flag**: New `--no-refresh` / `-n` option for `restart-safe.sh` to skip the automatic dashboard refresh.
- **Improved dashboard refresh**: `restart-safe.sh` now uses `wmctrl`/`xdotool`/`xdg-open` for a true browser refresh (F5 key press) instead of a simple `curl` call.

## 📊 API Endpoints

- `POST /v1/chat/completions`: The main proxy endpoint.
- `GET /v1/stats`: Returns aggregated bandit metrics.
- `GET /v1/models`: Returns current model rankings and status.
- `GET /v1/logs`: Retrieves proxy activity logs.

## 🧪 Testing

The project includes a comprehensive test suite covering the bandit logic and punishment system.

```bash
npm test
```

## 📜 License

Distributed under the MIT License. See `LICENSE` for more information.

## 🚀 Quick Start

1. Clone the repository.
2. Install dependencies:
   ```bash
   npm install
   ```
3. Configure your environment:
   ```bash
   cp .env.example .env
   # Edit .env with your provider keys
   ```
4. Start the service:
   ```bash
   npm start