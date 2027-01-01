// Session Management Module
// Extracted from src/index.mjs - lines 716-800 (approx)

import { createHash } from "node:crypto";
import { isDebugVerboseEnabled } from '../log-throttle.mjs';
import { debug as slogDebug } from '../structured-logger.mjs';

// Session state for model selection and blacklisting
const sessionModels = new Map();
const sessionBlacklist = new Map();
const SESSION_TTL_MS = 30 * 60 * 1000; // 30 min

/**
 * Compute session key from messages array for affinity tracking.
 * Uses system prompt and first user message to generate MD5 hash.
 * @param {Array} messages - Chat messages array
 * @returns {string|null} - Session hash key or null
 */
function computeSessionKey(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return null;

  const sys = messages.find(m => m.role === "system");
  const firstUser = messages.find(m => m.role === "user");

  const sysStr = sys
    ? (typeof sys.content === "string" ? sys.content : JSON.stringify(sys.content))
    : "";
  const userStr = firstUser
    ? (typeof firstUser.content === "string" ? firstUser.content : JSON.stringify(firstUser.content))
    : "";

  const stableSys = sysStr.slice(0, 800);
  const stableUser = userStr.slice(0, 300);

  if (!stableSys && !stableUser) return null;

  const hashKey = createHash("md5")
    .update(stableSys + "|" + stableUser)
    .digest("hex")
    .slice(0, 16);

  if (isDebugVerboseEnabled()) {
    slogDebug(`[SESSION-HASH] computed key=${hashKey} for prefix sysLen=${stableSys.length} userLen=${stableUser.length}`);
  }

  return hashKey;
}

// Request counter for unique IDs
let requestCounter = 0;

/**
 * Generate a unique request ID.
 * @returns {string} - Unique request identifier
 */
function newRequestId() {
  return `req-${Date.now()}-${++requestCounter}`;
}

/**
 * Compute reward multiplier based on tool types called.
 * Tools that "write" (modify code/files) get higher rewards.
 * @param {Array} toolNames - Array of tool names called
 * @param {boolean} hasWrittenInSession - Whether any write occurred in session
 * @returns {number} - Reward multiplier (0.5-1.0)
 */
function computeToolRewardMultiplier(toolNames, hasWrittenInSession) {
  if (!toolNames || toolNames.length === 0) return 0.6;
  const first = String(toolNames[0] || '').toLowerCase();

  if (first === 'ask_followup_question') return 0.5;
  if (first === 'update_todo_list') return 0.8;

  if (first === 'attempt_completion') {
    return hasWrittenInSession ? 1.0 : 0.3;
  }

  if (first === 'new_task') return 1.0;

  const writeTools = ['apply_diff','write_to_file','replace_in_file',
                      'execute_command','insert_content'];
  if (writeTools.includes(first)) return 1.0;

  const readTools = ['read_file','list_files','search_files','codebase_search'];
  if (readTools.includes(first)) return 1.0;

  return 0.9;
}

/**
 * Check if the session has performed write operations.
 * @param {Array} messages - Chat messages array
 * @returns {boolean} - True if any write tool succeeded
 */
function sessionHasWritten(messages) {
  const writeTools = new Set(['apply_diff','write_to_file','replace_in_file',
                              'execute_command','insert_content']);
  const msgs = messages || [];

  // Pass 1: collect write tool call IDs
  const writeCallIds = new Set();
  for (const m of msgs) {
    if (m.role !== 'assistant' || !Array.isArray(m.tool_calls)) continue;
    for (const tc of m.tool_calls) {
      const name = (tc.function?.name || tc.name || '').toLowerCase();
      if (writeTools.has(name) && tc.id) writeCallIds.add(tc.id);
    }
  }

  // Fallback legacy: no ID → any write call → true
  if (writeCallIds.size === 0) {
    for (const m of msgs) {
      if (m.role !== 'assistant' || !Array.isArray(m.tool_calls)) continue;
      for (const tc of m.tool_calls) {
        const name = (tc.function?.name || tc.name || '').toLowerCase();
        if (writeTools.has(name)) return true;
      }
    }
    return false;
  }

  // Pass 2: check tool results for failures
  const FAIL_RE = /unable to apply all diff|unable to apply any part|no sufficiently similar|edit unsuccessful/i;
  const failedIds = new Set();
  for (const m of msgs) {
    if (m.role !== 'tool') continue;
    const id = m.tool_call_id || m.toolCallId;
    if (!id || !writeCallIds.has(id)) continue;
    const c = typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '');
    if (FAIL_RE.test(c)) failedIds.add(id);
  }

  // True if any write call is NOT failed
  for (const id of writeCallIds) {
    if (!failedIds.has(id)) return true;
  }
  return false;
}

export {
  sessionModels,
  sessionBlacklist,
  SESSION_TTL_MS,
  computeSessionKey,
  newRequestId,
  computeToolRewardMultiplier,
  sessionHasWritten
};