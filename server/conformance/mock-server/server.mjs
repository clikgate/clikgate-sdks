#!/usr/bin/env node
// Clikgate server SDK conformance mock server. Zero dependencies, Node 18+.
//
//   node server/conformance/mock-server/server.mjs [--port 0] [--host 127.0.0.1] [--cases <dir>]
//
// Prints one line when ready:  CLIKGATE_MOCK_READY {"port":53121,"cases":152}
// Control API under /__control/ (see ../README.md); every other request is recorded and answered
// from the current case's scripted `responses`, in order.

import { createServer } from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { judge } from './judge.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
};
const casesDir = resolve(opt('cases', join(here, '..', 'cases')));
const host = opt('host', '127.0.0.1');
const port = Number(opt('port', '0'));

// Defaults every case's client gets (runners receive the merged, explicit object)
const CLIENT_DEFAULTS = {
  api_key: 'cg_test_conformance0000000000',
  timeout_ms: 2000,
  max_retries: 3,
  send_mode: 'sync',
  private_mode: false,
  click_id_param: null,
  batch_size: 100,
  flush_interval_ms: 3_600_000,
  max_queue_size: 10_000,
  shutdown_hooks: false,
};

export function loadCases(dir) {
  const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  const cases = [];
  const seen = new Set();
  for (const file of files) {
    const doc = JSON.parse(readFileSync(join(dir, file), 'utf8'));
    for (const c of doc.cases) {
      if (seen.has(c.id)) throw new Error(`duplicate case id ${c.id}`);
      seen.add(c.id);
      cases.push({ ...c, suite: doc.suite, file });
    }
  }
  return cases;
}

// CLIKGATE_CONFORMANCE_SUITES=a,b (or --suites a,b) serves only those suites, for a quick local run of new cases.
// Unset, every case is served (CI always runs them all).
const onlySuites = (opt('suites', process.env.CLIKGATE_CONFORMANCE_SUITES ?? '') || '').split(',').map((s) => s.trim()).filter(Boolean);
const cases = loadCases(casesDir).filter((c) => !onlySuites.length || onlySuites.includes(c.suite));
const byId = new Map(cases.map((c) => [c.id, c]));

function runnerView(c, baseUrl) {
  const client = { ...CLIENT_DEFAULTS, ...(c.client || {}) };
  if (client.base_url === undefined) client.base_url = baseUrl + (c.base_url_suffix || '');
  else client.base_url = String(client.base_url).replace('{mock}', baseUrl);
  return {
    id: c.id,
    suite: c.suite,
    file: c.file,
    description: c.description,
    languages: c.languages || null,
    client,
    env: c.env || {},
    random: c.random || [0.5],
    now_ms: c.now_ms ?? 1_793_016_000_000, // 2026-10-26T12:00:00Z
    steps: c.steps.map((s) => ({ call: s.call, args: s.args || {} })),
  };
}

const state = { current: null, queue: [], recorded: [], results: new Map(), starts: new Map() };

function readBody(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolveBody(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(res, status, body, headers = {}) {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text), ...headers });
  res.end(text);
}

function parseQuery(search) {
  const q = {};
  for (const [k, v] of new URLSearchParams(search)) {
    if (k in q) q[k] = Array.isArray(q[k]) ? [...q[k], v] : [q[k], v];
    else q[k] = v;
  }
  return q;
}

async function control(req, res, url, baseUrl) {
  const route = url.pathname.slice('/__control'.length);
  if (req.method === 'GET' && route === '/cases') {
    const lang = url.searchParams.get('language');
    const list = cases.filter((c) => !lang || !c.languages || c.languages.includes(lang)).map((c) => runnerView(c, baseUrl));
    return sendJson(res, 200, { cases: list });
  }
  if (req.method === 'POST' && route === '/start') {
    const { case_id: id } = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    const c = byId.get(id);
    if (!c) return sendJson(res, 404, { error: `unknown case ${id}` });
    state.current = c;
    state.queue = [...(c.responses || [])];
    state.recorded = [];
    state.starts = new Map();
    return sendJson(res, 200, runnerView(c, baseUrl));
  }
  if (req.method === 'POST' && route === '/finish') {
    const outcome = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    const c = byId.get(outcome.case_id);
    if (!c || state.current !== c) return sendJson(res, 409, { error: `case ${outcome.case_id} is not the started case` });
    // give in-flight (abandoned) requests a moment to land so they are counted
    await new Promise((r) => setTimeout(r, 20));
    let failures;
    try {
      failures = judge({ ...c, client: runnerView(c, baseUrl).client }, state.recorded, outcome);
    } catch (err) {
      failures = [`the judge crashed (malformed outcome?): ${err && err.stack ? err.stack : err}`];
    }
    if (state.queue.length > 0) failures.push(`${state.queue.length} scripted responses were never requested`);
    const ok = failures.length === 0;
    state.results.set(c.id, { ok, failures, language: outcome.language });
    state.current = null;
    return sendJson(res, 200, { case_id: c.id, ok, failures });
  }
  if (req.method === 'GET' && route === '/requests') {
    return sendJson(res, 200, { requests: state.recorded, unconsumed: state.queue.length });
  }
  if (req.method === 'GET' && route === '/report') {
    const rows = [...state.results.entries()].map(([id, r]) => ({ id, ...r }));
    return sendJson(res, 200, { total: rows.length, passed: rows.filter((r) => r.ok).length, failed: rows.filter((r) => !r.ok) });
  }
  if (req.method === 'POST' && route === '/shutdown') {
    sendJson(res, 200, { ok: true });
    setTimeout(() => process.exit(0), 10);
    return undefined;
  }
  return sendJson(res, 404, { error: 'unknown control route' });
}

/**
 * What Clikgate answers to `start` (SPEC 40.5): the first attempt has the request, and only that lease and attempt is
 * told so again. An application that calls the API itself may leave `attempt_id` out.
 */
function startAnswer(path, text) {
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    // answered below
  }
  const error = (status, type, code) => ({ status, json: { error: { type, code, message: code, param: null, request_id: 'req_mock' } } });
  const attempt = body?.attempt_id ?? null;
  if (typeof body?.lease_id !== 'string' || (attempt !== null && !/^[0-9a-f]{32}$/.test(attempt))) return error(422, 'invalid_request', 'invalid_value');
  const id = path.split('/').at(-2);
  if (!state.starts.has(id)) state.starts.set(id, { lease: body.lease_id, attempt });
  const started = state.starts.get(id);
  if (started.lease !== body.lease_id || started.attempt !== attempt) return error(409, 'conflict', 'already_started');
  return { status: 200, json: { id, status: 'started' } };
}

/**
 * What Clikgate answers to `result` while a request is started (SPEC 40.5): only the attempt that started it may say
 * what became of it, and `retry` needs its `attempt_id`.
 */
function resultAnswer(path, text) {
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    // answered below
  }
  const error = (status, type, code) => ({ status, json: { error: { type, code, message: code, param: null, request_id: 'req_mock' } } });
  const attempt = body?.attempt_id ?? null;
  if (typeof body?.lease_id !== 'string' || typeof body.status !== 'string' || (attempt !== null && !/^[0-9a-f]{32}$/.test(attempt))) return error(422, 'invalid_request', 'invalid_value');
  const id = path.split('/').at(-2);
  const started = state.starts.get(id);
  if (started === undefined) return body.status === 'accepted' ? error(409, 'conflict', 'not_started') : { status: 200, json: { id, status: body.status } };
  if (started.lease !== body.lease_id) return error(409, 'conflict', 'lease_expired');
  const refused = attempt === null ? started.attempt !== null && body.status === 'retry' : attempt !== started.attempt;
  return refused ? error(409, 'conflict', 'already_started') : { status: 200, json: { id, status: body.status } };
}

/** A `retry` result gives the request back: the next `start` can have it. */
function forgetStart(path, text) {
  const id = /^\/v1\/send-requests\/([^/]+)\/result$/.exec(path)?.[1];
  if (id === undefined || !state.starts.has(id)) return;
  try {
    if (JSON.parse(text)?.status === 'retry') state.starts.delete(id);
  } catch {
    // not a result
  }
}

const server = createServer(async (req, res) => {
  const baseUrl = `http://${host}:${server.address().port}`;
  const url = new URL(req.url, baseUrl);
  if (url.pathname.startsWith('/__control/')) return control(req, res, url, baseUrl);

  const body = await readBody(req);
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v;
  const rawPath = req.url;
  state.recorded.push({
    method: req.method,
    raw_path: rawPath,
    path: rawPath.split('?')[0],
    query: parseQuery(url.search),
    headers,
    body_text: body.toString('utf8'),
    body_base64: body.toString('base64'),
  });

  // A response with `for` answers only a request to that path: for cases whose requests run at the same time
  const next = state.queue.findIndex((item) => item.for === undefined || item.for === rawPath.split('?')[0]);
  let r = next < 0 ? undefined : state.queue.splice(next, 1)[0];
  if (!r) {
    return sendJson(res, 500, { error: { type: 'server', code: 'mock_unexpected_request', message: `No scripted response for ${req.method} ${rawPath}`, param: null, request_id: 'req_mock' } });
  }
  if (r.action === 'reset') {
    req.socket.destroy();
    return undefined;
  }
  if (r.action === 'start' || r.action === 'result') {
    const answer = (r.action === 'start' ? startAnswer : resultAnswer)(rawPath.split('?')[0], body.toString('utf8'));
    if (r.lost) {
      req.socket.destroy();
      return undefined;
    }
    r = answer;
  }
  if ((r.status ?? 200) === 200) forgetStart(rawPath.split('?')[0], body.toString('utf8'));
  const respond = () => {
    if (res.destroyed || res.writableEnded) return;
    const h = { ...(r.headers || {}) };
    let payload = Buffer.alloc(0);
    if (r.json !== undefined) {
      payload = Buffer.from(JSON.stringify(r.json));
      if (!Object.keys(h).some((k) => k.toLowerCase() === 'content-type')) h['content-type'] = 'application/json';
    } else if (r.body_text !== undefined) payload = Buffer.from(r.body_text, 'utf8');
    else if (r.body_base64 !== undefined) payload = Buffer.from(r.body_base64, 'base64');
    h['content-length'] = payload.length;
    res.writeHead(r.status ?? 200, h);
    res.end(payload);
  };
  if (r.delay_ms) {
    const timer = setTimeout(respond, r.delay_ms);
    res.on('close', () => clearTimeout(timer));
  } else respond();
  return undefined;
});

server.keepAliveTimeout = 60_000;
server.headersTimeout = 65_000;
const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) server.listen(port, host, () => {
  process.stdout.write(`CLIKGATE_MOCK_READY ${JSON.stringify({ port: server.address().port, cases: cases.length })}\n`);
});
