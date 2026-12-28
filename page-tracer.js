/**
 * API Source Tracer - page-tracer.js (MAIN world, document_start)
 *
 * Wraps window.fetch, flattens every JSON response body into an in-memory
 * index of `value -> { method, endpoint, keyPath }`, and answers lookup
 * requests posted by content.js.
 *
 * Hard rule: never change what the host app sees. The original promise and
 * the original response body are handed back untouched; everything here runs
 * on a cloned response inside try/catch.
 */
(() => {
  'use strict';

  if (window.__API_TRACER_INSTALLED__) return;
  window.__API_TRACER_INSTALLED__ = true;

  const MAX_KEYS = 8000;          // per index map
  const MAX_SOURCES_PER_VALUE = 6;
  const MAX_DEPTH = 12;
  const MAX_ARRAY_ITEMS = 500;
  const MAX_VALUE_LEN = 300;
  const MAX_SCAN_KEYS = 5000;     // substring fallback budget

  /** value -> [{ method, endpoint, keyPath, seq }] */
  const exactIndex = new Map();
  const lowerIndex = new Map();
  const numericIndex = new Map();

  let seq = 0;

  // Debugging handle: console-inspect the index from the page.
  window.__API_TRACE_MAP__ = exactIndex;
  window.__API_TRACE_STATS__ = () => ({
    values: exactIndex.size,
    responses: seq
  });

  // ---------------------------------------------------------------- indexing

  function normalizeNumeric(text) {
    if (!/\d/.test(text)) return null;
    const cleaned = text.replace(/[^0-9.-]/g, '');
    if (!cleaned || !/\d/.test(cleaned)) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? String(n) : null;
  }

  function trimMap(map) {
    while (map.size > MAX_KEYS) {
      const oldest = map.keys().next().value;
      map.delete(oldest);
    }
  }

  function addTo(map, key, record) {
    if (!key) return;
    let list = map.get(key);
    if (!list) {
      list = [];
      map.set(key, list);
      trimMap(map);
    }
    const dup = list.find(
      (r) =>
        r.endpoint === record.endpoint &&
        r.keyPath === record.keyPath &&
        r.method === record.method
    );
    if (dup) {
      dup.seq = record.seq; // keep the freshest sighting on top
      return;
    }
    list.push(record);
    if (list.length > MAX_SOURCES_PER_VALUE) list.shift();
  }

  function record(value, keyPath, method, endpoint, stamp) {
    const text = String(value).trim();
    if (!text || text.length > MAX_VALUE_LEN) return;

    const entry = { method, endpoint, keyPath, seq: stamp };
    addTo(exactIndex, text, entry);

    const lower = text.toLowerCase();
    if (lower !== text) addTo(lowerIndex, lower, entry);

    const num = normalizeNumeric(text);
    if (num !== null && num !== text) addTo(numericIndex, num, entry);
  }

  function walk(node, path, method, endpoint, depth, seen, stamp) {
    if (node === null || node === undefined) return;

    const type = typeof node;
    if (type === 'string' || type === 'number' || type === 'boolean') {
      record(node, path || '(root)', method, endpoint, stamp);
      return;
    }
    if (type !== 'object' || depth > MAX_DEPTH || seen.has(node)) return;
    seen.add(node);

    if (Array.isArray(node)) {
      const len = Math.min(node.length, MAX_ARRAY_ITEMS);
      for (let i = 0; i < len; i++) {
        walk(node[i], `${path}[${i}]`, method, endpoint, depth + 1, seen, stamp);
      }
      return;
    }

    for (const key of Object.keys(node)) {
      walk(
        node[key],
        path ? `${path}.${key}` : key,
        method,
        endpoint,
        depth + 1,
        seen,
        stamp
      );
    }
  }

  function toEndpoint(url) {
    try {
      const u = new URL(url, location.href);
      const prefix = u.origin === location.origin ? '' : u.origin;
      const search = u.search.length > 60 ? u.search.slice(0, 60) + '…' : u.search;
      return prefix + u.pathname + search;
    } catch (e) {
      return String(url);
    }
  }

  function indexPayload(data, method, url) {
    try {
      const stamp = ++seq;
      walk(data, '', String(method || 'GET').toUpperCase(), toEndpoint(url), 0, new WeakSet(), stamp);
    } catch (e) {
      /* never surface indexing failures to the host app */
    }
  }

  // ------------------------------------------------------------ fetch bridge

  function captureResponse(response, method, url) {
    try {
      if (!response || typeof response.clone !== 'function') return;
      const contentType =
        (response.headers && response.headers.get('content-type')) || '';
      if (!/json/i.test(contentType)) return;

      response
        .clone()
        .json()
        .then((data) => indexPayload(data, method, url))
        .catch(() => {});
    } catch (e) {
      /* response already consumed, opaque, or non-cloneable - ignore */
    }
  }

  const nativeFetch = window.fetch;
  if (typeof nativeFetch === 'function') {
    window.fetch = function tracedFetch(input, init) {
      const promise = nativeFetch.apply(this, arguments);
      try {
        let url = '';
        let method = (init && init.method) || 'GET';
        if (typeof input === 'string') url = input;
        else if (input instanceof URL) url = input.href;
        else if (input && typeof input === 'object') {
          url = input.url || '';
          if (!(init && init.method) && input.method) method = input.method;
        }
        // Separate chain: the caller still gets `promise`, rejections handled here.
        promise.then(
          (response) => captureResponse(response, method, url),
          () => {}
        );
      } catch (e) {
        /* tracing must never break the call */
      }
      return promise;
    };
  }

  // -------------------------------------------------------------- xhr bridge
  // Axios and most older clients go through XMLHttpRequest, not fetch.

  const XHR = window.XMLHttpRequest;
  if (XHR && XHR.prototype && typeof XHR.prototype.open === 'function') {
    const nativeOpen = XHR.prototype.open;
    const nativeSend = XHR.prototype.send;

    XHR.prototype.open = function tracedOpen(method, url) {
      try {
        this.__apiTracerMeta = { method: method || 'GET', url: url || '' };
      } catch (e) {
        /* frozen instance - ignore */
      }
      return nativeOpen.apply(this, arguments);
    };

    XHR.prototype.send = function tracedSend() {
      try {
        this.addEventListener('load', function onTracedLoad() {
          try {
            const meta = this.__apiTracerMeta;
            if (!meta) return;

            const contentType = this.getResponseHeader('content-type') || '';
            if (!/json/i.test(contentType)) return;

            const kind = this.responseType;
            let data;
            if (kind === 'json') {
              data = this.response;
            } else if (kind === '' || kind === 'text') {
              if (!this.responseText) return;
              data = JSON.parse(this.responseText);
            } else {
              return; // blob / arraybuffer / document
            }
            indexPayload(data, meta.method, meta.url);
          } catch (e) {
            /* never surface tracing failures to the host app */
          }
        });
      } catch (e) {
        /* listener could not be attached - ignore */
      }
      return nativeSend.apply(this, arguments);
    };
  }

  // ----------------------------------------------------------------- lookup

  function segmentsOf(path) {
    return String(path || '')
      .toLowerCase()
      .split(/[.[\]?()]/)
      .filter(Boolean);
  }

  /** How many trailing segments `expr` and `keyPath` share (meta.status beats data.status). */
  function commonSuffix(a, b) {
    let n = 0;
    while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
    return n;
  }

  function lookup(text, expr) {
    const raw = String(text || '').trim();
    if (!raw) return [];

    const scored = [];
    const push = (list, strategy, base) => {
      if (!list) return;
      for (const r of list) scored.push({ record: r, strategy, score: base });
    };

    push(exactIndex.get(raw), 'exact', 100);
    push(lowerIndex.get(raw.toLowerCase()), 'case-insensitive', 80);
    if (!scored.length) push(exactIndex.get(raw.toLowerCase()), 'case-insensitive', 80);

    const num = normalizeNumeric(raw);
    if (num !== null) {
      push(numericIndex.get(num), 'numeric', 60);
      push(exactIndex.get(num), 'numeric', 60);
    }

    // Fallback: formatted text that wraps or is wrapped by an indexed value
    // ("Arriving in 25 mins" vs "25", "$1,240.00" vs "1240").
    if (!scored.length && raw.length >= 3) {
      let budget = MAX_SCAN_KEYS;
      for (const [key, list] of exactIndex) {
        if (budget-- <= 0) break;
        if (key.length < 3) continue;
        if (key === raw) continue;
        const hit = raw.includes(key) || key.includes(raw);
        if (!hit) continue;
        const ratio =
          Math.min(key.length, raw.length) / Math.max(key.length, raw.length);
        if (ratio < 0.34) continue;
        push(list, 'partial', 30 + Math.round(ratio * 20));
      }
    }

    if (!scored.length) return [];

    // data-expr from the build plugin breaks ties between identical values.
    const exprSegments = segmentsOf(
      expr && expr !== 'HARDCODED' ? expr : ''
    );
    const tail = exprSegments.length ? exprSegments[exprSegments.length - 1] : '';
    for (const item of scored) {
      if (exprSegments.length) {
        const shared = commonSuffix(exprSegments, segmentsOf(item.record.keyPath));
        if (shared > 0) item.score += 40 + (shared - 1) * 25;
        else if (tail && item.record.keyPath.toLowerCase().includes(tail)) item.score += 20;
      }
      item.score += Math.min(item.record.seq, 20) * 0.1; // mild recency nudge
    }

    scored.sort((a, b) => b.score - a.score || b.record.seq - a.record.seq);

    const seen = new Set();
    const out = [];
    for (const item of scored) {
      const r = item.record;
      const id = `${r.method} ${r.endpoint} ${r.keyPath}`;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({
        method: r.method,
        endpoint: r.endpoint,
        keyPath: r.keyPath,
        strategy: item.strategy
      });
      if (out.length >= 4) break;
    }
    return out;
  }

  // -------------------------------------------------------- message bridge

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.__apiTracer !== 'request') return;

    let payload = {};
    try {
      if (data.type === 'API_TRACER_LOOKUP') {
        payload = { matches: lookup(data.text, data.expr) };
      } else if (data.type === 'API_TRACER_STATS') {
        payload = { values: exactIndex.size, responses: seq };
      } else {
        return;
      }
    } catch (e) {
      payload = { matches: [] };
    }

    window.postMessage(
      Object.assign({ __apiTracer: 'response', type: data.type, id: data.id }, payload),
      '*'
    );
  });
})();
