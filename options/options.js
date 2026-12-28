/** API Source Tracer - options page: extra dev origins + project root. */
(() => {
  'use strict';

  const ORIGINS_KEY = 'customOrigins';
  const ROOT_KEY = 'projectRoot';

  const originInput = document.getElementById('origin');
  const addButton = document.getElementById('add');
  const list = document.getElementById('list');
  const empty = document.getElementById('empty');
  const originStatus = document.getElementById('originStatus');
  const rootInput = document.getElementById('root');
  const saveRoot = document.getElementById('saveRoot');
  const rootStatus = document.getElementById('rootStatus');

  function say(node, message, ok) {
    node.textContent = message;
    node.className = `status ${message ? (ok ? 'ok' : 'bad') : ''}`;
  }

  /** "192.168.1.5:3000" -> "http://192.168.1.5/*" (match patterns have no ports). */
  function toPattern(raw) {
    let value = String(raw || '').trim();
    if (!value) return null;
    if (!/^https?:\/\//i.test(value)) value = `http://${value}`;
    let url;
    try {
      url = new URL(value);
    } catch (e) {
      return null;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (!url.hostname || url.hostname === 'localhost') return null;
    return `${url.protocol}//${url.hostname}/*`;
  }

  function syncBackground() {
    chrome.runtime.sendMessage({ type: 'API_TRACER_SYNC_SCRIPTS' }, () => {
      void chrome.runtime.lastError; // service worker may be asleep; it syncs on wake
    });
  }

  function render(origins) {
    list.textContent = '';
    empty.hidden = origins.length > 0;

    for (const pattern of origins) {
      const item = document.createElement('li');
      const label = document.createElement('span');
      label.className = 'origin';
      label.textContent = pattern;
      item.appendChild(label);

      const right = document.createElement('span');
      chrome.permissions.contains({ origins: [pattern] }, (granted) => {
        if (granted) return;
        const warn = document.createElement('span');
        warn.className = 'warn';
        warn.textContent = 'permission revoked';
        right.prepend(warn, ' ');
      });

      const remove = document.createElement('button');
      remove.className = 'ghost';
      remove.textContent = 'Remove';
      remove.addEventListener('click', () => {
        chrome.permissions.remove({ origins: [pattern] }, () => {
          chrome.storage.local.get(ORIGINS_KEY, (state) => {
            const next = (state[ORIGINS_KEY] || []).filter((o) => o !== pattern);
            chrome.storage.local.set({ [ORIGINS_KEY]: next }, () => {
              syncBackground();
              render(next);
              say(originStatus, `Removed ${pattern}`, true);
            });
          });
        });
      });

      right.appendChild(remove);
      item.appendChild(right);
      list.appendChild(item);
    }
  }

  addButton.addEventListener('click', () => {
    const pattern = toPattern(originInput.value);
    if (!pattern) {
      say(originStatus, 'Enter an http(s) host, e.g. https://staging.example.com', false);
      return;
    }

    // Must be called straight from the click to keep the user gesture.
    chrome.permissions.request({ origins: [pattern] }, (granted) => {
      if (chrome.runtime.lastError) {
        say(originStatus, chrome.runtime.lastError.message, false);
        return;
      }
      if (!granted) {
        say(originStatus, 'Permission declined', false);
        return;
      }
      chrome.storage.local.get(ORIGINS_KEY, (state) => {
        const origins = state[ORIGINS_KEY] || [];
        if (!origins.includes(pattern)) origins.push(pattern);
        chrome.storage.local.set({ [ORIGINS_KEY]: origins }, () => {
          syncBackground();
          render(origins);
          originInput.value = '';
          say(originStatus, `Added ${pattern} — reload that tab to start tracing`, true);
        });
      });
    });
  });

  originInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') addButton.click();
  });

  saveRoot.addEventListener('click', () => {
    const value = rootInput.value.trim().replace(/\/+$/, '');
    if (value && !value.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(value)) {
      say(rootStatus, 'Use an absolute path, e.g. /Users/you/code/my-app', false);
      return;
    }
    chrome.storage.local.set({ [ROOT_KEY]: value }, () => {
      say(rootStatus, value ? `Saved ${value}` : 'Cleared', true);
    });
  });

  document.getElementById('shortcuts').addEventListener('click', () => {
    chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
  });

  chrome.storage.local.get([ORIGINS_KEY, ROOT_KEY], (state) => {
    render(state[ORIGINS_KEY] || []);
    rootInput.value = state[ROOT_KEY] || '';
  });
})();
