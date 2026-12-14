// rate-limiter-gateway — gateway.js
//
// A reverse proxy with a per-API-key token-bucket rate limiter, built on
// the Node.js http module only (no npm dependencies).
//
// How the token bucket works:
//   * Each API key gets its own bucket holding up to `capacity` tokens.
//   * One token is added every `refillMs` milliseconds, up to the capacity.
//   * Each request costs one token. No tokens left -> 429 + Retry-After.
//   * Tokens are refilled lazily: on each request we work out how many
//     refill intervals have passed since the bucket was last touched and
//     add that many tokens. Nothing runs on a timer.
//
// Configuration (CLI flags win over environment variables):
//   --port <n>        gateway listen port        (env GATEWAY_PORT, default 8080)
//   --upstream <url>  upstream base URL          (env UPSTREAM_URL, default http://127.0.0.1:9000)
//   --capacity <n>    tokens per bucket          (env RATE_LIMIT_CAPACITY, default 10)
//   --refill-ms <n>   ms to add one token        (env RATE_LIMIT_REFILL_MS, default 6000)
//                     Default = 10 requests, then 1 token every 6 s (10/min).
//
// The API key comes from the X-Api-Key header; requests without one use
// the key "demo". Every response carries:
//   X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset
// (Reset = seconds until the bucket is full again; 0 when it already is.)

'use strict';

const http = require('node:http');

// ---------------------------------------------------------------------------
// Token bucket
// ---------------------------------------------------------------------------
class TokenBucket {
  constructor(capacity, refillMs) {
    this.capacity = capacity;
    this.refillMs = refillMs;
    this.tokens = capacity; // a new bucket starts full
    this.lastRefill = Date.now();
  }

  // Add every token whose refill interval has fully elapsed.
  refill(now = Date.now()) {
    const elapsed = now - this.lastRefill;
    if (elapsed < this.refillMs) return;
    const gained = Math.floor(elapsed / this.refillMs);
    this.tokens = Math.min(this.capacity, this.tokens + gained);
    if (this.tokens >= this.capacity) {
      this.lastRefill = now; // full: no partially-earned token is owed
    } else {
      this.lastRefill += gained * this.refillMs;
    }
  }

  // Try to spend one token. Returns true if the request may proceed.
  tryConsume(now = Date.now()) {
    this.refill(now);
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }

  // Whole seconds until the next token arrives (0 if one is available).
  secondsUntilNextToken(now = Date.now()) {
    if (this.tokens >= 1) return 0;
    return Math.max(1, Math.ceil((this.refillMs - (now - this.lastRefill)) / 1000));
  }

  // Whole seconds until the bucket is completely full (0 when it is).
  secondsUntilFull(now = Date.now()) {
    this.refill(now);
    if (this.tokens >= this.capacity) return 0;
    return Math.ceil(((this.capacity - this.tokens) * this.refillMs) / 1000);
  }
}

// One bucket per API key, created on first use.
class RateLimiter {
  constructor(capacity, refillMs) {
    this.capacity = capacity;
    this.refillMs = refillMs;
    this.buckets = new Map();
  }

  bucketFor(key) {
    if (!this.buckets.has(key)) {
      this.buckets.set(key, new TokenBucket(this.capacity, this.refillMs));
    }
    return this.buckets.get(key);
  }

  // Returns { allowed, bucket } for this key.
  check(key) {
    const bucket = this.bucketFor(key);
    return { allowed: bucket.tryConsume(), bucket };
  }
}

// ---------------------------------------------------------------------------
// Gateway (reverse proxy)
// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const name = arg.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      opts[name] = argv[i + 1];
      i++;
    }
  }
  return opts;
}

function resolveConfig(cli = {}) {
  return {
    port: Number(cli.port || process.env.GATEWAY_PORT || 8080),
    upstream: cli.upstream || process.env.UPSTREAM_URL || 'http://127.0.0.1:9000',
    capacity: Number(cli.capacity || process.env.RATE_LIMIT_CAPACITY || 10),
    refillMs: Number(cli.refillMs || process.env.RATE_LIMIT_REFILL_MS || 6000),
  };
}

function createGateway({ port = 8080, upstream = 'http://127.0.0.1:9000', capacity = 10, refillMs = 6000 } = {}) {
  const limiter = new RateLimiter(capacity, refillMs);
  const upstreamUrl = new URL(upstream);

  const server = http.createServer((req, res) => {
    const key = req.headers['x-api-key'] || 'demo';
    const now = Date.now();
    const { allowed, bucket } = limiter.check(key);

    // Rate-limit headers go on EVERY response, allowed or not.
    const headers = {
      'X-RateLimit-Limit': String(capacity),
      'X-RateLimit-Remaining': String(Math.max(0, Math.floor(bucket.tokens))),
      'X-RateLimit-Reset': String(bucket.secondsUntilFull(now)),
    };

    if (!allowed) {
      headers['Retry-After'] = String(bucket.secondsUntilNextToken(now));
      res.writeHead(429, { ...headers, 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        error: 'Too Many Requests',
        message: `Rate limit exceeded for API key "${key}". Try again later.`,
      }));
      return;
    }

    // Forward the request to the upstream and stream its response back,
    // adding the rate-limit headers.
    const proxyReq = http.request(
      {
        hostname: upstreamUrl.hostname,
        port: upstreamUrl.port,
        path: req.url,
        method: req.method,
        headers: { ...req.headers, host: upstreamUrl.host },
      },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode, { ...proxyRes.headers, ...headers });
        proxyRes.pipe(res);
      },
    );
    proxyReq.on('error', () => {
      res.writeHead(502, { ...headers, 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Bad Gateway', message: 'Upstream is unreachable' }));
    });
    req.pipe(proxyReq);
  });

  function listen() {
    return new Promise((resolve) => {
      server.listen(port, () => resolve(server.address().port));
    });
  }

  async function close() {
    await new Promise((resolve) => server.close(resolve));
  }

  return { server, limiter, listen, close };
}

// Run standalone: `node gateway.js [--port 8080] [--upstream URL]
//                                   [--capacity 10] [--refill-ms 6000]`
// Pair it with the demo upstream: `node upstream.js` in another terminal.
if (require.main === module) {
  const config = resolveConfig(parseArgs(process.argv.slice(2)));
  const gateway = createGateway(config);
  gateway.listen().then((actualPort) => {
    console.log(`rate-limiter-gateway listening on http://localhost:${actualPort}`);
    console.log(`proxying to ${config.upstream}`);
    console.log(`limit: ${config.capacity} requests, refill 1 token / ${config.refillMs} ms`);
  });
}

module.exports = { createGateway, RateLimiter, TokenBucket, parseArgs, resolveConfig };
