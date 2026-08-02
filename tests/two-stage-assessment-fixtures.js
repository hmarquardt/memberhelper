'use strict';

(() => {
  const rules = globalThis.MemberAudit.facebookRules;
  const classifier = globalThis.MemberAudit.classifier;
  const group = { id: '123456789012345', urlKey: '123456789012345', name: 'Example Community Group' };
  const member = { key: `${group.id}::group-user:123`, groupKey: group.id, memberId: '123', displayName: 'Example Member' };
  const canonical = (extra = {}) => ({
    label: 'group-scoped member profile', route: `https://www.facebook.com/groups/${group.id}/user/123/`, headings: [], relevantVisibleText: [], semanticControls: [], sectionContexts: [], loadStatus: 'success', identityMatch: true, groupMatch: true, paginationObserved: false, ...extra
  });
  const contributions = (extra = {}) => ({
    label: 'contributions', route: `https://www.facebook.com/groups/${group.id}/user/123/contributions/`, headings: ['Contributions'], relevantVisibleText: [], semanticControls: [], sectionContexts: [], loadStatus: 'success', identityMatch: true, groupMatch: true, paginationObserved: false, ...extra
  });
  const groupPosts = (extra = {}) => ({
    label: 'Group Posts', route: `https://www.facebook.com/groups/${group.id}/user/123/posts/`, headings: ['Group Posts'], relevantVisibleText: [], semanticControls: [], sectionContexts: [], scope: { scope: 'ambiguous' }, loadStatus: 'success', identityMatch: true, groupMatch: true, paginationObserved: false, ...extra
  });
  const comments = (extra = {}) => ({
    label: 'Comments', route: `https://www.facebook.com/groups/${group.id}/user/123/comments/`, headings: ['Comments'], relevantVisibleText: [], semanticControls: [], sectionContexts: [], scope: { scope: 'ambiguous' }, loadStatus: 'success', identityMatch: true, groupMatch: true, paginationObserved: false, ...extra
  });
  const candidateSurfaces = (extraGroupPosts = {}) => [
    canonical({ sectionContexts: [{ label: 'Member summary', text: 'Participation Last 30 days 0 Posts 0 Comments' }], scope: { scope: 'partial' } }),
    groupPosts(extraGroupPosts),
    comments(),
    contributions()
  ];
  const cases = [
    () => {
      const surface = canonical({ sectionContexts: [{ label: 'Member summary', text: 'Participation Last 30 days 0 Posts 7 Comments' }] });
      const positive = rules.evaluatePositiveActivityEvidence(surface, member, group);
      return ['ACTIVE from positive comment count', positive.evidence.some((item) => item.type === 'MEMBER_ACTIVITY_SUMMARY')];
    },
    () => {
      const text = 'Example Member posted to Example Community Group';
      const positive = rules.evaluatePositiveActivityEvidence(canonical({ headings: [text], relevantVisibleText: [text] }), member, group);
      return ['ACTIVE from authored post', positive.evidence.some((item) => item.type === 'AUTHORED_GROUP_POST')];
    },
    () => {
      const positive = rules.evaluatePositiveActivityEvidence(contributions({ relevantVisibleText: ['Example received 1 reaction on their comment.'] }), member, group);
      return ['ACTIVE from authored Contributions comment', positive.evidence.some((item) => item.type === 'AUTHORED_GROUP_COMMENT')];
    },
    () => {
      const result = classifier.inactivityAssessment(candidateSurfaces(), { positiveEvidence: [] });
      return ['Candidate from Last 30 days zeros plus additional coverage', result.classification === 'INACTIVE_CANDIDATE' && result.minimumCoverageMet && result.inactivityScore >= 70];
    },
    () => {
      const result = classifier.inactivityAssessment([canonical({ sectionContexts: [{ label: 'Member summary', text: 'Participation Last 30 days 0 Posts 0 Comments' }] })], { positiveEvidence: [], surfaceAttempts: [{ route: '/groups/x/user/123/posts/', status: 'failed' }] });
      return ['Additional surface failure remains UNKNOWN', result.classification === 'UNKNOWN'];
    },
    () => {
      const positive = [{ type: 'AUTHORED_GROUP_POST', confidence: 'explicit', explicitWindowDays: 30, description: 'Hidden post attribution found in the Last 30 days activity context', source: 'Group Posts' }];
      const result = classifier.inactivityAssessment(candidateSurfaces(), { positiveEvidence: positive });
      return ['Zero counts plus hidden positive becomes ACTIVE', result.classification === 'ACTIVE'];
    },
    () => {
      const surfaces = candidateSurfaces({ identityMatch: false });
      const result = classifier.inactivityAssessment(surfaces, { positiveEvidence: [] });
      return ['Ambiguous identity remains UNKNOWN', result.classification === 'UNKNOWN' && result.reasonCodes.includes('IDENTITY_MATCH_UNCERTAIN')];
    },
    () => {
      const surfaces = candidateSurfaces({ paginationObserved: true });
      const result = classifier.inactivityAssessment(surfaces, { positiveEvidence: [] });
      return ['Pagination partial coverage remains UNKNOWN or penalized', result.classification === 'UNKNOWN' && result.reasonCodes.includes('PAGINATION_NOT_EXHAUSTED')];
    },
    () => {
      const storedUnknown = { surfacesObserved: candidateSurfaces(), positiveEvidence: [], finalReconState: 'UNKNOWN_ACTIVITY' };
      const result = classifier.inactivityAssessment(storedUnknown.surfacesObserved, { positiveEvidence: storedUnknown.positiveEvidence });
      return ['Existing UNKNOWN reassesses from stored evidence', result.classification === 'INACTIVE_CANDIDATE'];
    },
    () => {
      const conflict = classifier.manualDecisionConflict('ACTIVE', { decision: 'WOULD_REMOVE' });
      return ['WOULD_REMOVE plus later ACTIVE produces conflict', conflict?.type === 'ACTIVE_AFTER_WOULD_REMOVE'];
    }
  ];
  function run() {
    const results = cases.map((test) => { const [name, passed] = test(); return { name, passed }; });
    return { passed: results.every((item) => item.passed), results };
  }
  globalThis.MemberAuditTwoStageFixtures = { run };
})();
