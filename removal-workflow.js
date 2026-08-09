'use strict';

// Local-only moderation workflow foundation. This module has no Facebook DOM,
// network, or Chrome API access. It can only construct records for IndexedDB.
(() => {
  const root = globalThis.MemberAudit = globalThis.MemberAudit || {};
  const SAFETY_MODE = 'DRY_RUN_ONLY';
  const STATES = Object.freeze({
    NOT_QUEUED: 'NOT_QUEUED', READY: 'READY_FOR_CONFIRMATION', OPEN: 'CONFIRMATION_OPEN',
    SIMULATION_READY: 'SIMULATION_READY', COMPLETE: 'SIMULATED_REMOVE_COMPLETE',
    FAILED: 'SIMULATED_REMOVE_FAILED', CANCELLED: 'CANCELLED', STALE: 'STALE_REVIEW',
    IDENTITY_MISMATCH: 'IDENTITY_MISMATCH', CLASSIFICATION_CHANGED: 'CLASSIFICATION_CHANGED'
  });

  const iso = (value) => value ? new Date(value).toISOString() : null;
  const normalizeConfirmationName = (value) => String(value || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
  const confirmationMatches = (typed, expected) => Boolean(normalizeConfirmationName(expected) && normalizeConfirmationName(typed) === normalizeConfirmationName(expected));
  const currentClassification = (member, classification = {}) => root.reviewQueue?.normalizedClassification(member || {}, classification) || classification.classification || 'AWAITING';
  function reviewShortcutAction({ key = '', tagName = '', contentEditable = false } = {}) {
    if (contentEditable || ['INPUT','TEXTAREA','SELECT'].includes(String(tagName).toUpperCase())) return null;
    return ({ k:'KEEP', r:'REMOVE', s:'SKIP', n:'NEXT', o:'OPEN_PROFILE' })[String(key).toLocaleLowerCase()] || null;
  }
  const shouldAdvanceAfterAction = (result, enabled = true) => enabled === true && ['REAL_REMOVE_CONFIRMED','MEMBER_ALREADY_ABSENT'].includes(result);

  function evidenceSnapshot(member = {}, classification = {}) {
    const assessment = classification.inactivityAssessment || member.activityRecon?.inactivityAssessment || {};
    const recency = classification.recencyAssessment || assessment.recencyAssessment || {};
    return {
      classification: currentClassification(member, classification),
      reason: classification.reason || assessment.reason || null,
      confidence: classification.inactivityConfidence || assessment.confidence || null,
      joinedText: member.joinedText || member.joinDateRaw || null,
      membershipAgeMonths: classification.membershipAgeMonths ?? member.membershipAgeMonths ?? member.membershipAgeMonthsApprox ?? null,
      recencyPolicyDays: recency.recencyPolicyDays || classification.inactivityRecencyDays || 180,
      participationPosts: member.activity?.posts ?? assessment.coverage?.memberSummary?.posts ?? null,
      participationComments: member.activity?.comments ?? assessment.coverage?.memberSummary?.comments ?? null,
      mostRecentActivityAt: recency.mostRecentActivityAt || null,
      recentActivityFound: recency.recentActivityFound === true,
      unresolvedAuthorshipEvidenceFound: assessment.unresolvedAuthorshipEvidenceFound === true
    };
  }

  function meaningfulEvidenceChanged(previous = {}, current = {}) {
    const fields = ['classification', 'participationPosts', 'participationComments', 'mostRecentActivityAt', 'recentActivityFound', 'unresolvedAuthorshipEvidenceFound'];
    return fields.some((field) => JSON.stringify(previous[field] ?? null) !== JSON.stringify(current[field] ?? null));
  }

  function identityFor(member = {}) {
    return {
      expectedMemberKey: member.key || null, expectedMemberId: member.memberId || null,
      expectedGroupKey: member.groupKey || null, expectedDisplayName: member.displayName || null,
      expectedProfileUrl: member.profileUrl || null
    };
  }

  function verifyIdentity(member, expected = {}) {
    if (!member) return { ...expected, identityVerified: false, verificationReason: 'MEMBER_NOT_FOUND' };
    const keyMatch = !expected.expectedMemberKey || expected.expectedMemberKey === member.key;
    const idMatch = Boolean(expected.expectedMemberId && member.memberId && expected.expectedMemberId === member.memberId);
    const groupMatch = Boolean(expected.expectedGroupKey && member.groupKey && expected.expectedGroupKey === member.groupKey);
    const verified = keyMatch && idMatch && groupMatch;
    return { ...expected, identityVerified: verified, verificationReason: verified ? 'GROUP_AND_MEMBER_ID_MATCH' : 'IDENTITY_MISMATCH' };
  }

  function buildDecision(member, classification, previous, decision, note = '', now = new Date().toISOString()) {
    const at = iso(now);
    const history = [...(previous?.decisionHistory || [])];
    if ((previous?.decision || 'UNDECIDED') !== decision) history.push({ from: previous?.decision || 'UNDECIDED', to: decision, at });
    return {
      ...(previous || {}), key: member.key, memberKey: member.key, memberId: member.memberId,
      groupKey: member.groupKey, decision, dryRun: true, decidedAt: at, updatedAt: at,
      note: String(note || '').trim(), classificationAtDecision: currentClassification(member, classification),
      identitySnapshot: identityFor(member), evidenceSnapshot: evidenceSnapshot(member, classification),
      decisionHistory: history.slice(-50)
    };
  }

  function workflowForDecision(member, decisionRecord, previousWorkflow = null, now = new Date().toISOString()) {
    const at = iso(now);
    const isQueued = decisionRecord?.decision === 'WOULD_REMOVE';
    return {
      ...(previousWorkflow || {}), key: member.key, memberKey: member.key, memberId: member.memberId,
      groupKey: member.groupKey, displayName: member.displayName, profileUrl: member.profileUrl,
      reviewDecision: decisionRecord?.decision || 'UNDECIDED', decisionAt: decisionRecord?.decidedAt || at,
      identity: decisionRecord?.identitySnapshot || identityFor(member),
      evidenceSnapshot: decisionRecord?.evidenceSnapshot || null,
      removalWorkflowState: isQueued ? (previousWorkflow?.removalWorkflowState === STATES.COMPLETE ? STATES.COMPLETE : STATES.READY) : (previousWorkflow ? STATES.CANCELLED : STATES.NOT_QUEUED),
      updatedAt: at, safetyMode: SAFETY_MODE
    };
  }

  function buildRemovalPreflight(member, decision, workflow = {}, actionHistory = [], classification = {}, now = new Date().toISOString()) {
    const blockingReasons = [];
    const warnings = [];
    if (!member) blockingReasons.push('MEMBER_NOT_FOUND');
    if (decision?.decision !== 'WOULD_REMOVE') blockingReasons.push('HUMAN_WOULD_REMOVE_REQUIRED');
    const expected = workflow.identity || decision?.identitySnapshot || {};
    const identity = verifyIdentity(member, expected);
    if (!identity.identityVerified) blockingReasons.push(identity.verificationReason);
    const canonical = member ? currentClassification(member, classification) : 'MISSING';
    if (canonical === 'ACTIVE') blockingReasons.push('ACTIVE_AFTER_WOULD_REMOVE');
    else if (canonical === 'UNKNOWN') blockingReasons.push('UNKNOWN_AFTER_WOULD_REMOVE');
    else if (canonical === 'ERROR') blockingReasons.push('ERROR_AFTER_WOULD_REMOVE');
    else if (canonical !== 'INACTIVE_CANDIDATE') blockingReasons.push('CLASSIFICATION_CHANGED');
    if (member && !(member.eligibilityClassification === 'ELIGIBLE' || member.eligibleForActivityReview === true)) blockingReasons.push('ELIGIBILITY_CHANGED');
    const currentEvidence = member ? evidenceSnapshot(member, classification) : {};
    const evidenceChanged = Boolean(decision?.evidenceSnapshot && meaningfulEvidenceChanged(decision.evidenceSnapshot, currentEvidence));
    const latestReconAt = classification.inspectedAt || member?.activityRecon?.completedAt || member?.activityInspection?.completedAt || null;
    if (evidenceChanged && latestReconAt && decision?.decidedAt && new Date(latestReconAt) > new Date(decision.decidedAt)) blockingReasons.push('STALE_REVIEW');
    if (actionHistory.some((action) => action.memberKey === member?.key && action.result === 'SIMULATED_SUCCESS')) blockingReasons.push('DUPLICATE_ACTION');
    if (!evidenceChanged && latestReconAt && decision?.decidedAt && new Date(latestReconAt) > new Date(decision.decidedAt)) warnings.push('NEWER_RECON_NO_MATERIAL_CHANGE');
    const uniqueBlocks = [...new Set(blockingReasons)];
    return {
      allowedForSimulation: uniqueBlocks.length === 0, blockingReasons: uniqueBlocks, warnings, identity,
      currentClassification: canonical, currentEvidence, evidenceChanged, latestReconAt,
      decisionAgeMs: decision?.decidedAt ? Math.max(0, new Date(now) - new Date(decision.decidedAt)) : null,
      memberKey: member?.key || decision?.memberKey || null, safetyMode: SAFETY_MODE
    };
  }

  function simulateRemoveMember(preflight, typedName, member, decision, workflow, now = new Date().toISOString(), extensionVersion = 'unknown') {
    if (preflight?.safetyMode !== SAFETY_MODE || workflow?.safetyMode !== SAFETY_MODE) throw new Error('Simulation blocked: DRY_RUN_ONLY safety assertion failed');
    if (!preflight?.allowedForSimulation) throw new Error(`Simulation blocked: ${(preflight?.blockingReasons || ['PREFLIGHT_FAILED']).join(', ')}`);
    if (!confirmationMatches(typedName, member?.displayName)) throw new Error('Simulation blocked: typed member name does not match');
    const completedAt = iso(now);
    const actionId = `simulated-remove:${member.key}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
    const action = {
      actionId, actionType: 'SIMULATED_REMOVE_MEMBER', memberKey: member.key, memberId: member.memberId,
      groupKey: member.groupKey, displayName: member.displayName, profileUrl: member.profileUrl,
      reviewDecision: decision.decision, reviewDecisionAt: decision.decidedAt,
      classificationAtAction: preflight.currentClassification, eligibilityAtAction: member.eligibilityClassification || 'ELIGIBLE',
      identityVerification: preflight.identity, confirmationMethod: 'TYPED_DISPLAY_NAME', confirmationAt: completedAt,
      startedAt: completedAt, completedAt, result: 'SIMULATED_SUCCESS', failureReason: null,
      extensionVersion, safetyMode: SAFETY_MODE
    };
    return { action, workflow: { ...workflow, removalWorkflowState: STATES.COMPLETE, lastActionId: actionId, completedAt, updatedAt: completedAt, safetyMode: SAFETY_MODE } };
  }

  function buildRemovalQueue(members = [], decisions = [], workflows = [], classifications = [], groupKey, actions = []) {
    const membersByKey = new Map(members.filter((item) => item.groupKey === groupKey).map((item) => [item.key, item]));
    const workflowByKey = new Map(workflows.map((item) => [item.memberKey || item.key, item]));
    const classificationByKey = new Map(classifications.map((item) => [item.memberKey || item.key, item]));
    const actionsByKey = new Map();
    for (const action of actions || []) {
      const key = action.memberKey || action.key;
      if (!key) continue;
      if (!actionsByKey.has(key)) actionsByKey.set(key, []);
      actionsByKey.get(key).push(action);
    }
    const terminalOutcome = root.reviewQueue?.terminalRemovalOutcome || null;
    return decisions.filter((item) => item.groupKey === groupKey && item.decision === 'WOULD_REMOVE').filter((decision) => {
      if (!terminalOutcome) return true;
      const key = decision.memberKey || decision.key;
      return terminalOutcome(membersByKey.get(key) || {}, workflowByKey.get(key) || null, actionsByKey.get(key) || []) === null;
    }).map((decision) => {
      const member = membersByKey.get(decision.memberKey || decision.key) || null;
      const workflow = workflowByKey.get(decision.memberKey || decision.key) || null;
      return { member, decision, workflow, classification: classificationByKey.get(decision.memberKey || decision.key) || null };
    }).sort((a, b) => String(a.decision.decidedAt || '').localeCompare(String(b.decision.decidedAt || '')) || String(a.decision.memberKey).localeCompare(String(b.decision.memberKey)));
  }

  function normalizeExportReview(payload = {}) {
    return {
      decisions: payload.review?.decisions || payload.manualDecisions || [],
      removalWorkflow: payload.review?.removalWorkflow || payload.removalWorkflow || [],
      moderationActions: payload.review?.moderationActions || payload.moderationActions || [],
      removalControlDiagnostics: payload.review?.removalControlDiagnostics || payload.removalControlDiagnostics || [],
      realRemovalPreflights: payload.review?.realRemovalPreflights || payload.realRemovalPreflights || [],
      realRemovalSessions: payload.review?.realRemovalSessions || payload.realRemovalSessions || []
    };
  }

  root.removalWorkflow = { SAFETY_MODE, STATES, normalizeConfirmationName, confirmationMatches, currentClassification, reviewShortcutAction, shouldAdvanceAfterAction, evidenceSnapshot, meaningfulEvidenceChanged, identityFor, verifyIdentity, buildDecision, workflowForDecision, buildRemovalPreflight, simulateRemoveMember, buildRemovalQueue, normalizeExportReview };
})();
