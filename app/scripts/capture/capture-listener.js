// =============================================================================
// Story 1.4 [SPIKE] — Throwaway raw-webhook capture listener.
//
// This is NOT part of the Nest application (it deliberately lives outside src/
// and is plain CommonJS so the strict TS/ESLint gate never touches it). Story
// 1.5 owns the real webhook controller. This script's only job is to receive
// the webhook POSTs Evolution sends and write each raw body to disk verbatim,
// so we can sanitize them into fixtures.
//
// Runs as the `capture` service in docker-compose.dev.yml on the private
// network at http://capture:3001/webhook. Output goes to CAPTURE_DIR (mounted
// to app/deploy/captured/ on the host).
// =============================================================================

'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const PORT = Number(process.env.PORT) || 3001;
const OUT = process.env.CAPTURE_DIR || '/captured';

fs.mkdirSync(OUT, { recursive: true });

const server = http.createServer((req, res) => {
  if (req.method !== 'POST') {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('capture listener up — POST webhooks here\n');
    return;
  }

  const chunks = [];
  // P-8: handle stream errors so a bad/aborted connection doesn't crash the process.
  req.on('error', (err) => {
    process.stderr.write(`[capture] req error: ${err.message}\n`);
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end('{"status":"error"}');
  });
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8');

    let event = 'unknown';
    try {
      const parsed = JSON.parse(body);
      if (parsed && typeof parsed.event === 'string') event = parsed.event;
    } catch {
      // Non-JSON body — keep event='unknown'; still persist the raw bytes.
    }

    const safeEvent = String(event).replace(/[^a-zA-Z0-9_.-]/g, '_');
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const file = path.join(OUT, `${safeEvent}.${ts}.json`);

    // P-9: wrap disk write in try/catch so a disk error still ACKs Evolution
    // (prevents Evolution from retrying indefinitely on a full/unwritable disk).
    try {
      fs.writeFileSync(file, body);
      process.stdout.write(
        `[capture] ${req.url} event=${event} -> ${path.basename(file)} (${body.length} bytes)\n`,
      );
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"status":"captured"}');
    } catch (err) {
      process.stderr.write(`[capture] write error: ${err.message}\n`);
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end('{"status":"write-error"}');
    }
  });
});

server.listen(PORT, '0.0.0.0', () => {
  process.stdout.write(`[capture] listening on :${PORT}, writing raw payloads to ${OUT}\n`);
});
