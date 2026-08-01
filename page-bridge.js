'use strict';

// Runs in Facebook's MAIN world solely to observe first-party requests generated
// by normal page UI actions. It never changes, blocks, replays, or creates a
// request, and never exports headers, cookies, tokens, variables, or payload text.
(() => {
  if (window.__FBGA_READ_ONLY_BRIDGE__) return;
  window.__FBGA_READ_ONLY_BRIDGE__ = true;

  const SOURCE = 'FBGA_PAGE_BRIDGE_V1';
  const MAX_BYTES = 1024 * 1024;
  const eventBuffer = [];
  const RELEVANT_KEY = /(posts?|comments?|reactions?|likes?|contributions?|activit(?:y|ies)|member.*(?:join|role)|join.*(?:time|date)|participation)/i;
  const STRUCTURAL_KEY = /^(?:count|total|value|page_info|has_next_page|has_previous_page|end_cursor|start_cursor|cursor|filter|type|timestamp|time_range|start_time|end_time)$/i;
  const operationPattern = /(?:fb_api_req_friendly_name|operationName)["'=:\s%]+([A-Za-z0-9_]{3,120})/g;

  function isFacebookRequest(rawUrl) {
    try { return /(^|\.)facebook\.com$/.test(new URL(rawUrl, location.href).hostname); } catch (_) { return false; }
  }

  function sanitizedPath(rawUrl) {
    try {
      const url = new URL(rawUrl, location.href);
      return /(^|\.)facebook\.com$/.test(url.hostname) ? `${url.origin}${url.pathname}`.slice(0, 300) : null;
    } catch (_) { return null; }
  }

  function operationNames(rawUrl, body) {
    const names = new Set();
    try {
      const url = new URL(rawUrl, location.href);
      for (const key of ['fb_api_req_friendly_name', 'operationName']) {
        const value = url.searchParams.get(key);
        if (/^[A-Za-z0-9_]{3,120}$/.test(value || '')) names.add(value);
      }
    } catch (_) {}
    if (typeof body === 'string' && body.length <= 250000) {
      for (const match of body.matchAll(operationPattern)) names.add(match[1]);
    } else if (body instanceof URLSearchParams) {
      for (const key of ['fb_api_req_friendly_name', 'operationName']) {
        const value = body.get(key);
        if (/^[A-Za-z0-9_]{3,120}$/.test(value || '')) names.add(value);
      }
    }
    return [...names].slice(0, 20);
  }

  function extractRelevantMetadata(value) {
    const fieldNames = new Set();
    const scalars = [];
    let visited = 0;
    function walk(node, depth = 0, relevantContext = false) {
      if (visited++ > 5000 || depth > 12 || node === null || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (const item of node.slice(0, 100)) walk(item, depth + 1, relevantContext);
        return;
      }
      for (const [key, child] of Object.entries(node)) {
        const relevant = RELEVANT_KEY.test(key);
        const context = relevantContext || relevant;
        if (relevant || (relevantContext && STRUCTURAL_KEY.test(key))) fieldNames.add(key.slice(0, 120));
        if ((relevant || (relevantContext && STRUCTURAL_KEY.test(key))) && (child === null || typeof child === 'number' || typeof child === 'boolean')) {
          if (scalars.length < 60) scalars.push({ field: key.slice(0, 120), value: child });
        }
        if (child && typeof child === 'object') walk(child, depth + 1, context);
      }
    }
    walk(value);
    return { responseFieldNames: [...fieldNames].slice(0, 150), activityScalars: scalars };
  }

  async function readJsonClone(response) {
    const type = response.headers.get('content-type') || '';
    if (!/json|javascript|graphql/i.test(type)) return null;
    const reader = response.clone().body?.getReader();
    if (!reader) return null;
    const decoder = new TextDecoder();
    let text = '';
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BYTES) { await reader.cancel(); return null; }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
      text = text.replace(/^for\s*\(;;\);?\s*/, '');
      return JSON.parse(text);
    } catch (_) { return null; }
  }

  function emit(payload) {
    const item = { observedAt: new Date().toISOString(), ...payload };
    eventBuffer.push(item);
    eventBuffer.splice(0, Math.max(0, eventBuffer.length - 250));
    window.postMessage({ source: SOURCE, type: 'network-observation', payload: item }, '*');
  }

  function announceBridge() {
    window.postMessage({ source: SOURCE, type: 'bridge-ready', payload: { ready: true } }, '*');
  }

  let lastRoute = `${location.pathname}${location.search}${location.hash}`;
  function announceRouteChange(trigger) {
    const route = `${location.pathname}${location.search}${location.hash}`;
    if (route === lastRoute) return;
    lastRoute = route;
    window.postMessage({ source: SOURCE, type: 'route-change', payload: { trigger, path: location.pathname.slice(0, 300) } }, '*');
  }

  window.addEventListener('message', (event) => {
    if (event.source === window && event.data?.source === SOURCE && event.data?.type === 'request-network-buffer') {
      window.postMessage({ source: SOURCE, type: 'network-buffer', payload: eventBuffer.slice() }, '*');
    }
    if (event.source === window && event.data?.source === SOURCE && event.data?.type === 'bridge-ping') announceBridge();
    if (event.source === window && event.data?.source === SOURCE && event.data?.type === 'clear-network-buffer') eventBuffer.splice(0);
  });

  for (const method of ['pushState', 'replaceState']) {
    const native = history[method];
    history[method] = function (...args) {
      const result = native.apply(this, args);
      queueMicrotask(() => announceRouteChange(method));
      return result;
    };
  }
  addEventListener('popstate', () => announceRouteChange('popstate'));
  announceBridge();

  async function observeResponse(response, request) {
    const endpoint = sanitizedPath(response.url || request.url);
    if (!endpoint) return;
    const metadata = await readJsonClone(response);
    const relevant = metadata ? extractRelevantMetadata(metadata) : { responseFieldNames: [], activityScalars: [] };
    emit({ transport: request.transport, endpoint, operationNames: request.operationNames, ...relevant });
  }

  const nativeFetch = window.fetch;
  window.fetch = function (...args) {
    const input = args[0];
    const init = args[1] || {};
    const url = typeof input === 'string' || input instanceof URL ? String(input) : input?.url;
    const responsePromise = nativeFetch.apply(this, args);
    if (url && isFacebookRequest(url)) {
      const request = { url, transport: 'fetch', operationNames: operationNames(url, init.body) };
      responsePromise.then((response) => observeResponse(response, request)).catch(() => {});
    }
    return responsePromise;
  };

  const xhrMeta = new WeakMap();
  const nativeOpen = XMLHttpRequest.prototype.open;
  const nativeSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    xhrMeta.set(this, { url: String(url), transport: 'xhr', operationNames: [] });
    return nativeOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (body) {
    const request = xhrMeta.get(this);
    if (request && isFacebookRequest(request.url)) {
      request.operationNames = operationNames(request.url, body);
      this.addEventListener('load', () => {
        const endpoint = sanitizedPath(this.responseURL || request.url);
        if (!endpoint) return;
        let metadata = null;
        try {
          if (this.responseType === 'json') metadata = this.response;
          else if (!this.responseType || this.responseType === 'text') {
            const text = String(this.responseText || '').replace(/^for\s*\(;;\);?\s*/, '');
            if (text.length <= MAX_BYTES) metadata = JSON.parse(text);
          }
        } catch (_) {}
        const relevant = metadata ? extractRelevantMetadata(metadata) : { responseFieldNames: [], activityScalars: [] };
        emit({ transport: request.transport, endpoint, operationNames: request.operationNames, ...relevant });
      }, { once: true });
    }
    return nativeSend.call(this, body);
  };
})();
