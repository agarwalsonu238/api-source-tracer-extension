/**
 * API Source Tracer - service worker.
 *
 *  - Alt+Shift+I toggles Inspect Mode (manifest `commands`)
 *  - keeps the toolbar badge in sync with the toggle
 *  - registers the two content scripts on extra dev origins the user has
 *    approved on the options page
 */
'use strict';

const STORAGE_KEY = 'inspectEnabled';
const ORIGINS_KEY = 'customOrigins';
const SCRIPT_IDS = ['api-tracer-page-extra', 'api-tracer-content-extra'];

function paintBadge(on) {
  chrome.action.setBadgeText({ text: on ? 'ON' : '' });
  chrome.action.setBadgeBackgroundColor({ color: '#38bdf8' });
}

async function toggle() {
  const state = await chrome.storage.local.get(STORAGE_KEY);
  await chrome.storage.local.set({ [STORAGE_KEY]: !state[STORAGE_KEY] });
}

/** Re-register the dynamic content scripts from the approved origin list. */
async function syncExtraScripts() {
  let registered = [];
  try {
    registered = await chrome.scripting.getRegisteredContentScripts({ ids: SCRIPT_IDS });
  } catch (e) {
    registered = [];
  }
  if (registered.length) {
    await chrome.scripting.unregisterContentScripts({ ids: registered.map((s) => s.id) });
  }

  const stored = await chrome.storage.local.get(ORIGINS_KEY);
  const wanted = stored[ORIGINS_KEY] || [];
  if (!wanted.length) return;

  // Only register where the user actually granted the host permission.
  const granted = await chrome.permissions.getAll();
  const origins = wanted.filter((pattern) => (granted.origins || []).includes(pattern));
  if (!origins.length) return;

  await chrome.scripting.registerContentScripts([
    {
      id: SCRIPT_IDS[0],
      matches: origins,
      js: ['page-tracer.js'],
      runAt: 'document_start',
      world: 'MAIN',
      allFrames: true,
      persistAcrossSessions: true
    },
    {
      id: SCRIPT_IDS[1],
      matches: origins,
      js: ['content.js'],
      runAt: 'document_idle',
      world: 'ISOLATED',
      allFrames: true,
      persistAcrossSessions: true
    }
  ]);
}

chrome.commands.onCommand.addListener((command) => {
  if (command === 'toggle-inspect') toggle();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes[STORAGE_KEY]) paintBadge(Boolean(changes[STORAGE_KEY].newValue));
  if (changes[ORIGINS_KEY]) syncExtraScripts();
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.type !== 'API_TRACER_SYNC_SCRIPTS') return undefined;
  syncExtraScripts().then(
    () => sendResponse({ ok: true }),
    (error) => sendResponse({ ok: false, error: String(error && error.message) })
  );
  return true; // async response
});

// A revoked permission must drop the script registration with it.
chrome.permissions.onRemoved.addListener(() => syncExtraScripts());

async function boot() {
  const state = await chrome.storage.local.get(STORAGE_KEY);
  paintBadge(Boolean(state[STORAGE_KEY]));
  await syncExtraScripts();
}

chrome.runtime.onInstalled.addListener(boot);
chrome.runtime.onStartup.addListener(boot);
boot();
