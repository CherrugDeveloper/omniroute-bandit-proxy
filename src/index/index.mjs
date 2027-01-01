// Modular entry point for the refactored src/index.mjs
// 

// Re-export core session management API
export { sessionModels, sessionBlacklist, SESSION_TTL_MS, computeSessionKey, newRequestId, computeToolRewardMultiplier, sessionHasWritten } from './session-mgmt.mjs';

// Re-export body utilities
export { validateNonStreamResponse, validateStreamAccumulated, truncateBiggestMessage, compressBody } from './body-utils.mjs';

// Re-export logging API
export { RingBuffer, sourceColors, MAX_LOG_ENTRIES, logBuffer, isDebugVerbose, sanitizeErrorBody, _parseRateLimitHeaders, createLogEntry, pushLog, logSuccess, debugFlag } from './logging.mjs';

// Re-export middleware API
export { REQUIRE_AUTH, validateToken, requireAuth, corsMiddleware, manifestNoCacheMiddleware, createRequestLogMiddleware, createBodyValidationMiddleware } from './middleware.mjs';

// Re-export route setup functions (they register the routes on the app)
export { setupRootRoutes } from './routes/root.mjs';
export { setupDebugRoutes } from './routes/debug.mjs';
export { setupConfigRoutes } from './routes/config.mjs';
export { setupTrainingRoutes } from './routes/training.mjs';
export { setupModesRoutes } from './routes/modes.mjs';
export { setupAdminRoutes } from './routes/admin.mjs';
export { setupApiRoutes } from './routes/api.mjs';

// Re-export bandit instance accessors
export { setBanditInstance, getBandit } from './bandit-instance.mjs';

// Re-export other utilities
export { isImageGenerationRequest } from '../request-classifier.mjs';
export { computeUCB1Score } from '../bandit-scoring.mjs';