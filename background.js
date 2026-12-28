/**
 * API Source Tracer - service worker.
 *
 *  - Alt+Shift+I toggles Inspect Mode (manifest `commands`)
 *  - keeps the toolbar badge in sync with the toggle
 *
 * The tracer runs only on the localhost origins declared in the manifest.
 * There is deliberately no way to add another host: on a production site the
 * tracer would index real customer data out of every JSON response.
 */
'use strict';

const STORAGE_KEY = 'inspectEnabled';
const LEGACY_ORIGINS_KEY = 'customOrigins';

function paintBadge(on) {
  chrome.action.setBadgeText({ text: on ? 'ON' : '' });
  chrome.action.setBadgeBackgroundColor({ color: '#38bdf8' });
}

async function toggle() {
  const state = await chrome.storage.local.get(STORAGE_KEY);
  await chrome.storage.local.set({ [STORAGE_KEY]: !state[STORAGE_KEY] });
}

/**
 * Versions 0.2 and 0.3 could register the tracer on extra origins the user
 * approved. That feature is gone, so give back any host permission it was
 * granted instead of leaving it sitting in chrome://extensions.
 */
async function dropLegacyOrigins() {
  try {
    const stored = await chrome.storage.local.get(LEGACY_ORIGINS_KEY);
    const origins = stored[LEGACY_ORIGINS_KEY];
    if (!origins || !origins.length) return;

    try {
      await chrome.permissions.remove({ origins });
    } catch (e) {
      /* already revoked, or never granted */
    }
    if (chrome.scripting && chrome.scripting.unregisterContentScripts) {
      try {
        await chrome.scripting.unregisterContentScripts({
          ids: ['api-tracer-page-extra', 'api-tracer-content-extra']
        });
      } catch (e) {
        /* nothing registered */
      }
    }
    await chrome.storage.local.remove(LEGACY_ORIGINS_KEY);
  } catch (e) {
    /* storage unavailable */
  }
}

chrome.commands.onCommand.addListener((command) => {
  if (command === 'toggle-inspect') toggle();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes[STORAGE_KEY]) return;
  paintBadge(Boolean(changes[STORAGE_KEY].newValue));
});

async function boot() {
  const state = await chrome.storage.local.get(STORAGE_KEY);
  paintBadge(Boolean(state[STORAGE_KEY]));
  await dropLegacyOrigins();
}

chrome.runtime.onInstalled.addListener(boot);
chrome.runtime.onStartup.addListener(boot);
boot();
