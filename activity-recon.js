'use strict';

// Secondary-tab reconnaissance controller and worker. This file contains no
// Facebook mutation, removal, ban, messaging, or state-changing implementation.
(() => {
  const root = globalThis.MemberAudit = globalThis.MemberAudit || {};
  const events = new EventTarget();
  const SESSION_PREFIX = 'activity-recon-session::';
  const ROUTE_WORDS = /activity|posts?|comments?|reactions?|likes?|contributions?|engagement|participation|moderation|recent/i;
  const FINAL_STATES = new Set(['ACTIVE_EVIDENCE_FOUND', 'INACTIVE_CANDIDATE', 'NO_ACTIVITY_EVIDENCE_YET', 'UNKNOWN_ACTIVITY']);
  let workerPromise = null;
  const state = {
    role: 'control', running: false, paused: false, stage: 'Ready for secondary-tab activity reconnaissance',
    currentMember: null, eligibleAwaiting: 0, inspectionTabId: null, session: null, lastResult: null,
    routeClassification: 'UNSUPPORTED', currentRoute: location.pathname, initializationError: null,
    pageBridgeReady: false, domObserverInitialized: false, panelInjected: false,
    reconCounts: { awaiting: 0, inspecting: 0, active: 0, inactive: 0, unknown: 0, errors: 0 }
  };

  function emit() { events.dispatchEvent(new CustomEvent('state', { detail: structuredClone(state) })); }
  function setStage(stage, extra = {}) { Object.assign(state, extra, { stage }); emit(); }
  function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
  function groupKey() { const group = root.scanner?.state?.().group || root.facebookRules.detectGroup(); return group?.id || group?.urlKey || null; }
  function sessionId(key) { return `${SESSION_PREFIX}${key}`; }
  function now() { return new Date().toISOString(); }
  function routePathForSession(value) { try { return new URL(value, location.origin).pathname; } catch (_) { return String(value || ''); } }
  function batchHasCapacity(session) {
    if (session.queueMode === 'single') return (session.processedInBatch || 0) < 1;
    return session.batchLimit === 'all' || (session.processedInBatch || 0) < Number(session.batchLimit || 0);
  }
  const TARGETED_REVISIT_FAILURES = new Set(['STORED_ACTIVITY_CARD_CONTEXT_UNAVAILABLE', 'STORED_ACTIVITY_CARD_CONTEXT_MISSING', 'STORED_REASSESSMENT_INSUFFICIENT', 'LIVE_TEXT_ONLY_AUTHORSHIP_REJECTED']);
  function storedRevisitFailureCode(member = {}) {
    if (TARGETED_REVISIT_FAILURES.has(member.revisitIntent?.failureCode)) return member.revisitIntent.failureCode;
    const dispatchFailure = member.activityRecon?.dispatch?.failureCode || member.activityInspection?.dispatch?.failureCode;
    if (TARGETED_REVISIT_FAILURES.has(dispatchFailure)) return dispatchFailure;
    const evidence = [
      ...(member.activityRecon?.positiveEvidence || []), ...(member.activityInspection?.evidence || []),
      ...(member.activityRecon?.inactivityAssessment?.normalizedPositiveEvidence || []), ...(member.activityInspection?.inactivityAssessment?.normalizedPositiveEvidence || [])
    ];
    const diagnostic = evidence.map((item) => item?.activityTimestampDiagnostics || item).find((item) => TARGETED_REVISIT_FAILURES.has(item?.failureCode));
    return diagnostic?.failureCode || null;
  }
  function hasPendingLiveRevisit(member = {}) {
    return member.revisitIntent?.required === true || member.activityRecon?.reassessmentNeedsFacebook === true || Boolean(storedRevisitFailureCode(member));
  }
  function dispatchModeForMember(member = {}) {
    if (hasPendingLiveRevisit(member) || member.activityReconState === 'AWAITING_ACTIVITY_RECON') return 'LIVE_RECON';
    return 'STORED_REASSESSMENT';
  }
  function dispatchReasonForMember(member = {}) {
    if (member.revisitIntent?.required === true) return member.revisitIntent.reason || 'TARGETED_REASSESSMENT_REVISIT';
    if (member.activityRecon?.reassessmentNeedsFacebook === true || storedRevisitFailureCode(member)) return 'TARGETED_REASSESSMENT_REVISIT';
    return member.activityReconState === 'AWAITING_ACTIVITY_RECON' ? 'NORMAL_RECON_QUEUE' : 'STORED_EVIDENCE_SUFFICIENT';
  }
  function queueItemForMember(member = {}) {
    return { ...member, dispatchMode: dispatchModeForMember(member), dispatchReason: dispatchReasonForMember(member) };
  }
  function isQueueEligibleMember(member = {}) {
    return member.eligibleForActivityReview === true && !FINAL_STATES.has(member.activityReconState) && member.activityReconState !== 'INSPECTION_ERROR' && member.activityReconState !== 'INSPECTING_ACTIVITY';
  }
  function markMemberProcessed(session, memberKey) {
    session.processedMemberKeys = Array.isArray(session.processedMemberKeys) ? session.processedMemberKeys : [];
    if (memberKey && session.processedMemberKeys.includes(memberKey)) return false;
    if (memberKey) session.processedMemberKeys.push(memberKey);
    session.processedInBatch = (session.processedInBatch || 0) + 1;
    return true;
  }

  async function getSession(key = groupKey()) { return key ? root.db.get('scanRuns', sessionId(key)) : null; }
  async function saveSession(session) {
    session.updatedAt = now();
    await root.db.put('scanRuns', session);
    state.session = session;
    state.inspectionTabId = session.inspectionTabId || null;
    emit();
    return session;
  }

  async function eligibleQueue() {
    const key = groupKey();
    const settings = root.scanner?.state?.().settings || await root.db.getSettings();
    const evaluationDate = root.classifier.shiftCalendarMonths(new Date(), 0);
    const eligibleMembers = (await root.db.getAll('members')).filter((member) =>
      member.groupKey === key && member.eligibilityRuleVersion === 3 &&
      member.minimumMembershipMonths === settings.gracePeriodMonths &&
      member.eligibilityEvaluationDate === evaluationDate && member.eligibleForActivityReview === true
    );
    const members = eligibleMembers.filter(isQueueEligibleMember).map(queueItemForMember).sort((a, b) => Number(b.dispatchReason === 'TARGETED_REASSESSMENT_REVISIT') - Number(a.dispatchReason === 'TARGETED_REASSESSMENT_REVISIT') || String(a.discoveryTimestamp || '').localeCompare(String(b.discoveryTimestamp || '')) || String(a.displayName).localeCompare(String(b.displayName)));
    state.eligibleAwaiting = members.length;
    state.reconCounts = {
      awaiting: members.length,
      inspecting: eligibleMembers.filter((member) => member.activityReconState === 'INSPECTING_ACTIVITY').length,
      active: eligibleMembers.filter((member) => member.activityReconState === 'ACTIVE_EVIDENCE_FOUND').length,
      inactive: eligibleMembers.filter((member) => member.activityReconState === 'INACTIVE_CANDIDATE').length,
      unknown: eligibleMembers.filter((member) => member.activityReconState === 'UNKNOWN_ACTIVITY' || member.activityReconState === 'NO_ACTIVITY_EVIDENCE_YET').length,
      errors: eligibleMembers.filter((member) => member.activityReconState === 'INSPECTION_ERROR').length
    };
    emit();
    return members;
  }

  function cleanSurface(surface, network) {
    const operationNames = [...new Set(network.flatMap((item) => item.operationNames || []))];
    const responseFieldNames = [...new Set(network.flatMap((item) => item.responseFieldNames || []))];
    const activityScalars = network.flatMap((item) => item.activityScalars || []).slice(0, 100);
    return {
      label: surface.label, route: surface.route, heading: surface.heading,
      headings: surface.headings, semanticControls: surface.semanticControls,
      candidateRoutes: surface.candidateRoutes, relevantVisibleText: surface.relevantVisibleText,
      sectionContexts: surface.sectionContexts || [],
      activityTypesObserved: surface.activityTypesObserved, activity: surface.activity,
      activityViewType: surface.activityViewType || null,
      logicalSurfaceIdentity: surface.logicalSurfaceIdentity || root.facebookRules.logicalSurfaceIdentity(surface),
      contentSignature: surface.contentSignature || root.facebookRules.surfaceContentSignature(surface, surface.activityViewType),
      paginationObserved: surface.paginationObserved, filterLabels: surface.filterLabels,
      activeFilterLabels: surface.activeFilterLabels || [],
      rangeIndicators: surface.rangeIndicators, emptyStateText: surface.emptyStateText,
      activityDateCandidates: surface.activityDateCandidates || [],
      liveAuthorshipDiagnostics: (surface.liveAuthorshipDiagnostics || []).slice(0, 40),
      activityCardBindingDiagnostics: (surface.activityCardBindingDiagnostics || []).slice(0, 12).map((item) => {
        const { originNode: _originNode, sourceNode: _sourceNode, cardNode: _cardNode, ...sanitized } = item || {};
        return sanitized;
      }),
      activityCards: (surface.activityCards || []).slice(0, 40).map((card) => {
        const { sourceNode: _sourceNode, cardNode: _cardNode, ...serializedCard } = card;
        return serializedCard;
      }),
      liveDomAvailable: surface.liveDomAvailable === true,
      scope: surface.scope, semantics: surface.semantics,
      controlInteraction: surface.controlInteraction || null,
      loadStatus: surface.loadStatus || 'success', identityMatch: surface.identityMatch !== false,
      groupMatch: surface.groupMatch !== false, domStability: surface.domStability || null,
      graphqlOperationsObserved: operationNames, responseFieldNames, activityScalars,
      observedAt: now()
    };
  }

  const POSITIVE_EVIDENCE_PATTERN = /^(?:MEMBER_ACTIVITY_SUMMARY|MEMBER_REACTION_ACTIVITY|AUTHORED_GROUP_POST|AUTHORED_GROUP_COMMENT|RECENT_GROUP_|STALE_GROUP_|UNDATED_GROUP_)/;
  function storedPositiveEvidence(member, classification = null) {
    const candidates = [
      ...(member.activityRecon?.positiveEvidence || []),
      ...(member.activityInspection?.evidence || []),
      ...(classification?.evidence || [])
    ].filter((item) => POSITIVE_EVIDENCE_PATTERN.test(item?.type || ''));
    const primary = candidates.filter(root.classifier.isPrimaryPositiveActivityEvidence);
    return root.facebookRules.dedupeEvidence(primary.length ? primary : candidates);
  }

  async function persistRecon(member, session, reconState, reason) {
    const completedAt = now();
    const settings = await root.db.getSettings();
    const inputPositiveEvidence = root.facebookRules.dedupeEvidence(session.positiveEvidence || []);
    const inactivityAssessment = root.classifier.inactivityAssessment(session.surfacesObserved || [], {
      positiveEvidence: inputPositiveEvidence, surfaceAttempts: session.surfaceAttempts || [], activityControlInteractions: session.activityControlInteractions || [],
      inactivityRecencyDays: settings.inactivityRecencyDays, materialError: reconState === 'INSPECTION_ERROR'
    });
    const positiveEvidence = inactivityAssessment.normalizedPositiveEvidence || inputPositiveEvidence;
    const classification = inactivityAssessment.classification;
    const effectiveReconState = classification === 'ACTIVE' ? 'ACTIVE_EVIDENCE_FOUND' : classification === 'INACTIVE_CANDIDATE' ? 'INACTIVE_CANDIDATE' : classification === 'ERROR' ? 'INSPECTION_ERROR' : reconState;
    const dispatch = { ...(session.dispatch || {}), requestedMode: session.requestedDispatchMode || session.dispatch?.requestedMode || 'LIVE_RECON', actualMode: session.actualDispatchMode || session.dispatch?.actualMode || 'LIVE_RECON', state: 'LIVE_RECON_COMPLETED', completedAt };
    const evidence = root.facebookRules.dedupeEvidence([...positiveEvidence, ...(inactivityAssessment.evidence || [])]);
    const activity = { posts: null, comments: null, reactions: null };
    for (const surface of session.surfacesObserved || []) {
      for (const field of Object.keys(activity)) if (Number.isFinite(surface.activity?.[field])) activity[field] = Math.max(activity[field] ?? 0, surface.activity[field]);
    }
    const activityInspection = {
      method: 'two_stage_activity_inactivity_assessment', timestamp: completedAt, completedAt,
      ...activity, classification, reason: inactivityAssessment.reason || reason, evidence,
      scope: 'EXPLICIT_WINDOWS_ONLY_UNLESS_FACEBOOK_STATES_COMPLETE', reconState: effectiveReconState,
      inactivityAssessment, dispatch
    };
    const activityRecon = {
      memberId: member.memberId || null, displayName: member.displayName,
      inspectionStartedAt: session.inspectionStartedAt, completedAt,
      timeToClassificationMs: Math.max(0, new Date(completedAt).getTime() - new Date(session.inspectionStartedAt).getTime()),
      profileRoute: session.currentProfileUrl, surfacesObserved: session.surfacesObserved || [],
      activityControlInteractions: session.activityControlInteractions || [],
      routesVisited: (session.routesVisited || []).map((url) => { try { return new URL(url).pathname; } catch (_) { return String(url); } }),
      contributionsVisited: (session.routesVisited || []).some((url) => /\/contributions\/?(?:[?#]|$)/i.test(url)),
      positiveEvidence,
      inactivityAssessment,
      dispatch,
      graphqlOperationsObserved: [...new Set((session.surfacesObserved || []).flatMap((item) => item.graphqlOperationsObserved || []))],
      finalReconState: effectiveReconState, finalClassification: classification, reason: inactivityAssessment.reason || reason
    };
    const resolvedIntent = member.revisitIntent?.required && dispatch.actualMode === 'LIVE_RECON'
      ? { ...member.revisitIntent, required: false, state: 'LIVE_RECON_COMPLETED', resolvedAt: completedAt, outcome: classification }
      : member.revisitIntent;
    await root.db.put('members', { ...member, profileUrl: root.facebookRules.normalizeProfileUrl(member.profileUrl), activity, activityInspection, activityRecon, activityReconState: effectiveReconState, activityInspectionStatus: 'COMPLETE', ...(resolvedIntent ? { revisitIntent: resolvedIntent } : {}) });
    await root.db.put('classifications', {
      key: member.key, memberKey: member.key, groupKey: member.groupKey, displayName: member.displayName,
      classification, method: activityInspection.method, reason: inactivityAssessment.reason || reason, evidence,
      inactivityScore: inactivityAssessment.inactivityScore, inactivityConfidence: inactivityAssessment.confidence,
      inactivityRecencyDays: settings.inactivityRecencyDays, recencyAssessment: inactivityAssessment.recencyAssessment,
      minimumCoverageMet: inactivityAssessment.minimumCoverageMet, inactivityAssessment,
      eligibleForActivityReview: true, eligibilityReason: member.eligibilityReason,
      minimumMembershipMonths: member.minimumMembershipMonths, eligibleDate: member.eligibleDate,
      membershipAgeMonths: member.membershipAgeMonths, membershipAgeMonthsApprox: member.membershipAgeMonthsApprox ?? null,
      joinDateEvaluated: member.joinDate || null, joinDateConfidenceEvaluated: member.joinDateConfidence || null,
      joinDateRawEvaluated: member.joinDateRaw || null, joinDatePrecisionEvaluated: member.joinDatePrecision || null,
      joinParserRuleEvaluated: member.joinParserRule || null, groupRoleEvaluated: member.groupRole || null,
      activityEvidenceFingerprint: JSON.stringify(activity), eligibilityRuleVersion: 3, activityInspected: true,
      activityInspectionMethod: activityInspection.method, eligibilityEvaluatedAt: member.eligibilityEvaluatedAt,
      eligibilityEvaluationDate: root.classifier.shiftCalendarMonths(new Date(), 0), inspectedAt: completedAt,
      sourcePage: session.currentProfileUrl
    });
    const manualDecision = await root.db.get('manualDecisions', member.key);
    const conflict = root.classifier.manualDecisionConflict(classification, manualDecision);
    if (conflict) await root.db.put('manualDecisions', { ...manualDecision, conflict: { ...conflict, detectedAt: completedAt }, updatedAt: completedAt });
    await root.db.put('diagnostics', { at: completedAt, severity: 'activity_recon', inspection: activityRecon });
    return { classification, reconState: effectiveReconState, assessment: inactivityAssessment };
  }

  function candidateRouteUrls(surface, session) {
    const base = root.facebookRules.groupScopedMemberRouteInfo(session.currentProfileUrl);
    if (!base) return [];
    return (surface.candidateRoutes || []).filter((route) => ROUTE_WORDS.test(`${route.label} ${route.route}`)).sort((a, b) => Number(/contributions/i.test(`${a.label} ${a.route}`)) - Number(/contributions/i.test(`${b.label} ${b.route}`))).map((route) => {
      try { return new URL(route.route, location.origin).toString(); } catch (_) { return null; }
    }).filter(Boolean).filter((url) => {
      const info = root.facebookRules.groupScopedMemberRouteInfo(url);
      return info && info.groupKey === base.groupKey && info.memberKey === base.memberKey;
    });
  }

  async function notifyControl(session, payload) {
    if (!Number.isInteger(session.controlTabId)) return;
    await chrome.runtime.sendMessage({ type: 'FORWARD_INSPECTION_RESULT', controlTabId: session.controlTabId, payload }).catch(() => {});
  }

  async function finishWorker(member, session, reconState, reason) {
    const outcome = await persistRecon(member, session, reconState, reason);
    session.status = 'member_complete';
    session.finalReconState = outcome.reconState;
    session.stopReason = outcome.assessment.reason || reason;
    session.completedAt = now();
    await saveSession(session);
    const label = outcome.reconState === 'ACTIVE_EVIDENCE_FOUND' ? 'Positive activity found' : outcome.reconState === 'INACTIVE_CANDIDATE' ? 'Inactive candidate assessment complete' :
      outcome.reconState === 'INSPECTION_ERROR' ? 'Paused / Error' : 'No conclusive activity evidence';
    setStage(`${label}: ${session.stopReason}`, { running: false, paused: outcome.reconState !== 'ACTIVE_EVIDENCE_FOUND' });
    await notifyControl(session, { sessionId: session.id, memberKey: member.key, reconState: outcome.reconState, classification: outcome.classification, reason: session.stopReason });
  }

  function serializableControl(candidate) {
    const { node: _node, ...record } = candidate;
    return record;
  }

  function interactionKey(record) {
    return `${record.activityType || 'UNKNOWN'}|${record.label || ''}|${record.domContext || ''}|${record.currentRoute || ''}`;
  }

  function storeControlInteraction(session, record) {
    const key = interactionKey(record);
    session.activityControlInteractions = [...(session.activityControlInteractions || []).filter((item) => interactionKey(item) !== key), { ...record, interactionKey: key }];
  }

  function mergeObservedSurface(session, surface) {
    const logicalId = surface.logicalSurfaceIdentity || root.facebookRules.logicalSurfaceIdentity(surface);
    surface.logicalSurfaceIdentity = logicalId;
    session.surfacesObserved = [...(session.surfacesObserved || []).filter((item) => (item.logicalSurfaceIdentity || root.facebookRules.logicalSurfaceIdentity(item)) !== logicalId), surface];
  }

  async function navigateBackToCanonical(session, message) {
    session.currentRoute = session.currentProfileUrl;
    session.routeNavigationStartedAt = now();
    await saveSession(session);
    setStage(message);
    const settings = await root.db.getSettings();
    await delay(settings.reconNavigationDelayMs);
    const latest = await getSession(session.groupKey);
    if (latest?.status === 'paused') { setStage(`Paused: ${latest.stopReason || 'Paused by administrator'}`, { running: false, paused: true }); return; }
    const response = await chrome.runtime.sendMessage({ type: 'NAVIGATE_INSPECTION_TAB', tabId: session.inspectionTabId, url: session.currentProfileUrl, active: false, forceReload: true });
    if (!response?.ok) throw new Error(response?.error || 'Could not return to canonical member profile');
  }

  async function activateNextActivityControl(session, member, rawSurface) {
    const route = root.facebookRules.groupScopedMemberRouteInfo(location.href);
    if (!route || route.subroute || session.activeControlInteraction) return false;
    const group = { id: session.groupKey, urlKey: session.groupKey, name: session.currentGroupName || null };
    const candidates = root.facebookRules.findMemberActivityControls(member, group);
    for (const candidate of candidates) {
      const plain = {
        ...serializableControl(candidate), safeToClick: candidate.safeToClick === true,
        clickAttempted: false, clickSucceeded: false, discoveredAt: now()
      };
      if (!(session.activityControlInteractions || []).some((item) => interactionKey(item) === interactionKey(plain) && item.clickAttempted)) storeControlInteraction(session, plain);
    }
    const completed = new Set(session.controlTypesCompleted || []);
    const candidate = candidates.find((item) => item.activityType === 'COMMENTS' && item.safeToClick && !completed.has('COMMENTS')) ||
      candidates.find((item) => item.activityType === 'POSTS' && item.safeToClick && !completed.has('POSTS'));
    if (!candidate) { await saveSession(session); return false; }
    const beforeSignature = root.facebookRules.surfaceContentSignature(rawSurface, candidate.activityType);
    const interaction = {
      ...serializableControl(candidate), safeToClick: true, clickAttempted: false, clickSucceeded: false,
      beforeRoute: location.pathname, beforeContentSignature: beforeSignature,
      beforeActiveFilterLabels: rawSurface.activeFilterLabels || [], startedAt: now(), status: 'waiting_for_delay'
    };
    storeControlInteraction(session, interaction);
    session.activeControlInteraction = interaction;
    session.surfaceAttempts = [...(session.surfaceAttempts || []), { route: location.pathname, activityType: candidate.activityType, status: 'pending', reason: 'Member-scoped activity control awaiting activation' }];
    await saveSession(session);
    setStage(`Preparing safe read-only ${candidate.activityType === 'COMMENTS' ? 'Comments' : 'Posts'} activity control…`);
    const settings = await root.db.getSettings();
    await delay(settings.reconNavigationDelayMs);
    const latest = await getSession(session.groupKey);
    if (latest?.status === 'paused') { setStage(`Paused: ${latest.stopReason || 'Paused by administrator'}`, { running: false, paused: true }); return true; }
    const refreshed = root.facebookRules.findMemberActivityControls(member, group).filter((item) => item.activityType === candidate.activityType && item.safeToClick);
    const safetyStop = root.facebookRules.detectInspectionSafetyStop();
    if (safetyStop || refreshed.length !== 1) {
      const reason = safetyStop || `Safe ${candidate.activityType} control became ambiguous before activation`;
      Object.assign(interaction, { status: 'not_clicked', safeToClick: false, safeDecisionReason: reason, completedAt: now() });
      storeControlInteraction(session, interaction);
      session.activeControlInteraction = null;
      session.controlTypesCompleted = [...new Set([...(session.controlTypesCompleted || []), candidate.activityType])];
      await saveSession(session);
      return false;
    }
    Object.assign(interaction, { clickAttempted: true, clickSucceeded: null, clickedAt: now(), status: 'clicked_waiting_for_result' });
    storeControlInteraction(session, interaction);
    session.activeControlInteraction = interaction;
    await saveSession(session);
    // SAFETY: the target is the unique Posts/Comments control already proven to
    // be inside the current member's activity summary and outside the denylist.
    try {
      refreshed[0].node.click();
    } catch (error) {
      Object.assign(interaction, { clickSucceeded: false, status: 'click_failed', completedAt: now(), error: String(error?.message || error).slice(0, 300) });
      storeControlInteraction(session, interaction);
      session.activeControlInteraction = null;
      session.controlTypesCompleted = [...new Set([...(session.controlTypesCompleted || []), candidate.activityType])];
      session.surfaceAttempts = [...(session.surfaceAttempts || []).filter((item) => !(item.activityType === candidate.activityType && item.status === 'pending')), { route: location.pathname, activityType: candidate.activityType, status: 'failed', reason: 'Safe activity control activation threw an error' }];
      await saveSession(session);
      return false;
    }
    Object.assign(interaction, { clickSucceeded: true, status: 'clicked_waiting_for_result' });
    storeControlInteraction(session, interaction);
    session.activeControlInteraction = interaction;
    await saveSession(session);
    await root.facebookRules.waitForDomStability({ quietMs: 1200, timeoutMs: 15000 });
    return runInspectionWorkerCore(session).then(() => true);
  }

  async function runInspectionWorkerCore(session) {
    state.role = 'inspection';
    state.running = true;
    state.currentMember = { key: session.currentMemberKey, displayName: session.currentDisplayName, profileUrl: session.currentProfileUrl };
    const requestedDispatchMode = session.requestedDispatchMode || session.dispatch?.requestedMode || 'LIVE_RECON';
    if (requestedDispatchMode !== 'LIVE_RECON') {
      const mismatch = { requestedMode: requestedDispatchMode, actualMode: 'STORED_REASSESSMENT', failureCode: 'DISPATCH_MODE_MISMATCH', reason: 'Inspection worker received a non-live dispatch request' };
      session.dispatch = { ...(session.dispatch || {}), ...mismatch, state: 'DISPATCH_MODE_MISMATCH', diagnosedAt: now() };
      session.status = 'paused';
      session.stopReason = 'DISPATCH_MODE_MISMATCH: live revisit was not entered';
      await saveSession(session);
      await root.db.put('diagnostics', { at: now(), severity: 'dispatch_mismatch', memberKey: session.currentMemberKey, dispatch: mismatch });
      const mismatchMember = await root.db.get('members', session.currentMemberKey);
      if (mismatchMember) await root.db.put('members', { ...mismatchMember, activityReconState: 'AWAITING_ACTIVITY_RECON', revisitIntent: { ...(mismatchMember.revisitIntent || {}), required: true, mode: 'LIVE_RECON', state: 'REVISIT_REQUIRED', reason: 'DISPATCH_MODE_MISMATCH', lastFailureAt: now() } });
      setStage('Dispatch mismatch detected; member remains queued for live revisit', { running: false, paused: true });
      return;
    }
    const liveStartedAt = now();
    session.requestedDispatchMode = 'LIVE_RECON';
    session.actualDispatchMode = 'LIVE_RECON';
    session.dispatch = { ...(session.dispatch || {}), requestedMode: 'LIVE_RECON', actualMode: 'LIVE_RECON', state: 'LIVE_RECON_STARTED', startedAt: liveStartedAt };
    const liveMember = await root.db.get('members', session.currentMemberKey);
    if (liveMember?.revisitIntent?.required) await root.db.put('members', { ...liveMember, revisitIntent: { ...liveMember.revisitIntent, state: 'LIVE_RECON_STARTED', startedAt: liveStartedAt } });
    await saveSession(session);
    setStage(session.dispatch.source === 'TARGETED_REASSESSMENT_REVISIT' ? 'Live revisit in progress…' : 'Waiting for Facebook SPA/DOM stability…');
    const domStability = await root.facebookRules.waitForDomStability({ quietMs: 1200, timeoutMs: 15000 });
    const persistedSession = await getSession(session.groupKey);
    if (persistedSession?.status === 'paused') {
      setStage(`Paused: ${persistedSession.stopReason || 'Paused by administrator'}`, { running: false, paused: true });
      return;
    }
    const safetyStop = root.facebookRules.detectInspectionSafetyStop();
    const member = await root.db.get('members', session.currentMemberKey);
    if (!member) throw new Error('Inspection member record is missing');
    if (safetyStop) {
      await root.db.put('members', { ...member, activityReconState: 'PAUSED' });
      session.status = 'paused'; session.stopReason = safetyStop;
      await saveSession(session); await notifyControl(session, { sessionId: session.id, memberKey: member.key, reconState: 'PAUSED', reason: safetyStop });
      setStage(`Paused: ${safetyStop}`, { running: false, paused: true }); return;
    }
    const current = root.facebookRules.groupScopedMemberRouteInfo(location.href);
    const expected = root.facebookRules.groupScopedMemberRouteInfo(session.currentProfileUrl);
    if (!current || !expected || current.groupKey !== expected.groupKey || current.memberKey !== expected.memberKey) {
      const reason = 'Inspection tab navigated outside the expected group-scoped member identity';
      await finishWorker(member, session, 'INSPECTION_ERROR', reason); return;
    }
    setStage('Inspecting rendered activity-related surfaces…');
    const rawSurface = root.facebookRules.inspectGroupMemberSurface(member);
    const pendingControl = session.activeControlInteraction?.status === 'clicked_waiting_for_result' ? session.activeControlInteraction : null;
    rawSurface.loadStatus = 'success'; rawSurface.identityMatch = true; rawSurface.groupMatch = true; rawSurface.domStability = domStability;
    if (pendingControl) {
      const resultingSignature = root.facebookRules.surfaceContentSignature(rawSurface, pendingControl.activityType);
      const activeFilterMatch = (rawSurface.activeFilterLabels || []).some((label) => new RegExp(pendingControl.activityType === 'COMMENTS' ? 'comments?' : 'posts?', 'i').test(label));
      const routeChanged = location.pathname !== pendingControl.beforeRoute;
      const contentChanged = resultingSignature !== pendingControl.beforeContentSignature;
      const memberIdentityConfirmed = current.memberKey === expected.memberKey && pendingControl.identityMatch === true;
      const groupConfirmed = current.groupKey === expected.groupKey && pendingControl.groupMatch === true;
      const meaningfulViewChange = routeChanged || contentChanged || activeFilterMatch;
      const validSurface = memberIdentityConfirmed && groupConfirmed && pendingControl.contextBound === true && meaningfulViewChange;
      const windowMatch = `${(rawSurface.rangeIndicators || []).join(' ')} ${(rawSurface.sectionContexts || []).map((item) => item.text).join(' ')}`.match(/(?:last|past)\s+(\d+)\s+days?/i);
      Object.assign(rawSurface, {
        label: pendingControl.activityType === 'COMMENTS' ? 'Comments' : 'Group Posts',
        activityViewType: pendingControl.activityType,
        contentSignature: resultingSignature,
        logicalSurfaceIdentity: `${pendingControl.activityType}|${resultingSignature}`,
        loadStatus: validSurface ? 'success' : 'ambiguous',
        identityMatch: memberIdentityConfirmed,
        groupMatch: groupConfirmed,
        explicitWindowDays: windowMatch ? Number(windowMatch[1]) : null,
        controlInteraction: { interactionKey: interactionKey(pendingControl), activityType: pendingControl.activityType }
      });
      const completedInteraction = {
        ...pendingControl, status: validSurface ? 'observed' : 'ambiguous_result', completedAt: now(),
        clickSucceeded: meaningfulViewChange || pendingControl.clickSucceeded === true,
        resultingRoute: location.pathname, resultingActiveFilter: rawSurface.activeFilterLabels || [],
        resultingHeadings: rawSurface.headings || [], relevantVisibleText: rawSurface.relevantVisibleText || [],
        explicitWindowDays: rawSurface.explicitWindowDays, emptyState: rawSurface.emptyStateText || null,
        paginationObserved: Boolean(rawSurface.paginationObserved), memberIdentityConfirmed, groupConfirmed,
        routeChanged, contentChanged, meaningfulViewChange,
        semanticAmbiguity: rawSurface.scope?.scope !== 'group_wide_lifetime',
        logicalSurfaceIdentity: rawSurface.logicalSurfaceIdentity,
        resultAcceptedAsCoverage: validSurface
      };
      storeControlInteraction(session, completedInteraction);
      session.activeControlInteraction = null;
      session.controlTypesCompleted = [...new Set([...(session.controlTypesCompleted || []), pendingControl.activityType])];
      session.surfaceAttempts = [...(session.surfaceAttempts || []).filter((item) => !(item.activityType === pendingControl.activityType && item.status === 'pending')), {
        route: location.pathname, activityType: pendingControl.activityType, status: validSurface ? 'success' : 'ambiguous',
        reason: validSurface ? 'Member-scoped activity control produced a distinct rendered view' : 'Activity control result did not confirm a distinct same-member/same-group view'
      }];
    }
    const network = root.diagnostics.getNetworkEventsSince(session.routeNavigationStartedAt || session.inspectionStartedAt);
    const surface = cleanSurface(rawSurface, network);
    const evaluatedPositive = root.facebookRules.evaluatePositiveActivityEvidence(rawSurface, member, {
      id: session.groupKey, urlKey: session.groupKey, name: session.currentGroupName || null
    });
    const positive = pendingControl && rawSurface.loadStatus !== 'success' ? {
      evidence: [], candidates: evaluatedPositive.candidates.map((candidate) => ({ ...candidate, accepted: false, evidenceType: null, reason: 'Clicked activity view did not pass same-member, same-group, and meaningful-change validation' }))
    } : evaluatedPositive;
    surface.positiveEvidenceCandidates = positive.candidates;
    surface.liveAuthorshipDiagnostics = evaluatedPositive.diagnostics || [];
    if (pendingControl) {
      const recorded = (session.activityControlInteractions || []).find((item) => interactionKey(item) === interactionKey(pendingControl));
      if (recorded) storeControlInteraction(session, {
        ...recorded, positiveEvidenceCandidates: positive.candidates,
        acceptedEvidence: positive.evidence,
        rejectedEvidence: positive.candidates.filter((candidate) => !candidate.accepted)
      });
    }
    mergeObservedSurface(session, surface);
    if (!pendingControl) session.surfaceAttempts = [...(session.surfaceAttempts || []).filter((item) => item.route !== surface.route || item.activityType), { route: surface.route, status: domStability.reason === 'stability_timeout' ? 'timeout' : 'success', reason: domStability.reason }];
    session.routesVisited = [...new Set([...(session.routesVisited || []), location.href.split(/[?#]/)[0]])];
    session.positiveEvidence = root.facebookRules.dedupeEvidence([...(session.positiveEvidence || []), ...positive.evidence]);
    setStage(`Activity surface detected: ${surface.heading || surface.label || location.pathname}`);
    if (session.positiveEvidence.length) {
      const settings = await root.db.getSettings();
      const provisional = root.classifier.inactivityAssessment(session.surfacesObserved || [], {
        positiveEvidence: session.positiveEvidence, surfaceAttempts: session.surfaceAttempts || [],
        activityControlInteractions: session.activityControlInteractions || [], inactivityRecencyDays: settings.inactivityRecencyDays
      });
      if (provisional.classification === 'ACTIVE') {
        await finishWorker(member, session, 'ACTIVE_EVIDENCE_FOUND', `Recent group participation was observed within the ${settings.inactivityRecencyDays}-day policy window`); return;
      }
      setStage(provisional.recencyAssessment?.undatedPositiveActivityFound
        ? 'Authored activity found, but its recency is unresolved; continuing safe coverage inspection…'
        : 'Historical activity found outside the recency window; continuing inactivity assessment…');
    }
    if (pendingControl) {
      await navigateBackToCanonical(session, `Finished ${pendingControl.activityType === 'COMMENTS' ? 'Comments' : 'Posts'} coverage; returning to member profile…`);
      return;
    }
    if (await activateNextActivityControl(session, member, rawSurface)) return;
    const discovered = candidateRouteUrls(rawSurface, session);
    const visitedPaths = new Set((session.routesVisited || []).map((url) => { try { return new URL(url).pathname; } catch (_) { return url; } }));
    session.routesPending = [...new Set([...(session.routesPending || []), ...discovered])].filter((url) => !visitedPaths.has(new URL(url).pathname)).slice(0, 10);
    if (session.routesPending.length) {
      const nextUrl = session.routesPending.shift();
      session.currentRoute = nextUrl;
      session.routeNavigationStartedAt = now();
      session.surfaceAttempts = [...(session.surfaceAttempts || []).filter((item) => item.route !== new URL(nextUrl).pathname), { route: new URL(nextUrl).pathname, status: 'pending', reason: null }];
      await saveSession(session);
      setStage(`Observed read-only route; navigating after safety delay: ${new URL(nextUrl).pathname}`);
      const settings = await root.db.getSettings();
      await delay(settings.reconNavigationDelayMs);
      const latest = await getSession(session.groupKey);
      if (latest?.status === 'paused') { setStage(`Paused: ${latest.stopReason || 'Paused by administrator'}`, { running: false, paused: true }); return; }
      const response = await chrome.runtime.sendMessage({ type: 'NAVIGATE_INSPECTION_TAB', tabId: session.inspectionTabId, url: nextUrl, active: false });
      if (!response?.ok) throw new Error(response?.error || 'Inspection route navigation failed');
      return;
    }
    const empty = (session.surfacesObserved || []).some((item) => item.emptyStateText);
    await finishWorker(member, session, empty ? 'NO_ACTIVITY_EVIDENCE_YET' : 'UNKNOWN_ACTIVITY', empty
      ? 'An empty or no-activity surface was observed, but Facebook did not establish complete participation coverage'
      : 'No explicit positive evidence was found and observed surfaces did not establish complete participation coverage');
  }

  function runInspectionWorker(session) {
    if (workerPromise) return workerPromise;
    workerPromise = runInspectionWorkerCore(session).finally(() => { workerPromise = null; });
    return workerPromise;
  }

  async function selectNext(session) {
    let queue = await eligibleQueue();
    if (session.batchLimit === 'all' && Array.isArray(session.batchMemberKeys)) {
      const selectedAtStart = new Set(session.batchMemberKeys);
      queue = queue.filter((member) => selectedAtStart.has(member.key));
    }
    const queueItem = queue[0];
    const member = queueItem;
    if (!member) { session.status = 'complete'; await saveSession(session); setStage('No eligible members await reconnaissance', { running: false }); return; }
    const group = root.scanner.state().group;
    const url = root.facebookRules.canonicalMemberUrl(member, group);
    if (!url) throw new Error('Could not construct a group-scoped Facebook member URL');
    const startedAt = now();
    const requestedDispatchMode = queueItem.dispatchMode || dispatchModeForMember(member);
    const dispatchReason = queueItem.dispatchReason || dispatchReasonForMember(member);
    const targetedLiveRevisit = requestedDispatchMode === 'LIVE_RECON' && dispatchReason === 'TARGETED_REASSESSMENT_REVISIT';
    const storedRecon = targetedLiveRevisit ? null : (member.activityRecon?.reassessmentNeedsFacebook ? member.activityRecon : null);
    const storedCoverage = storedRecon?.inactivityAssessment?.coverage || {};
    const completedControlTypes = [
      ...(storedCoverage.commentsSurface?.observed ? ['COMMENTS'] : []),
      ...(storedCoverage.groupPostsSurface?.observed ? ['POSTS'] : [])
    ];
    const queuedIntent = targetedLiveRevisit ? { ...(member.revisitIntent || {}), required: true, mode: 'LIVE_RECON', state: 'REVISIT_QUEUED', reason: dispatchReason, queuedAt: startedAt } : member.revisitIntent;
    const { dispatchMode: _dispatchMode, dispatchReason: _dispatchReason, ...memberRecord } = member;
    await root.db.put('members', { ...memberRecord, profileUrl: url, activityReconState: 'INSPECTING_ACTIVITY', ...(queuedIntent ? { revisitIntent: queuedIntent } : {}) });
    Object.assign(session, {
      status: 'running', currentMemberKey: member.key, currentDisplayName: member.displayName,
      currentMemberId: member.memberId || null, currentGroupName: group?.name || null,
      currentProfileUrl: url, inspectionStartedAt: startedAt, routeNavigationStartedAt: startedAt,
      currentRoute: url,
      currentQueueItem: { memberKey: member.key, dispatchMode: requestedDispatchMode, dispatchReason },
      requestedDispatchMode, actualDispatchMode: null,
      dispatch: { requestedMode: requestedDispatchMode, actualMode: null, reason: dispatchReason, source: targetedLiveRevisit ? 'TARGETED_REASSESSMENT_REVISIT' : 'NORMAL_RECON_QUEUE', state: targetedLiveRevisit ? 'REVISIT_QUEUED' : 'QUEUED', queuedAt: startedAt },
      routesVisited: storedRecon?.routesVisited || [], routesPending: [],
      surfacesObserved: storedRecon?.surfacesObserved || [],
      surfaceAttempts: [...(storedCoverage.surfacesAttempted || []), { route: new URL(url).pathname, status: 'pending', reason: storedRecon ? 'Canonical refresh for missing live coverage' : null }],
      activityControlInteractions: storedRecon?.activityControlInteractions || [],
      controlTypesCompleted: completedControlTypes, activeControlInteraction: null,
      positiveEvidence: storedRecon?.positiveEvidence || [],
      reassessmentLiveCoverageOnly: Boolean(storedRecon),
      reassessmentMissingActivityTypes: storedRecon?.reassessmentMissingActivityTypes || [],
      stopReason: null
    });
    await saveSession(session);
    await eligibleQueue();
    state.currentMember = { key: member.key, displayName: member.displayName, profileUrl: url };
    setStage(targetedLiveRevisit ? `Queued for live revisit: opening ${member.displayName}…` : `Opening ${member.displayName} in the dedicated inspection tab…`, { running: true, paused: false });
    const settings = await root.db.getSettings();
    const response = await chrome.runtime.sendMessage({ type: 'NAVIGATE_INSPECTION_TAB', tabId: session.inspectionTabId, url, active: settings.inspectionTabBehavior === 'visible' });
    if (!response?.ok) throw new Error(response?.error || 'Could not open inspection tab');
    session.inspectionTabId = response.tabId;
    await saveSession(session);
  }

  async function start(limit) {
    const context = await chrome.runtime.sendMessage({ type: 'GET_TAB_CONTEXT' });
    const key = groupKey();
    if (!key) throw new Error('Facebook group identity is unavailable');
    const prior = await getSession(key);
    const awaitingAtStart = limit === 'all' ? await eligibleQueue() : null;
    const session = {
      ...(prior || {}), id: sessionId(key), type: 'activity_recon_session', groupKey: key,
      controlTabId: context.tabId, status: 'running', queueMode: limit === 1 ? 'single' : 'batch',
      batchLimit: limit, batchMemberKeys: limit === 'all' ? awaitingAtStart.map((member) => member.key) : null,
      processedInBatch: 0, processedMemberKeys: [], batchStartedAt: now(), startedAt: prior?.startedAt || now()
    };
    await saveSession(session);
    await selectNext(session);
  }

  async function inspectNext() { return start(1); }
  async function startQueue() { const settings = await root.db.getSettings(); return start(settings.reconBatchSize); }
  async function pause(reason = 'Paused by administrator') {
    const session = state.session || await getSession();
    if (!session) return setStage(reason, { running: false, paused: true });
    session.status = 'paused'; session.stopReason = reason;
    if (session.currentMemberKey) {
      const member = await root.db.get('members', session.currentMemberKey);
      if (member) await root.db.put('members', { ...member, activityReconState: 'PAUSED' });
    }
    await saveSession(session); setStage(reason, { running: false, paused: true });
  }
  async function resume() {
    const session = state.session || await getSession();
    if (!session) throw new Error('No saved reconnaissance session exists');
    if (!batchHasCapacity(session)) throw new Error('The saved batch limit has been reached. Start Recon Queue to begin a new batch.');
    session.status = 'running';
    if (session.currentMemberKey && session.currentRoute) {
      const member = await root.db.get('members', session.currentMemberKey);
      if (member) await root.db.put('members', { ...member, activityReconState: 'INSPECTING_ACTIVITY' });
      const settings = await root.db.getSettings();
      const response = await chrome.runtime.sendMessage({ type: 'NAVIGATE_INSPECTION_TAB', tabId: session.inspectionTabId, url: session.currentRoute, active: settings.inspectionTabBehavior === 'visible' });
      if (!response?.ok) throw new Error(response?.error || 'Could not resume inspection tab');
      session.inspectionTabId = response.tabId;
      await saveSession(session); setStage('Resuming saved member inspection…', { running: true, paused: false });
    } else await selectNext(session);
  }
  async function openCurrent() {
    const session = state.session || await getSession();
    if (!session?.inspectionTabId) throw new Error('No inspection tab is available');
    const response = await chrome.runtime.sendMessage({ type: 'FOCUS_INSPECTION_TAB', tabId: session.inspectionTabId });
    if (!response?.ok) throw new Error(response?.error || 'Could not focus inspection tab');
  }
  async function skipCurrent() {
    const session = state.session || await getSession();
    if (!session?.currentMemberKey) throw new Error('No current member to skip');
    const member = await root.db.get('members', session.currentMemberKey);
    if (member) await persistRecon(member, session, 'UNKNOWN_ACTIVITY', 'Skipped by administrator; no inactivity conclusion was made');
    markMemberProcessed(session, session.currentMemberKey);
    session.currentMemberKey = null; session.status = 'paused'; session.stopReason = 'Current member skipped by administrator';
    await saveSession(session); await eligibleQueue(); setStage('Current member skipped; result remains UNKNOWN', { running: false, paused: true });
  }

  async function handleInspectionResult(payload) {
    let session = state.session || await getSession();
    if (!session || payload.sessionId !== session.id) return;
    session = await getSession(session.groupKey) || session;
    state.lastResult = payload;
    await root.scanner.refreshCounts();
    await eligibleQueue();
    if (payload.reconState === 'PAUSED') {
      session.status = 'paused'; await saveSession(session);
      setStage(`${payload.reconState}: ${payload.reason}`, { running: false, paused: true }); return;
    }
    markMemberProcessed(session, payload.memberKey);
    if (payload.reconState === 'INSPECTION_ERROR') {
      session.status = 'paused'; await saveSession(session);
      setStage(`${payload.reconState}: ${payload.reason}`, { running: false, paused: true }); return;
    }
    session.currentMemberKey = null;
    session.status = 'between_members';
    await saveSession(session);
    if (session.queueMode === 'batch' && batchHasCapacity(session)) {
      const settings = await root.db.getSettings();
      setStage(`${payload.reconState}. Waiting before next member…`, { running: true });
      await delay(settings.reconNavigationDelayMs);
      const latest = await getSession(session.groupKey) || session;
      if (latest.status === 'paused') { setStage(latest.stopReason || 'Recon queue paused', { running: false, paused: true }); return; }
      await selectNext(latest);
    } else {
      session.status = 'batch_complete'; session.stopReason = session.queueMode === 'single' ? 'Single-member inspection complete' : `Recon batch limit ${session.batchLimit} reached`;
      await saveSession(session);
      setStage(`${payload.reconState}. ${session.stopReason}.`, { running: false, paused: false });
    }
  }

  async function reassessExistingUnknowns() {
    const key = groupKey();
    if (!key) throw new Error('Facebook group identity is unavailable');
    const settings = await root.db.getSettings();
    const classifications = new Map((await root.db.getAll('classifications')).map((item) => [item.memberKey || item.key, item]));
    const members = (await root.db.getAll('members')).filter((member) => {
      const stored = classifications.get(member.key);
      const storedEvidence = storedPositiveEvidence(member, stored);
      const storedUnresolved = root.classifier.unresolvedAuthorshipEvidence?.(member.activityRecon?.surfacesObserved || []).found === true || member.activityRecon?.inactivityAssessment?.unresolvedAuthorshipEvidenceFound === true || stored?.inactivityAssessment?.unresolvedAuthorshipEvidenceFound === true;
      if ((member.activityReconState === 'INACTIVE_CANDIDATE' || stored?.classification === 'INACTIVE_CANDIDATE') && !storedUnresolved) return false;
      if (member.revisitIntent?.required === true) return false;
      const unknown = member.activityReconState === 'UNKNOWN_ACTIVITY' || member.activityReconState === 'NO_ACTIVITY_EVIDENCE_YET';
      const policyChanged = stored?.activityInspected && stored.inactivityRecencyDays !== settings.inactivityRecencyDays;
      const queuedByPriorReassessment = member.activityReconState === 'AWAITING_ACTIVITY_RECON' && member.activityRecon?.reassessmentUsedStoredEvidence === true;
      const scopeRepairRequired = storedEvidence.some(root.classifier.scopeRepairNeeded);
      const hasStoredReconMaterial = Boolean(member.activityRecon?.surfacesObserved?.length || storedEvidence.length);
      return member.groupKey === key && member.eligibleForActivityReview === true && (unknown || policyChanged || queuedByPriorReassessment || scopeRepairRequired || storedUnresolved) && hasStoredReconMaterial;
    });
    const totals = { examined: 0, reassessedActive: 0, reassessedInactiveCandidates: 0, reassessedUnknown: 0, reassessedErrors: 0, queuedForFacebookRevisit: 0, repairedLegacyScopes: 0 };
    for (const member of members) {
      totals.examined += 1;
      const recon = member.activityRecon || {};
      const previous = classifications.get(member.key) || null;
      const legacyPositiveEvidence = storedPositiveEvidence(member, previous);
      const assessment = root.classifier.inactivityAssessment(recon.surfacesObserved || [], {
        positiveEvidence: legacyPositiveEvidence, surfaceAttempts: recon.inactivityAssessment?.coverage?.surfacesAttempted || recon.surfaceAttempts || [],
        activityControlInteractions: recon.activityControlInteractions || [], inactivityRecencyDays: settings.inactivityRecencyDays
      });
      const normalizedPositiveEvidence = assessment.normalizedPositiveEvidence || legacyPositiveEvidence;
      totals.repairedLegacyScopes += assessment.scopeRepairs?.filter((repair) => repair.repairedSourceWindowDays !== null).length || 0;
      const revisitDecision = root.classifier.reassessmentNeedsFacebook(assessment);
      const needsRevisit = revisitDecision.needed;
      const revisitFailureCode = storedRevisitFailureCode(member) || (assessment.recencyAssessment?.undatedPositiveActivityFound ? 'STORED_REASSESSMENT_INSUFFICIENT' : null);
      const revisitIntent = needsRevisit ? {
        required: true, mode: 'LIVE_RECON', state: 'REVISIT_REQUIRED', reason: 'TARGETED_REASSESSMENT_REVISIT', detail: revisitFailureCode || revisitDecision.reason,
        requestedAt: now(), failureCode: revisitFailureCode
      } : { ...(member.revisitIntent || {}), required: false, state: 'STORED_REASSESSMENT_COMPLETE', resolvedAt: now() };
      const reconState = assessment.classification === 'ACTIVE' ? 'ACTIVE_EVIDENCE_FOUND' : assessment.classification === 'INACTIVE_CANDIDATE' ? 'INACTIVE_CANDIDATE' : assessment.classification === 'ERROR' ? 'INSPECTION_ERROR' : needsRevisit ? 'AWAITING_ACTIVITY_RECON' : 'UNKNOWN_ACTIVITY';
      totals[assessment.classification === 'ACTIVE' ? 'reassessedActive' : assessment.classification === 'INACTIVE_CANDIDATE' ? 'reassessedInactiveCandidates' : assessment.classification === 'ERROR' ? 'reassessedErrors' : 'reassessedUnknown'] += 1;
      if (needsRevisit) totals.queuedForFacebookRevisit += 1;
      const assessedAt = now();
      const evidence = root.facebookRules.dedupeEvidence([...normalizedPositiveEvidence, ...(assessment.evidence || [])]);
      const updatedRecon = {
        ...recon, positiveEvidence: normalizedPositiveEvidence, inactivityAssessment: assessment, finalReconState: reconState, finalClassification: assessment.classification,
        reassessedAt: assessedAt, reassessmentUsedStoredEvidence: true, reassessmentNeedsFacebook: needsRevisit,
        reassessmentMissingActivityTypes: revisitDecision.missingActivityTypes,
        reassessmentPotentialScore: revisitDecision.potentialScore,
        reassessmentRevisitReason: revisitDecision.reason, reason: assessment.reason,
        dispatch: { requestedMode: needsRevisit ? 'LIVE_RECON' : 'STORED_REASSESSMENT', actualMode: 'STORED_REASSESSMENT', reason: needsRevisit ? 'TARGETED_REASSESSMENT_REVISIT' : 'STORED_EVIDENCE_SUFFICIENT', state: needsRevisit ? 'REVISIT_REQUIRED' : 'STORED_REASSESSMENT_COMPLETE', at: assessedAt }
      };
      const updatedInspection = { ...(member.activityInspection || {}), method: 'stored_surface_inactivity_reassessment', classification: assessment.classification, reason: assessment.reason, evidence, inactivityAssessment: assessment, completedAt: needsRevisit ? null : (member.activityInspection?.completedAt || assessedAt) };
      await root.db.put('members', {
        ...member, eligibilityEvaluatedAt: assessedAt, eligibilityEvaluationDate: root.classifier.shiftCalendarMonths(new Date(), 0),
        activityRecon: updatedRecon, activityReconState: reconState, activityInspection: updatedInspection,
        activityInspectionStatus: needsRevisit ? 'AWAITING_RECON' : 'COMPLETE', revisitIntent
      });
      await root.db.put('classifications', {
        ...(previous || {}), key: member.key, memberKey: member.key, groupKey: member.groupKey, displayName: member.displayName,
        classification: assessment.classification, method: 'stored_surface_inactivity_reassessment', reason: assessment.reason, evidence,
        dispatch: updatedRecon.dispatch,
        inactivityScore: assessment.inactivityScore, inactivityConfidence: assessment.confidence, minimumCoverageMet: assessment.minimumCoverageMet,
        inactivityRecencyDays: settings.inactivityRecencyDays, recencyAssessment: assessment.recencyAssessment,
        inactivityAssessment: assessment, activityInspected: !needsRevisit, inspectedAt: needsRevisit ? null : assessedAt,
        eligibleForActivityReview: true, eligibilityReason: member.eligibilityReason,
        minimumMembershipMonths: member.minimumMembershipMonths, eligibleDate: member.eligibleDate,
        membershipAgeMonths: member.membershipAgeMonths, membershipAgeMonthsApprox: member.membershipAgeMonthsApprox ?? null,
        joinDateEvaluated: member.joinDate || null, joinDateConfidenceEvaluated: member.joinDateConfidence || null,
        joinDateRawEvaluated: member.joinDateRaw || null, joinDatePrecisionEvaluated: member.joinDatePrecision || null,
        joinParserRuleEvaluated: member.joinParserRule || null, groupRoleEvaluated: member.groupRole || null,
        activityEvidenceFingerprint: JSON.stringify(member.activity || {}), eligibilityRuleVersion: 3,
        eligibilityEvaluationDate: root.classifier.shiftCalendarMonths(new Date(), 0)
      });
      const decision = await root.db.get('manualDecisions', member.key);
      const conflict = root.classifier.manualDecisionConflict(assessment.classification, decision);
      if (conflict) await root.db.put('manualDecisions', { ...decision, conflict: { ...conflict, detectedAt: assessedAt }, updatedAt: assessedAt });
      await root.db.put('diagnostics', { at: assessedAt, severity: 'stored_scope_reassessment', memberKey: member.key, displayName: member.displayName, usedStoredEvidence: true, queuedForFacebookRevisit: needsRevisit, revisitIntent, dispatch: updatedRecon.dispatch, revisitDecision, scopeRepairs: assessment.scopeRepairs || [], assessment });
    }
    const refreshed = await root.scanner.refreshCounts();
    Object.assign(totals, refreshed.totals);
    await root.db.put('diagnostics', {
      at: now(), severity: 'reassessment_summary', groupKey: key,
      inactivityRecencyDays: settings.inactivityRecencyDays, totals
    });
    await eligibleQueue();
    setStage(`Reassessed ${totals.examined} stored results under the ${settings.inactivityRecencyDays}-day policy and repaired ${totals.repairedLegacyScopes} legacy scope record(s). Current totals: ${totals.active} active, ${totals.inactiveCandidates} candidates, ${totals.unknown} unknown; ${totals.queuedForFacebookRevisit} queued for live revisit.`);
    return totals;
  }

  async function initContext() {
    const context = await chrome.runtime.sendMessage({ type: 'GET_TAB_CONTEXT' });
    const sessions = (await root.db.getAll('scanRuns')).filter((item) => item.type === 'activity_recon_session');
    const routeClassification = root.facebookRules.classifyPageRoute();
    const here = root.facebookRules.groupScopedMemberRouteInfo(location.href);
    state.routeClassification = routeClassification;
    state.currentRoute = location.pathname;
    let session = sessions.find((item) => item.inspectionTabId === context.tabId);
    if (!session) {
      session = sessions.find((item) => item.status === 'running' && item.currentMemberKey && (() => {
        const expected = root.facebookRules.groupScopedMemberRouteInfo(item.currentProfileUrl);
        return here && expected && here.groupKey === expected.groupKey && here.memberKey === expected.memberKey && item.controlTabId !== context.tabId;
      })());
    }
    if (routeClassification === 'MEMBER_INSPECTION_PAGE' || routeClassification === 'SAME_MEMBER_SUBROUTE') {
      if (!session) {
        state.role = 'inspection';
        state.initializationError = 'No active inspection session found';
        setStage(state.initializationError, { running: false, paused: true });
        return { role: 'inspection', session: null, context, routeClassification, error: state.initializationError };
      }
      session.inspectionTabId = context.tabId;
      await saveSession(session);
      state.role = 'inspection';
      state.currentMember = { key: session.currentMemberKey, displayName: session.currentDisplayName, profileUrl: session.currentProfileUrl };
      const expected = root.facebookRules.groupScopedMemberRouteInfo(session.currentProfileUrl);
      if (!here || !expected || here.groupKey !== expected.groupKey || here.memberKey !== expected.memberKey) {
        state.initializationError = 'Group/member identity mismatch';
        setStage(state.initializationError, { running: false, paused: true });
        return { role: 'inspection', session, context, routeClassification, error: state.initializationError };
      }
      state.running = session.status === 'running';
      state.paused = session.status === 'paused' || session.status === 'member_complete';
      state.initializationError = null;
      emit();
      return { role: 'inspection', session, context, routeClassification, error: null };
    }
    const current = sessions.find((item) => item.controlTabId === context.tabId);
    if (current) { state.session = current; state.inspectionTabId = current.inspectionTabId || null; state.currentMember = current.currentMemberKey ? { key: current.currentMemberKey, displayName: current.currentDisplayName, profileUrl: current.currentProfileUrl } : null; state.running = current.status === 'running'; state.paused = current.status === 'paused'; }
    return { role: routeClassification === 'CONTROL_PAGE' ? 'control' : 'unsupported', session: current || null, context, routeClassification };
  }

  async function continueInspectionPage() {
    const session = state.session;
    if (!session) throw new Error('No active inspection session found');
    const here = root.facebookRules.groupScopedMemberRouteInfo(location.href);
    const expected = root.facebookRules.groupScopedMemberRouteInfo(session.currentProfileUrl);
    if (!here || !expected || here.groupKey !== expected.groupKey || here.memberKey !== expected.memberKey) throw new Error('Group/member identity mismatch');
    session.status = 'running';
    session.currentRoute = location.href.split(/[?#]/)[0];
    session.routeNavigationStartedAt = now();
    await saveSession(session);
    setStage('Continue requested; waiting for Facebook DOM…', { running: true, paused: false, initializationError: null });
    await runInspectionWorker(session);
  }

  async function returnToControlTab() {
    const session = state.session;
    if (!Number.isInteger(session?.controlTabId)) throw new Error('No control tab is recorded for this session');
    const response = await chrome.runtime.sendMessage({ type: 'FOCUS_INSPECTION_TAB', tabId: session.controlTabId });
    if (!response?.ok) throw new Error(response?.error || 'Could not focus the control tab');
  }

  async function handlePageRouteChange() {
    state.currentRoute = location.pathname;
    state.routeClassification = root.facebookRules.classifyPageRoute();
    const session = state.session;
    const here = root.facebookRules.groupScopedMemberRouteInfo(location.href);
    const expected = session ? root.facebookRules.groupScopedMemberRouteInfo(session.currentProfileUrl) : null;
    if (!session) {
      state.initializationError = 'No active inspection session found';
      setStage(state.initializationError, { running: false, paused: true });
      return;
    }
    if (!here || !expected || here.groupKey !== expected.groupKey || here.memberKey !== expected.memberKey) {
      state.initializationError = 'Group/member identity mismatch';
      setStage(state.initializationError, { running: false, paused: true });
      return;
    }
    state.initializationError = null;
    setStage(`Route recognized: ${state.routeClassification}`);
    if (session.status === 'running') await runInspectionWorker(session);
  }

  async function logInitialization(details) {
    await root.db.put('diagnostics', { at: now(), severity: 'inspection_initialization', ...details });
  }

  function setInitializationStatus(details) {
    Object.assign(state, details);
    emit();
  }

  function resetLocalState() {
    workerPromise = null;
    Object.assign(state, {
      running: false, paused: false, stage: 'Audit data cleared. Ready for a fresh discovery run.',
      currentMember: null, eligibleAwaiting: 0, inspectionTabId: null, session: null, lastResult: null,
      reconCounts: { awaiting: 0, inspecting: 0, active: 0, inactive: 0, unknown: 0, errors: 0 }
    });
    emit();
  }

  async function failWorker(session, error) {
    const reason = `Technical inspection failure: ${String(error?.message || error).slice(0, 500)}`;
    root.diagnostics.addError('secondary inspection worker', error);
    if (session?.currentRoute) session.surfaceAttempts = [...(session.surfaceAttempts || []).filter((item) => item.route !== routePathForSession(session.currentRoute)), { route: routePathForSession(session.currentRoute), status: 'failed', reason }];
    const member = session?.currentMemberKey ? await root.db.get('members', session.currentMemberKey) : null;
    if (member && session) await finishWorker(member, session, 'INSPECTION_ERROR', reason);
  }

  root.activityRecon = { events, state: () => structuredClone(state), initContext, runInspectionWorker, failWorker, eligibleQueue, inspectNext, startQueue, pause, resume, openCurrent, skipCurrent, handleInspectionResult, reassessExistingUnknowns, continueInspectionPage, returnToControlTab, handlePageRouteChange, logInitialization, setInitializationStatus, resetLocalState, dispatchModeForMember, dispatchReasonForMember, queueItemForMember, isQueueEligibleMember, hasPendingLiveRevisit, storedRevisitFailureCode };
})();
