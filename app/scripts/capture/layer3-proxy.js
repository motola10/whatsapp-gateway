#!/usr/bin/env node
// Layer 3 smoke-test proxy: receives Evolution webhooks (no auth header),
// injects x-webhook-secret, and forwards to the local Nest app.
// Only used for local integration testing — not part of the app.
'use strict';

const http = require('http');

const PROXY_PORT = parseInt(process.env.PROXY_PORT ?? '3001', 10);
const TARGET = process.env.TARGET ?? 'http://localhost:3000';
const SECRET = process.env.WEBHOOK_SECRET ?? 'layer3-test-secret-01234567890';

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', chunk => { body += chunk; });
  req.on('end', () => {
    const url = new URL(req.url, TARGET);
    const options = {
      hostname: url.hostname,
      port: url.port || 80,
      path: url.pathname + url.search,
      method: req.method,
      headers: {
        'content-type': req.headers['content-type'] ?? 'application/json',
        'content-length': Buffer.byteLength(body),
        'x-webhook-secret': SECRET,
      },
    };

    const fwd = http.request(options, upRes => {
      res.writeHead(upRes.statusCode, upRes.headers);
      upRes.pipe(res);
    });
    fwd.on('error', err => {
      console.error('[proxy] forward error:', err.message);
      res.writeHead(502);
      res.end('Bad Gateway');
    });
    fwd.write(body);
    fwd.end();

    console.log(`[proxy] ${req.method} ${req.url} → ${TARGET}${url.pathname}`);
  });
});

server.listen(PROXY_PORT, () => {
  console.log(`[proxy] listening on :${PROXY_PORT} → ${TARGET} (secret injected)`);
});
