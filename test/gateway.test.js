// Tests for rate-limiter-gateway.
// Run: npm test
// Boots the real demo upstream + gateway on random ports with small
// limits (so refill tests run in milliseconds, not minutes) and drives
// them with real HTTP requests.

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createUpstream } = require('../upstream');
const { createGateway } = require('../gateway');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One GET through the gateway; resolves with status + headers.
function get(port, key) {
  return new Promise((resolve, reject) => {
    const req = http.get(
      { hostname: '127.0.0.1', port, path: '/', headers: key ? { 'X-Api-Key': key } : {} },
      (res) => {
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers }));
      },
    );
    req.on('error', reject);
  });
}

// Fresh upstream + gateway per test, shut down afterwards.
async function withGateway(t, { capacity, refillMs }, fn) {
  const upstream = createUpstream({ port: 0 });
  const upstreamPort = await upstream.listen();
  const gateway = createGateway({
    port: 0,
    upstream: `http://127.0.0.1:${upstreamPort}`,
    capacity,
    refillMs,
  });
  const gatewayPort = await gateway.listen();
  t.after(async () => {
    await gateway.close();
    await upstream.close();
  });
  await fn(gatewayPort);
}

test('under-limit requests pass and carry rate-limit headers', async (t) => {
  await withGateway(t, { capacity: 5, refillMs: 60_000 }, async (port) => {
    for (let i = 0; i < 3; i++) {
      const r = await get(port, 'alice');
      assert.equal(r.status, 200);
      assert.equal(r.headers['x-ratelimit-limit'], '5');
      assert.equal(r.headers['x-ratelimit-remaining'], String(4 - i));
      assert.ok('x-ratelimit-reset' in r.headers);
    }
  });
});

test('over-limit requests get 429 with a Retry-After header', async (t) => {
  await withGateway(t, { capacity: 3, refillMs: 60_000 }, async (port) => {
    for (let i = 0; i < 3; i++) {
      assert.equal((await get(port, 'alice')).status, 200);
    }
    const r = await get(port, 'alice');
    assert.equal(r.status, 429);
    assert.ok(r.headers['retry-after'], '429 must carry Retry-After');
    assert.equal(r.headers['x-ratelimit-remaining'], '0');
  });
});

test('bucket refills after waiting', async (t) => {
  // Capacity 2, one token every 200 ms: exhaust, wait ~250 ms, one more passes.
  await withGateway(t, { capacity: 2, refillMs: 200 }, async (port) => {
    assert.equal((await get(port, 'alice')).status, 200);
    assert.equal((await get(port, 'alice')).status, 200);
    assert.equal((await get(port, 'alice')).status, 429);
    await sleep(250);
    assert.equal((await get(port, 'alice')).status, 200, 'refilled token should allow a request');
    assert.equal((await get(port, 'alice')).status, 429, 'bucket is empty again');
  });
});

test('different API keys have independent buckets', async (t) => {
  await withGateway(t, { capacity: 2, refillMs: 60_000 }, async (port) => {
    assert.equal((await get(port, 'alice')).status, 200);
    assert.equal((await get(port, 'alice')).status, 200);
    assert.equal((await get(port, 'alice')).status, 429, 'alice is out of tokens');
    // Bob has a fresh bucket and is unaffected by Alice's usage.
    assert.equal((await get(port, 'bob')).status, 200);
    assert.equal((await get(port, 'bob')).status, 200);
    assert.equal((await get(port, 'bob')).status, 429);
  });
});

test('requests without X-Api-Key share the default "demo" bucket', async (t) => {
  await withGateway(t, { capacity: 1, refillMs: 60_000 }, async (port) => {
    assert.equal((await get(port)).status, 200);
    assert.equal((await get(port)).status, 429, 'second anonymous request is limited');
    // An explicit key is a different bucket.
    assert.equal((await get(port, 'someone')).status, 200);
  });
});
