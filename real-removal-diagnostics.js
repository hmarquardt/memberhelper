'use strict';

// Bounded, null-safe normalization for failed real-removal diagnostics. The
// same model feeds Review UI details, clipboard output, and audit export.
(() => {
  const root = globalThis.MemberAudit = globalThis.MemberAudit || {};
  const MAX_CANDIDATES = 10;
  const FAILURE_RESULTS = new Set([
    'REAL_PREFLIGHT_ABORTED', 'REAL_REMOVE_FAILED', 'REAL_REMOVE_ABORTED',
    'REAL_REMOVE_UNVERIFIED', 'REAL_ACTION_STATE_UNCERTAIN', 'FACEBOOK_SAFETY_STOP',
    'MEMBER_ROUTE_TIMEOUT', 'CONTENT_SCRIPT_READY_TIMEOUT', 'BRIDGE_READY_TIMEOUT',
    'MEMBER_PAGE_RENDER_TIMEOUT', 'DOM_STABILITY_TIMEOUT',
    'REAL_PREFLIGHT_TRIGGER_NOT_FOUND', 'REAL_PREFLIGHT_TRIGGER_AMBIGUOUS',
    'REAL_PREFLIGHT_MENU_OPEN_FAILED', 'REAL_PREFLIGHT_MENU_CONTEXT_AMBIGUOUS',
    'REAL_PREFLIGHT_REMOVE_CONTROL_NOT_FOUND', 'REAL_PREFLIGHT_REMOVE_CONTROL_AMBIGUOUS',
    'REAL_PREFLIGHT_UNSAFE_OPTIONS_ONLY', 'REAL_PREFLIGHT_FACEBOOK_WARNING'
  ]);
  const time = (value) => { const parsed = Date.parse(value || ''); return Number.isFinite(parsed) ? parsed : 0; };
  const latest = (items = []) => [...items].sort((a, b) => time(b.completedAt || b.releasedAt || b.updatedAt || b.startedAt || b.createdAt) - time(a.completedAt || a.releasedAt || a.updatedAt || a.startedAt || a.createdAt))[0] || null;
  const memberMatches = (item, member) => Boolean(item && member && (
    item.memberKey === member.key ||
    (String(item.groupKey || '') === String(member.groupKey || '') && String(item.memberId || '') === String(member.memberId || ''))
  ));

  function candidate(value = {}) {
    const rejectionReasons = Array.isArray(value.rejectionReasons)
      ? value.rejectionReasons.slice(0, 12)
      : value.rejectionReason ? [value.rejectionReason] : [];
    return {
      index: value.index ?? null,
      text: value.text ?? value.label ?? null,
      label: value.label ?? value.text ?? null,
      ariaLabel: value.ariaLabel ?? null,
      title: value.title ?? null,
      role: value.role ?? null,
      ariaHasPopup: value.ariaHasPopup ?? value.hasPopup ?? null,
      visible: value.visible ?? null,
      enabled: value.enabled ?? null,
      semantic: value.semantic ?? value.neutralIntent ?? value.semanticIntent ?? null,
      semanticMatch: value.semanticMatch ?? null,
      memberContextMatch: value.memberContextMatch ?? null,
      memberContextSatisfied: value.memberContextSatisfied ?? null,
      memberContextBindingMethod: value.memberContextBindingMethod ?? null,
      groupContext: value.groupContext ?? value.groupContextMatch ?? null,
      boundingContext: value.boundingContext ?? value.boundingRegion ?? null,
      score: Number.isFinite(value.score) ? value.score : null,
      rejectionReasons
    };
  }

  function triggerInventory(triggerDiscovery) {
    if (!triggerDiscovery) return null;
    const values = triggerDiscovery.candidates || triggerDiscovery.topCandidates || [];
    return {
      candidateCount: triggerDiscovery.candidatesObserved ?? triggerDiscovery.candidateCount ?? values.length,
      plausibleCount: triggerDiscovery.plausibleCandidates ?? triggerDiscovery.plausibleCount ?? values.filter((item) => item.plausible).length,
      selectedCandidate: triggerDiscovery.selectedCandidate ? candidate(triggerDiscovery.selectedCandidate) : null,
      result: triggerDiscovery.result ?? null,
      topCandidates: values.slice(0, MAX_CANDIDATES).map(candidate)
    };
  }

  function readiness(value) {
    if (!value) return null;
    return {
      ready: value.ready ?? null,
      result: value.result ?? null,
      failureReason: value.failureReason ?? null,
      attempts: value.attempts ?? null,
      elapsedMs: value.elapsedMs ?? null,
      routeVerified: value.routeVerified ?? null,
      contentScriptReady: value.contentScriptReady ?? null,
      bridgeReady: value.bridgeReady ?? null,
      memberPageRendered: value.memberPageRendered ?? null,
      domStable: value.domStable ?? null,
      observedSignals: Array.isArray(value.observedSignals) ? value.observedSignals.slice(0, 20) : []
    };
  }

  function buildViewModel({ member = null, preflights = [], sessions = [], actions = [], workflows = [], extensionVersion = '1.7.2.7' } = {}) {
    const memberPreflights = preflights.filter((item) => memberMatches(item, member));
    const memberSessions = sessions.filter((item) => memberMatches(item, member));
    const memberActions = actions.filter((item) => memberMatches(item, member) && item.actionType === 'REMOVE_GROUP_MEMBER');
    const memberWorkflows = workflows.filter((item) => memberMatches(item, member));
    const attempts = [
      ...memberPreflights.map((record) => ({ kind: 'preflight', record })),
      ...memberSessions.map((record) => ({ kind: 'session', record })),
      ...memberActions.map((record) => ({ kind: 'action', record }))
    ];
    const latestAttempt = latest(attempts.map((entry) => ({ ...entry.record, _kind: entry.kind }))) || null;
    if (!latestAttempt) return null;

    const sessionId = latestAttempt._kind === 'session' ? (latestAttempt.sessionId || latestAttempt.id) : latestAttempt.sessionId || null;
    const preflightId = latestAttempt.preflightId || (latestAttempt._kind === 'preflight' ? latestAttempt.diagnosticId : null);
    const relatedSession = latestAttempt._kind === 'session' ? latestAttempt : latest(memberSessions.filter((item) =>
      (sessionId && (item.sessionId === sessionId || item.id === sessionId)) ||
      (preflightId && item.preflightId === preflightId) ||
      (latestAttempt.actionId && item.actionId === latestAttempt.actionId)
    ));
    const correlatedPreflightId = preflightId || relatedSession?.preflightId || (relatedSession?._kind === 'session' ? relatedSession.id : null);
    const relatedPreflight = latestAttempt._kind === 'preflight' ? latestAttempt : latest(memberPreflights.filter((item) =>
      correlatedPreflightId && (item.preflightId === correlatedPreflightId || item.diagnosticId === correlatedPreflightId)
    ));
    const relatedAction = latestAttempt._kind === 'action' ? latestAttempt : latest(memberActions.filter((item) =>
      latestAttempt.actionId && item.actionId === latestAttempt.actionId
    ));
    const workflow = latest(memberWorkflows);
    const source = relatedAction || relatedPreflight || latestAttempt;
    const rawReadiness = relatedPreflight?.readiness || relatedSession?.preflightReadiness || latestAttempt.readiness || null;
    const rawTrigger = relatedPreflight?.triggerDiscovery || relatedSession?.triggerDiscovery || latestAttempt.triggerDiscovery || null;
    const result = relatedAction?.result || relatedPreflight?.result || relatedSession?.preflightResult || latestAttempt.result || latestAttempt.status || null;
    const failureReason = relatedAction?.failureReason || relatedPreflight?.failureReason || relatedSession?.preflightFailureReason || latestAttempt.failureReason || latestAttempt.stopReason || null;
    const stage = relatedPreflight?.stage || relatedSession?.preflightStage || relatedSession?.previousStage || latestAttempt.stage || null;
    const release = relatedSession && (relatedSession.releaseReason || relatedSession.releasedAt || relatedSession.releaseAt) ? {
      reason: relatedSession.releaseReason || null,
      source: relatedSession.releaseSource || null,
      previousStage: relatedSession.previousStage || null,
      releasedAt: relatedSession.releasedAt || relatedSession.releaseAt || null
    } : null;
    const timings = {
      navigationStartedAt: rawReadiness?.navigationStartedAt || relatedSession?.navigationStartedAt || null,
      routeVerifiedAt: rawReadiness?.routeVerifiedAt || null,
      contentScriptReadyAt: rawReadiness?.contentScriptReadyAt || null,
      bridgeReadyAt: rawReadiness?.bridgeReadyAt || null,
      memberPageRenderedAt: rawReadiness?.memberPageRenderedAt || null,
      domStableAt: rawReadiness?.domStableAt || null,
      triggerDiscoveryStartedAt: rawReadiness?.triggerDiscoveryStartedAt || null,
      triggerDiscoveryCompletedAt: rawReadiness?.triggerDiscoveryCompletedAt || null,
      releasedAt: release?.releasedAt || null
    };
    const ids = {
      workflowId: workflow?.workflowId || workflow?.id || workflow?.key || null,
      preflightId: relatedPreflight?.preflightId || relatedPreflight?.diagnosticId || relatedSession?.preflightId || null,
      sessionId: relatedSession?.sessionId || relatedSession?.id || null,
      moderationActionId: relatedAction?.actionId || null,
      scanRunId: relatedSession?.scanRunId || null
    };
    const startedFlags=[relatedSession?.destructiveActionStarted,relatedAction?.destructiveActionStarted].filter((value)=>typeof value==='boolean');
    const attemptedFlags=[relatedSession?.destructiveClickAttempted,relatedPreflight?.destructiveClickAttempted,relatedAction?.destructiveClickAttempted].filter((value)=>typeof value==='boolean');
    const recordedIntent = relatedPreflight?.intent || relatedSession?.intent || null;
    const legacyIntent = !recordedIntent && relatedSession
      ? (relatedSession.autoExecute === true || relatedSession.interactionMode === 'ONE_CLICK_REVIEWED_REMOVE' ? 'EXPLICIT_REVIEW_REMOVE_BUTTON'
        : relatedSession.interactionMode === 'COMMISSIONING_PREFLIGHT' ? 'PREFLIGHT_ONLY' : null)
      : null;
    const intent = recordedIntent || legacyIntent;
    const recordedContinuation = relatedPreflight?.continuedToExecution === true || relatedSession?.continuedToExecution === true;
    return {
      version: extensionVersion,
      member: { groupKey: member?.groupKey || source?.groupKey || null, memberId: member?.memberId || source?.memberId || null, displayName: member?.displayName || source?.displayName || relatedSession?.displayName || null },
      result, stage,
      intent: intent || null,
      continuedToExecution: recordedContinuation || (intent === 'EXPLICIT_REVIEW_REMOVE_BUTTON' && Boolean(relatedAction)) || null,
      previousStage: release?.previousStage || relatedSession?.previousStage || null,
      failureReason,
      release,
      readiness: readiness(rawReadiness),
      timings,
      triggerInventory: triggerInventory(rawTrigger),
      focusRecovery: relatedPreflight?.focusRecovery || relatedSession?.focusRecovery || relatedSession?.actionFocusRecovery || relatedAction?.focusRecovery || null,
      ids,
      actionSafety: {
        destructiveActionStarted: startedFlags.length ? startedFlags.some(Boolean) : null,
        destructiveClickAttempted: attemptedFlags.length ? attemptedFlags.some(Boolean) : null,
        destructiveClickSentAt: relatedSession?.destructiveClickSentAt || relatedAction?.destructiveClickSentAt || null
      },
      membershipPresence: relatedPreflight?.membershipPresence || relatedAction?.membershipPresence || null,
      facebookConfirmation: relatedAction?.facebookConfirmation || relatedSession?.facebookConfirmationSurface || null,
      confirmationSource: relatedAction?.confirmationSource || relatedSession?.confirmationSource || relatedAction?.verification?.confirmationSource || null,
      extensionConfirmationClickSent: typeof relatedAction?.extensionConfirmationClickSent === 'boolean' ? relatedAction.extensionConfirmationClickSent : null,
      reconciliation: relatedAction?.reconciliation || relatedAction?.postActionReconciliation || relatedSession?.reconciliation || (member?.membershipStatus === 'REMOVED' || member?.membershipStatus === 'ABSENT' ? { membershipStatusAfter: member.membershipStatus, removalResult: member.removalStatus || null, removedAt: member.removedAt || null, reconciliationApplied: true, queueExcluded: true } : null),
      attemptAt: source?.completedAt || relatedSession?.releasedAt || source?.updatedAt || source?.startedAt || null,
      isFailure: FAILURE_RESULTS.has(result) || relatedPreflight?.allowed === false || Boolean(failureReason)
    };
  }

  function copyRecord(model) {
    if (!model) return null;
    return {
      version: model.version,
      member: model.member,
      result: model.result,
      stage: model.stage,
      intent: model.intent ?? null,
      continuedToExecution: model.continuedToExecution ?? null,
      failureReason: model.failureReason,
      release: model.release,
      readiness: model.readiness,
      timings: model.timings,
      triggerInventory: model.triggerInventory,
      focusRecovery: model.focusRecovery,
      actionSafety: model.actionSafety,
      membershipPresence: model.membershipPresence,
      facebookConfirmation: model.facebookConfirmation ?? null,
      confirmationSource: model.confirmationSource ?? null,
      extensionConfirmationClickSent: model.extensionConfirmationClickSent ?? null,
      reconciliation: model.reconciliation ?? null,
      ids: model.ids,
      attemptAt: model.attemptAt
    };
  }

  root.realRemovalDiagnostics = { MAX_CANDIDATES, FAILURE_RESULTS, buildViewModel, copyRecord };
})();
