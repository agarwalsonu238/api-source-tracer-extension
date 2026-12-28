/**
 * API Source Tracer - content.js (ISOLATED world)
 *
 * Draws the hover highlight and the floating tooltip, and asks page-tracer.js
 * (MAIN world) which API response the hovered text came from.
 *
 * Optional metadata, added by the dev-only build plugin:
 *   data-src="src/components/OrderCard.tsx:42"
 *   data-expr="orderData.estimated_delivery"   |   data-expr="HARDCODED"
 */
(() => {
  'use strict';

  if (window.__API_TRACER_CONTENT__) return;
  window.__API_TRACER_CONTENT__ = true;

  const STORAGE_KEY = 'inspectEnabled';
  const ROOT_KEY = 'projectRoot';
  const MAX_TEXT_LEN = 160;
  const LOOKUP_TIMEOUT_MS = 250;
  const TOAST_MS = 1400;

  let enabled = false;
  let projectRoot = '';
  let ui = null;
  let lastInfo = null;
  let toastTimer = 0;
  let currentTarget = null;
  let mouse = { x: 0, y: 0 };
  let frame = 0;
  let requestId = 0;
  const pending = new Map();

  // ------------------------------------------------------------ main-world IO

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.__apiTracer !== 'response') return;
    const resolve = pending.get(data.id);
    if (!resolve) return;
    pending.delete(data.id);
    resolve(data);
  });

  function ask(type, body) {
    return new Promise((resolve) => {
      const id = ++requestId;
      pending.set(id, resolve);
      window.postMessage(Object.assign({ __apiTracer: 'request', type, id }, body), '*');
      setTimeout(() => {
        if (pending.delete(id)) resolve({});
      }, LOOKUP_TIMEOUT_MS);
    });
  }

  // ------------------------------------------------------------------- UI

  const STYLE = `
    :host { all: initial; }
    .box {
      position: fixed;
      pointer-events: none;
      border: 1px solid #38bdf8;
      background: rgba(56, 189, 248, 0.12);
      border-radius: 3px;
      z-index: 2147483646;
      transition: all 60ms linear;
    }
    .tip {
      position: fixed;
      pointer-events: none;
      z-index: 2147483647;
      max-width: 380px;
      box-sizing: border-box;
      padding: 10px 12px;
      background: #0f172a;
      color: #e2e8f0;
      border: 1px solid #1e293b;
      border-radius: 8px;
      box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45);
      font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      white-space: normal;
      word-break: break-word;
    }
    .row { display: flex; gap: 6px; align-items: baseline; margin-top: 4px; }
    .row:first-child { margin-top: 0; }
    .label {
      color: #64748b;
      flex: 0 0 auto;
      font-size: 10px;
      letter-spacing: 0.06em;
      text-transform: uppercase;
    }
    .value { color: #e2e8f0; }
    .file { color: #a5b4fc; }
    .endpoint { color: #7dd3fc; }
    .key { color: #86efac; }
    .quote { color: #cbd5e1; font-style: italic; }
    .method {
      color: #0f172a;
      background: #38bdf8;
      border-radius: 3px;
      padding: 0 5px;
      font-weight: 700;
      font-size: 10px;
      letter-spacing: 0.04em;
    }
    .badge {
      display: inline-block;
      background: #78350f;
      color: #fcd34d;
      border-radius: 3px;
      padding: 1px 6px;
      font-weight: 700;
      font-size: 10px;
      letter-spacing: 0.04em;
    }
    .muted { color: #64748b; }
    .hint {
      margin-top: 8px;
      padding-top: 6px;
      border-top: 1px solid #1e293b;
      color: #475569;
      font-size: 10px;
    }
    .toast {
      position: fixed;
      pointer-events: none;
      z-index: 2147483647;
      padding: 6px 10px;
      background: #38bdf8;
      color: #0f172a;
      font: 600 11px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      border-radius: 6px;
      box-shadow: 0 6px 18px rgba(0, 0, 0, 0.4);
      max-width: 340px;
      word-break: break-all;
    }
  `;

  function mountUI() {
    if (ui && ui.host.isConnected) return ui;
    if (ui) ui = null; // the page detached our host - rebuild it
    const host = document.createElement('div');
    host.id = '__api_source_tracer__';
    // position:fixed makes this host its own stacking context, so the z-index
    // on the tooltip inside only competes within it. The host itself has to
    // out-rank the page, or anything with a positive z-index paints over us.
    host.style.cssText =
      'all:initial;position:fixed;top:0;left:0;width:0;height:0;' +
      'pointer-events:none;z-index:2147483647;';
    const shadow = host.attachShadow({ mode: 'closed' });

    const style = document.createElement('style');
    style.textContent = STYLE;

    const box = document.createElement('div');
    box.className = 'box';
    box.style.display = 'none';

    const tip = document.createElement('div');
    tip.className = 'tip';
    tip.style.display = 'none';

    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.style.display = 'none';

    shadow.append(style, box, tip, toast);
    (document.documentElement || document.body).appendChild(host);

    ui = { host, box, tip, toast };
    return ui;
  }

  function unmountUI() {
    if (ui && ui.host.parentNode) ui.host.parentNode.removeChild(ui.host);
    ui = null;
    lastInfo = null;
    currentTarget = null;
  }

  function hide() {
    if (!ui) return;
    ui.box.style.display = 'none';
    ui.tip.style.display = 'none';
    lastInfo = null;
    currentTarget = null;
  }

  function row(label, valueNode) {
    const el = document.createElement('div');
    el.className = 'row';
    const l = document.createElement('span');
    l.className = 'label';
    l.textContent = label;
    el.append(l, valueNode);
    return el;
  }

  function span(className, text) {
    const el = document.createElement('span');
    el.className = className;
    el.textContent = text;
    return el;
  }

  function render(info) {
    const { tip } = mountUI();
    lastInfo = info;
    tip.textContent = '';

    if (info.src) {
      tip.appendChild(row('file', span('value file', info.src)));
    } else if (info.chain && info.chain.length) {
      tip.appendChild(row('component', span('value file', info.chain.join(' ‹ '))));
    } else {
      tip.appendChild(row('file', span('value muted', 'unknown — add the dev build plugin for file:line')));
    }

    if (info.expr === 'HARDCODED') {
      tip.appendChild(row('type', span('badge', 'HARDCODED TEXT')));
    } else if (info.matches && info.matches.length) {
      const top = info.matches[0];
      const endpoint = document.createElement('span');
      endpoint.className = 'value';
      endpoint.append(span('method', top.method), ' ', span('endpoint', top.endpoint));
      tip.appendChild(row('api', endpoint));
      tip.appendChild(row('key', span('value key', top.keyPath)));
      if (top.strategy !== 'exact') {
        tip.appendChild(row('match', span('value muted', top.strategy)));
      }
      if (info.matches.length > 1) {
        tip.appendChild(
          row('also', span('value muted', `${info.matches.length - 1} other match(es)`))
        );
      }
    } else if (info.expr) {
      tip.appendChild(row('expr', span('value key', info.expr)));
      tip.appendChild(row('api', span('value muted', 'no indexed response for this value')));
    } else {
      tip.appendChild(row('api', span('value muted', 'no API match (static text, SSR data, or not fetched yet)')));
    }

    if (info.text) {
      tip.appendChild(row('text', span('value quote', `"${info.text}"`)));
    }

    const hint = document.createElement('div');
    hint.className = 'hint';
    hint.textContent = 'Alt+Click copy · Alt+Shift+Click VS Code · Esc exit';
    tip.appendChild(hint);

    tip.style.display = 'block';
    position();
  }

  function position() {
    if (!ui) return;
    const { tip } = ui;
    const pad = 14;
    const rect = tip.getBoundingClientRect();
    let x = mouse.x + pad;
    let y = mouse.y + pad;
    if (x + rect.width > window.innerWidth - 8) x = Math.max(8, mouse.x - rect.width - pad);
    if (y + rect.height > window.innerHeight - 8) y = Math.max(8, mouse.y - rect.height - pad);
    tip.style.left = `${Math.round(x)}px`;
    tip.style.top = `${Math.round(y)}px`;
  }

  function highlight(el) {
    const { box } = mountUI();
    const r = el.getBoundingClientRect();
    box.style.display = 'block';
    box.style.left = `${r.left}px`;
    box.style.top = `${r.top}px`;
    box.style.width = `${r.width}px`;
    box.style.height = `${r.height}px`;
  }

  // ------------------------------------------------------------- actions

  function toast(message) {
    const { toast: el } = mountUI();
    el.textContent = message;
    el.style.display = 'block';
    const rect = el.getBoundingClientRect();
    const x = Math.min(Math.max(8, mouse.x + 14), window.innerWidth - rect.width - 8);
    const y = Math.min(Math.max(8, mouse.y - rect.height - 10), window.innerHeight - rect.height - 8);
    el.style.left = `${Math.round(x)}px`;
    el.style.top = `${Math.round(y)}px`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      if (ui) ui.toast.style.display = 'none';
    }, TOAST_MS);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      try {
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand('copy');
        area.remove();
        return ok;
      } catch (e2) {
        return false;
      }
    }
  }

  /** "src/components/OrderCard.tsx:42" -> { file, line } */
  function splitSrc(src) {
    const at = src.lastIndexOf(':');
    if (at < 0) return { file: src, line: '' };
    const line = src.slice(at + 1);
    return /^\d+$/.test(line) ? { file: src.slice(0, at), line } : { file: src, line: '' };
  }

  function describe(info) {
    if (info.src) return info.src;
    if (info.chain && info.chain.length) return `<${info.chain[0]}>`;
    const top = info.matches && info.matches[0];
    if (top) return `${top.method} ${top.endpoint} -> ${top.keyPath}`;
    return info.text || '';
  }

  async function copyInfo(info) {
    const text = describe(info);
    if (!text) {
      toast('Nothing to copy');
      return;
    }
    toast((await copyText(text)) ? `Copied ${text}` : 'Copy failed');
  }

  function openInEditor(info) {
    if (!info.src) {
      toast('No data-src — add the dev build plugin');
      return;
    }
    const { file, line } = splitSrc(info.src);
    let absolute = file;
    if (!absolute.startsWith('/')) {
      if (!projectRoot) {
        toast('Set your project root in the extension options');
        return;
      }
      absolute = `${projectRoot.replace(/\/+$/, '')}/${file}`;
    }

    const link = document.createElement('a');
    link.href = `vscode://file/${absolute.replace(/^\/+/, '')}:${line || 1}`;
    link.style.display = 'none';
    (document.body || document.documentElement).appendChild(link);
    link.click();
    link.remove();
    toast(`Opening ${info.src}`);
  }

  function onClick(event) {
    if (!enabled || !event.altKey) return;

    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    const deep = path[0] && path[0].nodeType === Node.ELEMENT_NODE ? path[0] : event.target;
    if (!deep || deep.nodeType !== Node.ELEMENT_NODE) return;
    const element = pickTarget(deep);

    // Reuse the rendered tooltip when it belongs to this element, so the copied
    // text includes the API match; otherwise fall back to the attributes alone.
    const info =
      lastInfo && currentTarget === element
        ? lastInfo
        : Object.assign({ text: readText(element), matches: [] }, readMeta(element));

    event.preventDefault();
    event.stopPropagation();
    if (event.shiftKey) openInEditor(info);
    else copyInfo(info);
  }

  // -------------------------------------------------------- target selection

  function hasOwnText(el) {
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE && node.nodeValue.trim()) return true;
    }
    return false;
  }

  function pickTarget(start) {
    let node = start;
    for (let i = 0; node && node.nodeType === Node.ELEMENT_NODE && i < 4; i++) {
      if (hasOwnText(node)) return node;
      node = node.parentElement;
    }
    return start;
  }

  function readText(el) {
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      return String(el.value || el.placeholder || '').trim().slice(0, MAX_TEXT_LEN);
    }
    let text = '';
    if (hasOwnText(el)) {
      for (const node of el.childNodes) {
        if (node.nodeType === Node.TEXT_NODE) text += node.nodeValue;
      }
    } else {
      text = el.textContent || '';
    }
    return text.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT_LEN);
  }

  /** Child-index path from <html>, so the page world can resolve the same node. */
  function elementPath(el) {
    const path = [];
    let node = el;
    while (node && node !== document.documentElement) {
      const parent = node.parentElement;
      if (!parent) return [];
      const index = Array.prototype.indexOf.call(parent.children, node);
      if (index < 0) return [];
      path.unshift(index);
      node = parent;
    }
    return path;
  }

  function readMeta(el) {
    const srcEl = el.closest('[data-src]');
    const exprEl = el.closest('[data-expr]');
    return {
      src: srcEl ? srcEl.getAttribute('data-src') : '',
      expr: exprEl ? exprEl.getAttribute('data-expr') : ''
    };
  }

  // ------------------------------------------------------------- hover flow

  async function inspect(el) {
    const text = readText(el);
    const meta = readMeta(el);

    if (!text && !meta.src) {
      hide();
      return;
    }

    highlight(el);

    const lookups = [
      text && meta.expr !== 'HARDCODED'
        ? ask('API_TRACER_LOOKUP', { text, expr: meta.expr })
        : Promise.resolve({}),
      meta.src ? Promise.resolve({}) : ask('API_TRACER_COMPONENT', { path: elementPath(el) })
    ];
    const [apiReply, componentReply] = await Promise.all(lookups);
    if (currentTarget !== el) return; // pointer moved on while we waited

    render({
      src: meta.src,
      expr: meta.expr,
      text,
      matches: apiReply.matches || [],
      chain: componentReply.chain || []
    });
  }

  function onMouseOver(event) {
    if (!enabled) return;
    mouse = { x: event.clientX, y: event.clientY };
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    const deep = path[0] && path[0].nodeType === Node.ELEMENT_NODE ? path[0] : event.target;
    if (!deep || deep.nodeType !== Node.ELEMENT_NODE) return;
    if (deep === document.documentElement || deep === document.body) {
      hide();
      return;
    }

    const target = pickTarget(deep);
    if (target === currentTarget) return;
    currentTarget = target;
    inspect(target);
  }

  function onMouseMove(event) {
    mouse = { x: event.clientX, y: event.clientY };
    if (!enabled || !ui || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (ui && ui.tip.style.display !== 'none') position();
      if (ui && currentTarget && currentTarget.isConnected) highlight(currentTarget);
    });
  }

  function onScroll() {
    if (!enabled || !currentTarget) return;
    if (currentTarget.isConnected) highlight(currentTarget);
    else hide();
  }

  function onKeyDown(event) {
    if (!enabled || event.key !== 'Escape') return;
    setEnabled(false);
    try {
      chrome.storage.local.set({ [STORAGE_KEY]: false });
    } catch (e) {
      /* extension context gone */
    }
  }

  function setEnabled(next) {
    if (enabled === next) return;
    enabled = next;
    if (enabled) {
      document.addEventListener('mouseover', onMouseOver, true);
      document.addEventListener('mousemove', onMouseMove, true);
      document.addEventListener('keydown', onKeyDown, true);
      document.addEventListener('click', onClick, true);
      window.addEventListener('scroll', onScroll, true);
      window.addEventListener('resize', onScroll, true);
      mountUI();
    } else {
      document.removeEventListener('mouseover', onMouseOver, true);
      document.removeEventListener('mousemove', onMouseMove, true);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll, true);
      unmountUI();
    }
  }

  // ----------------------------------------------------------------- wiring

  try {
    chrome.storage.local.get([STORAGE_KEY, ROOT_KEY], (state) => {
      if (chrome.runtime.lastError) return;
      projectRoot = (state && state[ROOT_KEY]) || '';
      setEnabled(Boolean(state && state[STORAGE_KEY]));
    });

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes[ROOT_KEY]) projectRoot = changes[ROOT_KEY].newValue || '';
      if (changes[STORAGE_KEY]) setEnabled(Boolean(changes[STORAGE_KEY].newValue));
    });

    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message || message.type !== 'API_TRACER_STATS') return undefined;
      ask('API_TRACER_STATS', {}).then((reply) =>
        sendResponse({ values: reply.values || 0, responses: reply.responses || 0 })
      );
      return true; // async response
    });
  } catch (e) {
    /* extension context invalidated (e.g. extension reloaded) */
  }
})();
