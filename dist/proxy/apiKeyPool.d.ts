/**
 * API key routing strategy for selecting which key to use.
 */
export type ApiKeyRoutingStrategy = 'usage-based' | 'round-robin' | 'fill-first';
/**
 * Lease returned when acquiring an API key. Call `release()` when done.
 */
export interface ApiKeyLease {
    readonly apiKey: string;
    readonly keyId: string;
    release(outcome?: {
        status?: number;
        retryAfterMs?: number;
        tokens?: number;
        cancelled?: boolean;
    }): void;
}
/**
 * Public snapshot entry for an API key in the pool (no raw keys exposed).
 */
export interface ApiKeyPoolSnapshot {
    modelName: string;
    keyId: string;
    activeRequests: number;
    totalRequests: number;
    totalTokens: number;
    consecutiveFailures: number;
    cooldownUntil: number;
    lastUsedAt: number;
    inCooldown: boolean;
    limitRemaining?: number;
    limitTotal?: number;
    limitUnit?: 'usd' | 'requests' | 'tokens';
    usageUsd?: number;
    quotaUpdatedAt?: number;
}
/**
 * Compute a stable 16-char key ID from an API key using SHA-256.
 */
export declare function getApiKeyId(apiKey: string): string;
/**
 * Resolve API keys from a model configuration.
 * Collects `apiKey` (if defined, trimmed, non-empty, not 'none') followed by
 * elements of `apiKeys` (trimmed, non-empty, not 'none'), deduplicated in order.
 */
export declare function resolveModelApiKeys(model: {
    apiKey?: string;
    apiKeys?: string[];
}): string[];
/**
 * Acquire an API key lease for the given model and keys using the specified strategy.
 */
export declare function acquireApiKey(modelName: string, keys: string[], strategy?: ApiKeyRoutingStrategy, excludeKeys?: ReadonlySet<string>): ApiKeyLease;
/**
 * Reset the API key pool for a specific model or all models.
 */
export declare function resetApiKeyPool(modelName?: string): void;
/**
 * Update quota/rate-limit metadata for a specific model and API key.
 */
export declare function updateApiKeyQuota(modelName: string, apiKey: string, quota: {
    limitRemaining?: number;
    limitTotal?: number;
    limitUnit?: 'usd' | 'requests' | 'tokens';
    usageUsd?: number;
}): void;
/**
 * Get a safe snapshot of the API key pool (no raw keys exposed).
 */
export declare function getApiKeyPoolSnapshot(modelName?: string): ApiKeyPoolSnapshot[];
//# sourceMappingURL=apiKeyPool.d.ts.map