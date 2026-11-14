import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  resolveModelApiKeys,
  acquireApiKey,
  resetApiKeyPool,
  getApiKeyPoolSnapshot,
  type ApiKeyRoutingStrategy,
} from '../proxy/apiKeyPool';

beforeEach(() => {
  resetApiKeyPool();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('resolveModelApiKeys', () => {
  it('deduplicates in order, trims whitespace, and filters out "none" and empty strings', () => {
    const model = {
      apiKey: '  key-1  ',
      apiKeys: ['key-2', '  key-1  ', 'none', '', '   ', 'key-3', 'key-2'],
    };
    const result = resolveModelApiKeys(model);
    expect(result).toEqual(['key-1', 'key-2', 'key-3']);
  });

  it('handles undefined apiKey and apiKeys', () => {
    const model = { apiKey: undefined, apiKeys: undefined };
    expect(resolveModelApiKeys(model)).toEqual([]);
  });

  it('handles only apiKey', () => {
    const model = { apiKey: 'single-key' };
    expect(resolveModelApiKeys(model)).toEqual(['single-key']);
  });

  it('handles only apiKeys array', () => {
    const model = { apiKeys: ['a', 'b', 'a'] };
    expect(resolveModelApiKeys(model)).toEqual(['a', 'b']);
  });

  it('filters out "none" case-sensitively', () => {
    const model = { apiKeys: ['none', 'None', 'NONE', 'valid'] };
    expect(resolveModelApiKeys(model)).toEqual(['None', 'NONE', 'valid']);
  });
});

describe('acquireApiKey - usage-based strategy', () => {
  const keys = ['key-a', 'key-b', 'key-c'];
  const modelName = 'test-model';

  it('selects key with lowest usage score (totalRequests * 1000 + totalTokens)', () => {
    // First acquisition - all keys have 0 usage, should pick first (key-a)
    const lease1 = acquireApiKey(modelName, keys, 'usage-based');
    expect(lease1.apiKey).toBe('key-a');
    lease1.release({ status: 200, tokens: 100 });

    // Second acquisition - key-a has usage 1000+100=1100, others 0
    const lease2 = acquireApiKey(modelName, keys, 'usage-based');
    expect(lease2.apiKey).toBe('key-b');
    lease2.release({ status: 200, tokens: 50 });

    // Third acquisition - key-b has 1050, key-a has 1100, key-c has 0
    const lease3 = acquireApiKey(modelName, keys, 'usage-based');
    expect(lease3.apiKey).toBe('key-c');
    lease3.release({ status: 200, tokens: 200 });
  });

  it('prefers idle key (activeRequests === 0) over busy key', () => {
    // Acquire key-a and don't release it (activeRequests = 1)
    const lease1 = acquireApiKey(modelName, keys, 'usage-based');
    expect(lease1.apiKey).toBe('key-a');

    // Next acquisition should pick key-b (idle) instead of key-a (busy)
    const lease2 = acquireApiKey(modelName, keys, 'usage-based');
    expect(lease2.apiKey).toBe('key-b');

    lease1.release({ status: 200 });
    lease2.release({ status: 200 });
  });

  it('uses lastUsedAt as tie-breaker when usage scores are equal', () => {
    // First, use all three keys once so they all have equal usage (1000)
    vi.setSystemTime(1000);
    const lease1 = acquireApiKey(modelName, keys, 'usage-based');
    lease1.release({ status: 200 });

    vi.setSystemTime(2000);
    const lease2 = acquireApiKey(modelName, keys, 'usage-based');
    lease2.release({ status: 200 });

    vi.setSystemTime(3000);
    const lease3 = acquireApiKey(modelName, keys, 'usage-based');
    lease3.release({ status: 200 });

    // Now all three keys have usage = 1000 (1 request * 1000 + 0 tokens)
    // key-a lastUsedAt=1000, key-b lastUsedAt=2000, key-c lastUsedAt=3000
    // Next acquisition should pick key-a (lowest lastUsedAt)
    vi.setSystemTime(4000);
    const lease4 = acquireApiKey(modelName, keys, 'usage-based');
    expect(lease4.apiKey).toBe('key-a');
    lease4.release({ status: 200 });
  });
});

describe('acquireApiKey - cooldown behavior', () => {
  const keys = ['key-a', 'key-b'];
  const modelName = 'cooldown-model';

  it('enters cooldown on 429 with default 60s when no retryAfterMs', () => {
    const lease = acquireApiKey(modelName, keys, 'usage-based');
    expect(lease.apiKey).toBe('key-a');
    lease.release({ status: 429 });

    // Next acquire should skip key-a (in cooldown) and pick key-b
    const lease2 = acquireApiKey(modelName, keys, 'usage-based');
    expect(lease2.apiKey).toBe('key-b');
    lease2.release({ status: 200 });
  });

  it('uses custom retryAfterMs for 429 cooldown', () => {
    const lease = acquireApiKey(modelName, keys, 'usage-based');
    lease.release({ status: 429, retryAfterMs: 5000 });

    // Advance time by 4 seconds - still in cooldown
    vi.advanceTimersByTime(4000);
    const lease2 = acquireApiKey(modelName, keys, 'usage-based');
    expect(lease2.apiKey).toBe('key-b');
    lease2.release({ status: 200 });

    // Advance past cooldown
    vi.advanceTimersByTime(2000);
    const lease3 = acquireApiKey(modelName, keys, 'usage-based');
    expect(lease3.apiKey).toBe('key-a');
    lease3.release({ status: 200 });
  });

  it('sets long cooldownUntil on 429 with 12h retryAfterMs and skips cooled-down key', () => {
    const baseTime = 1_700_000_000_000;
    vi.setSystemTime(baseTime);
    const twelveHoursMs = 12 * 3600 * 1000;

    const lease1 = acquireApiKey(modelName, keys, 'usage-based');
    expect(lease1.apiKey).toBe('key-a');
    lease1.release({ status: 429, retryAfterMs: twelveHoursMs });

    const snapshot = getApiKeyPoolSnapshot(modelName);
    const keyAEntry = snapshot.find((s) => s.keyId === lease1.keyId);
    expect(keyAEntry?.cooldownUntil).toBe(baseTime + twelveHoursMs);
    expect(keyAEntry?.inCooldown).toBe(true);

    // Subsequent acquisitions within 12 hours should skip key-a and select key-b
    vi.advanceTimersByTime(6 * 3600 * 1000);
    const lease2 = acquireApiKey(modelName, keys, 'usage-based');
    expect(lease2.apiKey).toBe('key-b');
    lease2.release({ status: 200 });

    const lease3 = acquireApiKey(modelName, keys, 'usage-based');
    expect(lease3.apiKey).toBe('key-b');
    lease3.release({ status: 200 });
  });

  it('enters 5-minute cooldown on 401', () => {
    const lease = acquireApiKey(modelName, keys, 'usage-based');
    lease.release({ status: 401 });

    const lease2 = acquireApiKey(modelName, keys, 'usage-based');
    expect(lease2.apiKey).toBe('key-b');
    lease2.release({ status: 200 });
  });

  it('enters 5-minute cooldown on 402', () => {
    const lease = acquireApiKey(modelName, keys, 'usage-based');
    lease.release({ status: 402 });

    const lease2 = acquireApiKey(modelName, keys, 'usage-based');
    expect(lease2.apiKey).toBe('key-b');
    lease2.release({ status: 200 });
  });

  it('enters 5-minute cooldown on 403', () => {
    const lease = acquireApiKey(modelName, keys, 'usage-based');
    lease.release({ status: 403 });

    const lease2 = acquireApiKey(modelName, keys, 'usage-based');
    expect(lease2.apiKey).toBe('key-b');
    lease2.release({ status: 200 });
  });

  it('uses exponential backoff for 5xx errors (capped at 30s)', () => {
    const lease = acquireApiKey(modelName, keys, 'usage-based');
    lease.release({ status: 500 }); // 1st failure -> 2s

    const lease2 = acquireApiKey(modelName, keys, 'usage-based');
    expect(lease2.apiKey).toBe('key-b');
    lease2.release({ status: 200 });

    // Advance past 2s cooldown
    vi.advanceTimersByTime(3000);
    const lease3 = acquireApiKey(modelName, keys, 'usage-based');
    // key-a is out of cooldown and has 0 successful requests vs key-b's 1 successful request
    expect(lease3.apiKey).toBe('key-a');
    lease3.release({ status: 500 }); // 2nd failure -> 4s

    // Advance past 4s
    vi.advanceTimersByTime(5000);
    const lease4 = acquireApiKey(modelName, keys, 'usage-based');
    // Failed requests do not increment totalRequests, so key-a still has 0 vs key-b's 1
    expect(lease4.apiKey).toBe('key-a');
    lease4.release({ status: 200 });
  });

  it('uses exponential backoff for network errors (undefined status)', () => {
    const lease = acquireApiKey(modelName, keys, 'usage-based');
    lease.release({}); // undefined status -> treated as error

    const lease2 = acquireApiKey(modelName, keys, 'usage-based');
    expect(lease2.apiKey).toBe('key-b');
    lease2.release({ status: 200 });
  });

  it('does not add cooldown and does not increment totalRequests when cancelled: true', () => {
    const lease = acquireApiKey(modelName, keys, 'usage-based');
    lease.release({ cancelled: true });

    const snapshot = getApiKeyPoolSnapshot(modelName);
    const keyA = snapshot.find((s) => s.keyId === lease.keyId);
    expect(keyA?.totalRequests).toBe(0);

    // Key should still be available (no cooldown), but lastUsedAt was updated
    // Both keys have totalRequests=0, activeRequests=0, but key-b has lastUsedAt=0 (never used)
    // while key-a has lastUsedAt > 0. So key-b should be picked (lower lastUsedAt).
    const lease2 = acquireApiKey(modelName, keys, 'usage-based');
    expect(lease2.apiKey).toBe('key-b');
    lease2.release({ status: 200 });
  });

  it('release is idempotent - calling multiple times has no extra effect', () => {
    const lease = acquireApiKey(modelName, keys, 'usage-based');
    lease.release({ status: 200, tokens: 100 });
    lease.release({ status: 200, tokens: 100 }); // Second call should be no-op
    lease.release({ status: 500 }); // Third call should be no-op

    // totalTokens should only be 100, not 200 or 300
    const snapshot = getApiKeyPoolSnapshot(modelName);
    const keyA = snapshot.find((s) => s.keyId === lease.keyId);
    expect(keyA?.totalTokens).toBe(100);
    expect(keyA?.totalRequests).toBe(1);
  });

  it('falls back to minimum cooldown key when all keys are in cooldown', () => {
    const lease1 = acquireApiKey(modelName, keys, 'usage-based');
    lease1.release({ status: 429, retryAfterMs: 10000 }); // key-a cooldown 10s

    const lease2 = acquireApiKey(modelName, keys, 'usage-based');
    lease2.release({ status: 429, retryAfterMs: 5000 }); // key-b cooldown 5s

    // Both in cooldown, should pick key-b (shorter cooldown)
    const lease3 = acquireApiKey(modelName, keys, 'usage-based');
    expect(lease3.apiKey).toBe('key-b');
    lease3.release({ status: 200 });
  });
});

describe('acquireApiKey - round-robin strategy', () => {
  const keys = ['key-a', 'key-b', 'key-c'];
  const modelName = 'rr-model';

  it('cycles through keys in order', () => {
    const lease1 = acquireApiKey(modelName, keys, 'round-robin');
    expect(lease1.apiKey).toBe('key-a');
    lease1.release({ status: 200 });

    const lease2 = acquireApiKey(modelName, keys, 'round-robin');
    expect(lease2.apiKey).toBe('key-b');
    lease2.release({ status: 200 });

    const lease3 = acquireApiKey(modelName, keys, 'round-robin');
    expect(lease3.apiKey).toBe('key-c');
    lease3.release({ status: 200 });

    const lease4 = acquireApiKey(modelName, keys, 'round-robin');
    expect(lease4.apiKey).toBe('key-a');
    lease4.release({ status: 200 });
  });

  it('skips keys in cooldown', () => {
    const lease1 = acquireApiKey(modelName, keys, 'round-robin');
    expect(lease1.apiKey).toBe('key-a');
    lease1.release({ status: 429, retryAfterMs: 60000 });

    // Should skip key-a and go to key-b
    const lease2 = acquireApiKey(modelName, keys, 'round-robin');
    expect(lease2.apiKey).toBe('key-b');
    lease2.release({ status: 200 });

    // Next should be key-c
    const lease3 = acquireApiKey(modelName, keys, 'round-robin');
    expect(lease3.apiKey).toBe('key-c');
    lease3.release({ status: 200 });
  });

  it('maintains separate cursor per model', () => {
    const model2 = 'rr-model-2';

    acquireApiKey(modelName, keys, 'round-robin').release({ status: 200 });
    acquireApiKey(modelName, keys, 'round-robin').release({ status: 200 });
    // modelName cursor at index 2 (key-c)

    acquireApiKey(model2, keys, 'round-robin').release({ status: 200 });
    // model2 cursor at index 1 (key-b)

    const lease = acquireApiKey(modelName, keys, 'round-robin');
    expect(lease.apiKey).toBe('key-c');
    lease.release({ status: 200 });
  });
});

describe('acquireApiKey - fill-first strategy', () => {
  const keys = ['key-a', 'key-b', 'key-c'];
  const modelName = 'fill-model';

  it('always picks first healthy key in original order', () => {
    const lease1 = acquireApiKey(modelName, keys, 'fill-first');
    expect(lease1.apiKey).toBe('key-a');
    lease1.release({ status: 200 });

    const lease2 = acquireApiKey(modelName, keys, 'fill-first');
    expect(lease2.apiKey).toBe('key-a');
    lease2.release({ status: 200 });
  });

  it('skips keys in cooldown', () => {
    const lease1 = acquireApiKey(modelName, keys, 'fill-first');
    expect(lease1.apiKey).toBe('key-a');
    lease1.release({ status: 429, retryAfterMs: 60000 });

    const lease2 = acquireApiKey(modelName, keys, 'fill-first');
    expect(lease2.apiKey).toBe('key-b');
    lease2.release({ status: 200 });

    const lease3 = acquireApiKey(modelName, keys, 'fill-first');
    expect(lease3.apiKey).toBe('key-b');
    lease3.release({ status: 200 });
  });
});

describe('acquireApiKey - excludeKeys', () => {
  const keys = ['key-a', 'key-b', 'key-c'];
  const modelName = 'exclude-model';

  it('excludes specified keys from selection', () => {
    const exclude = new Set(['key-a']);
    const lease = acquireApiKey(modelName, keys, 'usage-based', exclude);
    expect(lease.apiKey).toBe('key-b');
    lease.release({ status: 200 });
  });

  it('falls back to all keys if all are excluded', () => {
    const exclude = new Set(['key-a', 'key-b', 'key-c']);
    const lease = acquireApiKey(modelName, keys, 'usage-based', exclude);
    expect(lease.apiKey).toBe('key-a');
    lease.release({ status: 200 });
  });
});

describe('acquireApiKey - error handling', () => {
  it('throws when keys array is empty', () => {
    expect(() => acquireApiKey('model', [], 'usage-based')).toThrow('No API keys provided');
  });
});

describe('resetApiKeyPool', () => {
  const keys = ['key-a', 'key-b'];
  const modelName = 'reset-model';

  it('clears all models when called without argument', () => {
    acquireApiKey(modelName, keys, 'usage-based').release({ status: 200 });
    acquireApiKey('other-model', keys, 'usage-based').release({ status: 200 });

    resetApiKeyPool();

    const snapshot = getApiKeyPoolSnapshot();
    expect(snapshot).toHaveLength(0);
  });

  it('clears only specified model when modelName provided', () => {
    // acquireApiKey initializes stats for ALL candidate keys (2 keys per model)
    acquireApiKey(modelName, keys, 'usage-based').release({ status: 200 });
    acquireApiKey('other-model', keys, 'usage-based').release({ status: 200 });

    resetApiKeyPool(modelName);

    const snapshot = getApiKeyPoolSnapshot();
    // other-model has 2 keys, so 2 entries
    expect(snapshot).toHaveLength(2);
    expect(snapshot.every((s) => s.modelName === 'other-model')).toBe(true);
  });

  it('resets round-robin cursor for specified model', () => {
    acquireApiKey(modelName, keys, 'round-robin').release({ status: 200 });
    acquireApiKey(modelName, keys, 'round-robin').release({ status: 200 });
    // Cursor at index 2

    resetApiKeyPool(modelName);

    const lease = acquireApiKey(modelName, keys, 'round-robin');
    expect(lease.apiKey).toBe('key-a'); // Should start from beginning
    lease.release({ status: 200 });
  });
});

describe('getApiKeyPoolSnapshot', () => {
  const keys = ['key-a', 'key-b'];
  const modelName = 'snapshot-model';

  it('returns safe metrics without raw API keys', () => {
    const lease = acquireApiKey(modelName, keys, 'usage-based');
    lease.release({ status: 200, tokens: 150 });

    const snapshot = getApiKeyPoolSnapshot(modelName);

    // acquireApiKey initializes stats for ALL candidate keys (2 keys)
    expect(snapshot).toHaveLength(2);
    
    // Find the entry for the key we actually used
    const entry = snapshot.find((s) => s.keyId === lease.keyId);
    expect(entry).toBeDefined();

    // Verify all required fields exist
    expect(entry).toHaveProperty('modelName', modelName);
    expect(entry).toHaveProperty('keyId');
    expect(entry!.keyId).toHaveLength(16); // SHA-256 truncated to 16 chars
    expect(entry).toHaveProperty('activeRequests', 0);
    expect(entry).toHaveProperty('totalRequests', 1);
    expect(entry).toHaveProperty('totalTokens', 150);
    expect(entry).toHaveProperty('consecutiveFailures', 0);
    expect(entry).toHaveProperty('cooldownUntil', 0);
    expect(entry).toHaveProperty('lastUsedAt');
    expect(entry!.lastUsedAt).toBeGreaterThan(0);
    expect(entry).toHaveProperty('inCooldown', false);

    // Verify NO raw API key anywhere in the serialized output
    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain('key-a');
    expect(serialized).not.toContain('key-b');
  });

  it('filters by modelName when provided', () => {
    acquireApiKey(modelName, keys, 'usage-based').release({ status: 200 });
    acquireApiKey('other-model', keys, 'usage-based').release({ status: 200 });

    const snapshot = getApiKeyPoolSnapshot(modelName);
    // modelName has 2 keys initialized
    expect(snapshot).toHaveLength(2);
    expect(snapshot.every((s) => s.modelName === modelName)).toBe(true);
  });

  it('shows inCooldown: true when key is in cooldown', () => {
    const lease = acquireApiKey(modelName, keys, 'usage-based');
    lease.release({ status: 429, retryAfterMs: 60000 });

    const snapshot = getApiKeyPoolSnapshot(modelName);
    const entry = snapshot.find((s) => s.keyId === lease.keyId);
    expect(entry?.inCooldown).toBe(true);
  });

  it('shows activeRequests > 0 while lease is held', () => {
    const lease = acquireApiKey(modelName, keys, 'usage-based');
    // Don't release yet

    const snapshot = getApiKeyPoolSnapshot(modelName);
    const entry = snapshot.find((s) => s.keyId === lease.keyId);
    expect(entry?.activeRequests).toBe(1);

    lease.release({ status: 200 });

    const snapshot2 = getApiKeyPoolSnapshot(modelName);
    const entry2 = snapshot2.find((s) => s.keyId === lease.keyId);
    expect(entry2?.activeRequests).toBe(0);
  });

  it('tracks consecutiveFailures correctly', () => {
    // Use fill-first strategy to ensure we get the same key twice
    const lease1 = acquireApiKey(modelName, keys, 'fill-first');
    lease1.release({ status: 500 });

    // Advance past cooldown so we can use the same key again
    vi.advanceTimersByTime(3000);

    const lease2 = acquireApiKey(modelName, keys, 'fill-first');
    expect(lease2.keyId).toBe(lease1.keyId); // Same key
    lease2.release({ status: 500 });

    const snapshot = getApiKeyPoolSnapshot(modelName);
    const entry = snapshot.find((s) => s.keyId === lease1.keyId);
    expect(entry?.consecutiveFailures).toBe(2);
  });
});

describe('keyId stability', () => {
  it('produces consistent keyId for same API key across calls', () => {
    const keys = ['stable-key'];
    const modelName = 'stable-model';

    const lease1 = acquireApiKey(modelName, keys, 'usage-based');
    lease1.release({ status: 200 });

    const lease2 = acquireApiKey(modelName, keys, 'usage-based');
    lease2.release({ status: 200 });

    expect(lease1.keyId).toBe(lease2.keyId);
    expect(lease1.keyId).toHaveLength(16);
  });

  it('produces different keyIds for different API keys', () => {
    const keys = ['key-1', 'key-2'];
    const modelName = 'diff-model';

    const lease1 = acquireApiKey(modelName, keys, 'usage-based');
    lease1.release({ status: 200 });

    const lease2 = acquireApiKey(modelName, keys, 'usage-based');
    lease2.release({ status: 200 });

    expect(lease1.keyId).not.toBe(lease2.keyId);
  });
});