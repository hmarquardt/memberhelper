'use strict';

// Pure bounded orchestration for recovering the designated action tab before
// any neutral or destructive Facebook control click. Callers provide the live
// discovery and Chrome-tab activation operations.
//
// Authoritative action-tab usability is defined by Chrome tab/window state
// (tab.active, window.focused, window.state) plus page visibilityState — never
// by document.hasFocus(). The extension Review UI / side panel / popup may
// legitimately hold keyboard focus while the designated Facebook action tab is
// active, in the focused browser window, visible, on the exact route, and
// responsive to the content script. document.hasFocus() is diagnostic
// telemetry only and is not an authorization condition.
(() => {
  const root = globalThis.MemberAudit = globalThis.MemberAudit || {};
  const MAX_ACTION_TAB_FOCUS_RECOVERY_ATTEMPTS = 2;
  const FOCUS_LOSS_REASON = 'Action tab lost foreground focus before the neutral menu click';
  const PAGE_NOT_VISIBLE_REASON = 'ACTION_PAGE_NOT_VISIBLE';
  const ACTION_TAB_FAILURES = Object.freeze({
    TAB_NOT_ACTIVE:'ACTION_TAB_NOT_ACTIVE', WINDOW_NOT_FOCUSED:'ACTION_WINDOW_NOT_FOCUSED',
    WINDOW_MINIMIZED:'ACTION_WINDOW_MINIMIZED', PAGE_NOT_VISIBLE:PAGE_NOT_VISIBLE_REASON,
    ROUTE_CHANGED:'ACTION_TAB_ROUTE_CHANGED', CONTENT_SCRIPT_UNAVAILABLE:'ACTION_CONTENT_SCRIPT_UNAVAILABLE'
  });
  const RECOVERABLE_REASONS = new Set([
    FOCUS_LOSS_REASON, 'ACTION_TAB_FOCUS_LOST', PAGE_NOT_VISIBLE_REASON,
    ACTION_TAB_FAILURES.TAB_NOT_ACTIVE, ACTION_TAB_FAILURES.WINDOW_NOT_FOCUSED, ACTION_TAB_FAILURES.WINDOW_MINIMIZED
  ]);
  const STAGES = Object.freeze({
    LOST:'ACTION_TAB_FOCUS_LOST', REACQUIRING:'REACQUIRING_ACTION_TAB',
    REVERIFYING:'REVERIFYING_ACTION_ROUTE', REDISCOVERING:'REDISCOVERING_TRIGGER'
  });

  const isFocusLoss = (discovery = {}) => RECOVERABLE_REASONS.has(discovery.failureReason);

  // The authoritative action-tab predicate. TAB_ACTIVE, WINDOW_FOCUSED and
  // PAGE_VISIBLE are required for guarded Facebook UI interaction;
  // DOCUMENT_HAS_KEYBOARD_FOCUS is recorded strictly as diagnostics. Null
  // inputs mean "not checked at this layer" and do not veto; only an
  // explicitly false authoritative signal fails.
  function evaluateActionTabState({ tab = null, window = null, visibilityState = null, documentHasFocus = null, exactRouteVerified = null, contentScriptReady = null } = {}) {
    const state = {
      tabExists: tab != null, tabActive: tab?.active === true,
      windowExists: window != null, windowFocused: window?.focused === true,
      windowMinimized: window?.state === 'minimized', windowState: window?.state || null,
      pageVisibilityState: visibilityState || null,
      pageVisible: visibilityState == null ? null : visibilityState === 'visible',
      documentHasFocus: documentHasFocus === true,
      exactRouteVerified: exactRouteVerified === true,
      contentScriptReady: contentScriptReady === true,
      actionable: false, failureReason: null
    };
    if (tab != null && !state.tabActive) state.failureReason = ACTION_TAB_FAILURES.TAB_NOT_ACTIVE;
    else if (window != null && state.windowMinimized) state.failureReason = ACTION_TAB_FAILURES.WINDOW_MINIMIZED;
    else if (window != null && !state.windowFocused) state.failureReason = ACTION_TAB_FAILURES.WINDOW_NOT_FOCUSED;
    else if (visibilityState != null && visibilityState !== 'visible') state.failureReason = ACTION_TAB_FAILURES.PAGE_NOT_VISIBLE;
    else if (exactRouteVerified === false) state.failureReason = ACTION_TAB_FAILURES.ROUTE_CHANGED;
    else if (contentScriptReady === false) state.failureReason = ACTION_TAB_FAILURES.CONTENT_SCRIPT_UNAVAILABLE;
    state.actionable = state.failureReason === null;
    return state;
  }
  function recoveryPolicy({ focusLost = false, destructiveActionStarted = false, destructiveClickAttempted = false } = {}) {
    if (!focusLost) return 'NO_RECOVERY_REQUIRED';
    return destructiveActionStarted || destructiveClickAttempted ? 'REACQUIRE_WITHOUT_REMOVE_RETRY' : 'REACQUIRE_AND_REDISCOVER';
  }

  async function discoverWithRecovery({ discover, ensureForeground, onStage = null, actionTabId = null, actionWindowId = null, maxAttempts = MAX_ACTION_TAB_FOCUS_RECOVERY_ATTEMPTS, now = () => new Date().toISOString() } = {}) {
    if (typeof discover !== 'function' || typeof ensureForeground !== 'function') throw new Error('FOCUS_RECOVERY_CALLBACKS_REQUIRED');
    const focusRecovery = {
      wasRequired:false, attempts:0, actionTabId, actionWindowId,
      focusLostAt:null, reacquireStartedAt:null, reacquiredAt:null,
      routeReverified:false, contentScriptReady:false, triggerRediscovered:false,
      tabActive:null, windowFocused:null, windowState:null,
      pageVisibilityState:null, pageVisible:null, documentHasFocus:null, actionable:null,
      result:'NOT_REQUIRED', failureReason:null, completedAt:null
    };
    const stage = async (value, detail = {}) => { if (typeof onStage === 'function') await onStage(value, { ...detail, focusRecovery:{ ...focusRecovery } }); };
    const syncPageTelemetry = (result = {}) => {
      const state = result.actionTabState;
      if (!state) return;
      focusRecovery.pageVisibilityState = state.pageVisibilityState ?? null;
      focusRecovery.pageVisible = state.pageVisible === true;
      focusRecovery.documentHasFocus = state.documentHasFocus === true;
      focusRecovery.actionable = state.actionable === true;
    };
    let discovery = await discover();
    syncPageTelemetry(discovery);
    while (isFocusLoss(discovery)) {
      focusRecovery.wasRequired = true;
      focusRecovery.focusLostAt ||= now();
      await stage(STAGES.LOST);
      if (focusRecovery.attempts >= maxAttempts) {
        focusRecovery.result='FAILED'; focusRecovery.failureReason='ACTION_TAB_FOCUS_RECOVERY_EXHAUSTED'; focusRecovery.completedAt=now();
        return { ...discovery, failureReason:focusRecovery.failureReason, focusRecovery };
      }
      focusRecovery.attempts += 1;
      focusRecovery.reacquireStartedAt = now();
      await stage(STAGES.REACQUIRING, { attempt:focusRecovery.attempts });
      let recovered;
      try { recovered = await ensureForeground({ attempt:focusRecovery.attempts }); }
      catch (error) { recovered = { ok:false, failureReason:error.message || 'ACTION_TAB_ACTIVATION_FAILED' }; }
      if (!recovered?.ok) {
        focusRecovery.result='FAILED'; focusRecovery.failureReason=recovered?.failureReason || 'ACTION_TAB_ACTIVATION_FAILED'; focusRecovery.completedAt=now();
        return { ...discovery, failureReason:focusRecovery.failureReason, focusRecovery };
      }
      focusRecovery.actionTabId = recovered.actionTabId ?? focusRecovery.actionTabId;
      focusRecovery.actionWindowId = recovered.actionWindowId ?? focusRecovery.actionWindowId;
      focusRecovery.reacquiredAt = recovered.reacquiredAt || now();
      focusRecovery.routeReverified = recovered.routeReverified === true;
      focusRecovery.contentScriptReady = recovered.contentScriptReady === true;
      focusRecovery.tabActive = recovered.tabActive !== false;
      focusRecovery.windowFocused = recovered.windowFocused !== false;
      focusRecovery.windowState = recovered.windowState || null;
      await stage(STAGES.REVERIFYING, { attempt:focusRecovery.attempts });
      if (!focusRecovery.routeReverified) {
        focusRecovery.result='FAILED'; focusRecovery.failureReason='ACTION_TAB_ROUTE_CHANGED'; focusRecovery.completedAt=now();
        return { ...discovery, failureReason:focusRecovery.failureReason, focusRecovery };
      }
      await stage(STAGES.REDISCOVERING, { attempt:focusRecovery.attempts });
      discovery = await discover();
      focusRecovery.triggerRediscovered = true;
      syncPageTelemetry(discovery);
    }
    if (focusRecovery.wasRequired) {
      focusRecovery.result='RECOVERED'; focusRecovery.failureReason=null; focusRecovery.completedAt=now();
      return { ...discovery, focusRecovery };
    }
    return { ...discovery, focusRecovery };
  }

  root.realRemovalFocus = { MAX_ACTION_TAB_FOCUS_RECOVERY_ATTEMPTS, FOCUS_LOSS_REASON, PAGE_NOT_VISIBLE_REASON, ACTION_TAB_FAILURES, RECOVERABLE_REASONS, STAGES, isFocusLoss, evaluateActionTabState, recoveryPolicy, discoverWithRecovery };
})();
