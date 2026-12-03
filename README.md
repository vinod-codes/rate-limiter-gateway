# rate-limiter-gateway

A token-bucket rate limiter running as a reverse proxy, built with the Node.js `http` module only — zero npm dependencies.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE) ![Node 18+](https://img.shields.io/badge/Node-18%2B-339933) ![Zero deps](https://img.shields.io/badge/deps-zero-brightgreen) ![Tests: 5 passing](https://img.shields.io/badge/tests-5%20passing-brightgreen)

```text
$ node loadtest.js --n 15 --key loadtest-key
Firing 15 requests at http://127.0.0.1:8080/ with X-Api-Key: loadtest-key
Passed (200): 10
Rate limited (429): 5
Last response headers: X-RateLimit-Remaining=0, X-RateLimit-Reset=60s, Retry-After=6s
```

## What it is

Any public API needs to stop one client from using up the whole service: too many requests from one key should be refused politely instead of slowing everyone else down. This project is a small gateway that sits in front of a service and enforces a fair-use limit per API key. A built-in demo upstream server answers with a JSON greeting, so the whole thing runs with two commands and no external service — and `loadtest.js` fires N requests and reports how many passed vs got 429, so the limiter can be demonstrated, not just asserted.

## Quick start

Requires Node.js 18+ (standard library only; `npm install` is not needed).

```bash
# Terminal 1 — the demo service behind the gateway:
node upstream.js            # listens on http://localhost:9000

# Terminal 2 — the gateway in front of it:
node gateway.js             # listens on http://localhost:8080
# or with custom limits:
node gateway.js --capacity 5 --refill-ms 10000
```

Then:

```bash
curl -i http://localhost:8080/ -H "X-Api-Key: my-key"
```

## Features

| Feature | What it does |
| ------- | ------------ |
| Token bucket per API key | From the `X-Api-Key` header; requests without one share the key `"demo"`. Default: 10 requests, refilling 1 token every 6 seconds (10/min) — configurable via env vars or CLI flags (`--capacity`, `--refill-ms`) |
| 429 rejection | Requests over the limit get **429 Too Many Requests** with a `Retry-After` header saying when to try again |
| Rate-limit headers | Every response carries `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset`, so clients can pace themselves instead of guessing |
| Lazy refill | The bucket refills by counting elapsed refill intervals on each request — no timers, no background work |
| Proxy | Forwards method, path, and headers to the upstream and streams the response back; a dead upstream gets a **502** instead of hanging |
| Load test | `loadtest.js --n <N> --key <key>` reports the pass / 429 split |

## Example session

Real commands and output from a live run on 3 Dec 2026, with the default limit (10 requests, 1 token / 6 s). One request through curl first, showing the headers and the proxied upstream body:

```bash
$ curl -i http://127.0.0.1:8080/ -H "X-Api-Key: smoke-key"
HTTP/1.1 200 OK
X-RateLimit-Limit: 10
X-RateLimit-Remaining: 9
X-RateLimit-Reset: 6
{"message":"hello from upstream","method":"GET","path":"/","time":"2026-12-03T04:19:54.390Z"}

$ node loadtest.js --n 15 --key loadtest-default
Firing 15 requests at http://127.0.0.1:8080/ with X-Api-Key: loadtest-default
Passed (200): 10
Rate limited (429): 5
Last response headers: X-RateLimit-Remaining=0, X-RateLimit-Reset=60s, Retry-After=6s

$ node loadtest.js --n 3 --key loadtest-default        # same key, bucket empty
Passed (200): 0
Rate limited (429): 3

$ node loadtest.js --n 3 --key other-key               # a different key is unaffected
Passed (200): 3
Rate limited (429): 0
Last response headers: X-RateLimit-Remaining=7, X-RateLimit-Reset=18s
```

## Tech stack

| Layer | Technology | Why |
| ----- | ---------- | --- |
| HTTP | Node.js `http` module only | No dependencies at all |
| Limiter | `TokenBucket` + `RateLimiter` | Token bucket with lazy refill, one bucket per key in a `Map` |
| Load test | `loadtest.js` | Sequential requests, pass/429 split |
| Tests | `node:test` | Boots the real upstream + gateway on random ports |

## Project structure

```text
rate-limiter-gateway/
├── gateway.js          # TokenBucket, RateLimiter, proxy server, CLI
├── upstream.js         # demo service: replies with a JSON greeting
├── loadtest.js         # fires N requests, reports pass vs 429
├── test/
│   └── gateway.test.js # 5 tests
└── package.json        # scripts only — no dependencies
```

## Testing

```bash
npm test
```

5 tests, all passing (verified 3 Dec 2026, whole suite in under a second): under-limit requests pass and carry rate-limit headers; over-limit requests get 429 with a `Retry-After` header; the bucket refills after waiting; different API keys have independent buckets; requests without `X-Api-Key` share the default `"demo"` bucket. The tests use tiny capacities and refill intervals instead of waiting minutes, so the refill test finishes in about a quarter of a second.

## Limits

- Buckets live in memory — a restart clears all state, and state is not shared across processes. For production, use Redis.
- The demo upstream is a toy greeting server, not a real service.
- Requests without an `X-Api-Key` header all share the `"demo"` bucket, so keyless traffic limits itself as one client.
- Runs locally only — it is not deployed anywhere.

## Contributing

A personal project by Vinod Guruswamy. Issues and suggestions are welcome.

## License

MIT — see [LICENSE](LICENSE).
