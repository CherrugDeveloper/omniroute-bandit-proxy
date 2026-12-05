import test from 'node:test';
import assert from 'node:assert';
import { DiscountedUCB1Bandit } from '../src/bandit.mjs';
import fs from 'fs';
import path from 'path';

/**
 * @fileoverview Unit tests for proxy improvements and error classification of browser/runtime dependencies
 * [`__tests__/proxy-improvements.test.js`](__tests__/proxy-improvements.test.js:1).
 */
test('Proxy Improvements & Error Classification', async (t) => {
  const bandit = new DiscountedUCB1Bandit(":memory:");
  const configRaw = fs.readFileSync(path.join(process.cwd(), 'config/bandit.json'), 'utf8');
  const config = JSON.parse(configRaw);

  await t.test('should classify Playwright / Cloudflare Playground runtime errors correctly', () => {
    const errorMsg = 'Cloudflare Playground needs Playwright and its Chromium browser';
    const classification = bandit._classifyError({ status: 502, message: errorMsg }, 'cfp');
    assert.strictEqual(classification.action, 'cooldown-model');
    assert.strictEqual(classification.reason, 'provider-misconfigured');
    // Uses config pattern duration: 300000 (5 min)
    assert.strictEqual(classification.cooldownMs, 300000);
  });

  await t.test('should classify missing binary / ENOENT errors correctly', () => {
    const errorMsg = 'spawn chromium ENOENT';
    const classification = bandit._classifyError({ status: 500, message: errorMsg }, 'zc');
    assert.strictEqual(classification.action, 'cooldown-model');
    assert.strictEqual(classification.reason, 'provider-misconfigured');
    // Uses config pattern duration: 300000 (5 min)
    assert.strictEqual(classification.cooldownMs, 300000);
  });

  await t.test('should classify 401 auth-expired errors as flag-provider with 24h cooldown', () => {
    const errorMsg = 'All 1 connection(s) authentication expired';
    const classification = bandit._classifyError({ status: 401, message: errorMsg }, 'no-think');
    assert.strictEqual(classification.action, 'flag-provider');
    assert.strictEqual(classification.reason, 'auth-expired');
    assert.strictEqual(classification.cooldownMs, 24 * 3600 * 1000,
      'auth-expired should carry a 24h cooldown');
  });

  await t.test('should classify 401 No active credentials errors as flag-provider with 24h cooldown', () => {
    const errorMsg = 'No active credentials for provider';
    const classification = bandit._classifyError({ status: 401, message: errorMsg }, 'opencode-zen');
    assert.strictEqual(classification.action, 'flag-provider');
    assert.strictEqual(classification.reason, 'auth-expired');
    assert.strictEqual(classification.cooldownMs, 24 * 3600 * 1000,
      'auth-expired should carry a 24h cooldown');
  });

  await t.test('fallback models configuration is accessible and non-empty', () => {
    assert.ok(Array.isArray(config.fallbackModels));
    assert.ok(config.fallbackModels.length > 0);
  });

  bandit.close();
});
