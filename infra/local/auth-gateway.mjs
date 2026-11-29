#!/usr/bin/env node
// Local stand-in for the Supabase API gateway (DEVELOPMENT ONLY).
//
// Hosted Supabase serves the auth API at <project-url>/auth/v1/*. A standalone
// Supabase Auth (GoTrue) server has no such prefix, so this gateway maps
//   http://localhost:54321/auth/v1/*  →  http://127.0.0.1:9999/*
// letting the app use the same SUPABASE_URL shape locally and in production.
// It also serves the email templates that GoTrue fetches over HTTP.
import { createReadStream, existsSync } from 'node:fs';
import http from 'node:http';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.GATEWAY_PORT ?? 54321);
const AUTH_TARGET = new URL(process.env.AUTH_TARGET ?? 'http://127.0.0.1:9999');
const TEMPLATES = join(dirname(fileURLToPath(import.meta.url)), 'email-templates');

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://gateway');

  if (url.pathname.startsWith('/templates/')) {
    const file = normalize(join(TEMPLATES, url.pathname.slice('/templates/'.length)));
    if (!file.startsWith(TEMPLATES) || !existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    createReadStream(file).pipe(res);
    return;
  }

  if (!url.pathname.startsWith('/auth/v1')) {
    res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"not found"}');
    return;
  }

  const upstream = http.request(
    {
      hostname: AUTH_TARGET.hostname,
      port: AUTH_TARGET.port,
      method: req.method,
      path: (url.pathname.slice('/auth/v1'.length) || '/') + url.search,
      headers: { ...req.headers, host: AUTH_TARGET.host },
    },
    (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
    },
  );
  upstream.on('error', () => res.writeHead(502, { 'content-type': 'application/json' }).end('{"error":"auth unavailable"}'));
  req.pipe(upstream);
});

server.listen(PORT, '127.0.0.1', () => console.log(`auth gateway on http://localhost:${PORT} → ${AUTH_TARGET.href}`));
