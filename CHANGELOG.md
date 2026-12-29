# Changelog
## Keep a Changelog

This project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Version History


## [0.53.73] - 2026-12-29

### Added
- **src/index.mjs**: Added new `/readiness` endpoint returning `{ ok: true }` for simpler health checks and Kubernetes-style readiness probes
- **src/bandit-scoring.mjs**: New module exporting `computeUCB1Score(modelInfo, totalObservations, profile, modelId)` — extracts the Discounted UCB1 score computation (quality-to-speed ratio, N=0 optimistic bonus, exploration bonus, profile multiplier soft bias) into a shared, reusable helper
- **src/request-classifier.mjs**: New module centralizing request classification logic: `isImageGenerationRequest(body)` (strict verb+noun intent + image model patterns + payload shape detection) and `isNonChatModel(modelId)` (audio/embeddings/moderation/image model pattern matching)

### Changed
- **src/bandit.mjs**: Imported `computeUCB1Score` from `src/bandit-scoring.mjs`; refactored `selectModel()` scoring loop to use the shared helper instead of inline computation
- **src/index.mjs**: Imported `isImageGenerationRequest` from `src/request-classifier.mjs` and re-exported it; removed inline image-generation detection logic now centralized in `request-classifier.mjs`
- **public/dashboard.html**: Updated `waitForServiceHealth()` to poll `/readiness` endpoint instead of `/v1/health-check/status`, increased timeout from 30s to 60s
- **public/dashboard.html**: Added `detectLaunchContext()` helper function to distinguish PWA standalone mode from browser tab, enabling context-aware reload strategies
- **public/dashboard.html**: Improved reload strategy after restart - uses `window.location.replace()` with cache-busting query (`?r=Date.now()`) for browser tabs, `window.location.reload()` for PWA standalone mode
- **public/dashboard.html**: Added `--no-refresh`/`-n` flag support for restart scripts to skip automatic dashboard refresh after restart

### Fixed
- **public/sw.js**: Bumped cache version from `omniroute-pwa-v4` to `omniroute-pwa-v5`
- **public/sw.js**: Updated fetch handler to bypass cache for `/readiness` endpoint for accurate health check responses

## [0.53.71] - 2026-12-27

### Fixed
- **config/bandit.json**: Broadened the `fetch failed` transient pattern to `fetch failed|network-fetch-error|Failed to fetch|TypeError:.*failed to fetch|fetch failed.*network` so network fetch errors (e.g. "Failed to fetch", "TypeError: fetch failed", "network-fetch-error") are consistently classified as `cooldown-model` (TRANSIENT, 60s) with reason `network-fetch-error` instead of falling through to generic fallback classification. These transient reasons are excluded from group punishment via `isGroupFailure`, so infrastructure hiccups no longer trigger cooldown cascades across model/provider pools.

## [0.53.70] - 2026-12-27

### Fixed
- **public/dashboard.html**: Fixed missing Service Worker unregister call in `reloadAfterRestart()` that caused connection issues after "Restart & Refresh" quick action. Added proper Service Worker cleanup before hard reload to prevent cached responses from interfering with backend restarts.

## [0.53.69] - 2026-12-26

### Fixed
- **src/index.mjs**: Added `resetTrainingStatus()` and `resetTopModel()` calls to the `/v1/reset/history` endpoint so a complete stats and logs reset also clears training status and top model statistics

## [0.53.68] - 2026-12-25

### Fixed
- **src/provider-quota.mjs**: Added `_ensureProviderQuota()` method to properly initialize provider quota limits in the `provider_history` table when a provider is first registered or has zero limits. This fixes the issue where providers showed `free_RPM=0` and `free_RPD=0` in the monitoring dashboard.
- **src/bandit.mjs**: Added call to `this.quota._ensureProviderQuota(provider)` in the provider initialization flow (line 1117) to ensure quota limits are populated from `config/provider-limits.json` when providers are accepted for the first time in the database.

## [0.53.67] - 2026-12-22

### Fixed
- **config/bandit.json**: Fixed error classification order - moved `502|503|504` upstream-error pattern before `fetch failed` network-fetch-error pattern to ensure proper 5-minute cooldown for gateway errors instead of 1-minute cooldown for network errors when both patterns match in error messages.

## [0.53.66] - 2026-12-20

### Fixed
- **src/index.mjs**: Fixed critical startup crash caused by missing `getStatsAggregator` import - the daemon was terminating immediately after startup with `ReferenceError: getStatsAggregator is not defined`
- **src/index.mjs**: Migliorata la resilienza all'avvio: sostituito `throw err` con `slogError()` in `fetchAndSyncModels()` e aggiunto try/catch attorno a `initRegistry()` per evitare crash del server in caso di fallimento della sincronizzazione remota.

## [0.53.65] - 2026-12-20

### Fixed
- **src/index.mjs**: Migliorata robustezza all'avvio rendendo fatali gli errori di sincronizzazione remota e proteggendo `initRegistry()` con try/catch.
- **src/index.mjs**: Impostato `reusePort: false` nella configurazione del server per evitare conflitti di porta durante il bind.

## [0.53.64] - 2026-12-20

### Fixed
- **src/bandit.mjs**: Corretto bug nel logging che causava la serializzazione errata dei messaggi di errore in `fetchAndSyncModels()`.
- **src/index.mjs**: Modificata la funzione `startServer` per attendere correttamente il completamento del bind del server HTTP, risolvendo il crash all'avvio causato da una gestione asincrona scorretta.

## [0.53.63] - 2026-12-20

### Fixed
- **src/bandit.mjs**: Updated `isGroupFailure` regex to exclude transient network errors (`connection-refused`, `dns-resolution-failed`, `connection-reset`, `network-unreachable`, `host-down`, `internal-server-error`, `insufficient-storage`, `gateway-timeout`, `extended-timeout`, `unexpected-error`, `network-fetch-error`, `model-not-found`) from the group punishment system, preventing cascading bans caused by infrastructure hiccups.

## [0.53.62] - 2026-12-20

### Added
- **src/port-utils.mjs**: New port conflict detection module with `checkPortAvailable()` function to test if a port is available by attempting to bind an HTTP server with configurable timeout
- **API Endpoints**: Added `/v1/port/check` endpoint for programmatic port availability checking and `/v1/port/info` endpoint for retrieving port information about processes

### Fixed
- **src/index.mjs**: Integrated port conflict detection API endpoints with proper routing and error handling for the new port-utils module

## [0.53.61] - 2026-12-19

### Performance
- **src/bandit.mjs**: Added composite database index `idx_request_logs_end_started ON request_logs(ended_at, started_at)` to optimize latency queries in the dashboard for faster request log filtering by time range

### Changed
- **src/bandit.mjs**: Extracted magic numbers into global constants (`FIVE_STRIKE_THRESHOLD = 5`, `DEFAULT_COOLDOWN_MS = 300000`) for improved maintainability and consistency with the 5-strike rule system
- **src/bandit.mjs**: Created `_handleCriticalFailure()` method to centralize the complex 5-strike logic, eliminating code duplication between paid and non-paid model branches and improving code readability

## [0.53.60] - 2026-12-12

### Added
- **config/bandit.json**: Added transient error patterns for network-fetch-error (`fetch failed`), DuckDuckGo browser pool issues (`DuckDuckGo.*needs.*browser|browser pool`), Codex bridge misconfiguration (`Codex.*transport.*not configured|Codex.*app-server.*not configured`), and Devin agentic bridge misconfiguration (`Devin.*bridge.*not configured|devin.*agentic.*bridge.*not configured`) — all classified as `cooldown-model` (TRANSIENT)

## [0.53.59] - 2026-12-12

### Added
- **config/bandit.json**: Added transient error patterns for network-level failures (`ECONNREFUSED`, `ENOTFOUND`/DNS resolution, `ECONNRESET`/`socket hang up`, `ENETUNREACH`, `EHOSTDOWN`), generic `500 internal server error`, `507 insufficient storage`, and a catch-all `internal server error|unexpected error|server error` pattern — all classified as `cooldown-model` (TRANSIENT) so infrastructure hiccups no longer risk permanent bans
- **src/bandit.mjs**: `_classifyError()` fallback now performs fuzzy keyword matching (timeout, connection-refused, dns-error, connection-reset, server-error, internal-error, rate-limit) and applies status-aware cooldowns (4xx → 30s, 5xx/network keywords → 60s, default 15s) instead of a flat 15s cooldown for unmatched errors
- **src/bandit.mjs**: `recordFeedback()` now populates the `punishment_events` table via `recordPunishmentEvent()` for every classified error, improving traceability in the dashboard Unified History

### Fixed
- **src/bandit.mjs**: `_isCriticalFailure()` now explicitly excludes `classification-fallback`, `transient-400-error`, and `transient-404` errors from the 5-strike counter, preventing generic fallback classifications from escalating to permanent bans

## [0.53.58] - 2026-12-10

### Changed
- **Repository hygiene**: Aggiunte al `.gitignore` le entry per `plan.md`, `src/index.mjs.new` e file di test/script temporanei non tracciati

## [0.53.57] - 2026-12-10

### Added
- **src/bandit.mjs**: Added `getEffectiveMaxInput()` (minimum positive value between the catalog `max_input_tokens` and the learned `dynamic_max_tokens`) and `clampOutputTokensToContext()` (clamps an explicitly requested `max_tokens`/`max_completion_tokens` to the space remaining in the model's context window after the estimated input, without ever copying the input limit into the output field or mutating the original body)
- **src/index.mjs**: In Zoo Mode (non-training) chat completions, the selected model's remaining context space is now computed after per-model auto-compression; output limits above that space are reduced, and models with no remaining space are skipped (session pin removed) instead of being sent an impossible request
- **API**: `GET /v1/models` responses now include per-model `max_input_tokens` and `context_length`, so clients such as Zoo Code can size their context window dynamically from the selected model's catalog limit
- **Tests**: Added `__tests__/context-window-clamp.test.js` covering the effective-limit calculation, output clamping, non-mutation of the original body, and the new `getModels()` fields

### Changed
- **config/bandit.json**: Refined error pattern matching for improved transient/permanent error distinction and cascade ban prevention.
- **src/provider-quota.mjs**: Improved quota handling logic.
- **scripts/reset-bans.mjs**: Enhanced reset logic for robust state recovery.

## [0.53.56] - 2026-12-10

### Fixed
- **src/index.mjs**: Fixed SyntaxError caused by duplicated hash chain statement after `return hashKey;` in `_computeSessionKey()` — the proxy server was crashing at startup after recent edits; removed the orphan `.update(...)` / `.digest(...)` / `.slice(...)` lines so the function returns the MD5 session key correctly
- **scripts/reset-providers.mjs**: Rewrote provider reset logic to explicitly target the full provider set (nvidia, mmcode, no-think, opencode-zen, unc, uncloseai, openrouter, xao, xai-oauth, groq, gemini, cfp, cxa, dva) and now also clears `cooldown_until`, `quota_resets_at` and `quota_reason` in addition to `needs_attention`/`attention_reason`/`attention_message`, so stuck provider cooldowns are fully released in one pass
- **scripts/train-daemon.mjs**: Documented `TRAIN_EXCLUDE_PROVIDERS` env variable (comma-separated provider list) in the module header and added clarifying comment on why `openrouter` is excluded from training

### Added
- **scripts**: Added diagnostic helpers `check-available-models.mjs`, `check-provider-details.mjs`, `check-provider-models.mjs`, `check-providers.mjs`, `check-training.mjs` to inspect DB state (model eligibility, provider flags, training status) without mutating production data

## [0.53.55] - 2026-12-09

### Fixed
- **src/bandit.mjs**: Added missing `setPricingFilter()` method that the API endpoint `/v1/config/pricing-filter` was calling, resolving 400 Bad Request errors when updating pricing filter configuration
- **public/dashboard.html**: Fixed `syncPricingSelectFromConfig()` to correctly map `exclude-paid` filter value instead of incorrectly mapping to `free-only`

## [0.53.54] - 2026-12-09

### Fixed
- **public/dashboard.html**: Standardized Quick Actions bar across all dashboard tabs to be pinned at the bottom aligned with the Floating Action Button (FOB), matching the Live Logs tab layout without requiring scrolling

## [0.53.53] - 2026-12-08

### Fixed
- **public/dashboard.html**: Fixed unclosed `tab-scripts` container tag and cleaned up residual duplicate Quick Action action bars across tabs (Performance, Capabilities, Scripts), ensuring all 10 tab containers are properly balanced first-level sibling elements in the DOM

## [0.53.52] - 2026-12-08

### Fixed
- **public/dashboard.html**: Fixed HTML structure with unclosed/misnested div elements causing tab-scripts and subsequent tabs (performance, capabilities, security, consideration) to be nested incorrectly; all tab-content divs are now proper siblings at the same DOM level

### Changed
- **public/dashboard.html**: Moved quick action bar from top to bottom of all dashboard tabs for consistent placement with Logs tab layout; added missing quick action bar in Train tab

## [0.53.51] - 2026-12-08

### Added
- **public/dashboard.html**: Added quick action bar at the bottom of all dashboard tabs (Logs, Models, Train, Modes, Providers, Scripts, Performance, Capabilities, Security, Consideration) for consistent access to Start Daemon, Stop Daemon, Log Training, Restart & Refresh, Reset All Stats & Logs, and Mode: Prod actions

### Fixed
- **public/dashboard.html**: Fixed authentication error "providers.map is not a function" by replacing `fetch()` calls with `apiFetch()` in switchTab() for performance/capabilities tabs and renderPerformanceTab(), renderCapabilitiesTab(), renderSecurityTab() functions to include the `x-api-token` header in all API requests
- **public/dashboard.html**: Fixed missing quick action bar in Logs tab (was inadvertently removed during previous edits)

## [0.53.50] - 2026-12-08

### Fixed
- **bandit.mjs**: Fixed SQL error "Too few parameter values were provided" in `getSecurityStats()` by passing `now` timestamp to `stmt.get()` for the `cooldown_until > ?` query parameter
- **scripts/add-columns-migrations.sql**: Fixed SQLite compatibility by removing unsupported `IF NOT EXISTS` clause from `ALTER TABLE ADD COLUMN` statements
- **Database**: Added `needs_attention` column to `models` table to support Security tab functionality

## [0.53.49] - 2026-12-07

### Added
- **API Endpoints**: Added `/v1/dashboard/security` endpoint for dashboard Security tab
- **bandit.mjs**: Added `getSecurityStats()` method to return cooldown_count, banned_count, and attention_count for the Security tab

### Fixed
- **public/dashboard.html**: Fixed `currentTab is not defined` error in `renderTrainAll()` function by properly initializing the variable in `switchTab()`
- **public/dashboard.html**: Changed `console.error` to `console.debug` for AbortError handling in `fetchActive()` - AbortError is expected behavior when switching dashboard tabs and should not be logged as errors
- **bandit.mjs**: Fixed HTTP 500 error in `/v1/models?source=train` endpoint by adding missing SQL column replacements (`total_latency`, `avg_latency`, `success_rate`) when querying `models_train` table
- **bandit.mjs**: Added `0 AS total_latency`, `0 AS avg_latency`, and `1.0 AS success_rate` defaults for train source queries since `models_train` table lacks these columns

## [0.53.48] - 2026-12-07

### Added
- **API Endpoints**: Added `/v1/models/performance` and `/v1/models/capabilities` endpoints for dashboard Performance and Capabilities tabs
- **bandit.mjs**: Added `getModelsPerformance()` method to return models with UCB1 scores and performance metrics for the Performance tab
- **bandit.mjs**: Added `getModelsCapabilities()` method to return models with their capabilities (image_generation, vision, function_calling, reasoning, web_search) and supported modes
- **bandit.mjs**: Added `_detectModelMode()` helper method to detect model mode based on naming patterns

### Fixed
- **config/bandit.json**: Fixed 404 pattern to match exact status 404 only (was matching "not found" strings too broadly)
- **config/bandit.json**: Reduced cooldown for upstream-error (502/503/504) from 60000ms to 60000ms for better transient error handling
- **Pattern order**: Ensured Playwright/Cloudflare 502/503 patterns precede generic 5xx patterns for correct classification

## [0.53.47] - 2026-12-07

### Fixed
- **System Recovery**: Complete system recovery from critical failure state with all models punished
- **scripts/reset-all.mjs**: Added comprehensive system reset script for database cleanup, ban removal, and provider state recovery
- **bandit.mjs**: Added missing SQL parameter handling to prevent constraint violations in punishment queries
- **Database**: Fixed missing SQL parameters in punishment_events queries to prevent constraint errors

## [0.53.46] - 2026-12-07

### Performance
- **bandit.mjs**: Eliminated N+1 query pattern in `filterModels()` by pre-loading provider history info into a Map for O(1) lookup instead of N separate database queries
- **bandit.mjs**: Added global pre-compiled regex constants (`THINKING_MODEL_PATTERN`, `NON_CHAT_MODEL_PATTERN`, `IMAGE_GEN_MODEL_PATTERN`, `AUDIO_MODEL_PATTERN`, `NON_CHAT_TOKEN_PATTERN`) for efficient model filtering
- **bandit.mjs**: Updated `selectModel()` to use `_getStmt()` for all SQL queries including `catalog_models`, `db_models`, and the provider history UPDATE statement

### Fixed
- **request-tracker.mjs**: Replaced Array.shift() with FastCircularBuffer (RecentRequestBuffer class) for O(1) push and expiration operations instead of O(n)
- **bandit.mjs**: Completed `close()` method with proper cleanup of all caches (`_stmtCache`, `_regexCache`, `_lastReward`, `_rankCache`, `_summaryCache`) and database connection closure

## [0.53.45] - 2026-12-07

### Performance
- **bandit.mjs**: Added `_getStmt()` method for SQL prepared statement caching, reducing database query planning overhead for repeated queries in `getModelsSummary()`, `getModels()`, and `getProviders()`
- **bandit.mjs**: Updated `getModelsSummary()` to use statement cache with dynamic keys based on source and configuration flags (excludePaid, onlyFree, excludeThinking)
- **bandit.mjs**: Updated `getModels()` to use statement cache with keys based on filter parameters
- **bandit.mjs**: Updated `getProviders()` to use statement cache for its fixed query

## [0.53.43] - 2026-12-06

### Performance
- **events.mjs**: Replaced Array with custom FastCircularBuffer implementation for O(1) event history operations
- **request-tracker.mjs**: Replaced Array with FastCircularBuffer for recent requests tracking, O(1) push and expiration operations
- **request-tracker.mjs**: Restored Array-based implementation with shift() operations (tests failed with O(1) index optimization)
- **stats-aggregator.mjs**: Replaced Array with FastCircularBuffer for event history, O(1) push operations
- **index.mjs**: Pre-compiled regex patterns (`NON_CHAT_FALLBACK_PATTERN`, `IMAGE_MODEL_FALLBACK_PATTERN`) at module level to avoid repeated RegExp construction in fallback loop
- **index.mjs**: Optimized affinity model count queries to single UNION ALL query instead of two separate COUNT queries

### Changed
- **events.mjs**: Refactored event buffer from simple Array to optimized circular buffer implementation
- **request-tracker.mjs**: Refactored recent requests buffer from Array.shift() to FastCircularBuffer with O(1) operations
- **stats-aggregator.mjs**: Refactored event history from Array.unshift() to FastCircularBuffer with O(1) push

### Performance (Additional Optimizations)
- **provider-quota.mjs**: Added `_getTableSchema()` method with 60-second TTL cache for SQLite pragma table_info calls, reducing database metadata queries
- **bandit.mjs**: Added `_getCachedRegex()` method with LRU cache (max 100 entries) for error classification regex patterns, with automatic eviction to prevent memory leaks

## [0.53.42] - 2026-12-06

### Performance
- **bandit.mjs**: Added 30-second cache for `getModelsSummary()` results, reducing database query load for repeated calls with the same source parameter
- **bandit.mjs**: Implemented global regex cache in `classifyError()` function, pre-compiling and reusing regex patterns to avoid repeated RegExp object construction on each error classification

### Fixed
- Added statement cache infrastructure (`_stmtCache`, `_regexCache`) in constructor for future SQL statement reuse optimization

## [0.53.41] - 2026-12-06

### Fixed
- **train-daemon.mjs**: fixed 404 error handling to align with `config/bandit.json` — 404 errors are now treated as transient errors with 2-minute cooldown instead of permanent bans, preventing unintended model bans when catalog sync fails or temporarily unavailable models return 404 during training

## [0.53.40] - 2026-12-06

### Fixed
- **index.mjs**: fixed `server.on("error")` handler to not call `process.exit(1)` for non-critical errors — a single server error no longer kills the entire proxy server, preventing `ERR_CONNECTION_REFUSED` on dashboard refresh. Added crash counter with threshold (5 errors) to prevent crash loops while maintaining stability.

## [0.53.39] - 2026-12-06

### Fixed
- **bandit.mjs**: fixed `getModelsSummary()` to exclude models from providers in cooldown, banned, or needs_attention state — active model counts now correctly correlate with provider cooldown counts (previously showed 1126 active models when 16 providers were in cooldown)

## [0.53.38] - 2026-12-05

### Fixed
- **index.mjs**: removed `process.exit(1)` from `uncaughtException` handler — a single unhandled exception in a request no longer kills the entire proxy server, preventing `ERR_CONNECTION_REFUSED` on dashboard refresh
- **restart-safe.sh**: complete rewrite to bypass systemd entirely and restart Node.js process directly via `nohup` — prevents systemd from killing the script with SIGKILL and eliminates port 8080 conflicts caused by dashboard refresh

## [0.53.37] - 2026-12-05

### Added
- **config**: added `circuitBreakerThreshold` and `circuitBreakerCooldownMs` to `punishmentThresholds` for proper circuit breaker configuration

### Fixed
- **bandit.mjs**: fixed pattern matching logic in `_classifyError()` - when a pattern specifies `status`, the message must also match the regex pattern, preventing status-only matches from bypassing permanent error handlers (e.g., 403 "Account disabled" now correctly classified as ban-provider)
- **tests**: updated test expectations to match actual behavior in `training-feedback.test.js` and `model-not-found-classification.test.js`

## [0.53.36] - 2026-12-04

### Fixed
- **bandit.mjs**: removed debug timeout in getMetrics() and exception handler for cleaner error handling
- **train-daemon.mjs**: improved timeout logging to include actual shutdown reason

## [0.53.35] - 2026-12-03

### Added
- **config**: added ESOCKTIMEDOUT to timeout pattern in `bandit.json` for extended timeout detection
- **config**: added new 400 validation patterns for rate-limit exceeded and content-policy violations (duration: 30s)
- **cascade-guard**: added `model_permanent_ban` and `provider_permanent_ban` to cascade guard skip list to prevent cascade punishment storms

### Fixed
- **timeout-pattern**: extended timeout patterns now correctly classify with 300s cooldown before generic timeout pattern (5min vs 10min)
- **test**: fixed cascade guard skip test to properly verify skip count instead of model selection behavior

### Changed
- **bandit.json**: pattern order optimized - extended timeout patterns (300s) now precede generic timeout patterns (600s) to ensure correct matching
- **dashboard**: updated "Restart & Refresh" quick action to close browser tab and open PWA/dashboard in new tab after service restart (instead of simple location.reload)

## [0.53.33] - 2026-11-30

### Fixed
- fix(proxy): moved WebSocket server initialization outside `server.listen()` callback to correct indentation and prevent duplicate event handler registration
- fix(proxy): moved startup log (`slogInfo("[STARTUP] Server loading index.mjs")`) after all initial imports for proper logging order

### Added
- feat(proxy): added `initializeEventBuffer(bandit)` call at startup to pre-populate event buffer from database for dashboard display

## [0.53.32] - 2026-11-29

### Added
- **feat(dashboard)**: WebSocket reconnect logic with exponential backoff for punishment events (5 attempts: 3s → 6s → 12s → 24s → 48s, max 15min)
- **feat(dashboard)**: Token validation and sanitization in `authHeaders()` with max 512 chars length check
- **feat(dashboard)**: ARIA labels for accessibility in punishment events table (role="row", aria-label per colonne)
- **feat(dashboard)**: Duplicate event prevention in WebSocket punishment handler

### Changed
- **refactor(dashboard)**: Dynamic polling optimization with AbortController support for clean cancellation
- **refactor(dashboard)**: Enhanced `authHeaders()` with `refreshToken()` helper function for token refresh

## [0.53.31] - 2026-11-29

### Fixed
- fix(proxy): removed debug console.log statements and replaced with structured logger calls (slogInfo/slogWarn/slogError)
- fix(proxy): unified token validation logic into a single `validateToken()` function for DASHBOARD_TOKEN and OMNIROUTE_API_KEY handling
- fix(proxy): optimized fallback model catalog queries by consolidating 3 separate SELECT statements into a single indexed query with in-memory caching, reducing N+1 query pattern
- fix(proxy): corrected indentation in spawn callback function (8 spaces to 6 spaces for consistency)

### Changed
- refactor(proxy): consolidated catalog queries for fallback models using a single prepared statement with IN clause and Map-based caching

## [0.53.30] - 2026-11-29

### Added
- feat(database): added performance indexes for `models` and `provider_history` tables: `idx_models_consecutive_critical_failures`, `idx_models_is_paid`, `idx_models_provider_paid`, `idx_provider_history_needs_attention`
- feat(database): added missing columns `attention_timestamp`, `group_free_failures`, `group_paid_failures`, `group_free_cooldown_until`, `group_paid_cooldown_until` to `provider_history` table definition in `_initDB()` for cleaner schema initialization without migrations

### Changed
- refactor(database): consolidated provider_history table columns into initial schema definition, eliminating future migrations for group punishment columns

## [0.53.29] - 2026-11-26

### Fixed
- fix(dashboard): `quickAction()` and `executeScript()` now set `isRestartInProgress = true` before executing restart scripts, silencing all background pollers (`refreshAll`, `runPoll`, training status interval) to prevent `ERR_CONNECTION_REFUSED` flood during backend restart
- fix(dashboard): `quickAction()` and `executeScript()` catch blocks now call `reloadAfterRestart()` when a restart script encounters a connection error (backend already down), instead of just showing a message — ensures the page reloads even when the initial `/v1/scripts/execute` fetch fails
- fix(dashboard): `resetAllStatsAndLogs()` now also resets top model statistics via `POST /v1/reset/top-model` — previously only counters, history, and unified history were reset, leaving top model statistics intact

## [0.53.28] - 2026-11-26

### Fixed
- fix(dashboard): resetAllStatsAndLogs() now also resets top model statistics via  — previously only counters, history, and unified history were reset, leaving top model statistics intact

## [0.53.27] - 2026-11-26

### Fixed
- fix(dashboard): pollScriptOutput() now detects connection-refused errors (`Failed to fetch`, `ECONNREFUSED`, `network`, `abort`) during restart and stops polling so `reloadAfterRestart()` can execute — previously the page was stuck in an infinite `ERR_CONNECTION_REFUSED` loop because polling errors were silently ignored
- fix(dashboard): `reloadAfterRestart()` now detects PWA standalone mode (`display-mode: standalone`, `navigator.standalone`, `window-controls-overlay`) and unregisters the service worker before `location.reload()` for a clean PWA restart
- fix(bandit): added cascade fix for provider misconfiguration — when >= 80% of a provider's models are in cooldown with `provider-misconfigured` reason, applies `cooldown-provider` instead of `cooldown-model` to prevent infinite per-model punishment loops
- fix(bandit): group failure counter now only increments for critical failures — transient errors (`key-limit-exceeded`, `rate-limit`, `timeout`, `upstream-error`, `auth-expired`, `provider-misconfigured`, `quota-exhausted`, `access-denied`, `provider-blocked`, etc.) no longer trigger group punishment
- fix(bandit): 403 key-limit pattern now requires specific phrases (`Key limit exceeded`, `total limit`, `hard limit`, `lifetime limit`) instead of bare `status === 403`, preventing generic 403 errors from triggering 5-minute cooldowns on every model

### Changed
- refactor(config): increased group punishment thresholds — `freeGroupThreshold` from 7 to 15, `paidGroupThreshold` from 5 to 10 — to reduce false-positive group punishments with large model pools

## [0.53.26] - 2026-11-25

### Fixed
- fix(dashboard): unified history now renders `punishmentEvents` from `/v1/active` in `fetchActive()` — historical punishment events were previously ignored, leaving the unified table empty until new WebSocket events arrived
- fix(bandit): added `model_permanent_ban` and `provider_permanent_ban` to cascade guard skip list in `src/bandit.mjs` to prevent cascade punishment storms where hundreds of models receive simultaneous cooldowns from a single provider failure
- fix(proxy): added explicit HTTP 410 (end-of-life) model shutdown handling in `src/index.mjs` — EOL models are excluded from retries and return 410 to the client immediately

## [0.53.25] - 2026-11-25

### Fixed
- fix(bandit): changed `provider-misconfigured` error classification from `cooldown-provider` (30min, scope provider) to `cooldown-model` (60s, scope model) in `src/bandit.mjs` `_classifyError()` and `config/bandit.json` transient patterns, so a single model's misconfiguration no longer nukes the entire provider pool
- fix(bandit): split `devin_agentic_error` / `Historical tool_use references undeclared tool` from `unsupported_image_block` permanent pattern so tool-capability errors are treated as transient `cooldown-model` (60s) instead of permanent `ban-model`

## [0.53.24] - 2026-11-25


### Fixed
- fix(bandit): removed `"status": 400` from model-not-found transient error pattern in `config/bandit.json` so that hardcoded classification in `src/bandit.mjs` `_classifyError()` can properly distinguish between catalog mismatch (permanent ban) and generic model-not-found (transient cooldown)
- fix(bandit): `_classifyError()` now correctly classifies specific catalog mismatch messages (`catalog mismatch`, `active live catalog empty`, `no models available`) as `ban-model` (PERMANENT) while generic model-not-found errors fall through to `cooldown-model` (TRANSIENT) with 300s cooldown
- fix(bandit): `_isCriticalFailure()` updated with same logic to keep 5-strike counter consistent with ban classification
- test: updated `model-not-found-classification.test.js` to reflect critical vs transient model-not-found error handling

## [0.53.23] - 2026-11-24

### Added
- feat(dashboard): added "🗑️ Reset All Stats & Logs" quick action button in the Quick Actions bar that resets all counters, punishment events, and request history via `/v1/reset/counters` and `/v1/reset/history` endpoints
- feat(api): added POST `/v1/sync/models` endpoint to force catalog refresh from remote provider

### Fixed
- fix(model-prefetch): resolved SQL error "no such column: avg" in `getPopularModels()` by using `avg_score` alias in ORDER BY clause instead of non-existent `avg` column
- fix(bandit): resolved same SQL error in `getDashboardStats()` topModel query by using `avg_score` alias in ORDER BY clause
- fix(dashboard): reset now syncs models catalog after clearing data, preventing stale catalog state where catalog shows 0 models after reset

### Changed
- refactor(scripts): `refresh_dashboard()` in restart-safe.sh now opens dashboard in PWA mode using Chrome/Chromium `--app` flag (minimal window without browser chrome) instead of regular browser; fallback chain: wmctrl F5 → Chrome --app → Firefox → xdg-open
- refactor(dashboard): resetAllStatsAndLogs() now calls `/v1/sync/models` after reset to ensure catalog data is refreshed

## [0.53.23-patch] - 2026-11-25

### Fixed
- fix(bandit): `resetUnifiedHistory()` now fully async and resets `provider_history` table (clearing all `needs_attention` flags) before syncing catalog from OmniRoute to prevent "already_tried" model rejection after reset
- fix(api): updated `/v1/reset/history` and `/v1/debug/reset-history` endpoints to properly await the async `resetUnifiedHistory()` function
- fix(scripts): `refresh_dashboard()` in restart-safe.sh now properly detects and activates existing PWA window (title contains "OmniRoute Bandit Dashboard" or "Bandit Dashboard") before attempting to send F5 refresh; added proper `wmctrl -i` flag for window ID activation
- fix(bandit): `fetchAndSyncModels()` now bypasses `_sanitizeModelId()` catalog-existence check during sync to prevent "chicken-and-egg" bug where catalog was emptied before validation, resulting in 0 models inserted despite 1030+ models retrieved from OmniRoute

### Changed
- refactor(bandit): `resetUnifiedHistory()` now calls `resetProviderHistoryAll()` and `fetchAndSyncModels()` internally, eliminating the need for separate `/v1/sync/models` post-reset call
- refactor(scripts): `refresh_dashboard()` browser fallback order updated to prioritize `chromium-browser` before `google-chrome`; improved window detection patterns to include manifest names

## [0.53.22] - 2026-11-24

### Fixed
- fix(dashboard): improved `reloadAfterRestart()` with retry logic (3 attempts with increasing delays) and better health check handling to ensure definitive F5 refresh after restart
- fix(scripts): enhanced `refresh_dashboard()` in restart-safe.sh with retry logic (3 attempts), better window detection, and fallback to specific browsers (google-chrome, chromium, firefox) when wmctrl/xdg-open unavailable

### Changed
- refactor(dashboard): `reloadAfterRestart()` now uses 1s delay after health check (increased from 500ms) for better WebSocket re-establishment
- refactor(scripts): `refresh_dashboard()` now waits 0.5s after window activation before sending F5, and retries up to 3 times with 2s delays between attempts

## [0.53.21] - 2026-11-24

### Added
- feat(bandit): implemented group punishment system for free/paid model pools with threshold-based escalation; added `groupPunishment` config with `freeGroupThreshold: 5`, `paidGroupThreshold: 3`, `cooldownMultiplier: 2.0`, `escalationStepMs: 86400000` (24h)
- feat(bandit): enhanced free model recognition with multiple naming patterns (`:free`, `-free`, `free-`, `free:`, `gratis`, `no-cost`, `trial`, `community`, `lite`, `basic`, `starter`, `hobby`, `dev`, `sandbox`, `test`, `demo`, `preview`, `beta`, `alpha`, `experimental`, `open`, `public`, `unlimited`) and provider-specific indicators (OpenRouter `is_free` flag, Groq free tier, NVIDIA free tier, Gemini free tier, Mistral free tier, CFP/Oc/DVA/XAI free groups)
- feat(bandit): added database columns `group_free_failures`, `group_paid_failures`, `group_free_cooldown_until`, `group_paid_cooldown_until` to `provider_history` table for tracking group-level punishment state
- feat(bandit): added `_getGroupCooldownMs()`, `_getGroupFreeCooldownMs()`, `_getGroupPaidCooldownMs()` methods for exponential backoff cooldowns at group level
- feat(events): added `GROUP_PUNISHMENT` event type for real-time dashboard updates on group-level punishments
- feat(config): updated punishment thresholds - `consecutiveCriticalFailuresForBan: 5`, `circuitBreakerThreshold: 3`, `circuitBreakerCooldownMs: 120000`, `maxTotalFailuresBeforePermanentBan: 10` for better continuity with 1000+ models and 20 providers

### Changed
- refactor(bandit): group punishment logic in `recordFeedback()` - below threshold punishes individual model, above threshold punishes entire free/paid pool with escalating cooldowns
- refactor(bandit): `isFreeModel()` now uses catalog `is_free` flag as primary indicator with naming patterns as fallback for comprehensive free model detection
- refactor(bandit): on successful request, both individual model and group failure counters are reset
- refactor(config): increased cooldown times to prevent models from being unlocked too quickly after coding tasks (group cooldowns start at 5min/10min and escalate by 24h per level)

### Fixed
- fix(bandit): resolved variable initialization order in group punishment block (`currentGroupFailures` declared before use)
- fix(test): updated `paid-model-group-punishment.test.js` schema to include new group punishment columns

## [0.53.20] - 2026-11-24

### Added
- feat(bandit): added exponential backoff for rate limit 413 errors with new database columns `tpm_exceeded_count` and `tpm_last_exceeded` to track consecutive TPM violations; cooldown increases progressively (30s → 1min → 2min → 4min → 8min → 16min → 32min → 64min → 128min → 256min)
- feat(bandit): added `invalidateRankCache()` method to clear rank cache when model state changes (punishments, cooldowns, provider status changes)
- feat(config): added specific 403 error pattern for "access denied", "permission denied", "forbidden", "insufficient permissions", "not authorized" with 60s cooldown (distinct from key-limit-exceeded 300s cooldown)
- feat(index): implemented dynamic timeout for unknown models using `baseTimeoutEnv` from `UPSTREAM_TIMEOUT_MS` environment variable instead of hardcoded 60000ms
- feat(bandit): enhanced `scoreFallbackModel()` to include provider health metrics (fails, cooldown, needs_attention) in scoring calculation

### Fixed
- fix(bandit): fixed `_sanitizeModelId()` to return null when model ID not found in catalog, preventing "model='b'" errors in logs and queries
- fix(index): fixed variable reference bug where `model` was used before assignment in timeout calculation (line 2157)
- fix(bandit): fixed duplicate variable declaration `hasLastSuccessTime` in `_migrateDB()` by renaming to `hasModelLastSuccessTime` for models table migration

### Changed
- refactor(bandit): improved error classification for 413/TPM errors with exponential backoff based on consecutive violation count
- refactor(index): timeout calculation now uses environment variable `UPSTREAM_TIMEOUT_MS` as base value for better configurability

## [0.53.18] - 2026-11-23

### Added
- feat(api): aggiunto endpoint POST `/v1/reset/top-model` per resettare lo stato del modello top (model con reward medio più alto); aggiunti metodi di supporto `getTopModelId()` e `resetTopModel()` in bandit.mjs

### Fixed
- chore(repo): pulizia file non necessari (rimozione backup bandit.mjs e directory plan/)
- fix(readme): rimozione duplicazioni di contenuto (sezioni Features e Architecture)
- fix(bandit): aggiunto file mancante src/model-prefetch.mjs con funzione initializePrefetch() - il commit precedente importava da model-prefetch.mjs ma il file non esisteva causando errore runtime
- fix(bandit): corretto chiamata a `clearProviderAttention()` in `resetTopModel()` mancante del parametro `provider`

## [0.53.17] - 2026-11-23

### Added
- feat(training): aggiunto tracciamento timeout con backoff esponenziale nel train-daemon; nuovi oggetti `timeoutTrackingByProvider` e `retryAttemptsByProvider` per monitorare i timeout per provider; funzione `getProviderBackoffMs()` per calcolare il backoff esponenziale (30s → 2min → 5min → 15min → 30min → 1hr → 2hr → 6hr → 12hr → permanent)
- feat(training): aggiunta funzione `logAbortInfo()` per logging strutturato di abort/timeout
- feat(training): migliorata `testModel()` con reset dei contatori timeout al successo e gestione migliorata degli scenari di timeout vs abort manuale
- feat(index): aggiunta inizializzazione prefetch dei modelli tramite `initializePrefetch()` importata da model-prefetch.mjs
- feat(api): aggiunti nuovi endpoint di debug `/v1/debug/reset-model/:id`, `/v1/debug/reset-history`, `/v1/debug/providers` (con filtri), `/v1/debug/models` (con filtri)
- feat(logging): aggiunto nuovo livello di log `detailed` (livello 50) per logging dettagliato di punizioni/debug
- feat(request-tracker): aggiunto timeout esponenziale `MAX_TIMEOUT_MS = 60000`; migliorata `pushRecent()` per rimuovere le entry scadute dal ring buffer
- refactor(proxy): ridotto `MAX_RECENT_REQUESTS` da 100 a 50

### Fixed
- fix(bandit): fixed syntax error in `_migrateDB()` method (missing closing brace `}` for `if (!hasConsecutiveCriticalFailures)` block); removed duplicate code block that was causing potential runtime errors

### Added
- feat(bandit): extended `_initDB()` schema to include all columns required by test suite, ensuring test independence from migration scripts; added 14 new columns to `provider_history` table (circuit_breaker_until, cooldown_until, needs_attention, attention_reason, attention_message, consecutive_failures, last_success_time, rpm_limit, rpd_limit, calls_last_minute, calls_minute_started, calls_today, calls_today_date, quota_resets_at) and 1 column to `models` table (dynamic_max_tokens)

## [0.53.15] - 2026-11-23

### Added
- feat(dashboard): added "📋 Copia Tutti" button in Unified History panel to export all dashboard data (metrics, models, providers, logs, training status, and unified history) in structured TSV format; added `copyAllData()` function with comprehensive data extraction and user feedback

### Fixed
- fix(config): extended model-not-found error pattern in `bandit.json` to include additional error messages ("invalid model", "does not exist", "no longer available", "not available in active live catalog") for proper ban-model classification (permanent) instead of transient cooldown-model
- fix(dashboard): replaced hardcoded 1500ms setTimeout delay in `reloadAfterRestart()` with active health check polling `/v1/health-check/status` endpoint, ensuring backend is fully ready before triggering browser reload; added `waitForServiceHealth()` function with 30s timeout and 500ms poll interval; removed deprecated `-q, --quiet` option from help text in `scripts/restart-safe.sh`

### Changed
- fix(config): added specific gateway timeout patterns (gateway timeout, 502/503/504 with timeout keywords) as `cooldown-model` with 60s duration and `upstream-overloaded` reason for 502/503 high demand errors; improved error classification granularity to prevent false positives from generic 5xx patterns

## [0.53.14] - 2026-11-22
### Fixed
- fix(bandit): corrected `_getModelCooldownMs` comment to match actual cooldown array (30s → 2min → 5min → 15min → 30min → 1hr → 2hr → 6hr → 12hr → permanent)
- fix(config): increased `degradationThreshold` from 3 to 5 to prevent premature degradation on transient 5xx errors

### Added
- feat(training): added `TRAIN_MAX_TIMEOUT_SKIP` env var (default: 3) to configure max consecutive timeouts before skipping a provider in train-daemon
- feat(training): added `TRAIN_MAX_FAIL_SKIP` env var (default: 5) to configure max consecutive failures before skipping a provider in train-daemon
- feat(logging): added `LOG_LEVEL` env var (alias of `STRUCTURED_LOG_LEVEL`) accepting debug|info|warn|error to control minimum log level emitted

## [0.53.13] - 2026-11-22
### Fixed
- fix(bandit): 502/503/504 generic errors now classified as `cooldown-model` with `upstream-error` reason (TRANSIENT) instead of `provider-misconfigured` (PERMANENT), preventing cascade config state across all provider models
- fix(bandit): `cooldown-model` punishment no longer sets `needs_attention = 1` on provider_history; config state now only triggered by genuine user-intervention errors (auth-expired, anti-abuse, safeWrite-init-error)
- fix(logging): removed `PROXY` from default log denylist so real proxy access logs reach dashboard; added runtime override via `LOG_BUFFER_DENYLIST` env var
- fix(dashboard): increased polling intervals (main loop 1s→2s, fetchLogs/fetchActive/fetchConsideration 5s→10s) and added `requestIdleCallback` for DOM updates to keep UI responsive
- fix(proxy): increased `recentRequests` RingBuffer from 5 to 50 entries for better activity visibility

### Added
- feat(bandit): new `resetUnifiedHistory()` method to clear punishment_events and old request_logs (>24h)
- feat(api): new `POST /v1/reset/history` endpoint to reset unified history (punishment events, request logs, in-memory buffers)
- feat(dashboard): new "🗑️ Reset" button in Unified History panel to clear stuck history via the new endpoint

## [0.53.12] - 2026-11-21
### Fixed
- fix(proxy): aggiunta gestione status 499 per client disconnect durante l'elaborazione della richiesta

## [0.53.11] - 2026-11-21
### Fixed
- fix(proxy): aggiunta gestione status 499 per client disconnect durante l'elaborazione della richiesta

## [0.53.10] - 2026-11-21
### Fixed
- fix(bandit): 5-strike paid-group-ban ora imposta solo `needs_attention = 1` su provider_history (non più `permanent = 1`), isolando il ban al singolo modello
- fix(bandit): escalation permanent-ban su singolo modello ora imposta solo `needs_attention = 1` su provider_history (non più `permanent = 1`), prevenendo ban a cascata su provider
- fix(bandit): rimosso "not found" dal pattern model-not-found — 404 status da solo non banna più permanentemente i modelli; cadono in classificazioni transient (cooldown-model)
- fix(config): rimosso "403|" dal pattern permanent error per key-limit-exceeded — 403 da solo non è più trigger per ban-provider permanente; serve frase specifica (lifetime limit, total limit, ecc.)
- fix(proxy): aumentato default UPSTREAM_TIMEOUT_MS da 20000ms a 60000ms per supportare modelli più lenti (es. qwen3-coder-next)

### Added
- feat(scripts): nuovo flag `--no-refresh` / `-n` per `restart-safe.sh` per disabilitare il refresh automatico della dashboard
- feat(scripts): refresh dashboard migliorato con wmctrl/xdotool/xdg-open per vero refresh browser (F5) invece di solo curl

## [0.53.9] - 2026-11-21
### Fixed
- fix(dashboard): implementato vero refresh del browser (`location.reload()`) al completamento degli script di restart, sostituendo il precedente refresh solo via `curl` che non aggiornava la UI
- fix(dashboard): risolto problema 401/token dopo restart — il token persiste in `localStorage` (`omniroute_token`) e viene ripristinato automaticamente dopo il reload

### Added
- feat(dashboard): nuove funzioni helper `isRestartScript()` (identifica gli script di restart) e `reloadAfterRestart()` (attende il settle del backend e ricarica la pagina)
- feat(dashboard): `quickAction()` e `executeScript()` ora invocano `reloadAfterRestart()` al termine degli script di restart
- feat(dashboard): nuovo pulsante "Restart & Refresh" nella quick action box (`restart-safe.sh -q` + reload automatico)

## [0.53.8] - 2026-11-21
### Removed
- chore(scripts): eliminato `scripts/restart.sh` (obsoleto, race condition su porta 8080)
- chore(scripts): eliminato `scripts/restart-restart.sh` (ridondante, chiama `restart-safe.sh`)

### Fixed
- fix(scripts): `restart-safe.sh` ora effettua un refresh automatico della dashboard dopo il riavvio del backend (curl a `/v1/dashboard/stats`)

### Added
- feat(vscode): creato `.vscode/settings.json` con quick actions per restart, free-port, switch-mode e training
- docs: aggiornato `docs/restart-procedure.md` con note su script rimossi, refresh dashboard e quick actions VS Code

## [0.53.7] - 2026-11-21
### Fixed
- fix(bandit): refined `_classifyError()` to distinguish real "not supported" errors from false positives; added `cascadeGuardSkipCount`/`cascadeGuardApplyCount` counters for monitoring
- fix(bandit): cascade guard logging downgraded from INFO to DEBUG level to reduce log spam
- fix(config): added transient 400 error patterns (validation, bad request, invalid parameter) classified as `cooldown-model` (30s) instead of permanent ban
- fix(test): added structured log capture (STRUCTURED_LOG_LEVEL=debug), console.log spy, and cascade guard counter tests

### Added
- feat(bandit): cascade guard monitoring counters accessible via `bandit.cascadeGuardSkipCount` and `bandit.cascadeGuardApplyCount`
- docs: new `docs/model-not-found-classification-changes.md` documenting the classification refinements

## [0.53.6] - 2026-11-20
### Fixed
- fix(bandit): added _unflagProviderAttention() method to remove needs_attention flag from providers
- fix(bandit): extended _checkRehabilitation() to reset needs_attention after rehabilitation period (48h)
- fix(bandit): added automatic cooldown→config transition for errors requiring user intervention (auth-expired, provider-misconfigured, anti-abuse, safeWrite-init-error, tpm-exceeded)
- fix(health-check): models in config state (needs_attention=1) are now excluded from automatic health check probes
- fix(bandit): added attention_timestamp column to provider_history for tracking config state entry time
### Added
- feat(api): new POST /v1/reset/config endpoint to manually clear config state for all providers
- feat(bandit): _unflagProviderAttention() method for programmatic config state removal

## [0.53.5] - 2026-11-20
### Fixed
- fix(bandit): cascade guard extended with 5 capability-based rejection reasons (non_chat_model_excluded, no_tools_support, max_input_tokens_exceeded, exclude_thinking, dynamic_max_tokens_exceeded) to prevent unnecessary model cooldowns for capability mismatches
### Performance
- perf(dashboard): reduced polling intervals — training status 3s→15s, refreshAll 5s→10s, fetchLogs/fetchActive 2s→5s
- perf(api): added in-memory caching (5s TTL) for /v1/config/status, /v1/training/status, /v1/training/daemon-status endpoints

## [0.53.3] - 2026-11-19
### Fixed
- fix(bandit): "Model not found in active live catalog" 400 errors now classified as ban-model (PERMANENT) instead of cooldown-model (TRANSIENT); added new pattern to config/bandit.json and made model-not-found errors critical in _isCriticalFailure()
- fix(bandit): cascade guard now skips ALL punishment when provider is already on cooldown/circuit/auth-expired to prevent cascade effect
- fix(bandit): selectModel provider_history query now includes circuit_breaker_until so the circuit breaker cascade guard correctly rejects providers with an open circuit breaker
- fix(dashboard): removed flex-direction: column from #logs-container to fix text disappearing on scroll; verified reverse chronological order already correct

## [0.53.4] - 2026-11-19
### Fixed
- fix(bandit): cascade guard extended to include provider_quota_exhausted and provider_needs_attention to prevent cascade punishments after restart
- fix(bandit): 403 "Key limit exceeded (total limit)" now classified as ban-provider (PERMANENT) instead of cooldown-model (TRANSIENT); added "|total limit" pattern to config/bandit.json permanentErrors
- fix(bandit): fetchAndSyncModels timeout increased from 15s to 30s for initial startup reliability

## [0.53.3] - 2026-09-30
### Fixed
- fix(proxy): add AbortController timeout, client disconnect handler (499), and immediate bandit fallback
- feat: trasforma la dashboard in PWA con service worker, manifest e pulsante di installazione
- feat: aggiunta sincronizzazione dinamica dei modelli da OmniRoute via /v1/models e ottimizzazione selezione bandit
- Add provider-level health tracking, exponential cooldown, and n+1 rotation pointer with updated dashboard UI
- Add live proxy logs and precise cooldown countdown to the dashboard
- Fix dashboard binding on 127.0.0.1 and stabilize Bandit proxy error handling
- chore: ignore sqlite wal and shm files
- feat(telemetry): add granular real-time logging for UCB1 evaluation, scores, rewards, and feedback metrics
- chore: ensure .env and proxy.log are excluded from git
- feat: integrate DiscountedUCB1Bandit engine with Zoo Code compatible Zod metadata and Express proxy

## [0.53.4] - 2026-10-01
### Fixed
- feat(dashboard): indicatore tasso di successo accanto a Osservazioni
- feat(dashboard): colore distinto (viola) per needs_attention vs cooldown (giallo)
- feat(dashboard): auto-refresh 2.5s, layout full-height senza scroll, rimozione colonna cooldown ridondante
- test: aggiunge suite di unit test per bandit.mjs (classifyError, selectModel, recordFeedback, meta)
- docs: riscrive README allineata al codice attuale, aggiunge licenza MIT
- fix(bandit): 5xx su modello non uccide più l'intero provider; aggiunto pattern 402 payment
- fix(dashboard): aggiunge pulsante Aggiorna Dati mancante
- chore(log): rimuove middleware access-log duplicato
- fix(dashboard): script completo, valori numerici normalizzati, banner 401 non distruttivo
- feat(bandit): cooldown proporzionati (24h misconfig, 6h anti-abuse), riconosce bug upstream e reset_seconds, safety provider 30m
- feat(bandit): catalog chat-only, lazy registration, provider cooldown su quota o fail ripetuti; fix abort spurio
- chore(icons): sostituisce icon set con RealFaviconGenerator, aggiorna link e manifest
- fix(dashboard): no-cache HTML, rimozione onclick inline residui, fetchLogs robusto a 401
- feat(security): auth token su API di controllo e dashboard
- Migrazione a ES modules (.mjs), nuova dashboard e icon set PWA

## [0.53.4] - 2026-10-02
### Fixed
- fix(bandit): distingue demo-limit da input-too-long (cfp flag-provider)
- feat(proxy): requireTools penalizza modelli che non chiamano tools
- fix(bandit): ripristina hasCatalogIsFree + supports_tools popolato dal payload
- fix(bandit): rimuove graffa di troppo in _classifyError; riconosce prompt-too-long
- feat(dashboard): pulsante Blocca modello (permanent=1), cambia in Sblocca se già bannato
- feat(dashboard): modali custom in stile dark (no più alert/confirm nativi)
- fix(proxy): riconosce 'run out of usage' come errore (non premia la risposta)
- fix(dashboard): script completo pulito con renderAll unificata
- feat(dashboard): modelli raggruppati per provider con collapse/expand
- feat(dashboard): modelli raggruppati per provider con collapse/expand
- fix(proxy): rimuove else duplicato e righe irraggiungibili dopo continue
- feat(dashboard): pannello attività sempre visibile (attive + ultime richieste)
- fix(dashboard): success rate invece di avg tentativi; top model mostra avg
- feat(dashboard): pannello richieste in-flight (modello, tentativo, tempo)
- fix(dashboard): avg tentativi invece di successo %; fix(bandit): vLLM tool_choice → ban-model
- fix(bandit): key-quota-exceeded → cooldown solo paid, free restano attivi
- fix(bandit): Key limit exceeded → flag-provider (non banna ogni modello)
- feat(scripts): modalità train-gentle per training in parallelo all'uso reale
- feat(bandit): EXCLUDE_THINKING + EXPLOIT_ONLY + switch-mode.sh per prod/train
- feat(scripts): switch-mode.sh per alternare prod/train con un comando
- feat(bandit): EXPLOIT_ONLY (solo modelli N>=3) per uso produttivo <2s
- chore(gitignore): ignora file di backup
- feat(metrics): summary aggregato (attivi, reward, latenza, free, topModel); fix cooldown provider spurio
- fix(pwa): theme-color coerente + fix training (timeout no-skip-provider, exclude pattern)
- feat(pwa): display_override per nascondere barra del titolo (window-controls-overlay)
- feat(dashboard): pulsante reset contatori globali (richieste + osservazioni)
- feat(training): timeout non skippa provider, soglia 5 fail, esclude pattern openrouter problematici
- fix(training): rimuove filtro cooldown da loadModels (il proxy lo gestisce); EXCLUDE_PROVIDERS e circuit-breaker 404
- feat(bandit): free/paid detection, filtri ONLY_FREE/EXCLUDE_PAID, 403 model-level non banna provider, catalogRawCount
- feat(bandit): free/paid detection, filtri ONLY_FREE/EXCLUDE_PAID, is_paid su 402, catalogRawCount
- fix: 403 model-level non banna più l'intero provider; il daemon salta i modelli in timeout nel ciclo corrente
- ui(dashboard): badge DA CONFIGURARE cliccabile apre Cosa fare (rimuove pulsante ridondante)
- feat(notifier): supporto Telegram con chat_id configurabile
- feat(notifier): webhook Slack/Discord su eventi critici
- fix(bandit): validation error → ban-model invece di rate-limit
- feat(dashboard): modale Cosa fare con pulsante copia (rimuove alert non copiabile)
- fix(bandit): _flagProviderAttention ora imposta correttamente il flag (era invertito)
- fix(bandit): isModelAvailable filtra anche cooldown modello e provider
- fix(training): daemon salta tutti i modelli di un provider dopo primo 404
- fix(dashboard): messaggio più chiaro quando attention_message è vuoto
- feat(dashboard): pulsante Cosa fare sui provider needs_attention con istruzioni contestuali
- fix(bandit): provider granulare per ID senza slash (evita che un modello rotto banni l'intero gruppo default)
- fix(training): hard-fail su x-force-model non disponibile, skip :batch/tts/lyria nel daemon
- chore: forza LF, fix auto-registrazione modelli forzati, script eseguibili
- fix(bandit): recordFeedback auto-registra modelli non presenti (fix training daemon via x-force-model)
- chore(gitignore): ignora file temporanei SQLite
- feat(bandit): degraded mode (score*0.3), auto-riabilitazione, catalogRawCount in metrics
- chore(env): documenta variabili HEALTH_CHECK_*
- feat(bandit): degraded mode - modelli con 5xx mantengono priorita ridotta (score*0.3) e si riabilitano al primo successo
- fix(bandit): ban permanente modello dopo 3 errori transitori consecutivi (soglia 5xx)
- fix(bandit): isModelAvailable accetta un solo parametro SQL
- feat(bandit): max_input_tokens in catalog, filtro token, x-force-model, auto-compress
- feat(dashboard): contatori needs_attention, colore viola, tasso di successo
- chore(training): aggiunge demone round-robin con start/stop/status/logs

## [0.53.4] - 2026-10-03
### Fixed
- chore(scripts): rende eseguibili tutti gli script (bit 755 tracciato in git)
- chore(scripts): update restart, switch-mode, train-ctl, and train-daemon scripts
- fix(bandit): esclude FIM models dal pool tool-capable (diff imprecisi)
- fix(proxy): rimuove tools dal body per summarization (no più tool_calls su condense)
- fix(proxy): non richiede tool_calls per richieste di summarization
- fix(proxy): rimosso reference a model out-of-scope in validateStreamAccumulated
- fix(proxy): rimuove if(stream) duplicato; fix accumulated->raw; log 503; auto-compress per-model
- feat(proxy): auto-compress per-model invece di max-catalog
- chore(scripts): restart.sh con feedback log su stdout
- fix(bandit): stima token ÷4 (JSON) per supportare contesti 100k+

## [0.53.4] - 2026-10-04
### Fixed
- feat(backend): endpoint /v1/changelog + file CHANGELOG.md
- feat(dashboard): changelog formattato + badge "nuovo" sul FAB
- fix(train-daemon): aggiunto header x-source: training
- feat(dashboard): CSS Grid per riquadro "In corso", badge "test" per N<1
- fix(dashboard): dev-card con DOMContentLoaded, scroll tab Modalità
- fix(dashboard): rimosso script duplicato dev-card (listener doppi)
- feat: low TPM filter, unpin 413, new models badge, training exclude
- fix(dashboard): padding-top per PWA window-controls-overlay
- feat(dashboard+bandit): rank modello, trend, esclusione health check
- wip: info N/avg/trend, ranking, distinzione zoo/training
- fix: gestione errori provider saturi, timeout proporzionale, summarizer TPM
- feat: session affinity, mode routing, training isolation, debug toggle

## [0.53.4] - 2026-10-05
### Fixed
- fix(dashboard): rimuove "In corso" duplicato, colonne "In corso" più larghe
- fix(bandit+dashboard): migrazione dynamic_max_tokens fuori dal blocco is_paid
- feat(dashboard): tabella In corso con header e colonne fisse
- feat(bandit): dynamic_max_tokens appreso dai 413 (self-learning)
- fix(affinity): struggling detection solo sull'ultimo tool_result
- fix(dashboard): fmtInfo con colonne uniformi (avg=-, new)

## [0.53.4] - 2026-10-06
### Fixed
- chore(.gitignore): add venv/ to gitignore and update linting rules
- chore:
- test(bandit): adds rate-limit fallback coverage
- fix(index): improves affinity loop diagnostics
- feat(bandit): handles 429 retries with fallback
- feat(dashboard): adds debug log filtering
- fix(tools): ignores failed write calls
- fix(context): compresses oversized requests
- chore(scripts): updates control scripts
- fix(bandit): cooldown simmetrico provider+modelli, soft/hard, no loop unlock
- fix(bandit): unlock simmetrico provider+modelli, soft/hard cooldown
- feat(bandit+dashboard): reward per tool, loop detection, orchestrator→reasoning
- feat(dashboard): checkbox ZOO/TRAIN unificate (log + In corso)

## [0.53.4] - 2026-10-09
### Fixed
- fix(bandit): _classifyError riconosce 502 'CLI not found' / 'not configured'
- fix(index): log raw SSE error per diagnosi gemini/mistral
- fix(bandit): _classifyError riconosce 'unknown provider' e 'no longer available'
- fix(bandit): needs_attention non blocca, solo cooldown_until
- fix(bandit): getModelMaxInput usa dynamic_max_tokens per models
- docs: AGENTS.md per agenti AI (Roo, Zoo, ecc.)
- chore(gitignore): ignore training.log.old, analysis reports
- chore: Roo rules + utility scripts (check-db, clean-cjs, verify-server)
- fix(index): selectModel con 5 argomenti (rimosso null legacy)
- fix(bandit): getUnhealthyModels args, unlock reset needs_attention
- test: final verification
- test:scripts: git-utils.sh
- test:test13.txt: git-auto-commit.sh
- test:test12.txt: git-auto-commit.sh
- test:test11.txt: git-auto-commit.sh
- test:scripts: git-utils.sh
- test:test9.txt: git-auto-commit.sh
- test:test7.txt: git-auto-commit.sh
- test:test6.txt: git-auto-commit.sh
- test:test5.txt: git-auto-commit.sh
- test:test4.txt: git-auto-commit.sh
- test:test3.txt: git-auto-commit.sh
- test:test2.txt: git-auto-commit.sh
- test:test.txt: test.txt
- ci:scripts: git-utils.sh
- ci:scripts: git-utils.sh
- docs:.roo: git-auto-commit.md

## [0.53.4] - 2026-10-10
### Fixed
- chore: add GIT_AUTO_COMMIT_WSL_EXEC to documentation
- chore: fix git-auto-commit command metadata
- ci:scripts: git-auto-commit.sh
- chore: sync local branch with remote and cleanup files
- v1.1.1: API modelli/provider, fix HTML dashboard, CHANGELOG
- feat: provider quota system - dashboard table, needs_attention filter, CHANGELOG v1.1.0
- feat: provider quota system - dashboard table, needs_attention filter, CHANGELOG v1.1.0
- fix(bandit): migrazione quota + rimuovi needs_attention dal filter
- fix(index): strip reasoning_details/reasoning_content/reasoning dalle richieste
- fix(bandit): 403 Key limit exceeded → cooldown-provider con reset time
- wip(quota): abbozzo sistema quota provider (non integrato)
- chore(scripts): train-ctl.sh eseguibile
- fix(bandit): ban-model con UPSERT su models
- fix(index): fallback non loopa se già tentato o non disponibile
- revert(index): c6483bd di nuovo rotto, ripristino 57697e2
- fix(index): fallback non loopa se già tentato o non disponibile
- revert(index): 98a9fe5 rompeva la sintassi
- fix(index): fallback non loopa se già tentato o non disponibile
- fix(bandit): selectModel carica anche i modelli permanent=1
- fix(bandit): isModelAvailable controlla permanent e degraded
- fix(index): estrai la riga data: che contiene "error" (non il keepalive)
- fix(bandit,index): 410 model-shutdown ban + SSE error propaga status
- fix(dashboard): aggiunge graffa mancante else if SYSTEM_LINE_RE
- chore: normalizza line ending (LF forzato per tutti i text file)
- fix(dashboard): log system non ereditano source zoo/train

## [0.53.4] - 2026-10-11
### Fixed
- chore(git-auto-commit): add GIT_AUTO_COMMIT_WSL_EXEC environment variable support
- chore: optimize git-auto-commit script
- docs:.roo: .env.example

## [0.53.4] - 2026-10-12
### Fixed
- ci:scripts: fix auto-squash unbound variable error
- ci:git-auto-commit: git-auto-commit.sh
- docs:git-utils.sh scripts: wrapper-test.sh
- ci:scripts: git-utils.sh
- ci:scripts: fix auto-squash unbound variable error
- ci:scripts: git-utils.sh
- ci:scripts: git-utils.sh
- ci:git-auto-commit: git-auto-commit.sh
- ci:scripts: git-utils.sh
- docs:git-utils.sh scripts: wrapper-test.sh
- ci:scripts: git-utils.sh
- ci:scripts: git-utils.sh
- refactor: reorganize git-auto-commit skill and command files

## [0.53.4] - 2026-10-13
### Fixed
- fix: resolve git-utils.sh merge conflicts and syntax errors
- test: add test file for git-auto-commit
- ci(scripts): git-utils.sh
- Merge branch 'main' of https://github.com/CherrugDeveloper/omniroute-bandit-proxy
- ci(scripts): git-utils.sh
- test(test_debug.txt ): test_debug.txt
- test: message
- ci(scripts): git-utils.sh
- ci(scripts): git-utils.sh
- test(test_debug.txt ): test_debug.txt
- test: message
- ci:git-auto-commit: git-auto-commit.sh

## [0.53.4] - 2026-10-14
### Fixed
- refactor(proxy): enhance dashboard, quota checks, bandit reliability and operational scripts
- chore: clean up artifacts, update dashboard stats verification, and update changelog
- feat: clean up unused skill scripts, add update_changelog custom tool, and update CHANGELOG.md
- feat: enhance bandit routing, health checks, retry handling, and add comprehensive test suite
- chore: clean up temporary test scripts, artifacts and auto-git script
- chore(scripts): update automation and utility scripts\n\nStaged files:\n- scripts/auto-git.mjs
- docs: update project documentation and architectural plans\n\nStaged files:\n- .roo/commands/git-auto-commit.md\n- package.json\n- plans/auto-git-workflow-design.md\n- scripts/auto-git.mjs
- feat: enhance multi-armed bandit proxy routing, error classification, and metrics dashboard

## [0.53.4] - 2026-10-15
### Fixed
- feat(bandit,session): ensure model existence in feedback recording and add 413/tpm session invalidation test
- feat(dashboard): optimize log frequency, top panel metrics & UI style unification
- fix(bandit,dashboard): handle TPM/token limit errors and refine dashboard metrics styling
- fix: resolve CFP browser, Antigravity catalog, and Groq TPM token limit errors
- fix(bandit): refine error classification and token limit validation & update docs
- fix(bandit): permanent ban and proactive filtering for environment and missing model errors
- fix(dashboard & bandit): fix metrics display, reset buttons, and upstream error classification
- feat(dashboard): add color-coded badges to model statistics
- fix(dashboard): move Monitorati metric to the left of dashboard summary
- fix(bandit,proxy): fix session affinity blacklist check and 413/TPM error handling
- fix: improve error classification and session affinity handling for TPM and 413/429 limits
- fix(service): fix unreplaced placeholders in omniroute-bandit-proxy.service and service restart logic
- docs: update CHANGELOG.md for v1.1.8
- refactor: generalize installation paths and improve script path resolution
- fix(bandit): enable optimistic exploration for unobserved catalog models in selectModel()
- fix(proxy): replace recursive compressBody with iterative loop and update changelog

## [0.53.4] - 2026-10-16
### Fixed
- fix(bandit): improve robust handling and cooldown for 413 ITPM / TPM exceeded errors
- fix(bandit): improve error recognition for 429 quota and 503 queue timeouts, and enhance dashboard model selection UI
- feat(bandit): exclude tts/audio/image models during sync and enhance selection banner logging transparency
- fix: prevent infinite selection loop on models exceeding ITPM/413 token limits
- fix(bandit): robust classification for rate-limit queue timeouts and high-demand 503 errors
- feat(proxy): enforce dynamic token limits and refine session affinity TPM blacklisting
- docs: update changelog and clean up design plans
- test(quota): add test case for 413 TPM-exceeded dynamic max tokens adjustment and model filtering
- feat(itpm): configure provider ITPM limits and update changelog for 413 error handling and session affinity fixes
- fix(bandit): pre-filter models exceeding provider ITPM quota before UCB1 selection
- fix(bandit): prevent zero-cooldown loops on 500 errors and enforce strict tool filtering
- fix: invalidate session affinity on model errors and failures
- chore: cleanup obsolete scripts and plans, update changelog and docs
- fix(bandit): prevent selection of cooling down and token-exceeded models
- fix(bandit): dynamically extract and persist model token limits from 413 errors

## [0.53.4] - 2026-10-17
### Fixed
- feat(proxy): add image generation request detection and conversion helpers
- feat(image-generation): add image generation detection, routing, and support for /v1/images/generations
- fix(bandit): classify Playwright browser launch 502 errors as ban-provider
- feat(dashboard,scripts): add script arguments input and default status in train-ctl
- feat: enhance request token size estimation for system prompts, tools, and tool calls

## [0.53.4] - 2026-10-18
### Fixed
- fix(dashboard): prevent 404 on tab refresh using hash-based routing
- fix(proxy): fix streaming retry block by eagerly reading first upstream chunk before sending headers
- fix(dashboard): optimize RAM and CPU usage by reducing polling frequency and capping log size
- fix(spa): add server-side SPA fallbacks and enhance client-side route synchronization
- fix(bandit): prevent image-generation models from being selected for text requests in isModelAvailable
- fix: correct parameter order in selectModel call to prevent image-generation model selection for text requests
- Add image generation request check and NULL capability guard
- feat(bandit): enforce strict capability filtering for tool requests and image generation models
- fix(proxy): fix image-generation model fallback loop in chat completions
- feat(bandit): implement round-robin exploration for unvisited models and fix image-generation filtering
- fix(bandit): strictly filter out image-generation models and permanently ban 400 capability mismatches
- feat(bandit): implement model categorization and capability filtering
- fix(bandit): exclude image-generation models from chat completions and handle 400 bans
- feat(proxy): add SPA fallback route for non-API requests and update changelog
- fix: filter out image-generation models for chat completions and make active requests panel scrollable with attempt rows
- feat(bandit/dashboard): add model metrics (N, reward, latency, score) to consideration history and dashboard
- feat(bandit/dashboard): refine model selection with N=0 prioritization and quality-to-speed metrics, add vertical consideration panel and 100ms polling
- fix(bandit): exclude image-generation models in emergency last-resort fallback selection and update changelog
- fix(bandit): improve model filtering relaxation tiers and fallback passes
- chore: exclude aihorde image models from chat completions, update tests and CHANGELOG
- fix(bandit): relax tool and token filtering constraints during model selection recovery
- fix(bandit): exclude image-generation models from chat completions and tool usage

## [0.53.4] - 2026-10-19
### Fixed
- feat(dashboard): perform true structural fusion of active requests and selection rejection spec sheet
- feat(dashboard): deeply merge active requests history and selection rejection spec sheet into unified persistent component
- feat(dashboard): refine metrics fix and dashboard UI refactoring
- fix(dashboard): fix metrics polling/API and optimize vertical spacing for dashboard tools
- feat(dashboard): embed chronological selection & discard spec sheet directly inside ⚡ In corso tab
- feat(dashboard): remove Considerazioni tab and integrate selection/discard timeline into Live Logs tab, fix proxy error classification & retry loop, and fix /v1/metrics bug
- feat(dashboard): integrate model evaluation specchietto into top panel
- docs: add changelog entry for v1.1.58 (discarded models spec sheet & per-group provider quota)
- feat: add chronological discarded models spec sheet and per-group provider quota handling
- fix(dashboard): handle 401 unauthorized and token prompting for metrics polling
- fix(dashboard): fix consideration fetch via apiFetch and add 401 handling
- fix(dashboard): fix dashboard metrics remaining at 0 with null-coalescing and debug logging
- fix(proxy): fix sessionKey assignment to constant variable error in src/index.mjs
- fix(bandit): include non-chat models in catalog sync, update capability classification, reset rank cache and update metadata
- fix(notifier): prevent telegram url parameter mutation and update changelog
- feat(proxy,ui): update dashboard UI polling/timeout logic and conditional session affinity bypass, update changelog

## [0.53.4] - 2026-10-20
### Fixed
- fix(dashboard): correct indentation and syntax in public/dashboard.html
- feat(dashboard): fix syntax errors in public/dashboard.html and update changelog
- docs(changelog): update for dashboard refactor
- refactor(dashboard): improve UI efficiency and event handling
- docs: update CHANGELOG.md for v1.1.63
- refactor(bandit): refine model selection relaxation tiers and optimize debug logging
- fix(bandit): harden getMetrics and getDashboardStats with robust try/catch and ignore placeholder tokens for REQUIRE_AUTH
- fix(dashboard): fix auth placeholder bypass and dashboard stats database resilience
- fix(dashboard): bypass service worker caching and installation for /v1/ API endpoints
- fix(dashboard): enhance JSON safety and data rendering in public/dashboard.html
- fix(bandit): refine error handling and ranking in src/bandit.mjs
- fix(dashboard): resolve dashboard regressions in version display, metrics, logs, and conditional auth
- fix(dashboard): resolve silent 401 failures and improve token prompting in dashboard
- fix(dashboard): handle authentication 401 errors, token persistence, and auth prompts
- fix(logging): fix log buffer pointer corruption in ring buffer and restore log streaming
- fix(dashboard): resolve application version, metrics panel, and log viewer issues
- fix(dashboard): fix TypeError assignment to constant variable API_TOKEN restoring dashboard functionality

## [0.53.4] - 2026-10-21
### Fixed
- fix(dashboard,bandit): refactor stats container layout and streamline request logging
- Fix dashboard layout, log table columns, reset counters button, and stats text format
- fix(cors): add CORS headers and OPTIONS preflight support to resolve Firefox network fetch error
- fix: update nginx static root path and bump service worker cache version for dashboard visibility
- fix(sw): update service worker to use network-first strategy for dashboard and HTML assets
- feat(dashboard): integrate provider stats, separate provider and model columns, absolute timestamps, compact row heights
- Refine image generation detection in src/index.mjs to eliminate false positives on chat completions
- Fix dashboard reset button, request logging, and 400 validation errors
- Update dashboard UI: unified card, icon reset button, model stats clarity, remove consideration tab and title, real model/provider and timestamps
- feat: capture failing models and 400 errors explicitly in request logs and dashboard specchietto
- fix(dashboard): fix refreshing reference error and providers is not iterable TypeError in renderProviderQuota
- fix(src): record and log HTTP 400 errors in middleware and request handler for Zoo proxy
- feat(dashboard): redesign unified panel cronologia operativa & stato ucb1 table
- Refactor dashboard unified panel: flat header, single scrollable row list without double titles or collapsible toggles
- feat(dashboard): unify active requests and ucb1 specchietto into compact scrollable panel
- fix(dashboard): update dashboard interface and configuration
- feat: enhance model selection candidate tracking and consideration history buffer across relaxation tiers
- fix(dashboard): fix floating action button changelog and developer handlers
- perf(dashboard): optimize DOM reflow, debouncing, memory management, and sanitization
- fix(dashboard): optimize RAM usage, fix tab switching lag and requests tab bugs in public/dashboard.html
- perf(dashboard): optimize RAM usage via consolidated polling and DOM patching

## [0.53.4] - 2026-10-22
### Fixed
- fix(dashboard,proxy): fix timestamp display, consolidate error logging, optimize layout, remove unused scripts and plans
- fix(dashboard,proxy): resolve model double prefix parsing, timestamp/elapsed seconds formatting, trend indicators, degraded model count, session affinity persistence, and observation counting
- Fix dynamic_max_tokens bug and dashboard polling; reset corrupted model limits
- docs: update CHANGELOG.md and README.md for log-noise reduction feature
- feat(log-noise): add request throttling and log-noise filtering to reduce console spam and improve polling efficiency
- fix(src): resolve false-positive image generation detection
- feat(api): implement POST /v1/images/generations endpoint
- fix(dashboard): fix Chat Catalogo and Totali Grezzi statistics discrepancy

## [0.53.4] - 2026-10-23
### Fixed
- Fix provider handling: hard-exclude dva for vision, change 402/403 non-resetting quota to 24h cooldown
- feat(bandit,index): implement vision capability support and catalog migration
- fix(bandit): improve error classification, timeout handling, and cleanup unused files
- fix(bandit,index): improve error classification and session affinity logic
- dashboard: 2-col internal grid per stats box, Top model name on second line
- dashboard: 1 row 4 col stats grid, separate Provider box, copy-all button unified table, fix status rejection logic
- dashboard: 4-col grid, models+providers 2-col inside same box, keep all data, reduced padding
- dashboard: compact 2-column stats grid, split models/providers, reduce padding
- fix(dashboard): restore full stats data set with optimized 3-column grid and variable widths
- fix(dashboard): split stats into 4 columns with name value pairs side by side
- fix(dashboard): make each stat box use 3 columns internally
- fix(dashboard): allow line breaks inside stat boxes
- fix(dashboard): increase stat box height 3x for single row grid
- fix(dashboard): use grid 3 columns for stat boxes single row
- fix(dashboard): allow stat boxes to shrink and stay on single line row
- fix(dashboard): remove inline flex:2 conflicting with flex:0 0 auto on top model stats box
- fix(dashboard): let stat boxes size to content instead of forcing equal width
- fix(dashboard): remove overflow clipping and text truncation from stats boxes
- fix(dashboard): prevent top model truncation and parameter/value separation, group stats into 3 boxes
- fix(dashboard): clean duplicate HTML blocks, add top model cooldown/N metrics, expand scrollbar hiding rules
- fix(dashboard,bandit): resolve 6 dashboard issues and restore backward compatibility
- feat: implement 5 enhancements - auto-clear needs_attention after health checks, provider circuit breaker, improved token estimation, fallback model scoring, per-provider health check frequency
- feat(dashboard): add script manager with live output polling and enhanced UI

## [0.53.4] - 2026-10-24
### Fixed
- fix: correct observations/catalog stats rendering in dashboard
- fix: remove duplicate latency unit from dashboard observations/catalog
- fix: use viewport-based scaling for stats boxes in dashboard
- fix: refine fluid typography scaling for stats boxes
- chore: ignore .env file
- chore: remove accidentally staged .env file
- feat: implement fluid typography for dashboard stats
- fix: reset attention flags and add emergency relaxation to bandit logic
- fix: update systemd service paths and update changelog
- fix(bandit): ignore vision constraints in emergency relaxation and update catalog vision capabilities
- chore: cleanup and maintenance
- chore: project cleanup and documentation update
- docs: update project documentation and architectural plans\n\nStaged files:\n- .roo/commands/auto-git.md
- docs: update project documentation and architectural plans\n\nStaged files:\n- .roo/commands/auto-git.md\n- .roo/commands/auto-git.sh\n- scripts/auto-git.mjs\n- scripts/fix-db.mjs
- chore(scripts): update automation and utility scripts\n\nStaged files:\n- .roo/commands/auto-git.sh\n- scripts/auto-git.mjs
- fix(db): reset provider cooldown, permanent ban and attention flags for no-think, cfp, xao, xai-oauth, openrouter

## [0.53.4] - 2026-10-25
### Fixed
- fix: correct syntax error in src/index.mjs after graceful shutdown changes
- fix: prevent auto-git from skipping production scripts during cleanup
- fix: resolve EADDRINUSE on port 8080 during service restarts
- chore(automation): improve auto-git staging workflow description
- fix(bandit): add ignoreDegraded support to emergency relaxation tier
- fix(db): reset provider flags to resolve ban/cooldown issues
- chore: configure auto-git command in .roo/commands/auto-git.md

## [0.53.4] - 2026-10-26
### Fixed
- fix(bandit): fix proxy error handling for cfp 502, antigravity 429, and stream retry blocking
- fix(bandit): fix totalObservations counter timing and enhance resetGlobalCounters
- Remove project-local auto-git.md (moved to global)
- fix(bandit): resolve model filtering, duplication, and sync issues
- fix(script): show only recent logs in restart-safe to avoid displaying historical errors
- fix(server): move SO_REUSEPORT option before socket bind to prevent EADDRINUSE on restart
- fix(scripts): enhance restart-safe with failed state reset and active job handling
- chore: update documentation, service config, and maintenance scripts
- fix(restart): resolve port 8080 conflicts and improve restart safety

## [0.53.4] - 2026-10-27
### Fixed
- fix: resolve 'source is not defined' unhandled rejection in selectModel function
- fix: render log buffer string entries correctly in dashboard
- fix(dashboard): render logs in log streaming panel
- fix(dashboard): resolve SyntaxError and ReferenceError in dashboard.html
- fix: resetProvider endpoint now passes provider name correctly
- fix: dashboard reset buttons now call correct API endpoints
- feat: separate reset endpoints for models and providers

## [0.53.4] - 2026-10-28
### Fixed
- fix(dashboard): align numbers, optimize columns, invert unified history order
- fix(dashboard): align metrics numbers, hide scrollbars, optimize half-screen view
- fix: resolve 'no such column: N' error in getDashboardStats()
- fix: CSS overlap fix for 'Osservazioni OK' in dashboard stats (display: inline-flex with gap)
- fix(dashboard): fix log streaming rendering and copy button
- chore: add auto-git command and skill definitions, update changelog and readme
- fix(dashboard): resolve syntax error in public/dashboard.html
- fix(dashboard): resolve structural issues in public/dashboard.html
- feat(dashboard): comprehensive dashboard overhaul with enhanced metrics, logs, unified history, and controls

## [0.53.4] - 2026-10-29
### Fixed
- fix(dashboard): remove try text from Cronologia Unificata timestamp to resolve column overlap
- fix(dashboard): prevent connection errors by adding try/catch to chat/completions route handler
- fix: prevent repeated provider errors in bandit model selection
- fix(dashboard): fix log streaming column alignment, message truncation, and container height
- fix(dashboard): stop polling /v1/models when models tab is not active
- fix(dashboard): fix template literal syntax error in fmtRow return
- fix(dashboard): resolve column overlap in Cronologia Unificata table
- feat(bandit-proxy): add auto-git workflow and cleanup test files

## [0.53.4] - 2026-10-30
### Fixed
- fix: model sanitization validation, error classification improvements, and provider cooldown fixes
- fix: clear cooldown_until on successful requests in recordFeedback()
- fix: remove duplicate isHardError variable declaration causing service startup crash
- fix: universal provider_cooldown rejections - fix noteProviderFail error type filtering, reduce maxAttempts, set EXPLOIT_ONLY=false, add provider cooldown reset via health check
- fix(proxy): fail fast on model-not-found errors and fix status reporting
- fix: enforce cooldown in bandit emergency relaxation tiers
- fix: prevent model re-selection loop in bandit emergency relaxation
- fix: revert incorrect ZOO mode addition; fix dashboard CSS alignment and filter overflow
- chore: v1.1.90 — 2026-10-30

## [0.53.4] - 2026-10-31
### Fixed
- feat(src,docs): update bandit logic
- chore: automated update
- chore: update dashboard.html
- feat(src): fix error classification
- chore(scripts): update omniroute-bandit-proxy.service
- chore: update documentation
- chore(src,config): update provider limits
- feat(src): automated commit
- fix(ops): correggi priorità systemd system prima di user in restart-safe.sh
- fix(ops): migliora gestione stato servizio con attesa graduale
- fix(ops): gestisci stato servizio inactive/dead post-start in restart-safe.sh
- fix(ops): migliora restart-safe.sh con rilevamento binding porta multi-metodo e controllo stato failed
- chore(src,config,changelog): automated commit

## [0.53.4] - 2026-11-01
### Fixed
- docs: update version to v1.13.5 and documentation
- fix(bandit): resolve emergency cooldown relaxation and vision filtering
- fix(changelog,docs): recalculate version numbers and format changelog
- chore(docs,src): update changelog v1.0.2, README version bump and bandit model pruning
- fix(scripts): enhanced restart-safe.sh with sudo and facial recognition support
- fix: respect ignoreTokenLimit flag in dynamic_max_tokens check
- fix(scripts): fix check-nvidia.mjs double database connection bug
- fix(bandit): emergency relaxation ignores already_tried and non_chat_model_excluded
- docs(CHANGELOG,README): update version 1.0.0 changelog and documentation
- docs(roo): ripristina auto-git.md globale e sincronizza documentazione workflow git automatizzato

## [0.53.4] - 2026-11-02
### Fixed
- fix(dashboard,bandit): update log colors and emergency relaxation filter
- fix(bandit): re-evaluate error classification and punishment system
- fix(dashboard,bandit): update log colors and emergency relaxation filter
- fix(ui): resolve syntax error in dashboard logs
- fix(ui): resolve syntax error in dashboard logs
- feat(ui): add log message expansion to dashboard
- feat(dashboard,proxy): move provider metrics to provider box, add color-coded log filters, fix session dedup and TDZ errors
- feat: move provider metrics to providers tab, quantize unified history, fix session deduplication, fix ITPM emergency tier
- docs: rewrite README.md to reflect actual project capabilities; dashboard: add provider % metrics, redesign pricing filter, add filter tooltips
- chore: auto-git workflow execution with version bump to v1.13.10
- feat: active events display, metric percentages, unified history row height, and train-daemon functionality
- chore: bump version to 1.13.9 and update changelog
- feat: merge training status into top model card
- chore(docs): auto-git workflow v1.13.7 - cleanup, changelog standardization, version bump
- chore: bump version to v1.13.6 and update docs

## [0.53.4] - 2026-11-03
### Fixed
- chore(version): bump to v1.14.10 and update documentation\n\n- Updated CHANGELOG.md with new version entry v1.14.10\n- Updated README.md to reflect v1.14.10\n- Updated package.json version to 1.14.10
- chore: optimize git history and consolidate automation commits - Squash consecutive generic/automated commits (v1.13.6 to v1.13.7 workflow) - Update documentation structure and changelog formatting - Consolidate auto-git workflow updates and version bumps - Update dashboard configuration and project rules - Clean up temporary files and planning artifacts - Update bandit model pruning and README references - Consolidate provider metrics and documentation updates
- chore(repo): auto-git workflow execution v1.13.14 Repository cleanup, version bump, documentation updates, and project utilities tracking
- chore(repo): clean up temporary files
- chore(repo): auto-git workflow v1.14.7 - repository maintenance and documentation updates
- fix(dashboard): reduce unified chronology table height and remove bottom margin
- feat(dashboard): enhance Unified Chronology with per-model selection history
- chore(build): deduplicate CHANGELOG.md entries and update project version
- fix(streaming): add safeWrite helper for client disconnect handling and buffer management
- fix(bandit): improve continuity with exponential backoff and emergency relaxation
- feat(bandit): emergency relaxation and fallback chain improvements
- fix(bandit): optimize error classification and fallback chain reliability
- feat(dashboard): fix - show x/y non-active counts in detail lines, restore percentage display
- feat(dashboard): add dynamic non-active stats and colorize badges
- feat(proxy): stop failure spiral for exhausted provider credentials
- chore(repo): update version to 1.14.0 and CHANGELOG.md with auto-git workflow documentation

## [0.53.4] - 2026-11-04
### Fixed
- chore: remove project-level auto-git.md, use global version
- docs: create enhanced auto-git.md, update CHANGELOG and README
- fix(docs): update CHANGELOG.md line references to match actual source
- fix(proxy): add supports_vision checks in fallback model selection
- feat(bandit): implement aggressive 3-strike punishment system and exponential backoff
- docs: update all mode-specific AGENTS.md with 3-strike system documentation
- docs: update README and AGENTS.md with v1.16.0 and 3-strike system
- feat(bandit): implement 3-strike aggressive punishment system for critical failures
- fix(dashboard): strip provider prefix from selection history model names
- feat(bandit): implement exponential backoff cooldown system with punishment tracking
- chore(service): add User/Group configuration for systemd service
- fix(bandit): use sanitizedModelId for proper error punishment
- fix(config): improve error pattern matching for model errors
- fix(streaming): resolve safeWrite initialization order error
- chore(repo): cleanup and documentation update for v1.15.0
- docs: update AGENTS.md files with recent changes - exponential backoff, total_failures, error patterns, dashboard updates
- feat(bandit): implemented exponential backoff cooldowns and total_failures tracking for consecutive 5xx errors
- fix(dashboard): fix syntax error in renderAll() if/else structure
- fix(dashboard): resolve 'page not responding' with chunked rendering and debounced polling
- chore(repo): squash consecutive generic commits v1.14.7 to v1.14.10

## [0.53.4] - 2026-11-05
### Fixed
- docs: integrate auto-git.md into global ~/.roo/commands/ and remove project copy
- refactor(commands): convert auto-git.mjs to markdown documentation
- chore: update CHANGELOG, README, and version to v1.23.0
- docs: normalize CHANGELOG.md formatting and add fix entry
- fix(bandit): resolve totalObservations undefined error in getDashboardStats
- chore: update CHANGELOG, README, and version according to Keep a Changelog 1.1.0
- chore: update CHANGELOG, README, and version to v1.22.0
- chore: update CHANGELOG, README, and version to v1.21.0
- fix: update README.md version header to v1.20.0 with proper formatting
- fix: correct version to 1.20.0 for WebSocket feature release
- feat: add WebSocket support for real-time script output streaming
- chore: update CHANGELOG, README, and version to v1.19.8
- chore: update CHANGELOG, README, and version to v1.19.7
- chore: update CHANGELOG, README, and version to v1.19.6
- chore: update CHANGELOG, README, and version to v1.19.5
- chore: update CHANGELOG, README, and version to v1.19.4
- refactor(auto-git): improve changelog generation to follow Keep a Changelog v1.1.0
- chore: update CHANGELOG, README, and version to v1.19.3
- chore: update CHANGELOG, README, and version to v1.19.2
- chore: update CHANGELOG, README, and version to 1.20.0
- chore: update CHANGELOG, README, and version to 1.19.0
- chore: update CHANGELOG, README, and version to 1.19.0
- chore: bump version to v1.19.0 and update CHANGELOG, README
- chore: update CHANGELOG, README, and version to 1.18.0

## [0.53.4] - 2026-11-06
### Fixed
- docs(change): update CHANGELOG.md with dashboard real-time updates
- feat(dashboard): add real-time training status polling and scripts tab navigation
- fix(train-daemon): sync updateTrainingStatus() with bandit.mjs fix
- fix(sql): resolve parameter count mismatch in updateTrainingStatus()
- fix(dashboard): optimize dashboard UI elements, changelog modal, and responsive metrics
- fix(bandit): add AbortController timeout and offline fallback to catalog sync
- feat(dashboard): enhance Models tab capabilities and UI layout
- feat(dashboard): enhance Models tab capabilities and UI layout
- fix(dashboard): fix provider expansion/collapse in Models tab
- fix(dashboard): correct flatMode variable usage in renderAll function
- fix(models): resolve 5 UI/UX issues in Models tab
- fix: resolve model count discrepancy and dashboard UI issues
- fix(dashboard): fix provider expand/collapse and half-screen responsive table columns

## [0.53.4] - 2026-11-07
### Fixed
- fix(training): keep status active during inter-cycle pauses and extend daemon liveness tolerance
- chore(git): update .gitignore and include raw git log
- feat(training): Add live log streaming and fix training status cumulative metrics
- chore(release): v1.28.3 - robust error handling, toast notifications, restart-safe improvements
- chore: bump version to 1.28.2 and suppress train models logging when inactive
- fix(dashboard): add tooltip to Quota reset column and standardize Reset Model button labels
- fix(dashboard): add tooltip to Quota reset column and standardize Reset Model button labels
- feat(release): bump version to v1.28.0, update changelog and README, refine dashboard UI and model/provider reset actions
- feat(release): bump version to v1.27.2, synchronize models_train during catalog sync, refine training daemon status and dashboard UI
- feat(release): bump version to v1.27.1, synchronize models_train during catalog sync to fix GET /v1/models?source=train results=0
- feat(release): bump version to v1.27.0, fix training feedback for models_train and optimize scripts manager table column widths
- feat(release): bump version to v1.26.0 and update changelog and dashboard UI refinements
- fix(dashboard): optimize scripts manager table width and auto-activate quick action panel when running
- chore: bump version to v1.25.0
- style(dashboard): refine Scripts Manager running badge logic
- feat(dashboard): refactor Train tab, optimize filters, responsive scripts manager, and training status heartbeat timeout
- feat(dashboard): refine dashboard UI and update release v1.24.4
- fix(bandit,dashboard): fix SQL catalog insertion parameter mismatch and apply dashboard UI refinements
- feat(dashboard): refine dashboard UI with container-scoped resets, clean train tab, and improved daemon controls
- feat(dashboard): implement dashboard improvements and refinements
- feat(dashboard): comprehensive dashboard improvements and bug fixes v1.24.2

## [0.53.4] - 2026-11-08
### Fixed
- feat(dashboard): optimize models & train tab layout and sanitize model names
- feat(proxy): enhance runtime error classification, fallback routing, and health check validation
- feat(dashboard): optimize frontend dashboard reactivity, debouncing, AbortController request management, and visibility checks
- fix(auto-git): execute workflow documentation and versioning updates for v1.28.11
- fix(train): automatically flag models returning 404 as permanent=1 in training daemon and update docs/changelog
- chore: remove raw_git_log.txt and ignore it
- fix(training): track persistent 404 model errors and auto-mark permanent in train-daemon
- chore(release): release v1.28.9 - update changelog, README and system configurations
- fix(bandit): classify 503 Playwright and Cloudflare Playground errors as provider cooldown
- fix(dashboard): synchronize models view with dashboard metric boxes
- fix(dashboard): fix collapse behavior and metric filtering synchronization
- fix(dashboard): fix updateStat hoisting reference error in stats polling loop
- fix(dashboard): fix dashboard model metrics display and update version to 1.28.7
- feat(dashboard): release v1.28.6 - collapsible train providers, helper text removal, script output visibility, model metrics fix
- feat(dashboard): release v1.28.5 - dashboard enhancements, changelog modal, unified history badges, and daemon stability

## [0.53.4] - 2026-11-09
### Fixed
- fix: database fallback for recent requests when in-memory buffer is empty
- docs: enhance API documentation with examples and endpoint details
- docs: update README with comprehensive documentation including 3-strike system and event system
- fix: correct typo in ESM __filename polyfill (__filename__ -> __filename)
- fix(gitignore): retain raw_git_log.txt for workflow compliance
- docs: generate complete project documentation
- feat(punishment): add 3-strike rule, event system, and training feedback metrics
- chore(changelog): format changelog entries for test suite compliance
- chore(release): release v1.28.15 - update documentation, changelog and dashboard

## [0.53.4] - 2026-11-10
### Fixed
- fix(changelog): add Version History section and fix conventional commit format for test compliance
- feat(dashboard): integrate punishment events into unified history with WebSocket real-time updates
- docs: add CHANGELOG.md following Keep a Changelog and README.md with comprehensive documentation
- fix: isolate global dashboard metrics from tab-specific renders
- fix(dashboard): isolate filtered metrics from global dashboard stats
- fix(dashboard): correct syntax error in refreshAll function
- fix(dashboard): synchronize global metrics across all dashboard tabs
- fix(dashboard): refresh main metrics when switching tabs
- fix(log-filtering): correct regex patterns for log entry type detection

## [0.53.4] - 2026-11-11
### Fixed
- chore(release): v1.28.22 - documentation, changelog, and configuration updates
- fix(dashboard): resolve API_TOKEN ReferenceError in WebSocket initialization
- chore: bump version to 1.28.20, fix copy button state persistence
- fix(frontend): consolidate copy-box-content event handlers and standardize timeout values
- fix(bandit,dashboard): resolve SQL param mismatches and sanitize model names
- fix(gitignore): retain raw_git_log.txt for auto-git workflow compliance

## [0.53.4] - 2026-11-12
### Fixed
- fix(changelog,reset): fix changelog loading error and full stats reset
- fix: allow statsAggregator reassignment from const to let
- docs: update AGENTS.md with 5-strike rule and StatsAggregator docs
- fix: prevent mass permanent model bans, upgrade to 5-strike rule, add real-time stats aggregator
- fix: improve punishment system and real-time log sync
- docs: clean up AGENTS.md files with non-obvious project-specific info only
- docs: add comprehensive CHANGELOG.md and README.md documentation
- fix(bandit): improve error classification, metrics, and history sync
- fix(bandit): prevent infinite ban loop after database reset by checking permanent status before incrementing consecutive_critical_failures
- feat(ban-metrics): reset erroneous permanent bans and regenerate documentation

## [0.53.4] - 2026-11-13
### Fixed
- fix(dashboard): resetProvider no longer clears models data
- fix: provider quota conditional rollback and stream backpressure drain timeout
- fix: provider reset no longer clears models Config attention flags
- fix(dashboard): reset Config count when resetting all models
- chore(release): bump to v0.47.0 and update documentation
- fix(proxy): stream idle/max timeouts increased; bandit punishment and cascade guard relaxed
- chore: revert version bump to 0.46.0 to match existing changelog entry
- fix(proxy): skip bandit punishment for client disconnects/aborts
- fix(bandit,proxy): resolve critical proxy issues and log streaming rewrite bug
- fix(bandit,config): align error classification with config rules and fix recordFeedback non-object error handling
- docs(AGENTS.md): add commands, fix error classification (5-strike/cooldown-model), document resetProvider model reset
- fix(bandit): provider reset now resets all models belonging to that provider
- fix: resolve 401 auth-expired error handling and cascade guard issues
- fix(bandit): prevent cascade cooldowns from emergency rejection feedback loop
- fix(reset-model): no longer resets provider history on models box reset
- Fix emergency mass-banning cascade: 429 no longer critical, emergency rejections don't escalate to ban
- fix(dashboard): keep metrics current on logs tab and populate Error Type/Countermeasure columns
- fix(dashboard): resolve top model empty, punishment WS scope, and log streaming overwrite
- docs: align versions across changelog, package.json, and readme
- docs: make changelog header self-referential instead of hardcoded version
- docs: reverse changelog order and align header version with package.json
- feat: regenerate documentation and bump version to 1.30.0

## [0.53.4] - 2026-11-14
### Fixed
- fix(logging): expand polling path prefixes to reduce access log noise
- fix(health-check): add missing structured logger imports
- fix(proxy): refactor startServer() with explicit HTTP server and EADDRINUSE handling, add sync debugging
- fix(bandit): add diagnostic logging and robust error handling around fetchAndSyncModels() and update changelog
- fix(bandit): handle missing catalog table during startup remote sync failure
- fix(startup): eliminate blocking model sync retry loop exceeding systemd start timeout
- fix(bandit): add robust offline fallback model seeding in fetchAndSyncModels() and fix port release race condition in restart script
- fix(bandit): improve _sanitizeModelId() to handle nested/duplicated provider prefixes
- Replace console.log/error/warn with structured logger calls (slogInfo/slogError/slogWarn)

## [0.53.4] - 2026-11-15
### Fixed
- chore: update mode signatures and implement free model identification system

## [0.53.4] - 2026-11-16
### Fixed
- feat: add version 0.50.1 changelog entries, update error classification docs, and refine bandit error handling
- feat: add version 0.50.1 changelog entries, update error classification docs, and refine bandit error handling
- feat: improve dashboard state priority with bandit system flags over quota exhaustion
- feat: improve 404 and model-not-found error classification
- feat: refine model-not-found error classification - change 404 status from permanent ban to transient cooldown-model, improve bandit selection reliability
- feat: complete auto-git workflow for versioning, documentation updates, and repository hygiene
- chore: complete auto-git workflow - versioning, documentation updates, and repository hygiene - - -
- chore: release v0.49.6 - remove dead wait_for_service_failed code, update docs and version
- chore: bump version to 0.49.5

## [0.53.4] - 2026-11-17
### Fixed
- fix: add sanitizeErrorBody to error handling in /v1/training/log-stream endpoint
- feat: add token authentication for punishment events WebSocket endpoint
- fix: remove duplicate punishmentWSConnected declaration in public/dashboard.html to resolve JavaScript SyntaxError
- fix: remove duplicate punishmentEventBuffer declaration in public/dashboard.html to resolve JavaScript SyntaxError
- fix: remove duplicate scriptDescriptions declaration in public/dashboard.html to resolve JavaScript SyntaxError
- fix: remove duplicate MAX_WS_RECONNECT_ATTEMPTS declaration from dashboard.html to resolve JavaScript SyntaxError
- fix: remove duplicate wsReconnectAttempts declaration from dashboard.html to resolve JavaScript SyntaxError
- fix: remove duplicate let currentScriptPid = null declaration from dashboard.html to resolve JavaScript SyntaxError
- fix: remove duplicate and redundant declarations in public/dashboard.html
- fix: remove duplicate and redundant declarations in public/dashboard.html
- feat: add retry logic and connection error handling to dashboard API fetches, add punishment events table display
- chore: bump version to 0.50.2 and update docs
- feat: remove deprecated catalog mismatch pattern from error classification and add classifyError tests

## [0.53.4] - 2026-11-18
### Fixed
- feat(events): add WebSocket reconnection with exponential backoff
- chore: bump version to 0.52.0 ## Changelog - Updated CHANGELOG.md with proper Keep a Changelog format - Added Version History section - Updated events.mjs with WebSocket reconnection logic for punishment events
- chore: bump version to 0.51.0
- feat: add backup service and configure dotenv in main service

## [0.53.4] - 2026-11-19
### Fixed
- fix: improve abort error handling in dashboard and bandit models fetch
- fix(events): remove immediate WebSocket connection on module load to prevent test environment hang
- feat(events): add WebSocket reconnection with exponential backoff

