'use strict';

(() => {
  const review = globalThis.MemberAudit.reviewQueue;
  const group = 'review-group';
  const member = (key, state = 'INACTIVE_CANDIDATE', extra = {}) => ({ key, groupKey: group, memberId: key, displayName: `Member ${key}`, eligibleForActivityReview: true, eligibilityClassification: 'ELIGIBLE', activityReconState: state, ...extra });
  const candidate = (key, extra = {}) => member(key, 'INACTIVE_CANDIDATE', extra);
  const build = (members, classifications = [], decisions = []) => review.buildReviewModel(members, classifications, decisions, group);
  const cases = [
    () => { const model = build(Array.from({ length: 53 }, (_, i) => candidate(`c${i}`)), []); return ['53 persisted candidates independent of current run', model.counts.canonicalCandidateCount === 53 && model.models.filter((x) => x.normalizedClassification === 'INACTIVE_CANDIDATE').length === 53]; },
    () => { const model = build([candidate('v3')], [{ memberKey: 'v3', classification: 'INACTIVE_CANDIDATE', inactivityAssessment: { schemaVersion: 3 } }]); return ['Historical schema v3 candidate visible', model.counts.canonicalCandidateCount === 1]; },
    () => { const model = build([candidate('current')], [{ memberKey: 'current', classification: 'INACTIVE_CANDIDATE', inactivityAssessment: { schemaVersion: 5 } }]); return ['Current schema candidate visible', model.models[0].normalizedClassification === 'INACTIVE_CANDIDATE']; },
    () => { const model = build([candidate('sparse')]); return ['Sparse candidate renders gracefully', model.models[0].confidence === null && model.models[0].inactivityScore === null]; },
    () => { const model = build([candidate('no-assessment')]); return ['Candidate without assessment visible', model.counts.canonicalCandidateCount === 1]; },
    () => { const model = build([member('unknown', 'UNKNOWN_ACTIVITY')]); return ['Unknown is isolated from candidates', model.counts.UNKNOWN === 1 && model.counts.INACTIVE_CANDIDATE === 0]; },
    () => { const model = build([member('active', 'ACTIVE_EVIDENCE_FOUND')]); return ['Active is isolated from candidates', model.counts.ACTIVE === 1 && model.counts.INACTIVE_CANDIDATE === 0]; },
    () => { const model = build([member('awaiting', 'AWAITING_ACTIVITY_RECON')]); return ['Awaiting is excluded from review tabs', model.counts.AWAITING === 1 && model.counts.INACTIVE_CANDIDATE === 0]; },
    () => { const model = build([candidate('keep')], [], [{ key: 'keep', memberKey: 'keep', groupKey: group, decision: 'KEEP' }]); return ['KEEP preserves candidate and decision filter', model.counts.canonicalCandidateCount === 1 && model.models[0].manualDecision === 'KEEP']; },
    () => { const model = build([candidate('remove')], [], [{ key: 'remove', memberKey: 'remove', groupKey: group, decision: 'WOULD_REMOVE' }]); return ['WOULD_REMOVE preserves candidate and decision filter', model.counts.canonicalCandidateCount === 1 && model.counts.wouldRemove === 1]; },
    () => { const model = build([candidate('persist')], [], [{ key: 'persist', memberKey: 'persist', groupKey: group, decision: 'KEEP', decidedAt: '2026-01-01', note: 'reviewed' }]); const rebuilt = build([candidate('persist')], [], [{ key: 'persist', memberKey: 'persist', groupKey: group, decision: 'KEEP', decidedAt: '2026-01-01', note: 'reviewed' }]); return ['Decision survives normalized model rebuild', model.models[0].manualDecision === rebuilt.models[0].manualDecision && rebuilt.models[0].manualNote === 'reviewed']; },
    () => { const model = build([candidate('same'), candidate('same2', { memberId: 'different', displayName: 'Member same' })]); return ['Same display names remain independent', model.models.length === 2 && new Set(model.models.map((x) => x.memberKey)).size === 2]; },
    () => { const model = build([member('conflict', 'ACTIVE_EVIDENCE_FOUND')], [], [{ key: 'conflict', memberKey: 'conflict', groupKey: group, decision: 'WOULD_REMOVE' }]); return ['ACTIVE after WOULD_REMOVE preserves decision conflict input', model.models[0].normalizedClassification === 'ACTIVE' && model.models[0].manualDecision === 'WOULD_REMOVE']; },
    () => { const model = build([candidate('other', { groupKey: 'other-group' }), candidate('here')]); return ['Different group excluded', model.models.length === 1 && model.models[0].memberKey === 'here']; },
    () => { const model = build([candidate('one')]); return ['Canonical count remains available for render mismatch diagnostics', model.counts.canonicalCandidateCount === 1]; },
    () => { const model = build([...Array.from({ length: 53 }, (_, i) => candidate(`c${i}`)), ...Array.from({ length: 5 }, (_, i) => member(`u${i}`, 'UNKNOWN_ACTIVITY')), ...Array.from({ length: 22 }, (_, i) => member(`a${i}`, 'ACTIVE_EVIDENCE_FOUND')), ...Array.from({ length: 540 }, (_, i) => member(`w${i}`, 'AWAITING_ACTIVITY_RECON'))]); return ['53/5/22/540 populations do not cross-contaminate', model.counts.INACTIVE_CANDIDATE === 53 && model.counts.UNKNOWN === 5 && model.counts.ACTIVE === 22 && model.counts.AWAITING === 540]; },
    () => { const model = build([member('legacy-unknown', null, { activityReconState: null })], [{ memberKey: 'legacy-unknown', classification: 'UNKNOWN' }]); return ['Legacy explicit unknown normalizes to Unknown', model.counts.UNKNOWN === 1]; },
    () => { const model = build([member('ambiguous', null, { activityReconState: null, eligibleForActivityReview: true })]); return ['Ambiguous unclassified record does not inflate Unknown', model.counts.UNKNOWN === 0 && model.counts.AWAITING === 1]; },
    () => { const model = build([candidate('fallback', { eligibilityClassification: null, eligibleForActivityReview: true })]); return ['Eligibility fallback supports legacy candidate', model.counts.canonicalCandidateCount === 1]; }
  ];
  function run() { const results = cases.map((test) => { const [name, passed] = test(); return { name, passed, failure: passed ? null : 'Expected review-model assertion was not satisfied.' }; }); return { passed: results.every((item) => item.passed), results }; }
  globalThis.MemberAuditReviewQueueFixtures = { run };
})();
