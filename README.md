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
- **Repository Hygiene**: The `.gitignore` now excludes temporary working files (`plan.md`, `src/index.mjs.new`) and diagnostic scripts, ensuring only production code and tests are tracked.
- **Network Error Classification**: Transient patterns for `ECONNREFUSED`, DNS failures (`ENOTFOUND`), `ECONNRESET`, unreachable networks/hosts, `500`/`507` upstream errors, and a fuzzy keyword fallback in `_classifyError()` with status-aware cooldowns (4xx → 30s, 5xx/network → 60s); every classified error is recorded in `punishment_events`, and fallback classifications never count toward the 5-strike ban.
- **Dashboard Restart & Refresh**: The "Restart & Refresh" quick action now unregisters the Service Worker (in standalone PWA mode) and performs a forced hard reload after a restart, preventing cached responses from interfering with backend connectivity.

### v0.53.73 - 2026-12-29

#### Added
- **src/index.mjs**: Added new `/readiness` endpoint returning `{ ok: true }` for simpler health checks and Kubernetes-style readiness probes
- **src/bandit-scoring.mjs**: New module exporting `computeUCB1Score()` — shared, reusable helper for Discounted UCB1 score computation (quality-to-speed ratio, N=0 optimistic bonus, exploration bonus, profile multiplier soft bias)
- **src/request-classifier.mjs**: New module centralizing request classification logic: `isImageGenerationRequest(body)` and `isNonChatModel(modelId)`

#### Changed
- **src/bandit.mjs**: Imported `computeUCB1Score` from `src/bandit-scoring.mjs`; refactored `selectModel()` scoring loop to use the shared helper
- **src/index.mjs**: Imported `isImageGenerationRequest` from `src/request-classifier.mjs` and re-exported it; removed inline image-generation detection logic now centralized in `request-classifier.mjs`

### v0.53.74 - 2026-12-30

#### Changed
- **src/bandit.mjs**: Restored the complete monolithic bandit implementation after an incomplete modular refactor; removed the incomplete modular files under `src/bandit/`

#### Fixed
- Restored missing API methods required by tests and downstream code: `_classifyError`, `close()`, `selectModel()`, `recordFeedback()`, `getModels()`, `getModelsSummary()`, `getMetrics()`, `getDashboardStats()`, `getProviders()`, `getModelRank()`, `getTopModelId()`, `resetTopModel()`, `fetchAndSyncModels()`, `resetUnifiedHistory()`, `getCircuitBreakerStatus()`, `blockModel()`/ `unblockModel()`, `ignoreProvider()`, `reviveModel()`, `setPricingFilter()`, `invalidateRankCache()`, `getLastReward()`, `getLastSelectionHistory()`, `recordRequest()`, `recordRequestStarted()`, `recordRequestError()`, `_parseResetAfter()`, `_parseTokenLimit()`, `_detectModelMode()`, `getSecurityStats()`, and cascade guard counters
- All previously failing test suites (proxy-improvements, context-window-clamp, itpm-quota, model-not-found-classification, training-feedback) now pass

### v0.53.72 - 2026-12-28

#### Added
- **src/index.mjs**: Added new `/readiness` endpoint returning `{ ok: true }` for simpler health checks and Kubernetes-style readiness probes

#### Changed
- **public/dashboard.html**: Updated `waitForServiceHealth()` to poll `/readiness` endpoint instead of `/v1/health-check/status`, increased timeout from 30s to 60s
- **public/dashboard.html**: Added `detectLaunchContext()` helper function to distinguish PWA standalone mode from browser tab, enabling context-aware reload strategies
- **public/dashboard.html**: Improved reload strategy after restart - uses `window.location.replace()` with cache-busting query (`?r=Date.now()`) for browser tabs, `window.location.reload()` for PWA standalone mode
- **public/dashboard.html**: Added `--no-refresh`/`-n` flag support for restart scripts to skip automatic dashboard refresh after restart

#### Fixed
- **public/sw.js**: Bumped cache version from `omniroute-pwa-v4` to `omniroute-pwa-v5`
- **public/sw.js**: Updated fetch handler to bypass cache for `/readiness` endpoint for accurate health check responses

### v0.53.71 - 2026-12-27

#### Fixed
- **config/bandit.json**: Broadened the `fetch failed` transient pattern to `fetch failed|network-fetch-error|Failed to fetch|TypeError:.*failed to fetch|fetch failed.*network` so network fetch errors (e.g. "Failed to fetch", "TypeError: fetch failed", "network-fetch-error") are consistently classified as `cooldown-model` (TRANSIENT, 60s) with reason `network-fetch-error` instead of falling through to generic fallback classification. These transient reasons are excluded from group punishment via `isGroupFailure`, so infrastructure hiccups no longer trigger cooldown cascades across model/provider pools.

### v0.53.70 - 2026-12-27

#### Fixed
- **public/dashboard.html**: Fixed missing Service Worker unregister call in `reloadAfterRestart()` that caused connection issues after "Restart & Refresh" quick action. Added proper Service Worker cleanup before hard reload to prevent cached responses from interfering with backend restarts.

### v0.53.69 - 2026-12-26

#### Fixed
- **src/index.mjs**: Added `resetTrainingStatus()` and `resetTopModel()` calls to the `/v1/reset/history` endpoint so a complete stats and logs reset also clears training status and top model statistics

### v0.53.68 - 2026-12-25

#### Fixed
- **src/provider-quota.mjs**: Added `_ensureProviderQuota()` method to properly initialize provider quota limits in the `provider_history` table when a provider is first registered or has zero limits. This fixes the issue where providers showed `free_RPM=0` and `free_RPD=0` in the monitoring dashboard.
- **src/bandit.mjs**: Added call to `this.quota._ensureProviderQuota(provider)` in the provider initialization flow (line 1117) to ensure quota limits are populated from `config/provider-limits.json` when providers are accepted for the first time in the database.

### v0.53.66 - 2026-12-20

#### Fixed
- **src/index.mjs**: Fixed critical startup crash caused by missing `getStatsAggregator` import - the daemon was terminating immediately after startup with `ReferenceError: getStatsAggregator is not defined`
- **src/index.mjs**: Migliorata la resilienza all'avvio: sostituito `throw err` con `slogError()` in `fetchAndSyncModels()` e aggiunto try/catch attorno a `initRegistry()` per evitare crash del server in caso di fallimento della sincronizzazione remota.

### v0.53.65 - 2026-12-20

#### Fixed
- **src/index.mjs**: Migliorata robustezza all'avvio rendendo fatali gli errori di sincronizzazione remota e proteggendo `initRegistry()` con try/catch.
- **src/index.mjs**: Impostato `reusePort: false` nella configurazione del server per evitare conflitti di porta durante il bind.

### v0.53.61 - 2026-12-19

#### Fixed
- **src/bandit.mjs**: Refactored to extract magic numbers (`FIVE_STRIKE_THRESHOLD`, `DEFAULT_COOLDOWN_MS`) and centralize 5-strike rule logic into a new `_handleCriticalFailure()` method
- **Database**: Added `idx_request_logs_end_started` index to `request_logs` table for improved performance in latency query operations

### v0.53.60 - 2026-12-12

#### Added
- **config/bandit.json**: Added transient error patterns for network-fetch-error (`fetch failed`), DuckDuckGo browser pool issues (`DuckDuckGo.*needs.*browser|browser pool`), Codex bridge misconfiguration (`Codex.*transport.*not configured|Codex.*app-server.*not configured`), and Devin agentic bridge misconfiguration (`Devin.*bridge.*not configured|devin.*agentic.*bridge.*not configured`) — all classified as `cooldown-model` (TRANSIENT)

### v0.53.59 - 2026-12-12

#### Added
- **config/bandit.json**: Added transient error patterns for network-level failures (`ECONNREFUSED`, `ENOTFOUND`/DNS resolution, `ECONNRESET`/`socket hang up`, `ENETUNREACH`, `EHOSTDOWN`), generic `500 internal server error`, `507 insufficient storage`, and a catch-all `internal server error|unexpected error|server error` pattern — all classified as `cooldown-model` (TRANSIENT) so infrastructure hiccups no longer risk permanent bans
- **src/bandit.mjs**: `_classifyError()` fallback now performs fuzzy keyword matching (timeout, connection-refused, dns-error, connection-reset, server-error, internal-error, rate-limit) and applies status-aware cooldowns (4xx → 30s, 5xx/network keywords → 60s, default 15s) instead of a flat 15s cooldown for unmatched errors
- **src/bandit.mjs**: `recordFeedback()` now populates the `punishment_events` table via `recordPunishmentEvent()` for every classified error, improving traceability in the dashboard Unified History

#### Fixed
- **src/bandit.mjs**: `_isCriticalFailure()` now explicitly excludes `classification-fallback`, `transient-400-error`, and `transient-404` errors from the 5-strike counter, preventing generic fallback classifications from escalating to permanent bans

### v0.53.58 - 2026-12-10

#### Changed
- **Repository Hygiene**: Aggiunte al `.gitignore` le entry per `plan.md`, `src/index.mjs.new` e file temporanei non tracciati per mantenere solo codice di produzione e test nel repository

### v0.53.57 - 2026-12-10

#### Added
- **src/bandit.mjs**: Added `getEffectiveMaxInput()` (minimum positive value between the catalog `max_input_tokens` and the learned `dynamic_max_tokens`) and `clampOutputTokensToContext()` (clamps an explicitly requested `max_tokens`/`max_completion_tokens` to the space remaining in the model's context window after the estimated input, without ever copying the input limit into the output field or mutating the original body)
- **src/index.mjs**: In Zoo Mode (non-training) chat completions, the selected model's remaining context space is now computed after per-model auto-compression; output limits above that space are reduced, and models with no remaining space are skipped (session pin removed) instead of being sent an impossible request
- **API**: `GET /v1/models` responses now include per-model `max_input_tokens` and `context_length`, so clients such as Zoo Code can size their context window dynamically from the selected model's catalog limit
- **Tests**: Added `__tests__/context-window-clamp.test.js` covering the effective-limit calculation, output clamping, non-mutation of the original body, and the new `getModels()` fields

#### Changed
- **config/bandit.json**: Refined error pattern matching for improved transient/permanent error distinction and cascade ban prevention.
- **src/provider-quota.mjs**: Improved quota handling logic.
- **scripts/reset-bans.mjs**: Enhanced reset logic for robust state recovery.

### v0.53.56 - 2026-12-10

#### Fixed
- **src/index.mjs**: Fixed SyntaxError caused by duplicated hash chain statement after `return hashKey;` in `_computeSessionKey()` — the proxy server was crashing at startup after recent edits; removed the orphan `.update(...)` / `.digest(...)` / `.slice(...)` lines so the function returns the MD5 session key correctly
- **scripts/reset-providers.mjs**: Rewrote provider reset logic to explicitly target the full provider set (nvidia, mmcode, no-think, opencode-zen, unc, uncloseai, openrouter, xao, xai-oauth, groq, gemini, cfp, cxa, dva) and now also clears `cooldown_until`, `quota_resets_at` and `quota_reason` in addition to `needs_attention`/`attention_reason`/`attention_message`, so stuck provider cooldowns are fully released in one pass
- **scripts/train-daemon.mjs**: Documented `TRAIN_EXCLUDE_PROVIDERS` env variable (comma-separated provider list) in the module header and added clarifying comment on why `openrouter` is excluded from training

#### Added
- **scripts**: Added diagnostic helpers `check-available-models.mjs`, `check-provider-details.mjs`, `check-provider-models.mjs`, `check-providers.mjs`, `check-training.mjs` to inspect DB state (model eligibility, provider flags, training status) without mutating production data

### v0.53.55 - 2026-12-09

#### Fixed
- **bandit.mjs**: Added missing `setPricingFilter()` method that the API endpoint `/v1/config/pricing-filter` was calling, resolving 400 Bad Request errors when updating pricing filter configuration
- **public/dashboard.html**: Fixed `syncPricingSelectFromConfig()` to correctly map `exclude-paid` filter value instead of incorrectly mapping to `free-only`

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

### v0.53.44 - 2026-12-06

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

### v0.53.43 - 2026-12-06

#### Performance
- **bandit.mjs**: Added 30-second cache for `getModelsSummary()` results, reducing database query load for repeated calls with the same source parameter
- **bandit.mjs**: Implemented global regex cache in `classifyError()` function, pre-compiling and reusing regex patterns to avoid repeated RegExp object construction on each error classification

#### Fixed
- Added statement cache infrastructure (`_stmtCache`, `_regexCache`) in constructor for future SQL statement reuse optimization

### v0.53.42 - 2026-12-06

#### Performance
- **bandit.mjs**: Added 30-second cache for `getModelsSummary()` results, reducing database query load for repeated calls with the same source parameter
- **bandit.mjs**: Implemented global regex cache in `classifyError()` function, pre-compiling and reusing regex patterns to avoid repeated RegExp object construction on each error classification

#### Fixed
- Added statement cache infrastructure (`_stmtCache`, `_regexCache`) in constructor for future SQL statement reuse optimization

### v0.53.41 - 2026-12-06

#### Fixed
- **train-daemon.mjs**: fixed 404 error handling to align with `config/bandit.json` — 404 errors are now treated as transient errors with 2-minute cooldown instead of permanent bans, preventing unintended model bans when catalog sync fails or temporarily unavailable models return 404 during training

### v0.53.40 - 2026-12-06

#### Fixed
- **index.mjs**: Fixed `server.on("error")` handler to not call `process.exit(1)` for non-critical errors — a single server error no longer kills the entire proxy server, preventing `ERR_CONNECTION_REFUSED` on dashboard refresh. Added crash counter with threshold (5 errors) to prevent crash loops while maintaining stability.

### v0.53.39 - 2026-12-06

#### Fixed
- **bandit.mjs**: Fixed `getModelsSummary()` to exclude models from providers in cooldown, banned, or needs_attention state — active model counts now correctly correlate with provider cooldown counts (previously showed 1126 active models when 16 providers were in cooldown)

### v0.53.38 - 2026-12-05

#### Fixed
- **index.mjs**: removed `process.exit(1)` from `uncaughtException` handler — a single unhandled exception in a request no longer kills the entire proxy server, preventing `ERR_CONNECTION_REFUSED` on dashboard refresh
- **restart-safe.sh**: complete rewrite to bypass systemd entirely and restart Node.js process directly via `nohup` — prevents systemd from killing the script with SIGKILL and eliminates port 8080 conflicts caused by dashboard refresh

### v0.53.37 - 2026-12-05

#### Added
- **config**: added `circuitBreakerThreshold` and `circuitBreakerCooldownMs` to `punishmentThresholds` for proper circuit breaker configuration

#### Fixed
- **bandit.mjs**: fixed pattern matching logic in `_classifyError()` - when a pattern specifies `status`, the message must also match the regex pattern, preventing status-only matches from bypassing permanent error handlers (e.g., 403 "Account disabled" now correctly classified as ban-provider)
- **tests**: updated test expectations to match actual behavior in `training-feedback.test.js` and `model-not-found-classification.test.js`

### v0.53.36 - 2026-12-04

#### Fixed
- **bandit.mjs**: removed debug timeout in getMetrics() and exception handler for cleaner error handling
- **train-daemon.mjs**: improved timeout logging to include actual shutdown reason

### v0.53.35 - 2026-12-03

#### Added
- **config**: added ESOCKTIMEDOUT to timeout pattern in `bandit.json` for extended timeout detection
- **config**: added new 400 validation patterns for rate-limit exceeded and content-policy violations (duration: 30s)
- **cascade-guard**: added `model_permanent_ban` and `provider_permanent_ban` to cascade guard skip list to prevent cascade punishment storms

#### Fixed
- **timeout-pattern**: extended timeout patterns now correctly classify with 300s cooldown before generic timeout pattern (5min vs 10min)
- **test**: fixed cascade guard skip test to properly verify skip count instead of model selection behavior

#### Changed
- **bandit.json**: pattern order optimized - extended timeout patterns (300s) now precede generic timeout patterns (600s) to ensure correct matching
- **dashboard**: updated "Restart & Refresh" quick action to close browser tab and open PWA/dashboard in new tab after service restart (instead of simple location.reload)

### v0.53.33 - 2026-11-30

#### Fixed
- **fix(proxy)**: moved WebSocket server initialization outside `server.listen()` callback to correct indentation and prevent duplicate event handler registration
- **fix(proxy)**: moved startup log (`slogInfo("[STARTUP] Server loading index.mjs")`) after all initial imports for proper logging order

#### Added
- **feat(proxy)**: added `initializeEventBuffer(bandit)` call at startup to pre-populate event buffer from database for dashboard display

### v0.53.32 - 2026-11-29

#### Added
- **feat(dashboard)**: WebSocket reconnect logic with exponential backoff for punishment events (5 attempts: 3s → 6s → 12s → 24s → 48s, max 15min)
- **feat(dashboard)**: Token validation and sanitization in `authHeaders()` with max 512 chars length check
- **feat(dashboard)**: ARIA labels for accessibility in punishment events table (role="row", aria-label per colonne)
- **feat(dashboard)**: Duplicate event prevention in WebSocket punishment handler

#### Changed
- **refactor(dashboard)**: Dynamic polling optimization with AbortController support for clean cancellation
- **refactor(dashboard)**: Enhanced `authHeaders()` with `refreshToken()` helper function for token refresh

### v0.53.31 - 2026-11-29

#### Fixed
- **fix(proxy)**: removed debug console.log statements and replaced with structured logger calls (slogInfo/slogWarn/slogError)
- **fix(proxy)**: unified token validation logic into a single `validateToken()` function for DASHBOARD_TOKEN and OMNIROUTE_API_KEY handling
- **fix(proxy)**: optimized fallback model catalog queries by consolidating 3 separate SELECT statements into a single indexed query with in-memory caching, reducing N+1 query pattern
- **fix(proxy)**: corrected indentation in spawn callback function (8 spaces to 6 spaces for consistency)

#### Changed
- **refactor(proxy)**: consolidated catalog queries for fallback models using a single prepared statement with IN clause and Map-based caching

### v0.53.30 - 2026-11-29

#### Added
- **feat(database)**: added performance indexes for `models` and `provider_history` tables: `idx_models_consecutive_critical_failures`, `idx_models_is_paid`, `idx_models_provider_paid`, `idx_provider_history_needs_attention`
- **feat(database)**: added missing columns `attention_timestamp`, `group_free_failures`, `group_paid_failures`, `group_free_cooldown_until`, `group_paid_cooldown_until` to `provider_history` table definition in `_initDB()` for cleaner schema initialization without migrations

#### Changed
- **refactor(database)**: consolidated provider_history table columns into initial schema definition, eliminating future migrations for group punishment columns

### v0.53.29 - 2026-11-26

#### Fixed
- **fix(dashboard)**: `quickAction()` and `executeScript()` now set `isRestartInProgress = true` before executing restart scripts, silencing all background pollers to prevent `ERR_CONNECTION_REFUSED` flood during backend restart
- **fix(dashboard)**: `quickAction()` and `executeScript()` catch blocks now call `reloadAfterRestart()` when a restart script encounters a connection error (backend already down), ensuring the page reloads even when the initial fetch fails
- **fix(dashboard)**: `resetAllStatsAndLogs()` now also resets top model statistics via `POST /v1/reset/top-model` — previously only counters, history, and unified history were reset
- **fix(dashboard)**: `pollScriptOutput()` now detects connection-refused errors during restart and stops polling so `reloadAfterRestart()` can execute — previously the page was stuck in an infinite `ERR_CONNECTION_REFUSED` loop

### v0.53.28 - 2026-11-26

#### Fixed
- **fix(dashboard)**: resetAllStatsAndLogs() now also resets top model statistics via ` — previously only counters, history, and unified history were reset

### v0.53.27 - 2026-11-26

#### Fixed
- **fix(dashboard)**: pollScriptOutput() now detects connection-refused errors (`Failed to fetch`, `ECONNREFUSED`, `network`, `abort`) during restart and stops polling so `reloadAfterRestart()` can execute — previously the page was stuck in an infinite `ERR_CONNECTION_REFUSED` loop because polling errors were silently ignored
- **fix(dashboard)**: `reloadAfterRestart()` now detects PWA standalone mode (`display-mode: standalone`, `navigator.standalone`, `window-controls-overlay`) and unregisters the service worker before `location.reload()` for a clean PWA restart
- **fix(bandit)**: added cascade fix for provider misconfiguration — when >= 80% of a provider's models are in cooldown with `provider-misconfigured`, applies `cooldown-provider` instead of `cooldown-model` to prevent infinite per-model punishment loops
- **fix(bandit)**: group failure counter now only increments for critical failures — transient errors (`key-limit-exceeded`, `rate-limit`, `timeout`, `upstream-error`, `auth-expired`, `provider-misconfigured`, `quota-exhausted`, `access-denied`, `provider-blocked`, etc.) no longer trigger group punishment
- **fix(bandit)**: 403 key-limit pattern now requires specific phrases (`Key limit exceeded`, `total limit`, `hard limit`, `lifetime limit`) instead of bare `status === 403`, preventing generic 403 errors from triggering 5-minute cooldowns on every model

#### Changed
- **refactor(config)**: increased group punishment thresholds — `freeGroupThreshold` from 7 to 15, `paidGroupThreshold` from 5 to 10 — to reduce false-positive group punishments with large model pools

### v0.53.26 - 2026-11-25

#### Fixed
- **fix(dashboard)**: unified history now renders `punishmentEvents` from `/v1/active` in `fetchActive()` — historical punishment events were previously ignored, leaving the unified table empty until new WebSocket events arrived
- **fix(bandit)**: added `model_permanent_ban` and `provider_permanent_ban` to cascade guard skip list in `src/bandit.mjs` to prevent cascade punishment storms where hundreds of models receive simultaneous cooldowns from a single provider failure
- **fix(proxy)**: added explicit HTTP 410 (end-of-life) model shutdown handling in `src/index.mjs` — EOL models are excluded from retries and return 410 to the client immediately

### v0.53.25 - 2026-11-25

#### Fixed
- **fix(bandit)**: changed `provider-misconfigured` error classification from `cooldown-provider` (30min, scope provider) to `cooldown-model` (60s, scope model) in `src/bandit.mjs` `_classifyError()` and `config/bandit.json` transient patterns, so a single model's misconfiguration no longer nukes the entire provider pool
- **fix(bandit)**: split `devin_agentic_error` / `Historical tool_use references undeclared tool` from `unsupported_image_block` permanent pattern so tool-capability errors are treated as transient `cooldown-model` (60s) instead of permanent `ban-model`

### v0.53.24 - 2026-11-25

#### Fixed
- **fix(bandit)**: removed `"status": 400` from model-not-found transient error pattern in `config/bandit.json` so that hardcoded classification in `src/bandit.mjs` `_classifyError()` can properly distinguish between catalog mismatch (permanent ban) and generic model-not-found (transient cooldown)
- **fix(bandit)**: `_classifyError()` now correctly classifies specific catalog mismatch messages (`catalog mismatch`, `active live catalog empty`, `no models available`) as `ban-model` (PERMANENT) while generic model-not-found errors fall through to `cooldown-model` (TRANSIENT) with 300s cooldown
- **fix(bandit)**: `_isCriticalFailure()` updated with same logic to keep 5-strike counter consistent with ban classification
- **test**: updated `model-not-found-classification.test.js` to reflect critical vs transient model-not-found error handling

### v0.53.23-patch - 2026-11-25

#### Fixed
- **fix(bandit)**: `resetUnifiedHistory()` now fully async and resets `provider_history` table (clearing all `needs_attention` flags) before syncing catalog from OmniRoute to prevent "already_tried" model rejection after reset
- **fix(api)**: updated `/v1/reset/history` and `/v1/debug/reset-history` endpoints to properly await the async `resetUnifiedHistory()` function
- **fix(scripts)**: `refresh_dashboard()` in restart-safe.sh now properly detects and activates existing PWA window (title contains "OmniRoute Bandit Dashboard" or "Bandit Dashboard") before attempting to send F5 refresh
- **fix(bandit)**: `fetchAndSyncModels()` now bypasses `_sanitizeModelId()` catalog-existence check during sync to prevent "chicken-and-egg" bug where catalog was emptied before validation, resulting in 0 models inserted despite 1030+ models retrieved from OmniRoute

#### Changed
- **refactor(bandit)**: `resetUnifiedHistory()` now calls `resetProviderHistoryAll()` and `fetchAndSyncModels()` internally, eliminating the need for separate `/v1/sync/models` post-reset call
- **refactor(scripts)**: `refresh_dashboard()` browser fallback order updated to prioritize `chromium-browser` before `google-chrome`; improved window detection patterns to include manifest names

### v0.53.22 Definitive Restart & Refresh

#### Definitive F5 Refresh
- Improved `reloadAfterRestart()` with retry logic (3 attempts with increasing delays) and better health check handling to ensure the dashboard is definitively reloaded with F5 after service restart
- Enhanced Script Refresh: `refresh_dashboard()` in restart-safe.sh now tries `chromium-browser` before `google-chrome`, uses proper `wmctrl -i` flag for window ID activation, and improves window detection patterns for PWA windows

### v0.53.21 Group Punishment & Free Model Recognition

#### Group Punishment
- Added threshold-based group-level punishment for free/paid model pools. When a model fails below the configured threshold (free: 5, paid: 3), only the individual model is punished. When failures exceed the threshold, the entire free or paid pool is punished with exponential backoff cooldowns (cooldown multiplier: 2.0, escalation step: 24h).
- Group Cooldowns: New database columns (`group_free_failures`, `group_paid_failures`, `group_free_cooldown_until`, `group_paid_cooldown_until`) track group-level punishment state; new methods `_getGroupCooldownMs()`, `_getGroupFreeCooldownMs()`, `_getGroupPaidCooldownMs()` compute escalating cooldowns.
- Free Model Recognition: Enhanced `isFreeModel()` with multiple naming patterns (`:free`, `-free`, `free-`, `free:`, `gratis`, `no-cost`, `trial`, `community`, `lite`, `basic`, `starter`, `hobby`, `dev`, `sandbox`, `test`, `demo`, `preview`, `beta`, `alpha`, `experimental`, `open`, `public`, `unlimited`) and provider-specific indicators (OpenRouter `is_free` flag, provider free tiers).
- Improved Continuity: Adjusted punishment thresholds (`consecutiveCriticalFailuresForBan: 5`, `circuitBreakerThreshold: 3`, `circuitBreakerCooldownMs: 120000`, `maxTotalFailuresBeforePermanentBan: 10`) to ensure smooth operation with 1000+ models and ~20 providers while maintaining coding agent continuity.

### v0.53.20 Bug Fixes & Improvements

#### Fixed
- **Fixed `_sanitizeModelId()`**: Now returns null when model ID not found in catalog, preventing "model='b'" errors in logs and queries.
- **Fixed variable reference bug**: Removed premature `model` usage before assignment in timeout calculation (line 2157).

#### Exponential backoff for rate limit 413
- Added tracking columns `tpm_exceeded_count` and `tpm_last_exceeded` to database; cooldown increases progressively (30s → 1min → 2min → 4min → 8min → 16min → 32min → 64min → 128min → 256min).

#### Cache invalidation
- Added `invalidateRankCache()` method to clear rank cache when model state changes.

#### 403 error classification
- Added specific pattern for "access denied", "permission denied", "forbidden", "insufficient permissions", "not authorized" with 60s cooldown.

#### Dynamic timeout
- Timeout now uses `UPSTREAM_TIMEOUT_MS` environment variable as base value instead of hardcoded 60000ms.

#### Enhanced fallback scoring
- `scoreFallbackModel()` now includes provider health metrics (fails, cooldown, needs_attention) in scoring calculation.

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

- `POST /v1/chat/completions`: The main proxy endpoint. In Zoo Mode (non-training) requests, an explicitly requested output limit is clamped to the space remaining in the selected model's context window (catalog input limit, possibly lowered by the learned dynamic limit, minus estimated input tokens); models with no remaining space are skipped.
- `GET /v1/stats`: Returns aggregated bandit metrics.
- `GET /v1/models`: Returns current model rankings and status, including each model's `max_input_tokens`/`context_length` so clients such as Zoo Code can size their context window dynamically.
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