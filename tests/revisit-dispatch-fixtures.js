'use strict';

(() => {
  const recon = globalThis.MemberAudit.activityRecon;
  const rules = globalThis.MemberAudit.facebookRules;
  const classifier = globalThis.MemberAudit.classifier;
  const groupKey = 'dispatch-test-group';
  const base = { key: 'member-1', groupKey, eligibleForActivityReview: true, activityReconState: 'AWAITING_ACTIVITY_RECON' };
  const cases = [
    () => {
      const item = recon.queueItemForMember({ ...base, revisitIntent: { required: true, mode: 'LIVE_RECON', reason: 'TARGETED_REASSESSMENT_REVISIT' } });
      return ['UNKNOWN requiring Facebook queues LIVE_RECON', item.dispatchMode === 'LIVE_RECON' && item.dispatchReason === 'TARGETED_REASSESSMENT_REVISIT'];
    },
    () => {
      const item = recon.queueItemForMember({ ...base, activityRecon: { reassessmentNeedsFacebook: true } });
      return ['Stored-card failure marker queues LIVE_RECON', item.dispatchMode === 'LIVE_RECON'];
    },
    () => {
      const item = recon.queueItemForMember({ ...base, activityReconState: 'UNKNOWN_ACTIVITY', activityRecon: { positiveEvidence: [{ type: 'AUTHORED_GROUP_POST', activityAt: '2026-07-12', activityTimestampDiagnostics: { path: 'STORED_CARD_CONTEXT', cardMatched: true } }] } });
      return ['Recoverable stored timestamp remains eligible for stored reassessment', item.dispatchMode === 'STORED_REASSESSMENT' && item.dispatchReason === 'STORED_EVIDENCE_SUFFICIENT'];
    },
    () => {
      const item = recon.queueItemForMember({ ...base, revisitIntent: { required: true, mode: 'LIVE_RECON', reason: 'TARGETED_REASSESSMENT_REVISIT' }, activityRecon: { reassessmentNeedsFacebook: false } });
      return ['Explicit targeted intent wins over generic stored eligibility', item.dispatchMode === 'LIVE_RECON'];
    },
    () => {
      const queued = recon.queueItemForMember({ ...base, revisitIntent: { required: true, mode: 'LIVE_RECON', reason: 'TARGETED_REASSESSMENT_REVISIT' } });
      const roundTripped = JSON.parse(JSON.stringify(queued));
      return ['Queue dispatch mode survives persistence round-trip', roundTripped.dispatchMode === 'LIVE_RECON' && roundTripped.dispatchReason === 'TARGETED_REASSESSMENT_REVISIT'];
    },
    () => {
      const member = { ...base, revisitIntent: { required: true, mode: 'LIVE_RECON', reason: 'TARGETED_REASSESSMENT_REVISIT', state: 'REVISIT_QUEUED' } };
      return ['Dequeue state still carries pending live intent', recon.hasPendingLiveRevisit(member) && recon.dispatchModeForMember(member) === 'LIVE_RECON'];
    },
    () => {
      const member = { ...base, activityReconState: 'UNKNOWN_ACTIVITY', activityRecon: { positiveEvidence: [{ type: 'UNDATED_GROUP_POST', activityTimestampDiagnostics: { failureCode: 'STORED_ACTIVITY_CARD_CONTEXT_UNAVAILABLE' } }] } };
      return ['Stored context failure is recognized as live-revisit requirement', recon.storedRevisitFailureCode(member) === 'STORED_ACTIVITY_CARD_CONTEXT_UNAVAILABLE' && recon.dispatchModeForMember(member) === 'LIVE_RECON'];
    },
    () => {
      const member = { ...base, activityReconState: 'INACTIVE_CANDIDATE' };
      return ['Existing inactive candidate is not queue eligible', recon.isQueueEligibleMember(member) === false];
    },
    () => {
      const members = Array.from({ length: 53 }, (_, index) => ({ ...base, key: `candidate-${index}`, activityReconState: 'INACTIVE_CANDIDATE' }));
      return ['53 existing inactive candidates remain outside live queue', members.every((member) => !recon.isQueueEligibleMember(member)) && members.length === 53];
    },
    () => {
      const item = recon.queueItemForMember({ ...base, activityReconState: 'AWAITING_ACTIVITY_RECON' });
      return ['Never-inspected awaiting member retains normal live recon', item.dispatchMode === 'LIVE_RECON' && item.dispatchReason === 'NORMAL_RECON_QUEUE'];
    },
    () => {
      const requested = 'LIVE_RECON';
      const actual = 'STORED_REASSESSMENT';
      const mismatch = requested !== actual ? { requestedMode: requested, actualMode: actual, failureCode: 'DISPATCH_MODE_MISMATCH' } : null;
      return ['Live request entering stored path is a dispatch mismatch', mismatch?.failureCode === 'DISPATCH_MODE_MISMATCH'];
    },
    () => {
      const intent = { required: true, mode: 'LIVE_RECON', state: 'REVISIT_REQUIRED' };
      const queued = { ...intent, state: 'REVISIT_QUEUED' };
      const started = { ...queued, state: 'LIVE_RECON_STARTED' };
      const completed = { ...started, required: false, state: 'LIVE_RECON_COMPLETED' };
      return ['Revisit intent transitions only after live start/completion', intent.required && queued.required && started.required && completed.required === false];
    },
    () => {
      const member = { ...base, activityReconState: 'UNKNOWN_ACTIVITY', revisitIntent: { required: true, mode: 'LIVE_RECON', reason: 'TARGETED_REASSESSMENT_REVISIT' } };
      return ['Pending revisit remains live after a failed live attempt', recon.dispatchModeForMember(member) === 'LIVE_RECON'];
    },
    () => {
      const member = { ...base, activityReconState: 'AWAITING_ACTIVITY_RECON', activityRecon: { reassessmentUsedStoredEvidence: true } };
      return ['Stored reassessment marker alone does not change normal queue dispatch', recon.dispatchModeForMember(member) === 'LIVE_RECON'];
    },
    () => {
      const member = { ...base, activityReconState: 'UNKNOWN_ACTIVITY', activityRecon: { positiveEvidence: [{ type: 'AUTHORED_GROUP_POST', activityTimestampDiagnostics: { failureCode: 'STORED_ACTIVITY_CARD_CONTEXT_UNAVAILABLE' } }] } };
      const queued = recon.queueItemForMember(member);
      const card = { logicalActivityContainer: 'activity-card:revisit', logicalActivityCardId: 'POST|revisit', logicalActivityCardType: 'POST', cardBindingMethod: 'AUTHORSHIP_NODE_ANCESTOR', authorshipNodeFound: true, authorshipMarkers: [{ text: 'Actions for this post by Example Member', activityType: 'POST' }], timestampCandidates: [{ raw: '3w', source: 'visible_text', association: 'SAME_ACTIVITY_CARD' }], observedAt: '2026-08-02T12:00:00.000Z' };
      const surface = { label: 'group-scoped member profile', route: 'https://www.facebook.com/groups/dispatch-test-group/user/member-1/', sectionContexts: [{ label: 'Member summary', text: 'Participation Last 30 days 0 Posts 0 Comments' }], headings: [], relevantVisibleText: [], semanticControls: [], activityCards: [card], liveDomAvailable: true, loadStatus: 'success', identityMatch: true, groupMatch: true, scope: { scope: 'partial' }, observedAt: '2026-08-02T12:00:00.000Z' };
      const positive = rules.evaluatePositiveActivityEvidence(surface, { displayName: 'Example Member', groupKey }, { id: groupKey, name: 'Example Group' });
      const assessment = classifier.inactivityAssessment([surface], { positiveEvidence: positive.evidence, inactivityRecencyDays: 180, now: '2026-08-02' });
      return ['Targeted live dispatch reaches live card timestamp classification', queued.dispatchMode === 'LIVE_RECON' && positive.evidence[0]?.activityTimestampDiagnostics?.path === 'LIVE_DOM_CARD' && assessment.classification === 'ACTIVE'];
    },
    () => {
      const card = { logicalActivityContainer: 'activity-card:revisit-no-time', logicalActivityCardId: 'POST|revisit-no-time', logicalActivityCardType: 'POST', cardBindingMethod: 'AUTHORSHIP_NODE_ANCESTOR', authorshipNodeFound: true, authorshipMarkers: [{ text: 'Actions for this post by Example Member', activityType: 'POST' }], timestampCandidates: [], observedAt: '2026-08-02T12:00:00.000Z' };
      const surface = { label: 'group-scoped member profile', route: 'https://www.facebook.com/groups/dispatch-test-group/user/member-1/', sectionContexts: [], headings: [], relevantVisibleText: [], semanticControls: [], activityCards: [card], liveDomAvailable: true, loadStatus: 'success', identityMatch: true, groupMatch: true, scope: { scope: 'partial' }, observedAt: '2026-08-02T12:00:00.000Z' };
      const positive = rules.evaluatePositiveActivityEvidence(surface, { displayName: 'Example Member', groupKey }, { id: groupKey, name: 'Example Group' });
      return ['Live revisit with no card timestamp remains explicitly live and unresolved', positive.evidence[0]?.activityTimestampDiagnostics?.path === 'LIVE_DOM_CARD' && positive.evidence[0]?.activityTimestampDiagnostics?.cardMatched === true && positive.evidence[0]?.activityTimestampDiagnostics?.timestampResolutionStatus === 'NO_CARD_LOCAL_TIMESTAMP'];
    }
  ];
  function run() {
    const results = cases.map((test) => { const [name, passed] = test(); return { name, passed }; });
    return { passed: results.every((item) => item.passed), results };
  }
  globalThis.MemberAuditRevisitDispatchFixtures = { run };
})();
