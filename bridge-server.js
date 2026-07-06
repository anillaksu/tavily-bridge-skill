/**
 * tavily-bridge-skill / bridge-server.js
 * -----------------------------------------------------------------------------
 * Desktop Local Bridge proxy.
 *
 * Architecture role:
 *   - The iPhone runs the model (Gemma). That stays on the phone.
 *   - This desktop process is ONLY a lightweight network bridge (~0% CPU/GPU).
 *   - When the phone's `query-web` skill (index.js) cannot reach Tavily directly,
 *     it falls back here; this server performs the real Tavily call from the
 *     desktop network and returns a clean, deterministic JSON envelope.
 *
 * Guarantees: pure Node core (http/https/os), zero dependencies, never crashes,
 * always replies with valid JSON so the on-device model cannot loop.
 *
 * Run (PowerShell):   $env:TAVILY_API_KEY="tvly-xxxx"; node bridge-server.js
 * Optional hardening: $env:BRIDGE_TOKEN="a-secret"   (phone must send same token)
 * -----------------------------------------------------------------------------
 */

'use strict';

const http = require('http');
const https = require('https');
const os = require('os');

const CONFIG = {
  HOST: '0.0.0.0',                                   // reachable from the phone over LAN / Tailscale
  PORT: Number(process.env.BRIDGE_PORT) || 5000,
  TAVILY_ENDPOINT: 'https://api.tavily.com/search',
  TAVILY_API_KEY: process.env.TAVILY_API_KEY || '',  // injected via env — never hard-coded
  BRIDGE_TOKEN: process.env.BRIDGE_TOKEN || '',       // empty => auth disabled
  REQUEST_TIMEOUT_MS: 15000,
  MAX_BODY_BYTES: 1024 * 1024,
  DEFAULT_MAX_RESULTS: 5,
};

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Bridge-Token',
};

function sendJson(res, statusCode, obj) {
  const payload = JSON.stringify(obj);
  res.writeHead(statusCode, Object.assign({}, CORS_HEADERS, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  }));
  res.end(payload);
}

function okEnvelope(tavilyJson, query) {
  const raw = Array.isArray(tavilyJson.results) ? tavilyJson.results : [];
  const results = raw.map(function (r) {
    return {
      title: typeof r.title === 'string' ? r.title : '',
      url: typeof r.url === 'string' ? r.url : '',
      content: typeof r.content === 'string' ? r.content : '',
      score: typeof r.score === 'number' ? r.score : null,
    };
  });
  return {
    status: 'success',
    source: 'local-bridge',
    query: query,
    answer: typeof tavilyJson.answer === 'string' ? tavilyJson.answer : null,
    results: results,
    result_count: results.length,
    error: null,
  };
}

function errorEnvelope(query, message) {
  return {
    status: 'error',
    source: 'local-bridge',
    query: (typeof query === 'string' && query) ? query : null,
    answer: 'Web search is currently unavailable. ' + message,
    results: [],
    result_count: 0,
    error: { code: 'BRIDGE_ERROR', message: message },
  };
}

function tavilySearch(payload, apiKey) {
  return new Promise(function (resolve, reject) {
    const requestBody = JSON.stringify({
      query: payload.query,
      search_depth: payload.search_depth === 'advanced' ? 'advanced' : 'basic',
      include_answer: payload.include_answer !== false,
      max_results: (Number.isInteger(payload.max_results) && payload.max_results > 0)
        ? payload.max_results
        : CONFIG.DEFAULT_MAX_RESULTS,
    });
    const url = new URL(CONFIG.TAVILY_ENDPOINT);
    const options = {
      hostname: url.hostname,
      port: 443,
      path: url.pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + apiKey,
        'Content-Length': Buffer.byteLength(requestBody),
      },
    };
    const upstream = https.request(options, function (r) {
      let data = '';
      r.on('data', function (c) { data += c; });
      r.on('end', function () {
        let json = null;
        try { json = data ? JSON.parse(data) : {}; } catch (e) { json = null; }
        resolve({ status: r.statusCode, json: json });
      });
    });
    upstream.on('error', reject);
    upstream.setTimeout(CONFIG.REQUEST_TIMEOUT_MS, function () {
      upstream.destroy(new Error('Tavily upstream timed out after ' + CONFIG.REQUEST_TIMEOUT_MS + 'ms'));
    });
    upstream.write(requestBody);
    upstream.end();
  });
}

const server = http.createServer(function (req, res) {
  const path = (req.url || '').split('?')[0];

  if (req.method === 'OPTIONS') { res.writeHead(204, CORS_HEADERS); res.end(); return; }

  if (req.method === 'GET' && (path === '/' || path === '/health')) {
    sendJson(res, 200, { status: 'ok', service: 'tavily-local-bridge', key_configured: Boolean(CONFIG.TAVILY_API_KEY), auth_required: Boolean(CONFIG.BRIDGE_TOKEN) });
    return;
  }

  if (req.method === 'POST' && path === '/search') {
    let body = '';
    let aborted = false;

    req.on('data', function (chunk) {
      body += chunk;
      if (body.length > CONFIG.MAX_BODY_BYTES) {
        aborted = true;
        sendJson(res, 200, errorEnvelope(null, 'Request body too large.'));
        req.destroy();
      }
    });

    req.on('end', function () {
      if (aborted) return;

      let parsed = null;
      try { parsed = JSON.parse(body || '{}'); } catch (e) {
        sendJson(res, 200, errorEnvelope(null, 'Request body was not valid JSON.'));
        return;
      }

      if (CONFIG.BRIDGE_TOKEN) {
        const token = req.headers['x-bridge-token'] || (parsed && parsed.token);
        if (token !== CONFIG.BRIDGE_TOKEN) {
          sendJson(res, 200, errorEnvelope(null, 'Unauthorized (bad or missing bridge token).'));
          return;
        }
      }

      const query = (parsed && typeof parsed.query === 'string') ? parsed.query.trim() : '';
      if (!query) {
        sendJson(res, 200, errorEnvelope(null, 'The "query" field is required and must be a non-empty string.'));
        return;
      }

      const apiKey = (parsed && typeof parsed.api_key === 'string' && parsed.api_key) ? parsed.api_key : CONFIG.TAVILY_API_KEY;
      if (!apiKey) {
        sendJson(res, 200, errorEnvelope(query, 'No Tavily API key is configured on the bridge (set the TAVILY_API_KEY environment variable).'));
        return;
      }

      tavilySearch(parsed, apiKey).then(function (result) {
        if (result.status >= 200 && result.status < 300 && result.json) {
          sendJson(res, 200, okEnvelope(result.json, query));
        } else {
          const apiMsg = (result.json && (result.json.error || result.json.detail || result.json.message)) || ('Tavily returned HTTP ' + result.status);
          sendJson(res, 200, errorEnvelope(query, String(apiMsg)));
        }
      }).catch(function (err) {
        sendJson(res, 200, errorEnvelope(query, 'Upstream request failed: ' + err.message));
      });
    });

    req.on('error', function () { if (!aborted) sendJson(res, 200, errorEnvelope(null, 'Request stream error.')); });
    return;
  }

  sendJson(res, 404, { status: 'error', error: 'Not found. Use POST /search or GET /health.' });
});

process.on('uncaughtException', function (err) { console.error('[bridge] uncaughtException:', err && err.message); });
process.on('unhandledRejection', function (err) { console.error('[bridge] unhandledRejection:', err && err.message); });

server.listen(CONFIG.PORT, CONFIG.HOST, function () {
  const ips = [];
  const nets = os.networkInterfaces();
  Object.keys(nets).forEach(function (n) {
    (nets[n] || []).forEach(function (x) { if (x && x.family === 'IPv4' && !x.internal) ips.push(x.address); });
  });
  console.log('[Tavily Local Bridge] listening on port ' + CONFIG.PORT + '  | API key: ' + (CONFIG.TAVILY_API_KEY ? 'yes' : 'NO (set TAVILY_API_KEY)'));
  console.log('  Local:   http://localhost:' + CONFIG.PORT + '/search');
  ips.forEach(function (ip) { console.log('  Phone -> http://' + ip + ':' + CONFIG.PORT + '/search'); });
  console.log('  Health:  GET /health');
});
