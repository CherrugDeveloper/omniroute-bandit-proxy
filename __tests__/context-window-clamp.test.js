import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { DiscountedUCB1Bandit } from '../src/bandit.mjs';

describe('Context window clamp (Zoo Mode)', () => {
  let bandit;

  before(() => {
    bandit = new DiscountedUCB1Bandit(':memory:');
    bandit.db.prepare(`
      INSERT OR REPLACE INTO catalog (id, provider, max_input_tokens, is_free, supports_chat)
      VALUES ('test-provider/model-a', 'test-provider', 100000, 1, 1)
    `).run();
    bandit.db.prepare(`
      INSERT OR REPLACE INTO models (id, provider, dynamic_max_tokens, N, sum_reward, fails, cooldown_until, permanent)
      VALUES ('test-provider/model-a', 'test-provider', 8000, 0, 0, 0, 0, 0)
    `).run();
    bandit.db.prepare(`
      INSERT OR REPLACE INTO catalog (id, provider, max_input_tokens, is_free, supports_chat)
      VALUES ('test-provider/model-b', 'test-provider', 32000, 1, 1)
    `).run();
    bandit.db.prepare(`
      INSERT OR REPLACE INTO models (id, provider, dynamic_max_tokens, N, sum_reward, fails, cooldown_until, permanent)
      VALUES ('test-provider/model-b', 'test-provider', 0, 0, 0, 0, 0, 0)
    `).run();
  });

  after(() => {
    if (bandit && typeof bandit.close === 'function') bandit.close();
  });

  it('getEffectiveMaxInput returns the minimum positive limit', () => {
    assert.strictEqual(bandit.getEffectiveMaxInput('test-provider/model-a'), 8000);
    assert.strictEqual(bandit.getEffectiveMaxInput('test-provider/model-b'), 32000);
    assert.strictEqual(bandit.getEffectiveMaxInput('test-provider/unknown'), 0);
  });

  it('clamps max_tokens to the remaining context space without mutating the original body', () => {
    const body = { model: 'test-provider/model-a', max_tokens: 50000, messages: [] };
    const res = bandit.clampOutputTokensToContext(body, 'test-provider/model-a', 3000);
    assert.strictEqual(res.effectiveMax, 8000);
    assert.strictEqual(res.remaining, 5000);
    assert.strictEqual(res.clamped, true);
    assert.strictEqual(res.body.max_tokens, 5000);
    assert.strictEqual(body.max_tokens, 50000);
  });

  it('clamps max_completion_tokens as well', () => {
    const res = bandit.clampOutputTokensToContext({ max_completion_tokens: 99999 }, 'test-provider/model-b', 2000);
    assert.strictEqual(res.clamped, true);
    assert.strictEqual(res.body.max_completion_tokens, 30000);
  });

  it('does not add an output limit when the client omitted it', () => {
    const body = { model: 'test-provider/model-a', messages: [] };
    const res = bandit.clampOutputTokensToContext(body, 'test-provider/model-a', 1000);
    assert.strictEqual(res.clamped, false);
    assert.strictEqual(res.body, body);
    assert.strictEqual('max_tokens' in res.body, false);
  });

  it('leaves an output limit below the remaining space unchanged', () => {
    const body = { max_tokens: 1000 };
    const res = bandit.clampOutputTokensToContext(body, 'test-provider/model-a', 1000);
    assert.strictEqual(res.clamped, false);
    assert.strictEqual(res.body.max_tokens, 1000);
  });

  it('reports non-positive remaining space when input already exceeds the limit', () => {
    const res = bandit.clampOutputTokensToContext({ max_tokens: 100 }, 'test-provider/model-a', 9000);
    assert.strictEqual(res.remaining, -1000);
    assert.strictEqual(res.clamped, false);
  });

  it('getModels exposes max_input_tokens and context_length', () => {
    const models = bandit.getModels('prod');
    const m = models.find(x => x.id === 'test-provider/model-a');
    assert.ok(m, 'model-a should be listed');
    assert.strictEqual(m.max_input_tokens, 100000);
    assert.strictEqual(m.context_length, 100000);
  });
});
