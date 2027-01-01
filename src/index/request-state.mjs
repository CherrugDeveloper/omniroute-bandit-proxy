// Request State Module
// Extracted from src/index.mjs - tracking in-flight request logic

import * as tracker from '../request-tracker.mjs';
import { getBandit } from './bandit-instance.mjs';

// Track active requests
let requestCounter = 0;

function newRequestId() {
  return `req-${Date.now()}-${++requestCounter}`;
}

// Track request start
function trackRequestStart(id, meta) {
  tracker.trackRequestStart(id, meta);
}

// Track request update
function trackRequestUpdate(id, patch) {
  tracker.trackRequestUpdate(id, patch);
}

// Track request end
function trackRequestEnd(id) {
  tracker.trackRequestEnd(id);
}

// Get snapshot of active requests
function getActiveRequestsSnapshot() {
  const bandit = getBandit();
  const now = Date.now();
  const allRequests = tracker.getActiveRequestsValues()
    .filter(r => {
      if (!r.model) return true;
      return bandit.isModelAvailable(r.model);
    });

  // Deduplicate by sessionKey: keep only the latest attempt per session
  const sessionMap = new Map();
  const noSessionRequests = [];

  for (const r of allRequests) {
    if (r.sessionKey) {
      const existing = sessionMap.get(r.sessionKey);
      if (!existing || r.attempt > existing.attempt) {
        sessionMap.set(r.sessionKey, r);
      }
    } else {
      noSessionRequests.push(r);
    }
  }

  const deduplicated = [...sessionMap.values(), ...noSessionRequests];

  return deduplicated
    .map(r => {
      const info = r.model ? bandit.getModelInfo(r.model) : null;
      const rank = r.model ? bandit.getModelRank(r.model) : null;
      return {
        ...r,
        selectionHistory: r.selectionHistory || [],
        elapsedMs: now - r.startTime,
        elapsedSec: Math.round((now - r.startTime) / 100) / 10,
        N: info?.N ?? null,
        avg: info?.avg ?? null,
        trend: info?.trend ?? 'flat',
        rank,
      };
    }).sort((a, b) => b.startTime - a.startTime);
}

// Recent completed requests buffer
const recentRequests = new (class RingBuffer {
  constructor(maxSize) {
    this.maxSize = maxSize;
    this.buffer = [];
    this.index = 0;
  }
  push(item) {
    if (this.buffer.length < this.maxSize) {
      this.buffer.push(item);
    } else {
      this.buffer[this.index] = item;
      this.index = (this.index + 1) % this.maxSize;
    }
  }
  getAll() {
    if (this.buffer.length < this.maxSize) {
      return [...this.buffer];
    }
    return [...this.buffer.slice(this.index), ...this.buffer.slice(0, this.index)];
  }
  clear() { this.buffer = []; this.index = 0; }
  getLength() { return this.buffer.length; }
})(50);

function trackRequestComplete(id, meta) {
  const bandit = getBandit();
  const r = tracker.getRequest(id);
  if (r) {
    const info = r.model ? bandit.getModelInfo(r.model) : null;
    const rank = r.model ? bandit.getModelRank(r.model) : null;
    recentRequests.push({
      ...r,
      ...meta,
      status: r.status || meta?.status || 'success',
      lastError: r.lastError || meta?.lastError || null,
      endedAt: Date.now(),
      durationSec: Math.round((Date.now() - r.startTime) / 100) / 10,
      N: info?.N ?? null,
      avg: info?.avg ?? null,
      trend: info?.trend ?? 'flat',
      rank,
      selectionHistory: r.selectionHistory || bandit.getLastSelectionHistory(),
      triedModels: r.triedModels || []
    });
  }
}

// Export all functions
export {
  newRequestId,
  trackRequestStart,
  trackRequestUpdate,
  trackRequestEnd,
  getActiveRequestsSnapshot,
  recentRequests,
  trackRequestComplete
};