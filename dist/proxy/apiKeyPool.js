"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.getApiKeyId = getApiKeyId;
exports.resolveModelApiKeys = resolveModelApiKeys;
exports.acquireApiKey = acquireApiKey;
exports.resetApiKeyPool = resetApiKeyPool;
exports.updateApiKeyQuota = updateApiKeyQuota;
exports.getApiKeyPoolSnapshot = getApiKeyPoolSnapshot;
const crypto_1 = require("crypto");
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const os = __importStar(require("os"));
/**
 * Compute a stable 16-char key ID from an API key using SHA-256.
 */
function getApiKeyId(apiKey) {
    return (0, crypto_1.createHash)('sha256').update(apiKey).digest('hex').slice(0, 16);
}
const computeKeyId = getApiKeyId;
/**
 * Internal state maps.
 */
const statsMap = new Map();
const roundRobinCursor = new Map();
let loadedFromDisk = false;
let loadedMtimeMs = 0;
let saveTimer;
function getPersistencePath() {
    return path.join(process.env.ANTIGRAVITY_HOME || os.homedir(), '.gemini', 'antigravity', 'api_key_pool_usage.json');
}
function ensureLoaded() {
    if (process.env.VITEST)
        return;
    try {
        const filePath = getPersistencePath();
        if (!fs.existsSync(filePath)) {
            loadedFromDisk = true;
            return;
        }
        const stat = fs.statSync(filePath);
        if (loadedFromDisk && stat.mtimeMs <= loadedMtimeMs)
            return;
        const raw = fs.readFileSync(filePath, 'utf8');
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            loadedMtimeMs = stat.mtimeMs;
            loadedFromDisk = true;
            return;
        }
        for (const [mapKey, val] of Object.entries(parsed)) {
            if (!val || typeof val !== 'object' || Array.isArray(val))
                continue;
            const entry = val;
            const totalRequests = typeof entry.totalRequests === 'number' && Number.isFinite(entry.totalRequests) ? entry.totalRequests : 0;
            const totalTokens = typeof entry.totalTokens === 'number' && Number.isFinite(entry.totalTokens) ? entry.totalTokens : 0;
            const lastUsedAt = typeof entry.lastUsedAt === 'number' && Number.isFinite(entry.lastUsedAt) ? entry.lastUsedAt : 0;
            const cooldownUntil = typeof entry.cooldownUntil === 'number' &&
                Number.isFinite(entry.cooldownUntil) &&
                entry.cooldownUntil > Date.now()
                ? entry.cooldownUntil
                : 0;
            const limitRemaining = typeof entry.limitRemaining === 'number' && Number.isFinite(entry.limitRemaining)
                ? entry.limitRemaining
                : undefined;
            const limitTotal = typeof entry.limitTotal === 'number' && Number.isFinite(entry.limitTotal) ? entry.limitTotal : undefined;
            const limitUnit = entry.limitUnit === 'usd' || entry.limitUnit === 'requests' || entry.limitUnit === 'tokens'
                ? entry.limitUnit
                : undefined;
            const usageUsd = typeof entry.usageUsd === 'number' && Number.isFinite(entry.usageUsd) ? entry.usageUsd : undefined;
            const quotaUpdatedAt = typeof entry.quotaUpdatedAt === 'number' && Number.isFinite(entry.quotaUpdatedAt)
                ? entry.quotaUpdatedAt
                : undefined;
            const existing = statsMap.get(mapKey);
            if (existing) {
                existing.totalRequests = Math.max(existing.totalRequests, totalRequests);
                existing.totalTokens = Math.max(existing.totalTokens, totalTokens);
                existing.lastUsedAt = Math.max(existing.lastUsedAt, lastUsedAt);
                if (cooldownUntil > 0) {
                    existing.cooldownUntil = Math.max(existing.cooldownUntil, cooldownUntil);
                }
                const diskIsNewerQuota = quotaUpdatedAt === undefined ||
                    existing.quotaUpdatedAt === undefined ||
                    quotaUpdatedAt >= existing.quotaUpdatedAt;
                if (diskIsNewerQuota) {
                    if (limitRemaining !== undefined)
                        existing.limitRemaining = limitRemaining;
                    if (limitTotal !== undefined)
                        existing.limitTotal = limitTotal;
                    if (limitUnit !== undefined)
                        existing.limitUnit = limitUnit;
                    if (usageUsd !== undefined)
                        existing.usageUsd = usageUsd;
                    if (quotaUpdatedAt !== undefined)
                        existing.quotaUpdatedAt = quotaUpdatedAt;
                }
                continue;
            }
            statsMap.set(mapKey, {
                activeRequests: 0,
                consecutiveFailures: 0,
                cooldownUntil,
                totalRequests,
                totalTokens,
                lastUsedAt,
                ...(limitRemaining !== undefined ? { limitRemaining } : {}),
                ...(limitTotal !== undefined ? { limitTotal } : {}),
                ...(limitUnit !== undefined ? { limitUnit } : {}),
                ...(usageUsd !== undefined ? { usageUsd } : {}),
                ...(quotaUpdatedAt !== undefined ? { quotaUpdatedAt } : {}),
            });
        }
        loadedMtimeMs = stat.mtimeMs;
        loadedFromDisk = true;
    }
    catch {
        // Ignore persistence read errors
    }
}
function scheduleSave() {
    if (process.env.VITEST)
        return;
    if (saveTimer) {
        clearTimeout(saveTimer);
    }
    saveTimer = setTimeout(() => {
        saveTimer = undefined;
        try {
            const filePath = getPersistencePath();
            const dir = path.dirname(filePath);
            fs.mkdirSync(dir, { recursive: true });
            const payload = {};
            for (const [mapKey, stats] of statsMap.entries()) {
                payload[mapKey] = {
                    totalRequests: stats.totalRequests,
                    totalTokens: stats.totalTokens,
                    lastUsedAt: stats.lastUsedAt,
                    cooldownUntil: stats.cooldownUntil > Date.now() ? stats.cooldownUntil : 0,
                    ...(stats.limitRemaining !== undefined ? { limitRemaining: stats.limitRemaining } : {}),
                    ...(stats.limitTotal !== undefined ? { limitTotal: stats.limitTotal } : {}),
                    ...(stats.limitUnit !== undefined ? { limitUnit: stats.limitUnit } : {}),
                    ...(stats.usageUsd !== undefined ? { usageUsd: stats.usageUsd } : {}),
                    ...(stats.quotaUpdatedAt !== undefined ? { quotaUpdatedAt: stats.quotaUpdatedAt } : {}),
                };
            }
            const tmpPath = `${filePath}.${process.pid}.tmp`;
            fs.writeFileSync(tmpPath, JSON.stringify(payload), 'utf8');
            fs.renameSync(tmpPath, filePath);
            try {
                loadedMtimeMs = fs.statSync(filePath).mtimeMs;
            }
            catch {
                // Ignore stat errors
            }
        }
        catch {
            // Ignore persistence write errors
        }
    }, 50);
    saveTimer.unref?.();
}
/**
 * Build the composite map key: `${modelName}::${keyId}`.
 */
function makeMapKey(modelName, keyId) {
    return `${modelName}::${keyId}`;
}
/**
 * Get or initialize stats for a given model and key.
 */
function getOrInitStats(modelName, keyId) {
    ensureLoaded();
    const mapKey = makeMapKey(modelName, keyId);
    let stats = statsMap.get(mapKey);
    if (!stats) {
        stats = {
            activeRequests: 0,
            totalRequests: 0,
            totalTokens: 0,
            consecutiveFailures: 0,
            cooldownUntil: 0,
            lastUsedAt: 0,
        };
        statsMap.set(mapKey, stats);
    }
    return stats;
}
/**
 * Resolve API keys from a model configuration.
 * Collects `apiKey` (if defined, trimmed, non-empty, not 'none') followed by
 * elements of `apiKeys` (trimmed, non-empty, not 'none'), deduplicated in order.
 */
function resolveModelApiKeys(model) {
    const seen = new Set();
    const result = [];
    const add = (key) => {
        const trimmed = key.trim();
        if (trimmed && trimmed !== 'none' && !seen.has(trimmed)) {
            seen.add(trimmed);
            result.push(trimmed);
        }
    };
    if (model.apiKey !== undefined) {
        add(model.apiKey);
    }
    if (Array.isArray(model.apiKeys)) {
        for (const k of model.apiKeys) {
            add(k);
        }
    }
    return result;
}
/**
 * Acquire an API key lease for the given model and keys using the specified strategy.
 */
function acquireApiKey(modelName, keys, strategy = 'usage-based', excludeKeys) {
    if (keys.length === 0) {
        throw new Error('No API keys provided');
    }
    // Build candidate list: filter out excluded keys, fallback to all keys if none remain
    let candidates = keys.filter((k) => !excludeKeys?.has(k));
    if (candidates.length === 0) {
        candidates = [...keys];
    }
    const now = Date.now();
    // Attach stats and keyId to each candidate
    const candidatesWithStats = candidates.map((apiKey) => {
        const keyId = computeKeyId(apiKey);
        const stats = getOrInitStats(modelName, keyId);
        return { apiKey, keyId, stats };
    });
    // Health filter: prefer keys not in cooldown
    let healthy = candidatesWithStats.filter((c) => c.stats.cooldownUntil <= now);
    // If all are in cooldown, fall back to the one(s) with the earliest cooldownUntil
    if (healthy.length === 0) {
        const minCooldown = Math.min(...candidatesWithStats.map((c) => c.stats.cooldownUntil));
        healthy = candidatesWithStats.filter((c) => c.stats.cooldownUntil === minCooldown);
    }
    // Strategy selection among healthy candidates
    let selected = healthy[0];
    if (strategy === 'usage-based') {
        // Sort by: activeRequests asc, (totalRequests*1000 + totalTokens) asc, lastUsedAt asc, original index asc
        const indexed = healthy.map((c, idx) => ({ ...c, originalIndex: keys.indexOf(c.apiKey) }));
        indexed.sort((a, b) => {
            if (a.stats.activeRequests !== b.stats.activeRequests) {
                return a.stats.activeRequests - b.stats.activeRequests;
            }
            const aScore = a.stats.totalRequests * 1000 + a.stats.totalTokens;
            const bScore = b.stats.totalRequests * 1000 + b.stats.totalTokens;
            if (aScore !== bScore) {
                return aScore - bScore;
            }
            if (a.stats.lastUsedAt !== b.stats.lastUsedAt) {
                return a.stats.lastUsedAt - b.stats.lastUsedAt;
            }
            return a.originalIndex - b.originalIndex;
        });
        selected = indexed[0];
    }
    else if (strategy === 'round-robin') {
        // Per-model cursor cycling through the original `keys` order
        let cursor = roundRobinCursor.get(modelName) ?? 0;
        // Find the first healthy candidate at or after cursor in keys order
        let foundIndex = -1;
        for (let offset = 0; offset < keys.length; offset++) {
            const idx = (cursor + offset) % keys.length;
            const key = keys[idx];
            const match = healthy.find((c) => c.apiKey === key);
            if (match) {
                foundIndex = idx;
                selected = match;
                break;
            }
        }
        // Advance cursor to the position after the selected key
        if (foundIndex >= 0) {
            roundRobinCursor.set(modelName, (foundIndex + 1) % keys.length);
        }
        else {
            // Fallback (should not happen since healthy is non-empty)
            selected = healthy[0];
            roundRobinCursor.set(modelName, (keys.indexOf(selected.apiKey) + 1) % keys.length);
        }
    }
    else {
        // 'fill-first': first healthy candidate in original keys order
        for (const key of keys) {
            const match = healthy.find((c) => c.apiKey === key);
            if (match) {
                selected = match;
                break;
            }
        }
        // Fallback (should not happen)
        if (!selected) {
            selected = healthy[0];
        }
    }
    // Update stats for the selected key
    selected.stats.activeRequests += 1;
    selected.stats.lastUsedAt = now;
    scheduleSave();
    let released = false;
    const lease = {
        apiKey: selected.apiKey,
        keyId: selected.keyId,
        release(outcome) {
            if (released)
                return;
            released = true;
            const stats = getOrInitStats(modelName, selected.keyId);
            const releaseNow = Date.now();
            stats.activeRequests = Math.max(0, stats.activeRequests - 1);
            const cancelled = outcome?.cancelled === true;
            if (cancelled) {
                // Do not add cooldown or increment totalRequests
                scheduleSave();
                return;
            }
            const status = outcome?.status;
            if (status !== undefined && status >= 200 && status < 300) {
                // Success
                stats.consecutiveFailures = 0;
                stats.cooldownUntil = 0;
                stats.totalRequests += 1;
                stats.totalTokens += Math.max(0, outcome.tokens || 0);
            }
            else if (status === 429) {
                // Rate limited
                stats.consecutiveFailures += 1;
                const retryAfter = outcome?.retryAfterMs ?? 0;
                stats.cooldownUntil = releaseNow + (retryAfter > 0 ? retryAfter : 60000);
            }
            else if (status === 401 || status === 402 || status === 403) {
                // Auth / quota errors
                stats.consecutiveFailures += 1;
                stats.cooldownUntil = releaseNow + 300000;
            }
            else {
                // Other errors (5xx, network, other non-2xx, or undefined status)
                stats.consecutiveFailures += 1;
                const backoff = Math.min(30000, 2000 * stats.consecutiveFailures);
                stats.cooldownUntil = releaseNow + backoff;
            }
            scheduleSave();
        },
    };
    return lease;
}
/**
 * Reset the API key pool for a specific model or all models.
 */
function resetApiKeyPool(modelName) {
    if (modelName !== undefined) {
        // Remove all entries for this model - collect keys first to avoid iterator invalidation
        const keysToDelete = [];
        for (const mapKey of statsMap.keys()) {
            if (mapKey.startsWith(`${modelName}::`)) {
                keysToDelete.push(mapKey);
            }
        }
        for (const key of keysToDelete) {
            statsMap.delete(key);
        }
        roundRobinCursor.delete(modelName);
    }
    else {
        statsMap.clear();
        roundRobinCursor.clear();
    }
}
/**
 * Update quota/rate-limit metadata for a specific model and API key.
 */
function updateApiKeyQuota(modelName, apiKey, quota) {
    ensureLoaded();
    const stats = getOrInitStats(modelName, getApiKeyId(apiKey));
    if (quota.limitRemaining !== undefined) {
        stats.limitRemaining = quota.limitRemaining;
    }
    if (quota.limitTotal !== undefined) {
        stats.limitTotal = quota.limitTotal;
    }
    if (quota.limitUnit !== undefined) {
        stats.limitUnit = quota.limitUnit;
    }
    if (quota.usageUsd !== undefined) {
        stats.usageUsd = quota.usageUsd;
    }
    stats.quotaUpdatedAt = Date.now();
    scheduleSave();
}
/**
 * Get a safe snapshot of the API key pool (no raw keys exposed).
 */
function getApiKeyPoolSnapshot(modelName) {
    ensureLoaded();
    const now = Date.now();
    const result = [];
    for (const [mapKey, stats] of statsMap.entries()) {
        const [mName, keyId] = mapKey.split('::', 2);
        if (modelName !== undefined && mName !== modelName) {
            continue;
        }
        result.push({
            modelName: mName,
            keyId,
            activeRequests: stats.activeRequests,
            totalRequests: stats.totalRequests,
            totalTokens: stats.totalTokens,
            consecutiveFailures: stats.consecutiveFailures,
            cooldownUntil: stats.cooldownUntil,
            lastUsedAt: stats.lastUsedAt,
            inCooldown: stats.cooldownUntil > now,
            ...(stats.limitRemaining !== undefined ? { limitRemaining: stats.limitRemaining } : {}),
            ...(stats.limitTotal !== undefined ? { limitTotal: stats.limitTotal } : {}),
            ...(stats.limitUnit !== undefined ? { limitUnit: stats.limitUnit } : {}),
            ...(stats.usageUsd !== undefined ? { usageUsd: stats.usageUsd } : {}),
            ...(stats.quotaUpdatedAt !== undefined ? { quotaUpdatedAt: stats.quotaUpdatedAt } : {}),
        });
    }
    return result;
}
//# sourceMappingURL=apiKeyPool.js.map