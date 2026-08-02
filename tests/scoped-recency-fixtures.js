'use strict';

(() => {
  const classifier = globalThis.MemberAudit.classifier;
  const now = '2026-08-01';
  const groupId = '123456789012345';
  const base = `https://www.facebook.com/groups/${groupId}/user/123/`;
  const canonical = (summaryText, extra = {}) => ({
    label: 'group-scoped member profile', route: base, headings: ['Member Summary'], relevantVisibleText: [], semanticControls: [],
    sectionContexts: summaryText ? [{ label: 'Member summary', text: summaryText }] : [],
    loadStatus: 'success', identityMatch: true, groupMatch: true, paginationObserved: false, scope: { scope: 'partial' }, ...extra
  });
  const posts = () => ({ label: 'Group Posts', activityViewType: 'POSTS', route: `${base}posts/`, headings: ['Group Posts'], sectionContexts: [], relevantVisibleText: [], loadStatus: 'success', identityMatch: true, groupMatch: true, paginationObserved: false, scope: { scope: 'ambiguous' } });
  const comments = () => ({ label: 'Comments', activityViewType: 'COMMENTS', route: `${base}comments/`, headings: ['Comments'], sectionContexts: [], relevantVisibleText: [], loadStatus: 'success', identityMatch: true, groupMatch: true, paginationObserved: false, scope: { scope: 'ambiguous' } });
  const surfaces = (summary = 'Participation Last 30 days 0 Posts 0 Comments') => [canonical(summary), posts(), comments()];
  const legacySummary = (activityType, value) => ({
    type: 'MEMBER_ACTIVITY_SUMMARY', confidence: 'explicit', activityType, value,
    description: `Member summary displayed ${value} ${activityType}`, source: 'Member summary'
  });
  const dated = (type, daysAgo) => ({ type, confidence: 'explicit', activityAt: classifier.shiftCalendarDays(now, -daysAgo), description: `${type} ${daysAgo} days ago`, source: 'member activity surface' });
  const assess = (summary, positiveEvidence, policy = 180, extra = {}) => classifier.inactivityAssessment(surfaces(summary), { positiveEvidence, inactivityRecencyDays: policy, now, ...extra });
  const cases = [
    () => {
      const result = assess('Participation Last 30 days 1 Post 0 Comments', [legacySummary('posts', 1)]);
      const item = result.recencyAssessment.recentActivityEvidence[0];
      return ['Last 30 days plus 1 Post is ACTIVE by source window', result.classification === 'ACTIVE' && item?.recencyEvidenceBasis === 'SOURCE_WINDOW' && item.sourceWindowDays === 30];
    },
    () => ['Last 30 days plus 7 Comments is ACTIVE', assess('Participation Last 30 days 0 Posts 7 Comments', [legacySummary('comments', 7)]).classification === 'ACTIVE'],
    () => ['Last 30 days plus positive Posts and Comments is ACTIVE', assess('Participation Last 30 days 3 Posts 8 Comments', [legacySummary('posts', 3), legacySummary('comments', 8)]).classification === 'ACTIVE'],
    () => ['Last 30 days zero/zero is not ACTIVE from summary alone', assess('Participation Last 30 days 0 Posts 0 Comments', []).classification !== 'ACTIVE'],
    () => ['Dated activity 20 days ago is ACTIVE', assess('Participation Last 30 days 0 Posts 0 Comments', [dated('AUTHORED_GROUP_COMMENT', 20)]).classification === 'ACTIVE'],
    () => ['Dated activity 179 days ago is ACTIVE', assess('Participation Last 30 days 0 Posts 0 Comments', [dated('AUTHORED_GROUP_POST', 179)]).classification === 'ACTIVE'],
    () => {
      const result = assess('Participation Last 30 days 0 Posts 0 Comments', [dated('AUTHORED_GROUP_COMMENT', 181)]);
      return ['Dated activity 181 days ago is stale', result.classification === 'INACTIVE_CANDIDATE' && result.recencyAssessment.activityItemsConsidered.some((item) => item.recency === 'STALE' && item.recencyEvidenceBasis === 'ITEM_DATE')];
    },
    () => {
      const result = assess('Participation Last 365 days 0 Posts 5 Comments', [legacySummary('comments', 5)]);
      const item = result.recencyAssessment.activityItemsConsidered[0];
      return ['Last 365 days positive without item date is UNKNOWN under 180-day policy', result.classification === 'UNKNOWN' && item?.recencyEvidenceBasis === 'UNRESOLVED' && item.sourceWindowDays === 365];
    },
    () => ['Undated unscoped authored post is UNKNOWN', assess('Participation Last 30 days 0 Posts 0 Comments', [{ type: 'AUTHORED_GROUP_POST', description: 'Member posted to current group', source: 'Group Posts' }]).classification === 'UNKNOWN'],
    () => {
      const result = assess('Participation Last 30 days 1 Post 7 Comments', [legacySummary('posts', 1), legacySummary('comments', 7)]);
      return ['Stored prior ACTIVE summary stays ACTIVE without revisit', result.classification === 'ACTIVE' && classifier.reassessmentNeedsFacebook(result).needed === false && /participation summary/i.test(result.reason)];
    },
    () => ['Stored prior ACTIVE with stale dated evidence can become candidate', assess('Participation Last 30 days 0 Posts 0 Comments', [dated('AUTHORED_GROUP_COMMENT', 240)]).classification === 'INACTIVE_CANDIDATE'],
    () => {
      const totals = classifier.reassessmentTotals([
        { classification: 'ACTIVE', activityInspected: true, activityReconState: 'ACTIVE_EVIDENCE_FOUND' },
        { classification: 'ACTIVE', activityInspected: true, activityReconState: 'ACTIVE_EVIDENCE_FOUND' },
        { classification: 'INACTIVE_CANDIDATE', activityInspected: true, activityReconState: 'INACTIVE_CANDIDATE' },
        { classification: 'UNKNOWN', activityInspected: false, activityReconState: 'AWAITING_ACTIVITY_RECON' }
      ]);
      return ['Reassessment totals retain completed ACTIVE records', totals.active === 2 && totals.inactiveCandidates === 1 && totals.eligibleInspected === 3 && totals.awaitingActivityRecon === 1];
    },
    () => {
      const scoped30 = [legacySummary('comments', 1)];
      const scoped365 = [legacySummary('comments', 1)];
      return ['Changing policy preserves source-window logic', assess('Participation Last 30 days 0 Posts 1 Comment', scoped30, 90).classification === 'ACTIVE' && assess('Participation Last 365 days 0 Posts 1 Comment', scoped365, 180).classification === 'UNKNOWN' && assess('Participation Last 365 days 0 Posts 1 Comment', scoped365, 365).classification === 'ACTIVE'];
    },
    () => {
      const result = assess('Participation Last 30 days 0 Posts 0 Comments', [{
        ...legacySummary('comments', 4), scope: { explicitWindowDays: 30, scopeLabel: 'Participation Last 30 days', semanticType: 'PARTICIPATION' },
        sourceWindowDays: 30, sourceWindowLabel: 'Participation Last 30 days', sourceWindowSemanticType: 'PARTICIPATION',
        scopeParserVersion: 2, scopeMigrationSource: 'CURRENT_LIVE_SURFACE', scopeBindingMethod: 'STRUCTURED_SCOPE'
      }]);
      return ['Recent positive evidence overrides negative zero signals', result.classification === 'ACTIVE' && result.reasonCodes.includes('RECENT_POSITIVE_EVIDENCE_OVERRIDES_NEGATIVE')];
    }
  ];
  function run() {
    const results = cases.map((test) => { const [name, passed] = test(); return { name, passed }; });
    return { passed: results.every((item) => item.passed), results };
  }
  globalThis.MemberAuditScopedRecencyFixtures = { run };
})();
