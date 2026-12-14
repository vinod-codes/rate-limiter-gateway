// rate-limiter-gateway — upstream.js
//
// The demo "real service" that sits behind the gateway. It does nothing
// clever on purpose: it answers every request with a small JSON greeting
// so the gateway's behaviour (pass / 429 / headers) is easy to observe.
//
// Run standalone:  node upstream.js            (default port 9000)
//                   UPSTREAM_PORT=9001 node upstream.js

'use strict';

const http = require('node:http');

function createUpstream({ port = 9000 } = {}) {
  const server = http.createServer((req, res) => {
    const body = JSON.stringify({
      message: 'hello from upstream',
      method: req.method,
      path: req.url,
      time: new Date().toISOString(),
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(body);
  });

  function listen() {
    return new Promise((resolve) => {
      server.listen(port, () => resolve(server.address().port));
    });
  }

  async function close() {
    await new Promise((resolve) => server.close(resolve));
  }

  return { server, listen, close };
}

if (require.main === module) {
  const port = Number(process.env.UPSTREAM_PORT || 9000);
  const upstream = createUpstream({ port });
  upstream.listen().then((actualPort) => {
    console.log(`demo upstream listening on http://localhost:${actualPort}`);
  });
}

module.exports = { createUpstream };
