'use strict';

(() => {
  const root = globalThis.MemberAudit = globalThis.MemberAudit || {};
  const errors = [];
  const endpoints = new Map();
  const operationNames = new Set();
  const fieldNames = new Set();
  const bridgeEvents = [];
  let pageBridgeReady = false;

  function acceptBridgePayload(payload) {
    if (typeof payload.endpoint !== 'string' || !/^https:\/\/([^/]+\.)?facebook\.com\//.test(payload.endpoint)) return;
    const sanitized = {
      observedAt: String(payload.observedAt || new Date().toISOString()).slice(0, 40),
      transport: payload.transport === 'xhr' ? 'xhr' : 'fetch',
      endpoint: payload.endpoint.slice(0, 300),
      operationNames: (Array.isArray(payload.operationNames) ? payload.operationNames : []).filter((value) => /^[A-Za-z0-9_]{3,120}$/.test(value)).slice(0, 20),
      responseFieldNames: (Array.isArray(payload.responseFieldNames) ? payload.responseFieldNames : []).filter((value) => /^[A-Za-z0-9_:-]{1,120}$/.test(value)).slice(0, 150),
      activityScalars: (Array.isArray(payload.activityScalars) ? payload.activityScalars : []).filter((item) => item && /^[A-Za-z0-9_:-]{1,120}$/.test(item.field) && (item.value === null || typeof item.value === 'number' || typeof item.value === 'boolean')).slice(0, 60)
    };
    if (bridgeEvents.some((item) => item.observedAt === sanitized.observedAt && item.endpoint === sanitized.endpoint && item.transport === sanitized.transport)) return;
    bridgeEvents.push(sanitized);
    bridgeEvents.splice(0, Math.max(0, bridgeEvents.length - 250));
    for (const name of sanitized.operationNames) operationNames.add(name);
    for (const name of sanitized.responseFieldNames) fieldNames.add(`response-field:${name}`);
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data?.source !== 'FBGA_PAGE_BRIDGE_V1') return;
    if (event.data.type === 'bridge-ready') pageBridgeReady = true;
    if (event.data.type === 'network-observation') acceptBridgePayload(event.data.payload || {});
    if (event.data.type === 'network-buffer' && Array.isArray(event.data.payload)) {
      for (const payload of event.data.payload) acceptBridgePayload(payload || {});
    }
  });
  window.postMessage({ source: 'FBGA_PAGE_BRIDGE_V1', type: 'request-network-buffer' }, '*');
  window.postMessage({ source: 'FBGA_PAGE_BRIDGE_V1', type: 'bridge-ping' }, '*');

  function addError(context, error) {
    const item = {
      at: new Date().toISOString(),
      context: String(context).slice(0, 120),
      message: String(error?.message || error).slice(0, 500)
    };
    errors.unshift(item);
    errors.splice(25);
    root.db?.put('diagnostics', { ...item, severity: 'error' }).catch(() => {});
  }

  function sanitizeResourceUrl(rawUrl) {
    try {
      const url = new URL(rawUrl);
      if (!/(^|\.)facebook\.com$/.test(url.hostname)) return null;
      return `${url.origin}${url.pathname}`.slice(0, 300);
    } catch (_) { return null; }
  }

  function observePerformanceResources() {
    for (const entry of performance.getEntriesByType('resource')) {
      const endpoint = sanitizeResourceUrl(entry.name);
      if (!endpoint) continue;
      const key = `${entry.initiatorType || 'resource'} ${endpoint}`;
      endpoints.set(key, (endpoints.get(key) || 0) + 1);
    }
  }

  function observeSemanticData() {
    const semanticNodes = document.querySelectorAll('[aria-label], [role], [data-pagelet]');
    for (const node of [...semanticNodes].slice(0, 2500)) {
      const label = root.facebookRules.cleanText(node.getAttribute('aria-label'));
      if (label && /member|post|comment|reaction|contribution|activity/i.test(label)) fieldNames.add(`aria-label:${label.slice(0, 100)}`);
      const pagelet = node.getAttribute('data-pagelet');
      if (pagelet && /group|member/i.test(pagelet)) fieldNames.add(`data-pagelet:${pagelet.slice(0, 100)}`);
    }
    const scripts = document.querySelectorAll('script[type="application/json"]');
    for (const script of [...scripts].slice(0, 50)) {
      const text = script.textContent || '';
      for (const match of text.matchAll(/"(?:operationName|friendly_name)"\s*:\s*"([A-Za-z0-9_]{3,100})"/g)) operationNames.add(match[1]);
      for (const match of text.matchAll(/"(posts?|comments?|reactions?|member_role|join(?:ed)?_time|contribution[^"\\]{0,40})"\s*:/gi)) fieldNames.add(`embedded-field:${match[1]}`);
    }
  }

  function relevantLabels() {
    return [...document.querySelectorAll('[aria-label]')]
      .map((node) => root.facebookRules.cleanText(node.getAttribute('aria-label')))
      .filter((label) => /member|people|participant|activity|contribution/i.test(label))
      .filter((label, index, all) => all.indexOf(label) === index)
      .slice(0, 50);
  }

  function snapshot(extra = {}) {
    observePerformanceResources();
    observeSemanticData();
    const group = root.facebookRules.detectGroup();
    return {
      generatedAt: new Date().toISOString(),
      extensionVersion: chrome.runtime.getManifest().version,
      currentUrl: root.facebookRules.sanitizedCurrentUrl(),
      groupId: group.id,
      groupUrlKey: group.urlKey,
      groupName: group.name,
      groupNameSource: group.nameSource,
      memberManagementContextDetected: root.facebookRules.isMemberManagementPage(),
      memberLikeDomRecords: root.facebookRules.findMemberAnchors().length,
      relevantSemanticLabels: relevantLabels(),
      observedMemberMetadataFields: [...fieldNames].slice(0, 100),
      graphqlOperationNamesObserved: [...operationNames].slice(0, 100),
      detectedResponseFieldNames: [...fieldNames].filter((name) => name.startsWith('response-field:')).map((name) => name.slice(15)).slice(0, 150),
      responseInspectionNote: 'The read-only page bridge retains only relevant field names and numeric/null/boolean activity scalars from cloned first-party responses; payload text is discarded.',
      pageContextNetworkBridge: {
        mode: 'read-only response clone observation',
        initialized: pageBridgeReady,
        eventsObserved: bridgeEvents.length,
        privacy: 'No headers, cookies, tokens, request variables, response text, or full payloads are retained.'
      },
      sanitizedFirstPartyResourceEndpoints: [...endpoints.entries()].slice(-100).map(([endpoint, count]) => ({ endpoint, count })),
      recentScannerErrors: errors.slice(0, 20),
      privacyNote: 'URLs contain origin/path only. Queries, fragments, headers, cookies, tokens, bodies, and unrelated payloads are not collected.',
      ...extra
    };
  }

  function report(extra = {}) {
    return `FACEBOOK GROUP MEMBER AUDIT — SANITIZED DIAGNOSTIC REPORT\n${JSON.stringify(snapshot(extra), null, 2)}`;
  }

  function getNetworkEventsSince(timestamp) {
    const threshold = new Date(timestamp || 0).getTime();
    return bridgeEvents.filter((item) => new Date(item.observedAt).getTime() >= threshold);
  }

  function resetLocalState() {
    errors.splice(0);
    endpoints.clear();
    operationNames.clear();
    fieldNames.clear();
    bridgeEvents.splice(0);
    window.postMessage({ source: 'FBGA_PAGE_BRIDGE_V1', type: 'clear-network-buffer' }, '*');
  }

  root.diagnostics = { addError, getNetworkEventsSince, observePerformanceResources, pageBridgeInitialized: () => pageBridgeReady, report, snapshot, resetLocalState };
})();
