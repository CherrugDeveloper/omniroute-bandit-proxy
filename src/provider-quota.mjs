import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { error as slogError, info as slogInfo, debug as slogDebug, warn as slogWarn } from "./structured-logger.mjs";


class ProviderQuota {
    constructor(db) {
        this.db = db;
        this.providerLimits = this._loadProviderLimits();
        this._closing = false;
        this._startBackgroundRoller();
        this._cache = new Map();
        this._cacheTTL = 5000; // 5 seconds
        // Schema cache: evita chiamate ripetute a pragma
        this._schemaCache = null;
        this._schemaCacheTime = 0;
        this._schemaCacheTTL = 60000; // 60 seconds cache
    }

    _getTableSchema() {
        const now = Date.now();
        if (!this._schemaCache || now - this._schemaCacheTime > this._schemaCacheTTL) {
            this._schemaCache = this.db.pragma("table_info(provider_history)");
            this._schemaCacheTime = now;
        }
        return this._schemaCache;
    }

    _startBackgroundRoller() {
        // Periodically roll quota windows even without incoming requests,
        // so providers recover from rate-limit exhaustion without needing a request.
        this._bgTimer = setInterval(() => {
            if (this._closing) return;
            try {
                const now = Date.now();
                const providers = this.db.prepare(
                    `SELECT provider FROM provider_history`
                ).all();
                for (const row of providers) {
                    if (this._closing) return;
                    // Conditional roll: only roll providers with pending quota or recent activity.
                    // Skipping idle providers avoids unnecessary DB writes and keeps the
                    // background roller lightweight when traffic is low.
                    if (!this._hasPendingQuota(row.provider, false) &&
                        !this._hasPendingQuota(row.provider, true)) {
                        continue;
                    }
                    this._rollWindows(row.provider, false);
                    if (this._closing) return;
                    this._rollWindows(row.provider, true);
                }
            } catch (err) {
                if (!this._closing) {
                    slogError("[PROVIDER_QUOTA] Background roll error:", err.message);
                }
            }
        }, 60000); // every 60s
    }

    stopBackgroundRoller() {
        this._closing = true;
        if (this._bgTimer) {
            clearInterval(this._bgTimer);
            this._bgTimer = null;
        }
    }

    _hasPendingQuota(provider, isPaid) {
        const group = isPaid ? 'paid' : 'free';
        const minuteCol = `calls_last_minute_${group}`;
        const todayCol = `calls_today_${group}`;
        const resetCol = `quota_resets_at_${group}`;

        const cols = this._getTableSchema();
        const hasGroupCols = cols.some(c => c.name === minuteCol);

        const now = Date.now();

        if (!hasGroupCols) {
            const row = this.db.prepare(
                `SELECT calls_last_minute, calls_today, quota_resets_at FROM provider_history WHERE provider = ?`
            ).get(provider);
            if (!row) return false;
            if (row.quota_resets_at && row.quota_resets_at > now) return true;
            const limit = this.providerLimits[provider];
            if (!limit) return false;
            if (row.calls_last_minute >= limit.rpm) return true;
            if (row.calls_today >= limit.rpd) return true;
            return false;
        }

        const row = this.db.prepare(
            `SELECT ${minuteCol}, ${todayCol}, ${resetCol} FROM provider_history WHERE provider = ?`
        ).get(provider);
        if (!row) return false;

        const providerLimit = this.providerLimits[provider];
        if (!providerLimit) return false;

        const groupLimits = providerLimit.groups && providerLimit.groups[group] ? providerLimit.groups[group] : providerLimit;
        const rpmLimit = groupLimits.rpm || providerLimit.rpm || 100;
        const rpdLimit = groupLimits.rpd || providerLimit.rpd || 1000;

        if ((row[resetCol] && row[resetCol] > now)) return true;
        if (row[minuteCol] >= rpmLimit) return true;
        if (row[todayCol] >= rpdLimit) return true;
        return false;
    }

    _loadProviderLimits() {
        const modulePath = fileURLToPath(import.meta.url);
        const configPath = path.join(path.dirname(modulePath), "..", "config", "provider-limits.json");
        try {
            const content = fs.readFileSync(configPath, "utf8");
            return JSON.parse(content).providers;
        } catch (err) {
            slogError("[PROVIDER_QUOTA] Error loading provider limits:", err.message);
            return {};
        }
    }

    _getQuotaDay(nowMs) {
        const d = new Date(nowMs);
        // Reset at 2:00 AM daily
        if (d.getHours() < 2) {
            d.setDate(d.getDate() - 1);
        }
        return d.toISOString().split('T')[0];
    }

    _rollWindows(provider, isPaid) {
        const now = Date.now();
        const group = isPaid ? 'free' : 'paid';
        const minuteCol = `calls_last_minute_${group}`;
        const startedCol = `calls_minute_started_${group}`;
        const todayCol = `calls_today_${group}`;
        const dateCol = `calls_today_date_${group}`;

        const cols = this._getTableSchema();
        const hasGroupCols = cols.some(c => c.name === minuteCol);

        if (!hasGroupCols) {
            const row = this.db.prepare(
                `SELECT calls_last_minute, calls_minute_started, calls_today, calls_today_date FROM provider_history WHERE provider = ?`
            ).get(provider);
            if (!row) return;
            if (row.calls_minute_started && now - row.calls_minute_started > 60000) {
                this.db.prepare(
                    `UPDATE provider_history SET calls_last_minute = 0, calls_minute_started = ? WHERE provider = ?`
                ).run(now, provider);
            }
            if (row.calls_today_date) {
                const today = this._getQuotaDay(now);
                if (today !== row.calls_today_date) {
                    this.db.prepare(
                        `UPDATE provider_history SET calls_today = 0, calls_today_date = ? WHERE provider = ?`
                    ).run(today, provider);
                }
            }
            return;
        }

        const providerRow = this.db.prepare(
            `SELECT ${minuteCol}, ${startedCol}, ${todayCol}, ${dateCol} FROM provider_history WHERE provider = ?`
        ).get(provider);

        if (!providerRow) return;

        if (providerRow[startedCol] && now - providerRow[startedCol] > 60000) {
            this.db.prepare(
                `UPDATE provider_history SET ${minuteCol} = 0, ${startedCol} = ? WHERE provider = ?`
            ).run(now, provider);
        }

        const quotaDay = this._getQuotaDay(now);
        if (providerRow[dateCol] && quotaDay !== providerRow[dateCol]) {
            this.db.prepare(
                `UPDATE provider_history SET ${todayCol} = 0, ${dateCol} = ? WHERE provider = ?`
            ).run(quotaDay, provider);
        }
    }

    /**
     * Ensures provider exists in provider_history with proper quota limits initialized.
     * If provider has rpm_limit=0 and there are configured limits, populates them.
     * @param {string} provider - Provider ID
     */
    _ensureProviderQuota(provider) {
        const providerLimit = this.providerLimits[provider];
        const now = Date.now();
        const quotaDay = this._getQuotaDay(now);
        
        const cols = this._getTableSchema();
        const hasGroupCols = cols.some(c => c.name === 'calls_last_minute_free');
        
        // Check if provider exists
        const existingRow = this.db.prepare(
            `SELECT rpm_limit, rpd_limit FROM provider_history WHERE provider = ?`
        ).get(provider);
        
        if (!existingRow) {
            // Provider doesn't exist - insert with limits
            if (hasGroupCols && providerLimit) {
                const groupLimits = providerLimit.groups && providerLimit.groups.free ? providerLimit.groups.free : providerLimit;
                const paidGroupLimits = providerLimit.groups && providerLimit.groups.paid ? providerLimit.groups.paid : providerLimit;
                const freeRpm = groupLimits.rpm || 0;
                const freeRpd = groupLimits.rpd || 0;
                const paidRpm = paidGroupLimits.rpm || 0;
                const paidRpd = paidGroupLimits.rpd || 0;
                
                this.db.prepare(
                    `INSERT INTO provider_history
                     (provider, fails, cooldown_until, pointer, permanent, rpm_limit, rpd_limit,
                      calls_last_minute_free, calls_minute_started_free, calls_today_free, calls_today_date_free,
                      calls_last_minute_paid, calls_minute_started_paid, calls_today_paid, calls_today_date_paid,
                      quota_resets_at_free, quota_resets_at_paid)
                     VALUES (?, 0, 0, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
                ).run(provider, freeRpm, freeRpd, 0, now, 0, quotaDay, 0, now, 0, quotaDay,
                      0, now, 0, quotaDay, 0, 0);
            } else if (providerLimit) {
                // Legacy schema without group columns
                this.db.prepare(
                    `INSERT INTO provider_history (provider, fails, cooldown_until, pointer, permanent, rpm_limit, rpd_limit, calls_last_minute, calls_today, calls_minute_started, calls_today_date)
                     VALUES (?, 0, 0, 0, 0, ?, ?, 1, 1, ?, ?)`
                ).run(provider, providerLimit.rpm || 0, providerLimit.rpd || 0, now, quotaDay);
            } else {
                // No config - insert with zeros
                this.db.prepare(
                    `INSERT OR IGNORE INTO provider_history (provider, fails, cooldown_until, pointer, permanent, rpm_limit, rpd_limit) VALUES (?, 0, 0, 0, 0, 0, 0)`
                ).run(provider);
            }
        } else if (existingRow.rpm_limit === 0 && providerLimit) {
            // Provider exists but has zero limits - update with configured limits
            if (hasGroupCols) {
                const groupLimits = providerLimit.groups && providerLimit.groups.free ? providerLimit.groups.free : providerLimit;
                const paidGroupLimits = providerLimit.groups && providerLimit.groups.paid ? providerLimit.groups.paid : providerLimit;
                const paidRpm = paidGroupLimits.rpm || 0;
                const paidRpd = paidGroupLimits.rpd || 0;
                
                // Set calls to 0 so they'll be incremented on next call
                this.db.prepare(
                    `UPDATE provider_history SET
                        rpm_limit = ?, rpd_limit = ?,
                        calls_last_minute_free = 0, calls_minute_started_free = ?, calls_today_free = 0, calls_today_date_free = ?,
                        calls_last_minute_paid = 0, calls_minute_started_paid = ?, calls_today_paid = 0, calls_today_date_paid = ?,
                        quota_resets_at_free = ?, quota_resets_at_paid = ?
                     WHERE provider = ?`
                ).run(
                    groupLimits.rpm || 0, groupLimits.rpd || 0,
                    now, quotaDay,
                    now, quotaDay, paidRpm, paidRpd,
                    now, 0,
                    provider
                );
            } else {
                // Legacy schema
                this.db.prepare(
                    `UPDATE provider_history SET
                        rpm_limit = ?, rpd_limit = ?,
                        calls_last_minute = 0, calls_today = 0
                     WHERE provider = ?`
                ).run(providerLimit.rpm || 0, providerLimit.rpd || 0, provider);
            }
        }
    }

    canCall(provider, isPaid = false) {
        if (this._closing) return true;
        const cacheKey = `${provider}-${isPaid}`;
        const now = Date.now();
        if (this._cache.has(cacheKey)) {
            const cached = this._cache.get(cacheKey);
            if (now - cached.ts < this._cacheTTL) {
                return cached.result;
            }
        }

        // Ensure provider exists with quota limits initialized
        this._ensureProviderQuota(provider);

        this._rollWindows(provider, isPaid);

        const group = isPaid ? 'paid' : 'free';
        const minuteCol = `calls_last_minute_${group}`;
        const todayCol = `calls_today_${group}`;
        const resetCol = `quota_resets_at_${group}`;

        const cols = this._getTableSchema();
        const hasGroupCols = cols.some(c => c.name === minuteCol);

        if (!hasGroupCols) {
            const providerRow = this.db.prepare(
                `SELECT calls_last_minute, calls_today, quota_resets_at FROM provider_history WHERE provider = ?`
            ).get(provider);
            if (!providerRow) return true;
            if (providerRow.quota_resets_at && providerRow.quota_resets_at > now) return false;
            const limit = this.providerLimits[provider];
            if (!limit) return true;
            if (providerRow.calls_last_minute >= limit.rpm) return false;
            if (providerRow.calls_today >= limit.rpd) return false;
            return true;
        }

        const providerRow = this.db.prepare(
            `SELECT ${minuteCol}, ${todayCol}, ${resetCol}, quota_resets_at FROM provider_history WHERE provider = ?`
        ).get(provider);

        if (!providerRow) return true;

        let result = true;
        if ((providerRow[resetCol] && providerRow[resetCol] > now) || (providerRow.quota_resets_at && providerRow.quota_resets_at > now)) {
            result = false;
        } else {
            const providerLimit = this.providerLimits[provider];
            if (providerLimit) {
                const groupLimits = providerLimit.groups && providerLimit.groups[group] ? providerLimit.groups[group] : providerLimit;
                const rpmLimit = groupLimits.rpm || providerLimit.rpm || 100;
                const rpdLimit = groupLimits.rpd || providerLimit.rpd || 1000;

                if (providerRow[minuteCol] >= rpmLimit || providerRow[todayCol] >= rpdLimit) {
                    result = false;
                }
            }
        }

        this._cache.set(cacheKey, { ts: now, result });
        return result;
    }

    recordCall(provider, isPaid = false) {
        if (this._closing) return;
        this._rollWindows(provider, isPaid);

        const now = Date.now();
        const group = isPaid ? 'paid' : 'free';
        const minuteCol = `calls_last_minute_${group}`;
        const startedCol = `calls_minute_started_${group}`;
        const todayCol = `calls_today_${group}`;
        const dateCol = `calls_today_date_${group}`;
        const quotaDay = this._getQuotaDay(now);

        // Ensure provider exists with quota limits initialized
        this._ensureProviderQuota(provider);

        const cols = this._getTableSchema();
        const hasGroupCols = cols.some(c => c.name === minuteCol);

        if (!hasGroupCols) {
            const providerRow = this.db.prepare(
                `SELECT calls_last_minute, calls_minute_started, calls_today, calls_today_date FROM provider_history WHERE provider = ?`
            ).get(provider);
            if (!providerRow || !providerRow.calls_minute_started) {
                this.db.prepare(
                    `UPDATE provider_history SET calls_last_minute = 1, calls_minute_started = ?, calls_today = calls_today + 1, calls_today_date = ? WHERE provider = ?`
                ).run(now, quotaDay, provider);
            } else {
                let updates = [];
                let params = [];
                if (now - providerRow.calls_minute_started > 60000) {
                    updates.push("calls_last_minute = 1, calls_minute_started = ?");
                    params.push(now);
                } else {
                    updates.push("calls_last_minute = calls_last_minute + 1");
                }
                if (quotaDay !== providerRow.calls_today_date) {
                    updates.push("calls_today = 1, calls_today_date = ?");
                    params.push(quotaDay);
                } else {
                    updates.push("calls_today = calls_today + 1");
                }
                params.push(provider);
                this.db.prepare(`UPDATE provider_history SET ${updates.join(", ")} WHERE provider = ?`).run(...params);
            }
            return;
        }

        const providerRow = this.db.prepare(
            `SELECT ${minuteCol}, ${startedCol}, ${todayCol}, ${dateCol} FROM provider_history WHERE provider = ?`
        ).get(provider);

        if (!providerRow || !providerRow[startedCol]) {
            this.db.prepare(
                `UPDATE provider_history SET ${minuteCol} = 1, ${startedCol} = ?, ${todayCol} = 1, ${dateCol} = ? WHERE provider = ?`
            ).run(now, quotaDay, provider);
        } else {
            let updates = [];
            let params = [];
            if (now - providerRow[startedCol] > 60000) {
                updates.push(`${minuteCol} = 1, ${startedCol} = ?`);
                params.push(now);
            } else {
                updates.push(`${minuteCol} = ${minuteCol} + 1`);
            }
            if (quotaDay !== providerRow[dateCol]) {
                updates.push(`${todayCol} = 1, ${dateCol} = ?`);
                params.push(quotaDay);
            } else {
                updates.push(`${todayCol} = ${todayCol} + 1`);
            }
            params.push(provider);
            this.db.prepare(`UPDATE provider_history SET ${updates.join(", ")} WHERE provider = ?`).run(...params);
        }
    }

    recordQuotaExhausted(provider, resetAtMs, reason, isPaid = null) {
        this.db.prepare(
            `INSERT OR IGNORE INTO provider_history (provider, fails, cooldown_until, pointer, permanent) VALUES (?, 0, 0, 0, 0)`
        ).run(provider);
        this._ensureProviderQuota(provider);

        if (isPaid !== null) {
            const group = isPaid ? 'paid' : 'free';
            const resetCol = `quota_resets_at_${group}`;
            const reasonCol = `quota_reason_${group}`;
            const cols = this._getTableSchema();
            if (cols.some(c => c.name === resetCol)) {
                this.db.prepare(
                    `UPDATE provider_history SET ${resetCol} = ?, ${reasonCol} = ? WHERE provider = ?`
                ).run(resetAtMs, reason, provider);
                return;
            }
        }

        this.db.prepare(
            `UPDATE provider_history SET quota_resets_at = ?, quota_reason = ? WHERE provider = ?`
        ).run(resetAtMs, reason, provider);
    }

    snapshotForProvider(providerId) {
        const now = Date.now();
        
        const provider = this.db.prepare(
            `SELECT * FROM provider_history WHERE provider = ?`
        ).get(providerId);
        
        const providerLimit = this.providerLimits[providerId];
        
        // Return null if provider is not configured
        if (!providerLimit) {
            return null;
        }
        
        const rpmLimit = providerLimit.rpm || 0;
        const rpdLimit = providerLimit.rpd || 0;

        const freeLimits = providerLimit.groups && providerLimit.groups.free ? providerLimit.groups.free : { rpm: rpmLimit, rpd: rpdLimit };
        const paidLimits = providerLimit.groups && providerLimit.groups.paid ? providerLimit.groups.paid : { rpm: rpmLimit, rpd: rpdLimit };

        const freeResets = provider?.quota_resets_at_free || provider?.quota_resets_at || 0;
        const paidResets = provider?.quota_resets_at_paid || provider?.quota_resets_at || 0;

        return {
            provider: providerId,
            rpmLimit,
            rpdLimit,
            callsLastMinute: provider?.calls_last_minute || 0,
            callsToday: provider?.calls_today || 0,
            quotaResetsAt: provider?.quota_resets_at || 0,
            quotaReason: provider?.quota_reason || '',
            quotaExhausted: (provider?.quota_resets_at && provider?.quota_resets_at > now),
            free: {
                rpmLimit: freeLimits.rpm,
                rpdLimit: freeLimits.rpd,
                callsLastMinute: provider?.calls_last_minute_free || 0,
                callsToday: provider?.calls_today_free || 0,
                quotaResetAt: freeResets,
                quotaReason: provider?.quota_reason_free || provider?.quota_reason || '',
                quotaExhausted: freeResets > now
            },
            paid: {
                rpmLimit: paidLimits.rpm,
                rpdLimit: paidLimits.rpd,
                callsLastMinute: provider?.calls_last_minute_paid || 0,
                callsToday: provider?.calls_today_paid || 0,
                quotaResetAt: paidResets,
                quotaReason: provider?.quota_reason_paid || provider?.quota_reason || '',
                quotaExhausted: paidResets > now
            }
        };
    }

    snapshot() {
        const now = Date.now();
        const providers = this.db.prepare(
            `SELECT * FROM provider_history`
        ).all();

        const result = [];
        for (const provider of providers) {
            const providerLimit = this.providerLimits[provider.provider] || {};
            const rpmLimit = providerLimit.rpm || 0;
            const rpdLimit = providerLimit.rpd || 0;

            const freeLimits = providerLimit.groups && providerLimit.groups.free ? providerLimit.groups.free : { rpm: rpmLimit, rpd: rpdLimit };
            const paidLimits = providerLimit.groups && providerLimit.groups.paid ? providerLimit.groups.paid : { rpm: rpdLimit, rpd: rpdLimit };

            const freeResets = provider.quota_resets_at_free || provider.quota_resets_at || 0;
            const paidResets = provider.quota_resets_at_paid || provider.quota_resets_at || 0;

            result.push({
                provider: provider.provider,
                rpmLimit,
                rpdLimit,
                callsLastMinute: provider.calls_last_minute || 0,
                callsToday: provider.calls_today || 0,
                quotaResetAt: provider.quota_resets_at || 0,
                quotaReason: provider.quota_reason || '',
                quotaExhausted: (provider.quota_resets_at && provider.quota_resets_at > now),
                free: {
                    rpmLimit: freeLimits.rpm,
                    rpdLimit: freeLimits.rpd,
                    callsLastMinute: provider.calls_last_minute_free || 0,
                    callsToday: provider.calls_today_free || 0,
                    quotaResetAt: freeResets,
                    quotaReason: provider.quota_reason_free || provider.quota_reason || '',
                    quotaExhausted: freeResets > now
                },
                paid: {
                    rpmLimit: paidLimits.rpm,
                    rpdLimit: paidLimits.rpd,
                    callsLastMinute: provider.calls_last_minute_paid || 0,
                    callsToday: provider.calls_today_paid || 0,
                    quotaResetAt: paidResets,
                    quotaReason: provider.quota_reason_paid || provider.quota_reason || '',
                    quotaExhausted: paidResets > now
                }
            });
        }
        return result;
    }

    /**
     * Resolve the /key and /models URLs for quota sync from a base URL.
     * - openrouter.ai (any path)      -> https://openrouter.ai/api/v1/{key,models}
     * - OmniRoute proxy (.../v1)      -> {base}/{key,models}  (proxy token, GET /models)
     * - bare host without path        -> {origin}/v1/{key,models}
     */
    _resolveQuotaUrls(baseUrl) {
        const trimmed = String(baseUrl).replace(/\/+$/, '');
        try {
            const u = new URL(trimmed);
            if (u.hostname === 'openrouter.ai') {
                return { keyUrl: 'https://openrouter.ai/api/v1/key', modelsUrl: 'https://openrouter.ai/api/v1/models' };
            }
            const path = u.pathname.replace(/\/+$/, '');
            const apiBase = path ? `${u.origin}${path}` : `${u.origin}/v1`;
            return { keyUrl: `${apiBase}/key`, modelsUrl: `${apiBase}/models` };
        } catch {
            return { keyUrl: `${trimmed}/key`, modelsUrl: `${trimmed}/models` };
        }
    }

    /**
     * Sync provider quota from the provider's API.
     *
     * OpenRouter facts (verified live):
     * - https://openrouter.ai/v1/models        -> 404 HTML (website), NOT an API route
     * - https://openrouter.ai/api/v1/models    -> 200 public, no X-RateLimit-* headers
     * - https://openrouter.ai/api/v1/key       -> real quota, but needs a real sk-or-… key
     * - OmniRoute proxy GET /v1/models         -> 200 with proxy token, no X-RateLimit-* headers
     * - OmniRoute proxy GET /v1/key            -> 404 unknown route
     *
     * Strategy: (1) if the configured key is a real OpenRouter key (sk-or-…),
     * read true quota from /api/v1/key; (2) otherwise GET /models on the
     * configured base with the proxy token and parse X-RateLimit-* if ever
     * exposed; (3) if no headers, report upstream reachable + fall back to
     * the configured limits in config/provider-limits.json.
     *
     * @param {string} providerId - The provider ID (e.g., 'openrouter')
     * @param {Object} options - Options for the sync
     * @param {string} options.apiKey - API key for authentication
     * @param {string} options.baseUrl - Base URL (proxy .../v1 or https://openrouter.ai)
     * @param {number} options.timeoutMs - Timeout in milliseconds (default: 10000)
     * @returns {Promise<Object>} - Result with success status and rate limit info
     */
    async syncProviderQuota(providerId, options = {}) {
        const { apiKey, baseUrl, timeoutMs = 10000 } = options;
        const startTime = Date.now();

        if (!baseUrl) {
            slogError(`[PROVIDER_QUOTA] syncProviderQuota: No base URL provided for provider ${providerId}`);
            return { success: false, error: 'No base URL provided' };
        }

        // Only openrouter is supported for now
        if (providerId !== 'openrouter') {
            slogWarn(`[PROVIDER_QUOTA] syncProviderQuota: Provider ${providerId} does not support quota sync via API headers`);
            return { success: false, error: `Provider ${providerId} does not support quota sync via API headers` };
        }

        const configured = this.providerLimits[providerId] || {};
        const configuredLimits = {
            rpm: configured.rpm ?? null,
            rpd: configured.rpd ?? null,
            free: configured.groups?.free ?? null,
            paid: configured.groups?.paid ?? null
        };

        const { keyUrl, modelsUrl } = this._resolveQuotaUrls(baseUrl);
        const headers = { "Content-Type": "application/json" };
        if (apiKey) {
            headers.Authorization = `Bearer ${apiKey}`;
        }

        const fetchGet = async (url) => {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), timeoutMs);
            try {
                return await fetch(url, { method: "GET", headers, signal: controller.signal });
            } finally {
                clearTimeout(timer);
            }
        };

        try {
            // (1) True quota from /api/v1/key — only with a real OpenRouter key.
            // The OmniRoute proxy token (sk-…) gets 401 here, so skip straight to /models.
            if (apiKey && /^sk-or-/.test(apiKey)) {
                const directKeyUrl = 'https://openrouter.ai/api/v1/key';
                const keyResp = await fetchGet(directKeyUrl);
                if (keyResp.ok) {
                    const body = await keyResp.json().catch(() => null);
                    const data = body?.data ?? body;
                    if (data && typeof data === 'object') {
                        const freeDaily = data.free_model_daily_requests ?? null;
                        const duration = Date.now() - startTime;
                        if (freeDaily && freeDaily.remaining === 0) {
                            const reset = new Date();
                            reset.setUTCHours(24, 0, 0, 0); // next UTC midnight (daily reset)
                            this.recordQuotaExhausted(providerId, reset.getTime(), 'quota-sync-free-daily', false);
                        }
                        slogInfo(`[PROVIDER_QUOTA] Quota synced for ${providerId} via /api/v1/key: isFreeTier=${data.is_free_tier}, freeDaily=${JSON.stringify(freeDaily)} (${duration}ms)`);
                        return {
                            success: true,
                            quotaSynced: true,
                            source: 'openrouter:/api/v1/key',
                            isFreeTier: data.is_free_tier ?? null,
                            freeDailyRequests: freeDaily,
                            creditLimit: data.limit ?? null,
                            creditRemaining: data.limit_remaining ?? null,
                            usageDaily: data.usage_daily ?? null,
                            configuredLimits,
                            durationMs: duration
                        };
                    }
                } else {
                    slogWarn(`[PROVIDER_QUOTA] /api/v1/key returned HTTP ${keyResp.status}, falling back to /models`);
                    try { await keyResp.body?.cancel(); } catch { /* ignore */ }
                }
            }

            // (2) GET /models on the configured base (proxy token) + X-RateLimit-* if exposed
            slogInfo(`[PROVIDER_QUOTA] Syncing quota for ${providerId} from ${modelsUrl}`);
            const response = await fetchGet(modelsUrl);

            if (!response.ok) {
                slogWarn(`[PROVIDER_QUOTA] Quota sync request failed: status=${response.status} url=${modelsUrl}`);
                try { await response.body?.cancel(); } catch { /* ignore */ }
                return { success: false, error: `HTTP ${response.status}`, status: response.status, source: 'models', url: modelsUrl, configuredLimits, durationMs: Date.now() - startTime };
            }

            const remaining = response.headers.get('X-RateLimit-Remaining');
            const reset = response.headers.get('X-RateLimit-Reset');
            const limit = response.headers.get('X-RateLimit-Limit');
            const retryAfter = response.headers.get('Retry-After');
            // Body is a large model list (~600KB via proxy) and not needed: cancel to save bandwidth.
            try { await response.body?.cancel(); } catch { /* ignore */ }

            if (!remaining || !reset || !limit) {
                const duration = Date.now() - startTime;
                slogInfo(`[PROVIDER_QUOTA] Upstream reachable via /models but no X-RateLimit-* headers for ${providerId}; using configured limits (${duration}ms)`);
                return {
                    success: true,
                    quotaSynced: false,
                    reason: 'Upstream reachable but /models exposes no X-RateLimit-* headers; quota falls back to configured provider-limits',
                    source: 'models',
                    url: modelsUrl,
                    retryAfter: retryAfter ?? null,
                    configuredLimits,
                    durationMs: duration
                };
            }

            const remainingNum = parseInt(remaining, 10);
            const resetNum = parseInt(reset, 10);
            const limitNum = parseInt(limit, 10);

            if (isNaN(remainingNum) || isNaN(resetNum) || isNaN(limitNum)) {
                slogWarn(`[PROVIDER_QUOTA] Invalid rate limit header values for ${providerId}`);
                return { success: false, error: 'Invalid rate limit header values', configuredLimits, durationMs: Date.now() - startTime };
            }

            // Convert reset time to milliseconds (Unix timestamp in seconds)
            const resetMs = resetNum < 10000000000 ? resetNum * 1000 : resetNum;
            const isPaid = limitNum > 1000 || remainingNum > 1000;

            // Only mark exhausted when actually out of quota (a future reset alone is normal)
            if (remainingNum === 0) {
                this.recordQuotaExhausted(providerId, resetMs, 'quota-sync', isPaid);
            }

            const duration = Date.now() - startTime;
            slogInfo(`[PROVIDER_QUOTA] Quota synced for ${providerId}: remaining=${remainingNum}, reset=${new Date(resetMs).toISOString()}, limit=${limitNum} (${duration}ms)`);

            return {
                success: true,
                quotaSynced: true,
                source: 'models',
                remaining: remainingNum,
                resetAt: resetMs,
                limit: limitNum,
                isPaid,
                configuredLimits,
                durationMs: duration
            };

        } catch (err) {
            const duration = Date.now() - startTime;
            slogError(`[PROVIDER_QUOTA] Quota sync failed for ${providerId}: ${err.message}`);
            return { success: false, error: err.message, configuredLimits, durationMs: duration };
        }
    }
}

export default ProviderQuota;