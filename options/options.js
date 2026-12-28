/** API Source Tracer - options page: project root for editor links. */
(() => {
  'use strict';

  const ROOT_KEY = 'projectRoot';

  const rootInput = document.getElementById('root');
  const saveRoot = document.getElementById('saveRoot');
  const rootStatus = document.getElementById('rootStatus');

  function say(node, message, ok) {
    node.textContent = message;
    node.className = `status ${message ? (ok ? 'ok' : 'bad') : ''}`;
  }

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

  chrome.storage.local.get(ROOT_KEY, (state) => {
    rootInput.value = state[ROOT_KEY] || '';
  });
})();
