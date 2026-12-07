/**
 * Bounded in-memory cache with per-entry TTL expiration.
 * Also implements `del` and `flushAll` so it can back Baileys' `msgRetryCounterCache`.
 */
export class TtlCache {
  /**
   * @param {{ maxEntries?: number, ttlMs?: number }} [options]
   */
  constructor({ maxEntries = 200, ttlMs = 60 * 60 * 1000 } = {}) {
    this.maxEntries = maxEntries;
    this.ttlMs = ttlMs;
    this.store = new Map();
  }

  _pruneExpired(now = Date.now()) {
    for (const [key, entry] of this.store.entries()) {
      if (entry.expiresAt <= now) {
        this.store.delete(key);
      }
    }
  }

  get(key) {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      return undefined;
    }
    return entry.value;
  }

  has(key) {
    return this.get(key) !== undefined;
  }

  set(key, value, ttlMs = this.ttlMs) {
    const now = Date.now();
    this._pruneExpired(now);

    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }

    this.store.set(key, {
      value,
      expiresAt: now + ttlMs
    });
    return this;
  }

  del(key) {
    return this.store.delete(key);
  }

  delete(key) {
    return this.store.delete(key);
  }

  clear() {
    this.store.clear();
  }

  flushAll() {
    this.store.clear();
  }

  get size() {
    this._pruneExpired();
    return this.store.size;
  }
}
