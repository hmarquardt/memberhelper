'use strict';

const DB_NAME = 'facebook-group-member-audit';
const DB_VERSION = 2;
const STORES = [
  { name: 'members', keyPath: 'key' },
  { name: 'scanRuns', keyPath: 'id' },
  { name: 'classifications', keyPath: 'key' },
  { name: 'manualDecisions', keyPath: 'key' },
  { name: 'removalWorkflows', keyPath: 'key' },
  { name: 'moderationActions', keyPath: 'actionId' },
  { name: 'diagnostics', keyPath: 'id', autoIncrement: true },
  { name: 'settings', keyPath: 'key' }
];
const AUDIT_STORES = ['members', 'scanRuns', 'classifications', 'manualDecisions', 'removalWorkflows', 'moderationActions', 'diagnostics'];
let auditResetPromise = null;

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const store of STORES) {
        if (!db.objectStoreNames.contains(store.name)) {
          db.createObjectStore(store.name, store);
        }
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transact(storeName, mode, operation) {
  if (!STORES.some((store) => store.name === storeName)) throw new Error('Unknown store');
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      let request;
      try { request = operation(store); } catch (error) { reject(error); return; }
      tx.oncomplete = () => resolve(request && request.result);
      tx.onerror = () => reject(tx.error || (request && request.error));
      tx.onabort = () => reject(tx.error || new Error('Database transaction aborted'));
    });
  } finally {
    db.close();
  }
}

async function handleDatabaseMessage(message) {
  const { action, store, value, key } = message;
  if (action === 'put') return transact(store, 'readwrite', (s) => s.put(value));
  if (action === 'get') return transact(store, 'readonly', (s) => s.get(key));
  if (action === 'getAll') return transact(store, 'readonly', (s) => s.getAll());
  if (action === 'delete') return transact(store, 'readwrite', (s) => s.delete(key));
  if (action === 'clear') return transact(store, 'readwrite', (s) => s.clear());
  throw new Error('Unsupported database action');
}

async function clearAllAuditData(requestingTabId = null) {
  const resetAt = new Date().toISOString();
  const [sessions, settings] = await Promise.all([
    transact('scanRuns', 'readonly', (store) => store.getAll()),
    transact('settings', 'readonly', (store) => store.get('global'))
  ]);
  const inspectionSessions = sessions.filter((item) => item.type === 'activity_recon_session' && Number.isInteger(item.inspectionTabId));
  const inspectionTabIds = [];
  for (const session of inspectionSessions) {
    try {
      const tab = await chrome.tabs.get(session.inspectionTabId);
      const actual = new URL(tab.url || '');
      const expected = new URL(session.currentProfileUrl || '');
      const actualMatch = actual.pathname.match(/^\/groups\/([^/]+)\/(?:user|member)\/([^/]+)/i);
      const expectedMatch = expected.pathname.match(/^\/groups\/([^/]+)\/(?:user|member)\/([^/]+)/i);
      if (/(^|\.)facebook\.com$/.test(actual.hostname) && actualMatch && expectedMatch && actualMatch[1] === expectedMatch[1] && actualMatch[2] === expectedMatch[2]) inspectionTabIds.push(tab.id);
    } catch (_) {}
  }

  let groupTabs = [];
  try { groupTabs = await chrome.tabs.query({ url: ['https://www.facebook.com/groups/*', 'https://facebook.com/groups/*'] }); } catch (_) {}
  if (Number.isInteger(requestingTabId) && !groupTabs.some((tab) => tab.id === requestingTabId)) groupTabs.push({ id: requestingTabId });
  await Promise.allSettled(groupTabs.filter((tab) => Number.isInteger(tab.id)).map((tab) => chrome.tabs.sendMessage(tab.id, { type: 'PREPARE_AUDIT_RESET' })));
  await Promise.allSettled(inspectionTabIds.map((tabId) => chrome.tabs.remove(tabId)));

  const db = await openDatabase();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction([...AUDIT_STORES, 'settings'], 'readwrite');
      for (const store of AUDIT_STORES) tx.objectStore(store).clear();
      tx.objectStore('settings').put({ ...(settings || { key: 'global' }), key: 'global', lastAuditResetAt: resetAt });
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error('Audit reset transaction failed'));
      tx.onabort = () => reject(tx.error || new Error('Audit reset transaction aborted'));
    });
  } finally { db.close(); }

  const remainingTabs = groupTabs.filter((tab) => Number.isInteger(tab.id) && !inspectionTabIds.includes(tab.id));
  await Promise.allSettled(remainingTabs.map((tab) => chrome.tabs.sendMessage(tab.id, { type: 'AUDIT_RESET_COMPLETE', resetAt })));
  return { resetAt, clearedStores: AUDIT_STORES, closedInspectionTabs: inspectionTabIds.length };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message && message.type === 'DB') {
    handleDatabaseMessage(message)
      .then((result) => sendResponse({ ok: true, result }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (message && message.type === 'CLEAR_AUDIT_DATA') {
    if (!auditResetPromise) auditResetPromise = clearAllAuditData(sender.tab?.id).finally(() => { auditResetPromise = null; });
    auditResetPromise.then((result) => sendResponse({ ok: true, result })).catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (message && message.type === 'OPEN_OPTIONS') {
    chrome.runtime.openOptionsPage();
  }
  if (message && message.type === 'GET_TAB_CONTEXT') {
    sendResponse({ ok: true, tabId: sender.tab?.id || null, windowId: sender.tab?.windowId || null });
    return false;
  }
  if (message && message.type === 'NAVIGATE_INSPECTION_TAB') {
    const requestedUrl = String(message.url || '');
    let parsed;
    try { parsed = new URL(requestedUrl); } catch (_) { sendResponse({ ok: false, error: 'Invalid inspection URL' }); return false; }
    if (!/(^|\.)facebook\.com$/.test(parsed.hostname) || !/^\/groups\/[^/]+\/(?:user|member)\/[^/]+\/?/.test(parsed.pathname)) {
      sendResponse({ ok: false, error: 'Inspection navigation blocked outside a Facebook group-scoped member route' });
      return false;
    }
    (async () => {
      let tab = null;
      if (Number.isInteger(message.tabId)) {
        try {
          tab = await chrome.tabs.update(message.tabId, { url: requestedUrl, active: Boolean(message.active) });
          if (message.forceReload) await chrome.tabs.reload(tab.id);
        } catch (_) {}
      }
      if (!tab) tab = await chrome.tabs.create({ url: requestedUrl, active: Boolean(message.active), openerTabId: sender.tab?.id });
      sendResponse({ ok: true, tabId: tab.id, windowId: tab.windowId });
    })().catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (message && message.type === 'FOCUS_INSPECTION_TAB') {
    chrome.tabs.update(message.tabId, { active: true }).then((tab) => chrome.windows.update(tab.windowId, { focused: true })).then(() => sendResponse({ ok: true })).catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (message && message.type === 'FORWARD_INSPECTION_RESULT') {
    if (!Number.isInteger(message.controlTabId)) { sendResponse({ ok: false, error: 'Missing control tab' }); return false; }
    chrome.tabs.sendMessage(message.controlTabId, { type: 'ACTIVITY_INSPECTION_RESULT', payload: message.payload }).then(() => sendResponse({ ok: true })).catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  return false;
});

chrome.action.onClicked.addListener((tab) => {
  if (tab.id) chrome.tabs.sendMessage(tab.id, { type: 'TOGGLE_AUDIT_PANEL' }).catch(() => {});
});

// If Facebook redirects the dedicated inspection tab to login/checkpoint or
// outside the expected group member route, persist a pause. No bypass is tried.
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (!changeInfo.url) return;
  (async () => {
    const sessions = await transact('scanRuns', 'readonly', (store) => store.getAll());
    const session = sessions.find((item) => item.type === 'activity_recon_session' && item.inspectionTabId === tabId && item.status === 'running');
    if (!session) return;
    let reason = null;
    try {
      const url = new URL(changeInfo.url);
      if (!/(^|\.)facebook\.com$/.test(url.hostname)) reason = 'Inspection tab left Facebook unexpectedly';
      else if (/\/(?:login|checkpoint|challenge)(?:\/|$)/i.test(url.pathname)) reason = `Facebook redirected inspection to a protected route: ${url.pathname}`;
      else if (!/^\/groups\/[^/]+\/(?:user|member)\/[^/]+\/?/i.test(url.pathname)) reason = `Inspection tab left the expected group-scoped member route: ${url.pathname}`;
    } catch (_) { reason = 'Inspection tab navigated to an invalid URL'; }
    if (!reason) return;
    const updated = { ...session, status: 'paused', stopReason: reason, updatedAt: new Date().toISOString() };
    await transact('scanRuns', 'readwrite', (store) => store.put(updated));
    if (Number.isInteger(updated.controlTabId)) chrome.tabs.sendMessage(updated.controlTabId, { type: 'ACTIVITY_INSPECTION_RESULT', payload: { sessionId: updated.id, memberKey: updated.currentMemberKey, reconState: 'PAUSED', reason } }).catch(() => {});
  })().catch(() => {});
});
