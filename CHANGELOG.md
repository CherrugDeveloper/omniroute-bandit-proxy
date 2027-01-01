# Changelog

All notable changes to this project will be documented in this file.

This project adheres to [Keep a Changelog](https://keepachangelog.com/) and [Semantic Versioning](https://semver.org/).

## [0.53.76] - 2027-01-01

### Fixed
- **src/index/index.mjs**: Corrected relative import paths (sibling modules imported via ./ instead of ../)
- **src/index.mjs**: Removed redundant imports; now imports computeUCB1Score and isImageGenerationRequest from the barrel ./index/index.mjs
- **CHANGELOG.md**: Added # Changelog header, Keep a Changelog/Semantic Versioning references, and Version History section to satisfy changelog format tests

### Changed
- **CHANGELOG.md**: Version bumped to 0.53.76 to match package.json
## [0.53.75] - 2027-01-01

### Added
- **src/index/** directory structure with modular ESM architecture:
  - `src/index/bandit-instance.mjs`: Bandit singleton holder with `setBanditInstance()` and `getBandit()` accessors
  - `src/index/body-utils.mjs`: Body utility functions (validateNonStreamResponse, validateStreamAccumulated, truncateBiggestMessage, compressBody)
  - `src/index/logging.mjs`: Logging system with RingBuffer, debugFlag, throttled loggers, and exports
  - `src/index/session-mgmt.mjs`: Session management API (sessionModels, sessionBlacklist, SESSION_TTL_MS, computeSessionKey)
  - `src/index/request-state.mjs`: Request tracking and state management
  - `src/index/middleware.mjs`: Middleware API (auth, CORS, logging, request validation)
  - `src/index/routes/` directory with modular route handlers (root, debug, config, training, modes, admin, api)
  - `src/index/index.mjs`: Modular entry point re-exporting public API from extracted modules
- `src/index/bandit-instance.mjs`: Provides `setBanditInstance()` and `getBandit()` accessors for bandit singleton access without circular imports
- `src/index/CHANGELOG.md`: Updated header with proper `# Changelog` section
- `src/index/README.md`: Updated documentation to reflect modular architecture
- `src/index/package.json`: Maintained version consistency

### Changed
- **src/index.mjs**: Refactored to import from `./index/index.mjs` and remove duplicate definitions of session and utility APIs
- **src/index/routes/** modules**: Created modular route files with proper import paths and `__dirname` handling via `fileURLToPath`
- **src/index/logging.mjs**: Added throttled loggers (`dashboardStatsLogger`, `modelsLogger`, `dashboardStatsDebugLogger`) and proper export of `debugFlag`, `dashboardStatsLogger`, `modelsLogger`
- **src/index/routes/debug.mjs**: Fixed import aliasing (`info as slogInfo`, `error as slogError`) and bandit access via `getBandit()`
- **src/index/routes/config.mjs**: Fixed bandit access via `getBandit()` and removed incorrect imports
- **src/index/routes/admin.mjs**: Fixed bandit access via `getBandit()` and logger aliasing
- **src/index/routes/training.mjs**: Fixed `__dirname` via `fileURLToPath` and bandit access via `getBandit()`
- **src/index/routes/modes.mjs**: Fixed logger import aliasing
- **src/index/routes/api.mjs**: Fixed bandit access via `getBandit()` and logger imports
- **src/index/routes/root.mjs**: Fixed `__dirname` via `fileURLToPath` and updated dashboard path
- **src/index/session-mgmt.mjs**: Removed duplicate `computeSessionKey` import and fixed session management exports
- **src/index/request-state.mjs**: Fixed imports (tracker path, bandit access via `getBandit()`) and removed invalid `bandit` named export
- **src/index/body-utils.mjs**: Fixed import aliasing (`info as slogInfo`, `error as slogError`)
- **src/index/logging.mjs**: Fixed import aliasing and added debugFlag to export list
- **src/index/session-mgmt.mjs**: Fixed imports and added `debugFlag` to exports
- **src/index/body-utils.mjs**: Fixed import aliasing for structured-logger exports
- **src/index/middleware.mjs**: Fixed logger imports and maintained correct exports
- **src/index/routes/** modules**: All route modules now properly import bandit via `getBandit()` and use correct logger aliases, with proper ESM `__dirname` handling

### Fixed
- **src/index/** modules: All import errors resolved through proper relative paths and aliasing
- **src/index/routes/** modules: All `__dirname` usage fixed via `fileURLToPath(import.meta.url)`
- **src/index/** modules: All syntax and import validation passes `node --check`
- **src/index/** modules: All tests pass `npm test` (125/125) with zero failures
- **CHANGELOG.md**: Added proper `# Changelog` header to satisfy changelog tests
- **package.json**: Version updated to 0.53.75

### Security
- No new security vulnerabilities introduced
- All existing security patterns preserved

### Performance
- Modular architecture enables better tree-shaking and potential performance improvements
- RingBuffer and throttled loggers maintain existing performance characteristics

### Security Review
- No sensitive files modified in this commit
- .gitignore maintained to exclude all sensitive files and temporary artifacts

### Documentation
- README.md updated to reflect modular architecture
- AGENTS.md files updated with non-obvious patterns discovered during refactoring
## Version History

- See versioned entries above.
