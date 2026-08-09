'use strict';

// Canonical review model. Review membership is reconstructed from persisted
// members plus manualDecisions; scan runs and classification snapshots are
// optional detail sources, never population authorities.
(() => {
  const root = globalThis.MemberAudit = globalThis.MemberAudit || {};
  const CLASSIFICATIONS = new Set(['ACTIVE', 'INACTIVE_CANDIDATE', 'UNKNOWN', 'ERROR', 'AWAITING']);

  function normalizedClassification(member = {}, classification = {}) {
    const state = member.activityReconState;
    if (state === 'ACTIVE_EVIDENCE_FOUND' || state === 'ACTIVE') return 'ACTIVE';
    if (state === 'INACTIVE_CANDIDATE') return 'INACTIVE_CANDIDATE';
    if (state === 'UNKNOWN_ACTIVITY' || state === 'NO_ACTIVITY_EVIDENCE_YET') return 'UNKNOWN';
    if (state === 'INSPECTION_ERROR' || state === 'ERROR') return 'ERROR';
    if (state === 'AWAITING_ACTIVITY_RECON' || state === 'AWAITING_RECON' || state === 'AWAITING') return 'AWAITING';
    const value = classification.classification || member.activityRecon?.finalClassification || member.activityInspection?.classification;
    if (CLASSIFICATIONS.has(value)) return value;
    if (member.eligibleForActivityReview === true && !member.activityReconState) return 'AWAITING';
    return 'AWAITING';
  }

  function findDecision(member, decisions = []) {
    // memberKey is the primary decision identity. Group/memberId is only the
    // compatibility fallback for older decision records without a key.
    const exact = decisions.find((decision) => (decision.memberKey || decision.key) === member.key);
    if (exact) return exact;
    return decisions.find((decision) => decision.groupKey === member.groupKey && decision.memberId && member.memberId && decision.memberId === member.memberId) || null;
  }

  function normalizeMemberForReview(member = {}, classification = {}, decision = null) {
    const assessment = classification.inactivityAssessment || member.activityRecon?.inactivityAssessment || {};
    const recency = classification.recencyAssessment || assessment.recencyAssessment || {};
    const activity = member.activity || {};
    const eligible = member.eligibilityClassification === 'ELIGIBLE' || member.eligibleForActivityReview === true;
    const normalized = eligible ? normalizedClassification(member, classification) : (normalizedClassification(member, classification) === 'INACTIVE_CANDIDATE' ? 'AWAITING' : normalizedClassification(member, classification));
    return {
      memberKey: member.key,
      memberId: member.memberId || null,
      groupKey: member.groupKey || null,
      displayName: member.displayName || 'Unnamed member',
      profileUrl: member.profileUrl || null,
      eligibilityClassification: member.eligibilityClassification || (member.eligibleForActivityReview === true ? 'ELIGIBLE' : null),
      eligibleForActivityReview: eligible,
      activityReconState: member.activityReconState || null,
      normalizedClassification: normalized,
      joinedText: member.joinedText || member.joinDateRaw || null,
      joinDate: member.joinDate || null,
      membershipAgeMonths: member.membershipAgeMonths ?? member.membershipAgeMonthsApprox ?? null,
      confidence: classification.inactivityConfidence || assessment.confidence || null,
      inactivityScore: classification.inactivityScore ?? assessment.inactivityScore ?? null,
      reason: classification.reason || assessment.reason || member.activityRecon?.reason || null,
      reasonCodes: assessment.reasonCodes || [],
      recencyPolicyDays: recency.recencyPolicyDays || classification.inactivityRecencyDays || 180,
      mostRecentActivityAt: recency.mostRecentActivityAt || null,
      mostRecentActivityType: recency.mostRecentActivityType || null,
      daysSinceMostRecentActivity: recency.daysSinceMostRecentActivity ?? null,
      staleActivityFound: recency.staleActivityFound === true,
      staleActivityCount: recency.staleActivityCount || 0,
      unresolvedAuthorshipEvidenceFound: assessment.unresolvedAuthorshipEvidenceFound === true || recency.unresolvedAuthorshipEvidenceFound === true,
      unresolvedAuthorshipEvidenceCount: assessment.unresolvedAuthorshipEvidenceCount || recency.unresolvedAuthorshipEvidenceCount || 0,
      participationPosts: activity.posts ?? null,
      participationComments: activity.comments ?? null,
      participationWindowDays: assessment.coverage?.memberSummary?.explicitWindowDays ?? null,
      assessment,
      recency,
      classificationRecord: classification,
      manualDecision: decision?.decision || 'UNDECIDED',
      manualDecisionAt: decision?.decidedAt || null,
      manualNote: decision?.note || null,
      manualDecisionRecord: decision || null,
      conflict: decision?.conflict || null
    };
  }

  // Canonical terminal removal/absence state for queue-building logic. A
  // non-null result means the member is NO LONGER an executable removal
  // candidate. The member record's durable membershipStatus/removalStatus is
  // authoritative; workflow state and terminal moderation actions are
  // correlated fallbacks for records reconciled before those fields existed.
  const TERMINAL_REMOVAL_STATES = new Set(['REAL_REMOVE_CONFIRMED', 'MEMBER_ALREADY_ABSENT']);
  function terminalRemovalOutcome(member = {}, workflow = null, actions = []) {
    const memberState = member.membershipStatus === 'REMOVED' ? 'REAL_REMOVE_CONFIRMED'
      : member.membershipStatus === 'ABSENT' ? 'MEMBER_ALREADY_ABSENT' : null;
    const workflowState = TERMINAL_REMOVAL_STATES.has(workflow?.removalWorkflowState) ? workflow.removalWorkflowState : null;
    const terminalActions = (Array.isArray(actions) ? actions : [])
      .filter((action) => TERMINAL_REMOVAL_STATES.has(action?.result))
      .sort((a, b) => String(b.completedAt || b.startedAt || '').localeCompare(String(a.completedAt || a.startedAt || '')));
    const actionState = terminalActions[0]?.result || null;
    const state = memberState || workflowState || actionState;
    if (!state) return null;
    return {
      state,
      membershipStatus: member.membershipStatus || (state === 'REAL_REMOVE_CONFIRMED' ? 'REMOVED' : 'ABSENT'),
      removedAt: member.removedAt || workflow?.removedAt || terminalActions[0]?.completedAt || null,
      removalConfirmationSource: member.removalConfirmationSource || workflow?.removalConfirmationSource || terminalActions[0]?.confirmationSource || null,
      removedByActionId: member.removedByActionId || workflow?.lastActionId || terminalActions[0]?.actionId || null,
      reconciledFrom: memberState ? 'MEMBER_RECORD' : workflowState ? 'WORKFLOW_STATE' : 'MODERATION_ACTION'
    };
  }

  function buildReviewModel(members = [], classifications = [], decisions = [], groupKey, workflows = [], actions = []) {
    const currentMembers = members.filter((member) => member.groupKey === groupKey);
    const classificationByKey = new Map(classifications.map((item) => [item.memberKey || item.key, item]));
    const workflowByKey = new Map(workflows.map((item) => [item.memberKey || item.key, item]));
    const actionsByKey = new Map();
    for (const action of actions) {
      const key = action.memberKey || action.key;
      if (!key) continue;
      if (!actionsByKey.has(key)) actionsByKey.set(key, []);
      actionsByKey.get(key).push(action);
    }
    const models = currentMembers.map((member) => {
      const workflow = workflowByKey.get(member.key) || null;
      return {
        ...normalizeMemberForReview(member, classificationByKey.get(member.key) || {}, findDecision(member, decisions)),
        removalWorkflow: workflow,
        removedOutcome: terminalRemovalOutcome(member, workflow, actionsByKey.get(member.key) || [])
      };
    });
    const counts = models.reduce((result, item) => {
      if (item.removedOutcome) { result.removed += 1; return result; }
      result[item.normalizedClassification] = (result[item.normalizedClassification] || 0) + 1;
      if (item.manualDecision === 'KEEP') result.kept += 1;
      if (item.manualDecision === 'WOULD_REMOVE') result.wouldRemove += 1;
      if (item.manualDecision === 'SKIP') result.skipped += 1;
      if (item.removalWorkflow?.removalWorkflowState === 'READY_FOR_CONFIRMATION') result.removalReady += 1;
      if (['STALE_REVIEW', 'IDENTITY_MISMATCH', 'CLASSIFICATION_CHANGED'].includes(item.removalWorkflow?.removalWorkflowState) || item.conflict) result.conflicts += 1;
      if (item.manualDecision === 'SKIP' || item.manualDecision === 'UNDECIDED') result.unreviewed += item.manualDecision === 'UNDECIDED' ? 1 : 0;
      return result;
    }, { ACTIVE: 0, INACTIVE_CANDIDATE: 0, UNKNOWN: 0, ERROR: 0, AWAITING: 0, kept: 0, wouldRemove: 0, skipped: 0, removalReady: 0, conflicts: 0, unreviewed: 0, removed: 0 });
    counts.simulatedComplete = actions.filter((item) => item.groupKey === groupKey && item.result === 'SIMULATED_SUCCESS').length;
    counts.persistedMembersRead = currentMembers.length;
    counts.canonicalCandidateCount = counts.INACTIVE_CANDIDATE;
    counts.canonicalUnknownCount = counts.UNKNOWN;
    counts.canonicalActiveCount = counts.ACTIVE;
    counts.manualDecisionCount = decisions.filter((item) => item.groupKey === groupKey).length;
    return { models, counts, builtAt: new Date().toISOString(), groupKey };
  }

  root.reviewQueue = { normalizedClassification, findDecision, normalizeMemberForReview, terminalRemovalOutcome, TERMINAL_REMOVAL_STATES, buildReviewModel };
})();
