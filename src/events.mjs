/**
 * High-priority event system for critical punishment events.
 * Bypasses log buffer polling to deliver immediate visibility
 * for ban/cooldown events to the dashboard.
 *
 * Based on AGENTS.md rules:
 * - 3-strike system: Aggressive punishment for critical failures (403, 429, timeout, safeWrite errors)
 * - Permanent ban after 5 consecutive critical failures (paid models punished as group)
 * - Exponential backoff cooldowns (15s→5m→30m→2h→permanent)
 *
 * Reverse chronological logging: events are stored in a ring buffer and
 * can be retrieved in reverse chronological order (newest first).
 */
import { info as slogInfo, error as slogError } from "./structured-logger.mjs";
import { EventEmitter } from 'node:events';

/**
 * Fast circular buffer O(1) implementation for event history
 */
export class FastCircularBuffer {
  constructor(capacity) {
    this.capacity = capacity;
    this.buffer = new Array(capacity);
    this.head = 0;  // indice del primo elemento (oldest)
    this.tail = 0;  // indice del prossimo elemento vuoto
    this.size = 0;  // numero di elementi attualmente nel buffer
  }

  push(item) {
    this.buffer[this.tail] = item;
    this.tail = (this.tail + 1) % this.capacity;
    
    if (this.size < this.capacity) {
      this.size++;
    } else {
      // Buffer pieno: head avanza per far spazio
      this.head = (this.head + 1) % this.capacity;
    }
  }

  get(index) {
    if (index < 0 || index >= this.size) return undefined;
    const actualIndex = (this.head + index) % this.capacity;
    return this.buffer[actualIndex];
  }

  // Get all elements in reverse order (newest first) - O(n)
  getAllReverse() {
    const result = [];
    // Iterate from newest to oldest
    for (let i = this.size - 1; i >= 0; i--) {
      result.push(this.buffer[(this.head + i) % this.capacity]);
    }
    return result;
  }

  slice(start, end) {
    const result = [];
    const actualStart = start !== undefined ? start : 0;
    const actualEnd = end !== undefined ? end : this.size;
    
    for (let i = actualStart; i < actualEnd && i < this.size; i++) {
      result.push(this.buffer[(this.head + i) % this.capacity]);
    }
    return result;
  }

  clear() {
    this.head = 0;
    this.tail = 0;
    this.size = 0;
  }

  get length() {
    return this.size;
  }
}

/**
 * Event types for punishment/consequence notifications
 */
export const EVENT_TYPES = {
  BAN_PROVIDER: 'ban-provider',
  BAN_MODEL: 'ban-model',
  BAN_PAID_GROUP: 'ban-paid-group',
  COOLDOWN_PROVIDER: 'cooldown-provider',
  COOLDOWN_MODEL: 'cooldown-model',
  FLAG_PROVIDER: 'flag-provider',
  GROUP_PUNISHMENT: 'group-punishment',
  DEGRADED_MODEL: 'degraded',
  CRITICAL_FAILURE: 'critical-failure'
};

export const MAX_EVENT_BUFFER = 1000;
const eventBuffer = new FastCircularBuffer(MAX_EVENT_BUFFER);
let eventSequence = 0;

export function initializeEventBuffer(bandit) {
  if (!bandit || typeof bandit.getRecentPunishmentEvents !== 'function') {
    return;
  }
  try {
    const rows = bandit.getRecentPunishmentEvents(MAX_EVENT_BUFFER);
    eventBuffer.clear();
    for (const row of rows) {
      eventBuffer.push({
        type: row.type,
        provider: row.provider,
        modelId: row.modelId,
        reason: row.reason,
        cooldownMs: row.cooldownMs || 0,
        failures: row.failures || 0,
        consecutive: row.consecutive || 0,
        source: row.source || 'prod',
        timestamp: row.timestamp || Date.now(),
        isoTimestamp: new Date(row.timestamp || Date.now()).toISOString(),
        sequence: ++eventSequence,
      });
    }
    if (eventBuffer.length > 0) {
      eventSequence = Math.max(...eventBuffer.getAllReverse().map(e => e.sequence));
    }
  } catch (err) {
    slogError("[EVENTS] Failed to initialize event buffer from DB:", err.message);
  }
}

export function createPunishmentEvents() {
  if (!globalThis.__punishmentEvents__) {
    globalThis.__punishmentEvents__ = new EventEmitter();
  }
  return globalThis.__punishmentEvents__;
}

export function emitPunishmentEvent(event) {
  const events = createPunishmentEvents();
  events.emit('punishment', event);
}

export function formatEventPayload(event) {
  return {
    type: 'punishment',
    subtype: event.type,
    timestamp: event.timestamp || Date.now(),
    sequence: event.sequence,
    provider: event.provider,
    modelId: event.modelId || null,
    reason: event.reason,
    cooldownMs: event.cooldownMs || 0,
    failures: event.failures,
    consecutive: event.consecutive || 0,
    source: event.source || 'prod',
    context: event.context || {}
  };
}

export function isCriticalFailure(statusCode, message = '', errorDetails = {}) {
  const msg = message || errorDetails.message || '';
  
  if (statusCode === 403) {
    return /account disabled|banned|suspended|key limit exceeded|does not reset|never resets/i.test(msg);
  }
  
  if (statusCode === 429) {
    return /model_cooldown|cooling down/i.test(msg);
  }
  
  return false;
}

export function logPunishment({ type, provider, modelId, reason, cooldownMs, failures, consecutive, source = 'prod', sequence }) {
  const timestamp = Date.now();
  const isoTimestamp = new Date(timestamp).toISOString();
  const seq = sequence !== undefined ? sequence : ++eventSequence;
  let logLine;
  
  if (type === EVENT_TYPES.BAN_PROVIDER) {
    logLine = `[BANDIT-3STRIKE] BAN-PROVIDER | provider=${provider} | ${reason} | failures=${failures}`;
  } else if (type === EVENT_TYPES.BAN_MODEL) {
    logLine = `[BANDIT-EMERGENCY] BAN-MODEL | model=${modelId} | ${reason} | failures=${failures}`;
  } else if (type === EVENT_TYPES.BAN_PAID_GROUP) {
    logLine = `[BANDIT-3STRIKE] PAID-GROUP-BAN | provider=${provider} | 5 consecutive critical failures | model=${modelId}`;
  } else if (type === EVENT_TYPES.COOLDOWN_PROVIDER) {
    logLine = `[BANDIT] cooldown-provider | provider=${provider} | ${reason} | ${Math.round(cooldownMs/1000)}s | failures=${failures}`;
  } else if (type === EVENT_TYPES.COOLDOWN_MODEL) {
    logLine = `[BANDIT] cooldown-model | model=${modelId} | ${reason} | ${Math.round(cooldownMs/1000)}s | failures=${failures}`;
  } else if (type === EVENT_TYPES.FLAG_PROVIDER) {
    logLine = `[BANDIT] flag-provider | provider=${provider} | ${reason}`;
  } else if (type === EVENT_TYPES.CRITICAL_FAILURE) {
    logLine = `[BANDIT-3STRIKE] CRITICAL | model=${modelId} | status=X | reason=${reason} | consecutive=${consecutive}/5`;
  } else {
    logLine = `[BANDIT] ${type} | provider=${provider} | model=${modelId} | ${reason}`;
  }
  
  slogInfo(logLine);
  
  // Build event record for ring buffer
  const eventRecord = {
    type,
    provider,
    modelId,
    reason,
    cooldownMs: cooldownMs || 0,
    failures: failures || 0,
    consecutive: consecutive || 0,
    source,
    timestamp,
    isoTimestamp,
    sequence: seq
  };
  
  // Push to circular buffer - O(1) operation
  eventBuffer.push(eventRecord);
  
  // Emit for WebSocket subscribers (newest first ordering)
  const events = createPunishmentEvents();
  events.emit('event', formatEventPayload({ ...eventRecord, sequence: seq }));
}

export function getRecentEvents(limit = 100) {
  // Get elements in reverse order (newest first) and limit
  const all = eventBuffer.getAllReverse();
  return all.slice(0, limit).map(e => ({
    type: 'punishment',
    subtype: e.type,
    timestamp: e.timestamp,
    isoTimestamp: e.isoTimestamp,
    sequence: e.sequence,
    provider: e.provider,
    modelId: e.modelId,
    reason: e.reason,
    cooldownMs: e.cooldownMs,
    failures: e.failures,
    consecutive: e.consecutive,
    source: e.source,
    context: {}
  }));
}

export function getEventCount() {
  return eventBuffer.length;
}