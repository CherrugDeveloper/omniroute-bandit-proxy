import { FastCircularBuffer } from './events.mjs';

const activeRequests = new Map(); // key: `${id}-att${attempt}`

// Ring buffer for recent requests (last 50 for "recent requests" display)
const MAX_RECENT_REQUESTS = 50;
const MAX_TIMEOUT_MS = 60000; // 60s default max timeout

/**
 * Circular buffer with timeout-based expiration for recent requests.
 * Extends FastCircularBuffer to efficiently remove expired entries.
 */
class RecentRequestBuffer extends FastCircularBuffer {
  constructor(capacity, maxTimeoutMs = 60000) {
    super(capacity);
    this.maxTimeoutMs = maxTimeoutMs;
  }

  /**
   * Remove all expired entries (older than maxTimeoutMs).
   * This is more efficient than repeated shift() operations.
   * @returns {number} Number of expired entries removed
   */
  removeExpired(now = Date.now()) {
    const toRemove = [];
    const remaining = [];
    
    for (let i = 0; i < this.size; i++) {
      const req = this.buffer[(this.head + i) % this.capacity];
      if (req && req.startTime && (now - req.startTime) > this.maxTimeoutMs) {
        toRemove.push(req);
      } else {
        remaining.push(req);
      }
    }
    
    // Rebuild buffer with only valid entries
    this.clear();
    for (const req of remaining) {
      this.push(req);
    }
    
    return toRemove.length;
  }
}

// Fast circular buffer for O(1) push and expiration operations
const recentRequestBuffer = new RecentRequestBuffer(MAX_RECENT_REQUESTS, MAX_TIMEOUT_MS);

// Helper to push to ring buffer
function pushRecent(request) {
  const now = Date.now();
  
  // Remove expired entries (older than maxTimeout) - O(n) but single pass
  recentRequestBuffer.removeExpired(now);
  
  // Add the new request - O(1)
  recentRequestBuffer.push(request);
}

export function trackRequestStart(id, meta) {
  // Use ?? to preserve attempt: 0 (only null/undefined become 1)
  const attempt = meta.attempt ?? 1;
  const key = `${id}-att${attempt}`;
  const request = {
    source: meta.source || 'zoo',
    id,
    attempt,
    startTime: Date.now(),
    status: 'starting',
    sessionKey: meta.sessionKey || null,
    ...meta
  };
  activeRequests.set(key, request);
  
  // Add to recent requests buffer
  pushRecent(request);
}

export function trackRequestUpdate(id, patch) {
  // Find the existing request for this id (latest attempt)
  let existingKey = null;
  let existingReq = null;
  for (const [k, val] of activeRequests.entries()) {
    if (k.startsWith(`${id}-att`)) {
      if (!existingReq || val.attempt > existingReq.attempt) {
        existingKey = k;
        existingReq = val;
      }
    }
  }
  
  // Determine the attempt to use
  let attempt;
  if (patch.attempt !== undefined && patch.attempt !== null) {
    // Explicit attempt provided - use it
    attempt = patch.attempt;
  } else if (existingReq) {
    // No attempt provided - use existing attempt
    attempt = existingReq.attempt;
  } else {
    // No existing request - default to 1
    attempt = 1;
  }
  
  const key = `${id}-att${attempt}`;
  let r = activeRequests.get(key);
  
  if (!r) {
    // Key doesn't exist - create new entry
    if (existingReq) {
      // Inherit from existing request
      r = {
        ...existingReq,
        id,
        attempt,
        status: 'fetching',
        ...patch
      };
    } else {
      // No existing request - create from scratch
      r = {
        source: 'zoo',
        id,
        attempt,
        startTime: Date.now(),
        status: 'fetching',
        sessionKey: patch.sessionKey || null,
        ...patch
      };
    }
    activeRequests.set(key, r);
  }
  
  // Update existing entry with patch data
  Object.assign(r, patch);
}

export function trackRequestEnd(id) {
  for (const k of activeRequests.keys()) {
    // Match exact id or keys with -att suffix for precision
    if (k === id || k.startsWith(`${id}-att`)) {
      activeRequests.delete(k);
    }
  }
}

export function getActiveRequestsCount() {
  return activeRequests.size;
}

export function getActiveRequestsValues() {
  return Array.from(activeRequests.values());
}

export function getRequest(id) {
  let latest = null;
  for (const [k, val] of activeRequests.entries()) {
    // Match exact id or keys with -att suffix for precision
    if (k === id || k.startsWith(`${id}-att`)) {
      if (!latest || val.attempt > latest.attempt) {
        latest = val;
      }
    }
  }
  return latest;
}

// Recent Requests API - returns the last N requests as an array
const recentRequests = {
  getAll() {
    // Return all elements as an array (in insertion order, oldest first)
    const result = [];
    for (let i = 0; i < recentRequestBuffer.length; i++) {
      result.push(recentRequestBuffer.get(i));
    }
    return result;
  },
  // Keep for compatibility with tests
  get size() {
    return recentRequestBuffer.length;
  },
  clear() {
    recentRequestBuffer.clear();
  }
};

export { recentRequests };