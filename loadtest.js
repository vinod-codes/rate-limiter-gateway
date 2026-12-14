// rate-limiter-gateway — loadtest.js
//
// Fires N requests at the gateway (sequentially, so the token bucket is
// drained one request at a time) and prints how many passed vs got 429.
//
// Usage:
//   node loadtest.js [--n 20] [--key demo] [--url http://127.0.0.1:8080/]
// Defaults: 20 requests, key "demo", gateway on port 8080.

'use strict';

const http = require('node:http');

function parseArgs(argv) {
  const opts = { n: 20, key: 'demo', url: 'http://127.0.0.1:8080/' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--n') opts.n = Number(argv[++i]);
    else if (argv[i] === '--key') opts.key = argv[++i];
    else if (argv[i] === '--url') opts.url = argv[++i];
  }
  return opts;
}

function oneRequest(url, key) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers: { 'X-Api-Key': key } }, (res) => {
      // Drain the body so the socket is released.
      res.resume();
      res.on('end', () => resolve({
        status: res.statusCode,
        remaining: res.headers['x-ratelimit-remaining'],
        reset: res.headers['x-ratelimit-reset'],
        retryAfter: res.headers['retry-after'],
      }));
    });
    req.on('error', reject);
  });
}

async function main() {
  const { n, key, url } = parseArgs(process.argv.slice(2));
  console.log(`Firing ${n} requests at ${url} with X-Api-Key: ${key}`);
  let passed = 0;
  let limited = 0;
  let last = null;
  for (let i = 1; i <= n; i++) {
    const r = await oneRequest(url, key);
    last = r;
    if (r.status === 200) passed++;
    else if (r.status === 429) limited++;
    else console.log(`  request ${i}: unexpected status ${r.status}`);
  }
  console.log(`Passed (200): ${passed}`);
  console.log(`Rate limited (429): ${limited}`);
  if (last) {
    console.log(
      `Last response headers: X-RateLimit-Remaining=${last.remaining}, ` +
      `X-RateLimit-Reset=${last.reset}s` +
      (last.retryAfter ? `, Retry-After=${last.retryAfter}s` : ''),
    );
  }
}

main().catch((err) => {
  console.error('loadtest failed:', err.message);
  process.exit(1);
});
