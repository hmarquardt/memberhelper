'use strict';

(() => {
  const classifier = globalThis.MemberAudit.classifier;
  const rules = globalThis.MemberAudit.facebookRules;
  const now = '2026-08-02';
  const groupId = 'semantic-window-group';
  const base = `https://www.facebook.com/groups/${groupId}/user/member-1/`;
  const summaryEvidence = (activityType, value, extra = {}) => ({
    type: 'MEMBER_ACTIVITY_SUMMARY', activityType, value, confidence: 'explicit',
    description: `Member summary displayed ${value} ${activityType}`, source: 'Member summary', ...extra
  });
  const canonical = (sectionContexts) => ({
    label: 'group-scoped member profile', route: base, headings: ['Member Summary'],
    sectionContexts, relevantVisibleText: [], loadStatus: 'success', identityMatch: true, groupMatch: true,
    paginationObserved: false, scope: { scope: 'partial' }
  });
  const additional = (type) => ({
    label: type === 'COMMENTS' ? 'Comments' : 'Group Posts', activityViewType: type,
    route: `${base}${type.toLowerCase()}/`, headings: [type], sectionContexts: [], relevantVisibleText: [],
    loadStatus: 'success', identityMatch: true, groupMatch: true, paginationObserved: false, scope: { scope: 'ambiguous' }
  });
  const assess = (contexts, evidence) => classifier.inactivityAssessment([canonical(contexts), additional('POSTS'), additional('COMMENTS')], { positiveEvidence: evidence, inactivityRecencyDays: 180, now });

  const cases = [
    () => {
      const text = 'Moderation Actions taken on member activity in the last 90 days No moderation actions Participation Last 30 days All Posts Comments 0 Posts 1 Comment';
      const result = assess([{ label: 'Member summary', text }], [summaryEvidence('comments', 1, { sourceWindowDays: 90, sourceWindowLabel: 'last 90 days' })]);
      const item = result.recencyAssessment.recentActivityEvidence[0];
      const rejectedModeration = item?.scopeBindingRejectionReasons?.some((reason) => /Moderation Actions/.test(reason));
      return ['Competing moderation 90d and participation 30d binds positive comment to Participation', result.classification === 'ACTIVE' && item?.sourceWindowDays === 30 && item.sourceWindowSemanticType === 'PARTICIPATION' && item.sourceWindowSource === 'Member summary' && item.scopeBindingMethod === 'SECTION_CONTEXT_REPAIR' && rejectedModeration];
    },
    () => {
      const result = assess([{ label: 'Member summary', text: 'Participation Last 30 days All Posts Comments 1 Post 0 Comments' }], [summaryEvidence('posts', 1)]);
      const item = result.recencyAssessment.recentActivityEvidence[0];
      return ['Positive post binds to 30-day Participation section', result.classification === 'ACTIVE' && item?.sourceWindowDays === 30 && item.recencyEvidenceBasis === 'SOURCE_WINDOW'];
    },
    () => {
      const binding = rules.bindActivitySummaryWindow({ label: 'Member summary', text: 'No moderation actions in the last 90 days Participation Last 30 days 0 Posts 0 Comments' }, 'comments', 0);
      return ['Moderation 90d is never participation coverage for zero counts', binding.selected?.days === 30 && binding.candidates.some((item) => item.semanticType === 'MODERATION')];
    },
    () => {
      const result = assess([{ label: 'Member summary', text: 'Activity Last 60 days Archive Last 120 days 1 Comment' }], [summaryEvidence('comments', 1)]);
      const item = result.recencyAssessment.activityItemsConsidered[0];
      return ['Multiple unrelated windows remain unresolved', result.classification === 'UNKNOWN' && item?.recencyEvidenceBasis === 'UNRESOLVED' && item.scopeWindowDays === null];
    },
    () => {
      const evidence = summaryEvidence('comments', 1, {
        scope: { explicitWindowDays: 30, scopeLabel: 'Participation Last 30 days', semanticType: 'PARTICIPATION' },
        sourceWindowDays: 30, sourceWindowLabel: 'Participation Last 30 days', sourceWindowSemanticType: 'PARTICIPATION',
        scopeBindingMethod: 'STRUCTURED_SCOPE', scopeParserVersion: 2, scopeMigrationSource: 'CURRENT_LIVE_SURFACE'
      });
      const result = assess([{ label: 'Member summary', text: 'Moderation Actions last 90 days 1 administrative action' }], [evidence]);
      const item = result.recencyAssessment.recentActivityEvidence[0];
      return ['Structured Participation scope beats broader moderation text', result.classification === 'ACTIVE' && item?.sourceWindowDays === 30 && item.sourceWindowSemanticType === 'PARTICIPATION'];
    },
    () => {
      const result = assess([{ label: 'Member summary', text: 'Moderation Actions No moderation actions in last 90 days 1 Comment' }], [summaryEvidence('comments', 1)]);
      const item = result.recencyAssessment.activityItemsConsidered[0];
      return ['Moderation-only duration is not inferred as Participation scope', result.classification === 'UNKNOWN' && item?.recencyEvidenceBasis === 'UNRESOLVED' && item.scopeWindowDays === null];
    }
  ];

  function run() {
    const results = cases.map((test) => { const [name, passed] = test(); return { name, passed }; });
    return { passed: results.every((item) => item.passed), results };
  }

  globalThis.MemberAuditSemanticWindowFixtures = { run };
})();
