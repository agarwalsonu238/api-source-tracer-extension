/** API Source Tracer - popup: ON/OFF toggle + index status for the active tab. */
(() => {
  'use strict';

  const STORAGE_KEY = 'inspectEnabled';
  const ORIGINS_KEY = 'customOrigins';
  const BUILT_IN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i;

  const toggle = document.getElementById('toggle');
  const label = document.getElementById('label');
  const status = document.getElementById('status');
  const warn = document.getElementById('warn');

  function paint(on) {
    toggle.checked = on;
    label.textContent = `Inspect Mode: ${on ? 'ON' : 'OFF'}`;
  }

  chrome.storage.local.get(STORAGE_KEY, (state) => {
    paint(Boolean(state && state[STORAGE_KEY]));
  });

  toggle.addEventListener('change', () => {
    const on = toggle.checked;
    paint(on);
    chrome.storage.local.set({ [STORAGE_KEY]: on });
  });

  function patternFor(rawUrl) {
    try {
      const url = new URL(rawUrl);
      return `${url.protocol}//${url.hostname}/*`;
    } catch (e) {
      return '';
    }
  }

  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tab = tabs && tabs[0];
    if (!tab) return;

    chrome.storage.local.get(ORIGINS_KEY, (state) => {
      const extra = state[ORIGINS_KEY] || [];
      const supported =
        BUILT_IN.test(tab.url || '') || extra.includes(patternFor(tab.url || ''));
      if (!supported) {
        status.textContent = '';
        warn.hidden = false;
        warn.textContent =
          'The tracer is not running here. It covers localhost and 127.0.0.1 — add this host under Options.';
        return;
      }
      checkTab(tab);
    });
  });

  function checkTab(tab) {

    chrome.tabs.sendMessage(tab.id, { type: 'API_TRACER_STATS' }, (reply) => {
      if (chrome.runtime.lastError || !reply) {
        status.textContent = 'Tracer not loaded on this tab yet — reload the page.';
        return;
      }
      status.textContent = '';
      const values = document.createElement('b');
      values.textContent = String(reply.values);
      const responses = document.createElement('b');
      responses.textContent = String(reply.responses);
      status.append('Indexed ', values, ' values from ', responses, ' JSON response(s).');
    });
  }

  document.getElementById('options').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
  });
})();
