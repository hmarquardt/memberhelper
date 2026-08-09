'use strict';

// Pure model for diagnostic-only inspection of Facebook member action menus.
// It deliberately has no DOM click or persistence capability.
(() => {
  const root = globalThis.MemberAudit = globalThis.MemberAudit || {};
  const MODE = 'REMOVAL_CONTROL_DIAGNOSTIC';
  const RESULTS = Object.freeze({
    SAFE_FOUND: 'DIAGNOSTIC_SAFE_REMOVE_CONTROL_FOUND',
    NOT_FOUND: 'DIAGNOSTIC_REMOVE_CONTROL_NOT_FOUND',
    AMBIGUOUS: 'DIAGNOSTIC_REMOVE_CONTROL_AMBIGUOUS',
    UNSAFE_ONLY: 'DIAGNOSTIC_UNSAFE_OPTIONS_ONLY',
    IDENTITY_MISMATCH: 'DIAGNOSTIC_IDENTITY_MISMATCH',
    MENU_NOT_FOUND: 'DIAGNOSTIC_MENU_NOT_FOUND',
    TRIGGER_NOT_FOUND: 'DIAGNOSTIC_MENU_TRIGGER_NOT_FOUND',
    TRIGGER_AMBIGUOUS: 'DIAGNOSTIC_MENU_TRIGGER_AMBIGUOUS',
    TRIGGER_FOUND: 'DIAGNOSTIC_MENU_TRIGGER_FOUND',
    MENU_OPENED: 'DIAGNOSTIC_MENU_OPENED',
    MENU_CONTEXT_AMBIGUOUS: 'DIAGNOSTIC_MENU_CONTEXT_AMBIGUOUS',
    MENU_OPEN_FAILED: 'DIAGNOSTIC_MENU_OPEN_FAILED',
    FACEBOOK_WARNING: 'DIAGNOSTIC_FACEBOOK_WARNING',
    ABORTED: 'DIAGNOSTIC_ABORTED'
  });
  const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim();
  const NEUTRAL_TRIGGER = /^(?:more(?: options)?|actions|member actions|manage(?: member)?|options|menu)$/i;
  function neutralSemantic(value) {
    const normalized = clean(value).toLocaleLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (/^(?:profile settings(?: see)? more options|see more profile settings options)$/.test(normalized)) return 'PROFILE_SETTINGS_MORE_OPTIONS';
    if (NEUTRAL_TRIGGER.test(clean(value))) return 'GENERIC_NEUTRAL_ACTION';
    return null;
  }
  function boundedHref(value) {
    if (!value) return null;
    try { const url = new URL(String(value), 'https://www.facebook.com/'); return `${url.origin}${url.pathname}`.slice(0, 300); }
    catch (_) { return null; }
  }

  function buildPreflight({ member, decision, observedIdentity = null, warningText = '' } = {}) {
    const blockingReasons = [];
    if (!member) blockingReasons.push('MEMBER_NOT_FOUND');
    if (!clean(member?.key)) blockingReasons.push('MEMBER_KEY_REQUIRED');
    if (!clean(member?.groupKey)) blockingReasons.push('GROUP_ID_REQUIRED');
    if (!clean(member?.memberId)) blockingReasons.push('MEMBER_ID_REQUIRED');
    let route = null;
    try {
      const url = new URL(member?.profileUrl || '', 'https://www.facebook.com/');
      const match = url.pathname.match(/^\/groups\/([^/]+)\/(?:user|member)\/([^/]+)\/?/i);
      if (/(^|\.)facebook\.com$/.test(url.hostname) && match) route = { groupKey: decodeURIComponent(match[1]), memberKey: decodeURIComponent(match[2]) };
    } catch (_) {}
    if (!route || route.groupKey !== String(member?.groupKey) || route.memberKey !== String(member?.memberId)) blockingReasons.push('CANONICAL_PROFILE_URL_REQUIRED');
    if (decision?.decision !== 'WOULD_REMOVE' || decision?.memberKey !== member?.key) blockingReasons.push('HUMAN_WOULD_REMOVE_REQUIRED');
    let identityVerified = null;
    if (observedIdentity) {
      identityVerified = Boolean(
        clean(member?.groupKey) && clean(member?.memberId) &&
        clean(observedIdentity.groupKey) === clean(member.groupKey) &&
        clean(observedIdentity.memberId) === clean(member.memberId)
      );
      if (!identityVerified) blockingReasons.push('DIAGNOSTIC_IDENTITY_MISMATCH');
    }
    const warningDetected = root.realRemoval?.WARNING?.test(clean(warningText)) === true;
    if (warningDetected) blockingReasons.push('DIAGNOSTIC_FACEBOOK_WARNING');
    return {
      mode: MODE, diagnosticOnly: true, destructiveClickAllowed: false,
      allowed: blockingReasons.length === 0, blockingReasons: [...new Set(blockingReasons)],
      expectedIdentity: member ? { memberKey: member.key, memberId: member.memberId, groupKey: member.groupKey, displayName: member.displayName, profileUrl: member.profileUrl } : null,
      observedIdentity, identityVerified, warningDetected, preflightAt: new Date().toISOString()
    };
  }

  function boundedControl(item = {}) {
    return {
      label: clean(item.controlLabel || item.label).slice(0, 240),
      ariaLabel: clean(item.ariaLabel).slice(0, 240) || null,
      role: clean(item.role).slice(0, 80) || null,
      normalizedLabel: clean(item.controlLabel || item.label).toLocaleLowerCase().slice(0, 240),
      semanticIntent: item.semanticIntent || 'UNSAFE_OR_AMBIGUOUS',
      allowlistMatch: item.allowlistMatch === true,
      denylistMatch: item.denylistMatch === true,
      denylistReasons: item.denylistMatch ? [item.rejectionReason || 'UNSAFE_DESTRUCTIVE_OPTION'] : [],
      memberContextMatch: item.memberIdentityMatch === true,
      groupContextMatch: item.groupIdentityMatch === true,
      menuContextVerified: item.memberIdentityMatch === true && item.groupIdentityMatch === true,
      allowed: item.allowed === true,
      rejectionReason: item.rejectionReason || null
    };
  }

  function evaluateControls(items = []) {
    const observedControls = items.map(boundedControl);
    const safe = observedControls.filter((item) => item.allowed && item.semanticIntent === 'REMOVE_MEMBER_FROM_GROUP');
    const destructive = observedControls.filter((item) => /remove|ban|block|suspend|mute|delete|report|restrict|decline/i.test(item.label));
    let result = RESULTS.NOT_FOUND;
    if (safe.length === 1) result = RESULTS.SAFE_FOUND;
    else if (safe.length > 1) result = RESULTS.AMBIGUOUS;
    else if (destructive.some((item) => item.denylistMatch)) result = RESULTS.UNSAFE_ONLY;
    return {
      result, observedControls,
      selectedCandidate: safe.length === 1 ? safe[0] : null,
      destructiveControlObserved: destructive.length > 0,
      destructiveClickAttempted: false, destructiveClickSucceeded: false,
      diagnosticOnly: true, destructiveClickAllowed: false
    };
  }

  function rankTriggerCandidates(items = [], limitOrOptions = 20, context = {}) {
    const options = typeof limitOrOptions === 'object' ? limitOrOptions : { ...context, limit: limitOrOptions };
    const limit = Number.isInteger(options.limit) ? options.limit : 20;
    const exactRouteContext = options.memberAnchorConfidence === 'HIGH' &&
      Array.isArray(options.memberAnchorReasons) && options.memberAnchorReasons.includes('EXACT_GROUP_MEMBER_ROUTE') &&
      options.routeIdentityVerified === true;
    const candidates = items.map((item, index) => {
      const label = clean(item.ariaLabel || item.title || item.text || item.label).slice(0, 240);
      const role = clean(item.role || item.tagName).toLocaleLowerCase();
      const hasPopup = clean(item.hasPopup).toLocaleLowerCase();
      const visible = item.visible === true;
      const enabled = item.enabled === true;
      const neutralIntent = neutralSemantic(label);
      const semanticMatch = Boolean(neutralIntent);
      const buttonSemantic = role === 'button' || clean(item.tagName).toLocaleLowerCase() === 'button';
      const popupSemantic = hasPopup === 'menu' || hasPopup === 'true';
      const memberContextMatch = item.memberContextMatch === true;
      const groupContextMatch = item.groupContextMatch === true;
      const routeFallback = neutralIntent === 'PROFILE_SETTINGS_MORE_OPTIONS' && exactRouteContext &&
        item.boundingRegion === 'MEMBER_PAGE' && groupContextMatch && buttonSemantic && hasPopup === 'menu';
      const memberContextSatisfied = memberContextMatch || routeFallback;
      const memberContextBindingMethod = memberContextMatch ? 'DOM_MEMBER_REGION' : routeFallback ? 'EXACT_GROUP_MEMBER_ROUTE_FALLBACK' : 'UNRESOLVED';
      const negativeRegion = ['GLOBAL_HEADER', 'NAVIGATION', 'CHAT', 'COMPOSER', 'POST'].includes(item.boundingRegion);
      const positiveSignals = [];
      const negativeSignals = [];
      let score = 0;
      if (visible) { score += 1; positiveSignals.push('VISIBLE'); } else negativeSignals.push('HIDDEN');
      if (enabled) { score += 1; positiveSignals.push('ENABLED'); } else negativeSignals.push('DISABLED');
      if (buttonSemantic) { score += 1; positiveSignals.push('BUTTON_SEMANTIC'); }
      if (popupSemantic) { score += 3; positiveSignals.push('MENU_POPUP'); }
      if (neutralIntent === 'PROFILE_SETTINGS_MORE_OPTIONS') { score += 4; positiveSignals.push('PROFILE_SETTINGS_MORE_OPTIONS_SEMANTIC'); }
      else if (semanticMatch) { score += 3; positiveSignals.push('NEUTRAL_ACTION_LABEL'); }
      if (memberContextMatch) { score += 5; positiveSignals.push('MEMBER_REGION_BOUND'); }
      if (item.nearMemberAnchor === true) { score += 2; positiveSignals.push('NEAR_MEMBER_IDENTITY'); }
      if (groupContextMatch) { score += 1; positiveSignals.push('GROUP_ROUTE_MATCH'); }
      if (exactRouteContext) { score += 3; positiveSignals.push('EXACT_MEMBER_ROUTE_CONTEXT'); }
      if (routeFallback) { score += 3; positiveSignals.push('ROUTE_AUTHORITATIVE_MEMBER_CONTEXT'); }
      if (negativeRegion) { score -= 8; negativeSignals.push(`UNRELATED_${item.boundingRegion}`); }
      const profilePopupValid = neutralIntent !== 'PROFILE_SETTINGS_MORE_OPTIONS' || hasPopup === 'menu';
      const profileRouteValid = neutralIntent !== 'PROFILE_SETTINGS_MORE_OPTIONS' || exactRouteContext;
      const profileRegionValid = neutralIntent !== 'PROFILE_SETTINGS_MORE_OPTIONS' || item.boundingRegion === 'MEMBER_PAGE';
      const profileButtonValid = neutralIntent !== 'PROFILE_SETTINGS_MORE_OPTIONS' || buttonSemantic;
      const eligible = visible && enabled && semanticMatch && memberContextSatisfied && groupContextMatch && profilePopupValid && profileRouteValid && profileRegionValid && profileButtonValid && !negativeRegion && (buttonSemantic || popupSemantic);
      const plausible = semanticMatch || popupSemantic;
      return {
        index, label, ariaLabel: clean(item.ariaLabel).slice(0, 240) || null,
        title: clean(item.title).slice(0, 240) || null, text: clean(item.text).slice(0, 240) || null,
        tagName: clean(item.tagName).slice(0, 40) || null, role: role || null,
        hasPopup: clean(item.hasPopup).slice(0, 40) || null,
        expanded: clean(item.expanded).slice(0, 20) || null,
        href: boundedHref(item.href),
        nearbyText: clean(item.nearbyText).slice(0, 240) || null,
        visible, enabled, neutralIntent, semanticMatch, memberContextMatch,
        originalMemberContextMatch: memberContextMatch, memberContextSatisfied, memberContextBindingMethod, groupContextMatch,
        boundingRegion: item.boundingRegion || 'UNKNOWN', contextDescription: clean(item.contextDescription).slice(0, 240) || null,
        positiveSignals, negativeSignals, score, plausible, eligible, accepted: false,
        rejectionReason: eligible ? null : !visible ? 'HIDDEN' : !enabled ? 'DISABLED' : !semanticMatch ? 'NEUTRAL_MENU_SEMANTIC_NOT_FOUND' : !groupContextMatch ? 'GROUP_CONTEXT_NOT_ESTABLISHED' : neutralIntent === 'PROFILE_SETTINGS_MORE_OPTIONS' && !profileRouteValid ? 'EXACT_MEMBER_ROUTE_CONTEXT_REQUIRED' : neutralIntent === 'PROFILE_SETTINGS_MORE_OPTIONS' && !profileRegionValid ? 'MEMBER_PAGE_REGION_REQUIRED' : neutralIntent === 'PROFILE_SETTINGS_MORE_OPTIONS' && !profileButtonValid ? 'BUTTON_SEMANTIC_REQUIRED' : neutralIntent === 'PROFILE_SETTINGS_MORE_OPTIONS' && hasPopup !== 'menu' ? 'POPUP_TYPE_NOT_MENU' : !memberContextSatisfied ? 'MEMBER_CONTEXT_NOT_ESTABLISHED' : negativeRegion ? `UNRELATED_${item.boundingRegion}` : 'CONTROL_SEMANTICS_INSUFFICIENT',
        node: item.node || null
      };
    });
    const eligible = candidates.filter((item) => item.eligible).sort((a, b) => b.score - a.score || a.index - b.index);
    let result = RESULTS.TRIGGER_NOT_FOUND;
    let selected = null;
    if (eligible.length) {
      const top = eligible[0];
      const tied = eligible.filter((item) => item.score === top.score);
      if (tied.length === 1) { result = RESULTS.TRIGGER_FOUND; selected = top; top.accepted = true; top.rejectionReason = null; }
      else result = RESULTS.TRIGGER_AMBIGUOUS;
    }
    const bounded = candidates.filter((item) => item.plausible || item.memberContextMatch)
      .sort((a, b) => b.score - a.score || a.index - b.index).slice(0, limit);
    return {
      result, candidatesObserved: candidates.length, plausibleCandidates: candidates.filter((item) => item.plausible).length,
      selectedCandidateIndex: selected?.index ?? null, selectedCandidate: selected, candidates: bounded,
      legacyResultCategory: result === RESULTS.TRIGGER_NOT_FOUND ? RESULTS.MENU_NOT_FOUND : null
    };
  }

  function verifyOpenedMenu({ beforeSurfaceCount = 0, newSurfaces = [], expandedChanged = false, ariaControlsMatch = false, focusContained = false } = {}) {
    const viable = newSurfaces.filter((item) => item.visible === true && Number(item.menuItemCount || 0) > 0);
    if (viable.length !== 1) return { result: viable.length > 1 ? RESULTS.MENU_CONTEXT_AMBIGUOUS : RESULTS.MENU_OPEN_FAILED, menuOpened: false, selectedSurfaceIndex: null, beforeSurfaceCount, newSurfaceCount: viable.length };
    const surface = viable[0];
    const tied = ariaControlsMatch || surface.ariaControlsMatch === true || expandedChanged || focusContained || surface.focusContained === true || surface.appearedAfterClick === true;
    if (!tied) return { result: RESULTS.MENU_CONTEXT_AMBIGUOUS, menuOpened: false, selectedSurfaceIndex: null, beforeSurfaceCount, newSurfaceCount: viable.length };
    return { result: RESULTS.MENU_OPENED, menuOpened: true, selectedSurfaceIndex: surface.index ?? 0, beforeSurfaceCount, newSurfaceCount: viable.length };
  }

  function boundedTriggerDiscovery(discovery = {}) {
    const strip = (item) => {
      if (!item) return null;
      const { node: _node, ...bounded } = item;
      return bounded;
    };
    return { ...discovery, selectedCandidate: strip(discovery.selectedCandidate), candidates: (discovery.candidates || []).map(strip) };
  }

  function assertNoDestructiveClick(context = {}) {
    if (context.diagnosticOnly === true || context.mode === MODE || context.destructiveClickAllowed !== true) {
      throw new Error('DESTRUCTIVE_CLICK_FORBIDDEN_IN_DIAGNOSTIC_MODE');
    }
    return true;
  }

  function resolveResult({ preflight = null, menuCandidateCount = null, menuOpenAttempted = false, menuOpened = false, evaluation = null } = {}) {
    if (preflight?.blockingReasons?.includes('DIAGNOSTIC_FACEBOOK_WARNING')) return RESULTS.FACEBOOK_WARNING;
    if (preflight?.blockingReasons?.includes('DIAGNOSTIC_IDENTITY_MISMATCH')) return RESULTS.IDENTITY_MISMATCH;
    if (preflight && !preflight.allowed) return RESULTS.ABORTED;
    if (menuCandidateCount !== 1) return RESULTS.MENU_NOT_FOUND;
    if (menuOpenAttempted && !menuOpened) return RESULTS.MENU_OPEN_FAILED;
    return evaluation?.result || RESULTS.ABORTED;
  }

  function buildRecord({ session = {}, member = null, preflight = null, evaluation = {}, readiness = null, menuControl = null, triggerDiscovery = null, menuDetection = null, menuOpenClickAttempted = false, menuOpened = false, result = null, failureReason = null, extensionVersion = '1.7.2.7', now = new Date().toISOString(), diagnosticId = null } = {}) {
    return {
      type: 'LIVE_REMOVAL_CONTROL_DIAGNOSTIC',
      diagnosticId: diagnosticId || `removal-control-diagnostic:${session.memberKey}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
      memberKey: session.memberKey, memberId: session.memberId, groupKey: session.groupKey,
      displayName: member?.displayName || session.displayName, profileUrl: member?.profileUrl || session.profileUrl,
      startedAt: session.startedAt || session.createdAt || now, completedAt: now,
      realRemovalEnabledAtInspection: session.realRemovalEnabledAtInspection === true,
      expectedIdentity: preflight?.expectedIdentity || null, observedIdentity: preflight?.observedIdentity || null,
      identityVerified: preflight?.identityVerified === true,
      diagnosticOnly: true, destructiveClickAllowed: false,
      menuOpenClickAttempted: menuOpenClickAttempted === true, menuOpened: menuOpened === true, menuControl,
      neutralMenuClickCount: menuOpenClickAttempted === true ? 1 : 0,
      readiness, triggerDiscovery, menuDetection,
      observedControls: evaluation.observedControls || [], selectedCandidate: evaluation.selectedCandidate || null,
      result: result || evaluation.result || RESULTS.ABORTED,
      destructiveControlObserved: evaluation.destructiveControlObserved === true,
      destructiveClickAttempted: false, destructiveClickSucceeded: false,
      failureReason, extensionVersion
    };
  }

  root.removalControlDiagnostic = { MODE, RESULTS, buildPreflight, boundedControl, evaluateControls, neutralSemantic, rankTriggerCandidates, boundedTriggerDiscovery, verifyOpenedMenu, assertNoDestructiveClick, resolveResult, buildRecord };
})();
