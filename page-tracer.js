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
  const MAX_DEPTH = 12;        // API responses
  const SSR_MAX_DEPTH = 48;    // RSC trees nest far deeper than a JSON body
  const MAX_ARRAY_ITEMS = 500;
  const MAX_VALUE_LEN = 300;
  const MAX_SCAN_KEYS = 5000;     // substring fallback budget

  /**
   * Never index these. Matching is per word, so `apiKey`, `api_key`, `AUTH_TOKEN`
   * and `user.credentials.password` are all caught, while `author`, `monkey` and
   * `keyboard` are not. A match skips the whole subtree, so `credentials.email`
   * goes too.
   */
  const SENSITIVE_WORDS = new Set([
    'password', 'passwd', 'pwd',
    'secret', 'secrets',
    'token', 'tokens', 'jwt', 'bearer', 'refreshtoken',
    'auth', 'authorization', 'authentication',
    'credential', 'credentials',
    'key', 'keys', 'apikey', 'accesskey', 'privatekey', 'signature',
    'session', 'sessionid', 'cookie', 'cookies',
    'otp', 'cvv', 'cvc', 'pin',
    'ssn', 'passport', 'aadhaar',
    'salt', 'hash'
  ]);

  // A JWT or a long opaque blob is a secret whatever the field is called.
  const JWT_SHAPE = /^ey[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\./;
  const OPAQUE_SHAPE = /^[A-Za-z0-9_\-+/=.]{40,}$/;
  const FLIGHT_MAX_TEXT = 8000000;
  const FLIGHT_MAX_OBJECTS = 2000;
  const FLIGHT_MAX_OBJECT = 400000;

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

  function isSensitiveKey(key) {
    if (!key) return false;
    const words = String(key)
      .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
      .toLowerCase()
      .split(/[^a-z0-9]+/);
    for (let i = 0; i < words.length; i++) {
      if (words[i] && SENSITIVE_WORDS.has(words[i])) return true;
    }
    return false;
  }

  function isSensitiveValue(text) {
    return JWT_SHAPE.test(text) || OPAQUE_SHAPE.test(text);
  }

  /**
   * "₹1,240.00" -> "1240", "12%" -> "12", "0" -> "0".
   * Returns null unless the whole string is a number once separators and a
   * currency symbol are removed - stripping every non-digit instead would turn
   * "hunter2" into 2 and match it against any value of 2.
   */
  function normalizeNumeric(text) {
    if (!/\d/.test(text)) return null;
    const cleaned = text
      .replace(/[\s,\u00A0]/g, '')
      .replace(/^[$€£¥₹₩₽#+]+/, '')
      .replace(/[%$€£¥₹₩₽]+$/, '');
    if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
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
    if (isSensitiveValue(text)) return;

    const entry = { method, endpoint, keyPath, seq: stamp };
    addTo(exactIndex, text, entry);

    const lower = text.toLowerCase();
    if (lower !== text) addTo(lowerIndex, lower, entry);

    const num = normalizeNumeric(text);
    if (num !== null && num !== text) addTo(numericIndex, num, entry);
  }

  function walk(node, path, method, endpoint, depth, seen, stamp, maxDepth) {
    if (node === null || node === undefined) return;

    const type = typeof node;
    if (type === 'string' || type === 'number' || type === 'boolean') {
      record(node, path || '(root)', method, endpoint, stamp);
      return;
    }
    if (type !== 'object' || depth > maxDepth || seen.has(node)) return;
    seen.add(node);

    if (Array.isArray(node)) {
      // React Flight element: ["$", type, key, props]. Index the props under the
      // same path so key paths read `state.data...` and not `[3].state.data...`.
      if (node.length === 4 && node[0] === '$') {
        walk(node[3], path, method, endpoint, depth + 1, seen, stamp, maxDepth);
        return;
      }
      const len = Math.min(node.length, MAX_ARRAY_ITEMS);
      for (let i = 0; i < len; i++) {
        walk(node[i], `${path}[${i}]`, method, endpoint, depth + 1, seen, stamp, maxDepth);
      }
      return;
    }

    // React Query dehydrated entry: label the subtree with its queryKey, which
    // is far more useful than "the page's RSC payload".
    if (node.queryKey && node.state && typeof node.state === 'object') {
      // Reset the path: the React tree above the query is noise, and the
      // endpoint already names the query. Paths read `data.pages[0]...`.
      walk(
        node.state.data,
        'data',
        method,
        describeQueryKey(node.queryKey) || endpoint,
        depth + 1,
        seen,
        stamp,
        maxDepth
      );
      return;
    }

    for (const key of Object.keys(node)) {
      if (key === 'className' || key === 'style') continue; // presentational noise
      if (isSensitiveKey(key)) continue; // secrets, and everything under them
      walk(
        node[key],
        path ? `${path}.${key}` : key,
        method,
        endpoint,
        depth + 1,
        seen,
        stamp,
        maxDepth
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
    indexRaw(data, method, toEndpoint(url));
  }

  function indexRaw(data, method, endpoint, maxDepth) {
    try {
      const stamp = ++seq;
      walk(
        data,
        '',
        String(method || 'GET').toUpperCase(),
        endpoint,
        0,
        new WeakSet(),
        stamp,
        maxDepth || MAX_DEPTH
      );
    } catch (e) {
      /* never surface indexing failures to the host app */
    }
  }

  function describeQueryKey(queryKey) {
    try {
      const text = JSON.stringify(queryKey);
      if (!text) return '';
      return text.length > 80 ? `${text.slice(0, 79)}…` : text;
    } catch (e) {
      return '';
    }
  }

  // --------------------------------------------------------- ssr / rsc bridge
  // Server Components, getServerSideProps and React Query prefetches never go
  // through window.fetch - their data arrives embedded in the document.

  function ssrEndpoint(suffix) {
    return `${location.pathname} (${suffix})`;
  }

  /**
   * Escape raw control characters that sit inside JSON strings.
   * Next.js payloads carry real newlines inside string values (multi-line copy
   * written by users), which strict JSON.parse rejects.
   */
  function repairControlChars(text) {
    let out = '';
    let inString = false;
    let escaped = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (escaped) {
        out += ch;
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        out += ch;
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        out += ch;
        continue;
      }
      const code = ch.charCodeAt(0);
      if (inString && code < 0x20) {
        out += '\\u' + code.toString(16).padStart(4, '0');
        continue;
      }
      out += ch;
    }
    return out;
  }

  /** Index of the `}` closing the object that opens at `start`, or -1. */
  function balancedEnd(text, start, maxLength) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    const limit = Math.min(text.length, start + maxLength);
    for (let i = start; i < limit; i++) {
      const ch = text[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (inString) continue;
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) return i;
      }
    }
    return -1;
  }

  /**
   * Pull every JSON object out of an arbitrary text blob and index it.
   *
   * React Flight is not line-oriented in practice: a single row can be tens of
   * kilobytes and contain raw newlines, and content like "08:00 PM" parses as a
   * row prefix. So we ignore the stream format entirely and scan for balanced
   * JSON objects, skipping past each one we parse (the outermost match carries
   * everything nested inside it).
   */
  function indexJsonIn(text, endpoint) {
    if (!text || text.length > FLIGHT_MAX_TEXT) return;
    let attempts = 0;
    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) !== 123 /* { */ || text.charCodeAt(i + 1) !== 34 /* " */) continue;
      const prev = i > 0 ? text[i - 1] : '';
      if (prev && prev !== '[' && prev !== ',' && prev !== ':') continue;
      if (++attempts > FLIGHT_MAX_OBJECTS) return;

      const end = balancedEnd(text, i, FLIGHT_MAX_OBJECT);
      if (end < 0) continue;
      const slice = text.slice(i, end + 1);
      if (slice.length < 40) continue;

      let data;
      try {
        data = JSON.parse(repairControlChars(slice));
      } catch (e) {
        continue;
      }
      indexRaw(data, 'SSR', endpoint, SSR_MAX_DEPTH);
      i = end; // everything nested is already indexed
    }
  }

  /** Next.js App Router streams its payload through self.__next_f.push([1, chunk]). */
  function installFlightHook() {
    let buffer = '';
    let scannedTo = 0;
    let timer = 0;

    const scan = () => {
      timer = 0;
      if (buffer.length === scannedTo) return;
      scannedTo = buffer.length;
      indexJsonIn(buffer, ssrEndpoint('RSC'));
    };
    const schedule = () => {
      if (timer) return;
      timer = setTimeout(scan, 50);
    };
    const take = (entry) => {
      if (!entry || entry[0] !== 1 || typeof entry[1] !== 'string') return;
      if (buffer.length + entry[1].length > FLIGHT_MAX_TEXT) return;
      buffer += entry[1];
      schedule();
    };

    try {
      const flight = window.__next_f || (window.__next_f = []);
      for (const entry of flight) take(entry); // anything pushed before we loaded
      const nativePush = flight.push;
      flight.push = function tracedFlightPush(entry) {
        try {
          take(entry);
        } catch (e) {
          /* tracing must never break hydration */
        }
        return nativePush.apply(this, arguments);
      };
    } catch (e) {
      /* no flight stream on this page */
    }

    document.addEventListener('DOMContentLoaded', scan);
    window.addEventListener('load', scan);
  }

  /** Pages Router __NEXT_DATA__, Remix/Nuxt state, and any inline JSON island. */
  function indexInlineJson() {
    try {
      const scripts = document.querySelectorAll('script[type="application/json"]');
      for (let i = 0; i < Math.min(scripts.length, 20); i++) {
        const node = scripts[i];
        const text = node.textContent || '';
        if (!text || text.length > 2000000) continue;
        let data;
        try {
          data = JSON.parse(text);
        } catch (e) {
          continue;
        }
        indexRaw(data, 'SSR', ssrEndpoint(node.id || 'inline JSON'), SSR_MAX_DEPTH);
      }
    } catch (e) {
      /* ignore */
    }
  }

  // Never let an SSR hook failure stop the fetch/XHR hooks below from installing.
  try {
    installFlightHook();
    document.addEventListener('DOMContentLoaded', indexInlineJson);
    window.addEventListener('load', indexInlineJson);
  } catch (e) {
    /* no document in this context */
  }

  // ------------------------------------------------------------ fetch bridge

  function captureResponse(response, method, url) {
    try {
      if (!response || typeof response.clone !== 'function') return;
      const contentType =
        (response.headers && response.headers.get('content-type')) || '';

      // Next.js client navigations return a flight stream, not JSON.
      if (/text\/x-component/i.test(contentType)) {
        response
          .clone()
          .text()
          .then((text) => indexJsonIn(text, `${toEndpoint(url)} (RSC)`))
          .catch(() => {});
        return;
      }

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

  // ---------------------------------------------------- react component probe
  // React dev builds keep the owner chain on the fiber. React 19.0 dropped
  // _debugSource, so there is no file:line to read here - but the component
  // names are available, and they identify the source file in practice.

  function nameOf(type) {
    if (!type) return '';
    if (typeof type === 'string') return '';            // host element, not a component
    if (typeof type === 'function') return type.displayName || type.name || '';
    if (typeof type === 'object') {
      if (type.displayName) return type.displayName;
      if (type.render) return type.render.displayName || type.render.name || '';
      if (type.type) return nameOf(type.type);           // memo(forwardRef(...))
    }
    return '';
  }

  function fiberOf(element) {
    for (const key in element) {
      if (key.charCodeAt(0) === 95 && key.indexOf('__reactFiber$') === 0) return element[key];
    }
    return null;
  }

  /** Resolve the child-index path content.js sent, without touching the DOM. */
  function elementAt(path) {
    let node = document.documentElement;
    for (let i = 0; i < path.length; i++) {
      if (!node || !node.children) return null;
      node = node.children[path[i]];
    }
    return node || null;
  }

  function componentChain(path) {
    const element = elementAt(path);
    if (!element) return { chain: [] };

    let fiber = fiberOf(element);
    if (!fiber) return { chain: [] };

    const chain = [];
    const push = (name) => {
      if (!name || name === 'Unknown') return;
      if (chain.length && chain[chain.length - 1] === name) return;
      if (chain.indexOf(name) !== -1) return;
      if (chain.length < 4) chain.push(name);
    };

    // The owner is the component whose JSX created this element - the one you
    // would open to change the text.
    let owner = fiber._debugOwner;
    for (let i = 0; owner && i < 4; i++) {
      push(nameOf(owner.type || owner.elementType));
      owner = owner._debugOwner;
    }

    // Fall back to the render tree when owners are unavailable (production
    // builds, or elements React did not create).
    if (!chain.length) {
      let node = fiber;
      for (let i = 0; node && i < 30 && chain.length < 4; i++) {
        push(nameOf(node.type || node.elementType));
        node = node.return;
      }
    }

    return { chain };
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
      } else if (data.type === 'API_TRACER_COMPONENT') {
        payload = componentChain(data.path || []);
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
