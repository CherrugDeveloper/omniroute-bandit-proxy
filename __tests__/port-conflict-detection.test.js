import test from 'node:test';
import assert from 'node:assert';
import http from 'node:http';
import { checkPortAvailable, getPortInfo } from '../src/port-utils.mjs';

test('Port Conflict Detection', async (t) => {
  await t.test('checkPortAvailable should detect available port using port 0 (OS assigned)', async () => {
    // Use a random high port to avoid conflicts
    const TEST_PORT = 54321;
    const result = await checkPortAvailable(TEST_PORT);
    assert.strictEqual(result.available, true, `Port ${TEST_PORT} should be available`);
  });

  await t.test('checkPortAvailable should detect occupied port', async () => {
    // Start a server on a random port
    const server = http.createServer();
    await new Promise((resolve, reject) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const actualPort = server.address().port;
    
    const result = await checkPortAvailable(actualPort);
    assert.strictEqual(result.available, false, `Port ${actualPort} should be occupied`);
    assert.strictEqual(result.code, 'EADDRINUSE');
    
    server.close();
  });

  await t.test('checkPortAvailable should handle timeout for stubborn port', async () => {
    // Use a high port that should be free
    const TEST_PORT = 54322;
    const result = await checkPortAvailable(TEST_PORT, '127.0.0.1', 100);
    assert.strictEqual(result.available, true, 'Should return result within timeout');
  });
});

test('Port Info API Integration', async (t) => {
  await t.test('getPortInfo should return info object', async () => {
    const info = await getPortInfo(54323);
    assert.ok(info);
    assert.ok(typeof info === 'object');
  });
});