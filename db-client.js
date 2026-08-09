'use strict';

(() => {
  const root = globalThis.MemberAudit = globalThis.MemberAudit || {};

  async function request(action, store, payload = {}) {
    const response = await chrome.runtime.sendMessage({ type: 'DB', action, store, ...payload });
    if (!response || !response.ok) throw new Error(response?.error || 'IndexedDB request failed');
    return response.result;
  }

  root.db = {
    put: (store, value) => request('put', store, { value }),
    get: (store, key) => request('get', store, { key }),
    getAll: (store) => request('getAll', store),
    delete: (store, key) => request('delete', store, { key }),
    clear: (store) => request('clear', store),
    async clearAuditData() {
      const response = await chrome.runtime.sendMessage({ type: 'CLEAR_AUDIT_DATA' });
      if (!response?.ok) throw new Error(response?.error || 'Could not clear local audit data');
      return response.result;
    },
    async getSettings() {
      const defaults = {
        key: 'global',
        gracePeriodMonths: 6,
        inactivityRecencyDays: 180,
        operationDelayMs: 1500,
        reconNavigationDelayMs: 3000,
        reconBatchSize: 1,
        inspectionTabBehavior: 'background',
        maxConsecutiveFailures: 3,
        testMode: false,
        realRemovalEnabled: false,
        realRemovalAcknowledgedVersion: null,
        updatedAt: null
      };
      const stored = await request('get', 'settings', { key: 'global' });
      const months = Number(stored?.gracePeriodMonths);
      const batchSize = stored?.reconBatchSize === 'all' ? 'all' : Number(stored?.reconBatchSize);
      const navigationDelay = Number(stored?.reconNavigationDelayMs);
      const recencyDays = Number(stored?.inactivityRecencyDays);
      return {
        ...defaults,
        ...(stored || {}),
        // Explicit legacy true migrates to the durable moderator preference.
        // The acknowledgement version remains informational only.
        realRemovalEnabled: stored?.realRemovalEnabled === true,
        realRemovalAcknowledgedVersion: stored?.realRemovalAcknowledgedVersion || null,
        gracePeriodMonths: Number.isInteger(months) && months >= 0 && months <= 120 ? months : 6,
        inactivityRecencyDays: [90, 120, 180, 270, 365].includes(recencyDays) ? recencyDays : 180,
        reconBatchSize: batchSize === 'all' || [1, 5, 10, 25, 50, 100].includes(batchSize) ? batchSize : 1,
        inspectionTabBehavior: stored?.inspectionTabBehavior === 'visible' ? 'visible' : 'background',
        reconNavigationDelayMs: Number.isFinite(navigationDelay) && navigationDelay >= 1000 && navigationDelay <= 60000 ? navigationDelay : 3000
      };
    }
  };
})();
