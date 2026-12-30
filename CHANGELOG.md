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

## [0.53.74] - 2026-12-30

### Changed
- **src/bandit.mjs**: Restored the complete monolithic bandit implementation after an incomplete modular refactor
- Removed the incomplete modular files under `src/bandit/` (data-store, classifier, punishment, fallback, provider-mgmt, engine, index) that did not fully implement the required API surface

### Fixed
- Restored missing API methods required by tests and downstream code: `_classifyError`, `close()`, `selectModel()`, `recordFeedback()`, `getModels()`, `getModelsSummary()`, `getMetrics()`, `getDashboardStats()`, `getProviders()`, `getModelRank()`, `getTopModelId()`, `resetTopModel()`, `fetchAndSyncModels()`, `resetUnifiedHistory()`, `getCircuitBreakerStatus()`, `blockModel()`/ `unblockModel()`, `ignoreProvider()`, `reviveModel()`, `setPricingFilter()`, `invalidateRankCache()`, `getLastReward()`, `getLastSelectionHistory()`, `recordRequest()`, `recordRequestStarted()`, `recordRequestError()`, `_parseResetAfter()`, `_parseTokenLimit()`, `_detectModelMode()`, `getSecurityStats()`, and cascade guard counters
- All previously failing test suites (proxy-improvements, context-window-clamp, itpm-quota, model-not-found-classification, training-feedback) now pass

