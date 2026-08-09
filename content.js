'use strict';

(() => {
  const root = globalThis.MemberAudit;
  let routeObserver = null;
  let lastObservedUrl = location.href;
  let routeTimer = null;

  function scheduleRouteCheck() {
    if (location.href === lastObservedUrl || routeTimer) return;
    routeTimer = setTimeout(() => {
      routeTimer = null;
      if (location.href === lastObservedUrl) return;
      lastObservedUrl = location.href;
      root.activityRecon.handlePageRouteChange().catch((error) => root.diagnostics.addError('SPA route handling', error));
    }, 150);
  }

  function initializeRouteObservation() {
    if (routeObserver || !document.documentElement) return Boolean(routeObserver);
    routeObserver = new MutationObserver(scheduleRouteCheck);
    routeObserver.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['content'] });
    addEventListener('popstate', scheduleRouteCheck);
    addEventListener('hashchange', scheduleRouteCheck);
    window.addEventListener('message', (event) => {
      if (event.source !== window || event.data?.source !== 'FBGA_PAGE_BRIDGE_V1') return;
      if (event.data?.type === 'route-change') scheduleRouteCheck();
      if (event.data?.type === 'bridge-ready') root.activityRecon.setInitializationStatus({ pageBridgeReady: true });
    });
    return true;
  }

  async function boot() {
    let context = null;
    try {
      if (!root.facebookRules.isAppropriatePage()) return;
      root.diagnostics.observePerformanceResources();
      // A diagnostic session owns its foreground member page before any
      // destructive/recon path. It can open only the neutral member menu.
      if (await root.removalControlDiagnosticDom.initDiagnosticPage()) return;
      // A persisted real-removal session owns its foreground member page.
      // It is checked before read-only recon so destructive and recon paths
      // cannot operate on the same page concurrently.
      if (await root.realRemovalDom.initActionPage()) return;
      context = await root.activityRecon.initContext();
      if (context.role === 'inspection') {
        root.ui.mountInspection();
        const observerInitialized = initializeRouteObservation();
        await new Promise((resolve) => setTimeout(resolve, 150));
        const bridgeReady = root.diagnostics.pageBridgeInitialized();
        root.activityRecon.setInitializationStatus({ pageBridgeReady: bridgeReady, domObserverInitialized: observerInitialized, panelInjected: Boolean(document.getElementById('fbga-panel')) });
        const route = root.facebookRules.groupScopedMemberRouteInfo(location.href);
        await root.activityRecon.logInitialization({
          url: root.facebookRules.sanitizedCurrentUrl(), routeClassification: context.routeClassification,
          groupId: route?.groupKey || null, memberId: route?.memberKey || null,
          sessionFound: Boolean(context.session), pageBridgeInitialized: bridgeReady,
          domObserverInitialized: observerInitialized, panelInjected: Boolean(document.getElementById('fbga-panel')),
          initializationError: context.error || (!bridgeReady ? 'Page bridge failed to initialize' : null)
        });
        if (context.error) return;
        if (context.session?.status === 'running') await root.activityRecon.runInspectionWorker(context.session);
        else root.activityRecon.setInitializationStatus({ stage: context.session?.stopReason || 'Inspection session is paused or complete. Click Continue Recon to inspect this route.', running: false, paused: true });
        return;
      }
      if (context.role === 'unsupported') return;
      await root.scanner.init();
      root.ui.mount();
    } catch (error) {
      if (context?.role === 'inspection') await root.activityRecon.failWorker(context.session, error).catch(() => {});
      root.diagnostics.addError('extension initialization', error);
      console.error('[Group Member Audit] Initialization failed:', error);
    }
  }
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if(message?.type==='MEMBERHELPER_PAGE_READY'){
      const route=root.facebookRules.groupScopedMemberRouteInfo(location.href);
      sendResponse({ready:true,contentScriptReadyAt:new Date().toISOString(),documentReadyState:document.readyState,bridgeReady:root.diagnostics.pageBridgeInitialized(),route});
      return false;
    }
    if (message?.type === 'TOGGLE_AUDIT_PANEL') root.ui.toggle();
    if (message?.type === 'ACTIVITY_INSPECTION_RESULT') {
      root.activityRecon.handleInspectionResult(message.payload).catch((error) => root.diagnostics.addError('inspection result handling', error));
    }
    if (message?.type === 'REAL_REMOVAL_PREFLIGHT_UPDATE') root.ui.renderRealPreflightUpdate(message.payload);
    if (message?.type === 'REAL_REMOVAL_ACTION_RESULT') root.ui.handleRealRemovalActionResult(message.payload);
    if(message?.type==='REAL_REMOVAL_RESUME_ONE_CLICK'){root.realRemovalDom.resumeOneClick().then((result)=>sendResponse({ok:true,result})).catch((error)=>sendResponse({ok:false,error:error.message}));return true;}
    if(message?.type==='REAL_REMOVAL_RECONCILE_UNCERTAIN_SESSION'){root.realRemovalDom.reconcileUncertainSessionEntry().then((result)=>sendResponse({ok:true,result})).catch((error)=>sendResponse({ok:false,error:error.message}));return true;}
    if(message?.type==='REAL_REMOVAL_RECONCILE_UNCERTAIN_SESSION'){root.realRemovalDom.reconcileUncertainSessionEntry().then((result)=>sendResponse({ok:true,result})).catch((error)=>sendResponse({ok:false,error:error.message}));return true;}
    if (message?.type === 'REAL_REMOVAL_SESSION_RELEASED') root.realRemovalDom.handleSessionReleased(message.payload);
    if (message?.type === 'PREPARE_AUDIT_RESET') {
      Promise.allSettled([
        root.scanner.prepareForReset(),
        root.activityRecon.pause('Preparing to clear local audit data'),
        root.removalControlDiagnosticDom.stopActiveSession('Preparing to clear local audit data'),
        root.realRemovalDom.stopActiveSession('Preparing to clear local audit data')
      ]).then(() => sendResponse({ ok: true }));
      return true;
    }
    if (message?.type === 'AUDIT_RESET_COMPLETE') {
      root.diagnostics.resetLocalState();
      root.scanner.resetLocalState(message.resetAt);
      root.activityRecon.resetLocalState();
      root.ui.resetLocalState();
      sendResponse({ ok: true });
    }
    return false;
  });
  boot();
})();
