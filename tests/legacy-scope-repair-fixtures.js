'use strict';

(() => {
  const classifier = globalThis.MemberAudit.classifier;
  const now = '2026-08-02';
  const groupKey = 'legacy-repair-group';
  const route = `https://www.facebook.com/groups/${groupKey}/user/member-1/`;
  const contextSurface = (text) => ({
    label: 'group-scoped member profile', route, headings: ['Member Summary'],
    sectionContexts: [{ label: 'Member summary', text }], relevantVisibleText: [], loadStatus: 'success',
    identityMatch: true, groupMatch: true, paginationObserved: false, scope: { scope: 'partial' }, observedAt: '2026-07-31T12:00:00.000Z'
  });
  const legacy = (activityType, value, days, label = `last ${days} days`) => ({
    type: 'MEMBER_ACTIVITY_SUMMARY', confidence: 'explicit', activityType, value,
    description: `Member summary displayed ${value} ${activityType}`, source: 'Member summary',
    scope: { explicitWindowDays: days, scopeLabel: label, semanticType: 'PARTICIPATION' },
    sourceWindowDays: days, sourceWindowLabel: label, sourceWindowSemanticType: 'PARTICIPATION',
    scopeBindingMethod: 'STRUCTURED_SCOPE'
  });
  const current = (activityType, value, days) => ({
    ...legacy(activityType, value, days, `Participation Last ${days} days`),
    scopeParserVersion: 2, scopeMigrationSource: 'CURRENT_LIVE_SURFACE', scopeObservedAt: '2026-08-01T12:00:00.000Z'
  });
  const assess = (text, evidence) => classifier.inactivityAssessment([contextSurface(text)], { positiveEvidence: evidence, inactivityRecencyDays: 180, now });
  const repairedItem = (result, type) => result.normalizedPositiveEvidence.find((item) => item.activityType === type);

  function totalsDataset() {
    const members = [];
    for (let index = 0; index < 620; index += 1) {
      const classification = index === 0 ? 'ACTIVE' : index < 47 ? 'ACTIVE' : index < 90 ? 'INACTIVE_CANDIDATE' : index < 144 ? 'UNKNOWN' : null;
      members.push({
        key: `${groupKey}:eligible-${index}`, groupKey, eligibleForActivityReview: true,
        eligibilityClassification: 'ELIGIBLE', eligibilityEvaluatedAt: now,
        activityReconState: classification === 'ACTIVE' ? 'ACTIVE_EVIDENCE_FOUND' : classification === 'INACTIVE_CANDIDATE' ? 'INACTIVE_CANDIDATE' : classification === 'UNKNOWN' ? 'UNKNOWN_ACTIVITY' : 'AWAITING_ACTIVITY_RECON',
        activityInspectionStatus: classification ? 'COMPLETE' : 'AWAITING_RECON',
        ...(classification ? { activityInspection: { classification, completedAt: `${now}T12:00:00.000Z` } } : {})
      });
    }
    for (let index = 0; index < 99; index += 1) members.push({ key: `${groupKey}:grace-${index}`, groupKey, eligibleForActivityReview: false, eligibilityClassification: 'GRACE_PERIOD', eligibilityEvaluatedAt: now });
    for (let index = 0; index < 29; index += 1) members.push({ key: `${groupKey}:join-${index}`, groupKey, eligibleForActivityReview: false, eligibilityClassification: 'JOIN_DATE_UNKNOWN', eligibilityEvaluatedAt: now });
    for (let index = 0; index < 2; index += 1) members.push({ key: `${groupKey}:exempt-${index}`, groupKey, eligibleForActivityReview: false, eligibilityClassification: 'EXEMPT', groupRole: index ? 'MODERATOR' : 'ADMIN', eligibilityEvaluatedAt: now });
    return members;
  }

  const mixed = 'Moderation Actions taken on member activity in the last 90 days No moderation actions Participation Last 30 days All Posts Comments 1 Post 7 Comments';
  const cases = [
    () => {
      const result = assess('Moderation Actions taken on member activity in the last 90 days Participation Last 30 days All Posts Comments 0 Posts 1 Comment', [legacy('comments', 1, 90)]);
      const item = repairedItem(result, 'comments');
      return ['Legacy 90 with moderation 90 and participation 30 comment repairs to 30', result.classification === 'ACTIVE' && item?.sourceWindowDays === 30 && item.scopeBindingMethod === 'SECTION_CONTEXT_REPAIR' && item.scopeRepair?.conflictDetected === true && item.scopeRepair?.rejectedWindow?.semanticType === 'MODERATION'];
    },
    () => {
      const result = assess(mixed, [legacy('posts', 1, 90), legacy('comments', 7, 90)]);
      const repaired = result.normalizedPositiveEvidence;
      return ['Legacy post and comment evidence both repair from 90 to 30', result.classification === 'ACTIVE' && repaired.length === 2 && repaired.every((item) => item.sourceWindowDays === 30 && item.scopeMigrationSource === 'LEGACY_STORED_SURFACE')];
    },
    () => {
      const result = assess('Participation Last 30 days 0 Posts 1 Comment', [legacy('comments', 1, 30, 'Participation Last 30 days')]);
      const item = repairedItem(result, 'comments');
      return ['Matching legacy 30-day Participation scope is retained', result.classification === 'ACTIVE' && item?.sourceWindowDays === 30 && item.scopeRepair?.conflictDetected === false];
    },
    () => {
      const result = assess('Participation Last 90 days 0 Posts 1 Comment', [legacy('comments', 1, 90, 'Participation Last 90 days')]);
      const item = repairedItem(result, 'comments');
      return ['Matching legacy 90-day Participation scope is retained', result.classification === 'ACTIVE' && item?.sourceWindowDays === 90 && item.scopeRepair?.conflictDetected === false];
    },
    () => {
      const result = assess('Moderation Actions No moderation actions in the last 90 days 1 Comment', [legacy('comments', 1, 90)]);
      const item = repairedItem(result, 'comments');
      return ['Moderation-only legacy 90 is rejected and unresolved', result.classification === 'UNKNOWN' && item?.sourceWindowDays === undefined && item.scopeBindingMethod === 'UNRESOLVED' && item.scopeRepair?.rejectedWindow?.semanticType === 'MODERATION'];
    },
    () => {
      const result = assess('Participation Last 30 days 1 Comment Participation Last 180 days 1 Comment', [legacy('comments', 1, 90)]);
      const item = repairedItem(result, 'comments');
      return ['Two matching Participation sections remain unresolved', result.classification === 'UNKNOWN' && item?.sourceWindowDays === undefined && item.scopeBindingMethod === 'UNRESOLVED'];
    },
    () => {
      const evidence = current('comments', 1, 30);
      const result = assess('Participation Last 30 days 0 Posts 1 Comment', [evidence]);
      const item = repairedItem(result, 'comments');
      return ['Trusted current-parser scope is not rewritten', result.classification === 'ACTIVE' && item.scopeBindingMethod === 'STRUCTURED_SCOPE' && item.scopeMigrationSource === 'CURRENT_LIVE_SURFACE' && !item.scopeRepair];
    },
    () => {
      const evidence = legacy('comments', 1, 90, 'Participation Last 90 days');
      const result = classifier.inactivityAssessment([], { positiveEvidence: [evidence], inactivityRecencyDays: 180, now });
      const item = repairedItem(result, 'comments');
      return ['Explicit non-conflicting legacy Participation label can be retained without broader context', result.classification === 'ACTIVE' && item?.sourceWindowDays === 90 && item.scopeBindingMethod === 'STRUCTURED_SCOPE_REPAIR'];
    },
    () => {
      const evidence = legacy('comments', 7, 90);
      const result = assess(mixed, [evidence]);
      const revisit = classifier.reassessmentNeedsFacebook(result);
      const persistedReassessment = classifier.inactivityAssessment([], { positiveEvidence: result.normalizedPositiveEvidence, inactivityRecencyDays: 180, now });
      return ['Existing ACTIVE corrupt scope repairs locally and remains ACTIVE', classifier.scopeRepairNeeded(evidence) && result.classification === 'ACTIVE' && revisit.needed === false && !classifier.scopeRepairNeeded(repairedItem(result, 'comments')) && persistedReassessment.classification === 'ACTIVE' && persistedReassessment.normalizedPositiveEvidence[0].scopeRepair?.repairedSourceWindowDays === 30];
    },
    () => {
      const result = assess('Moderation Actions last 90 days Participation Last 30 days 0 Posts 1 Comment', [legacy('comments', 1, 90)]);
      return ['Existing UNKNOWN can become ACTIVE from local stored scope repair', result.classification === 'ACTIVE' && classifier.reassessmentNeedsFacebook(result).needed === false && result.recencyAssessment.recentActivityEvidence[0]?.recencyEvidenceBasis === 'SOURCE_WINDOW'];
    },
    () => {
      const members = totalsDataset();
      const before = classifier.computeGroupTotals(members, { groupKey, now });
      const result = assess(mixed, [legacy('comments', 7, 90)]);
      members[0].activityInspection = { classification: result.classification, completedAt: `${now}T12:00:00.000Z` };
      members[0].activityReconState = 'ACTIVE_EVIDENCE_FOUND';
      const after = classifier.computeGroupTotals(members, { groupKey, now });
      return ['Local scope repair preserves full-group totals', before.discovered === 750 && after.discovered === 750 && before.eligibilityEvaluated === after.eligibilityEvaluated && before.olderThanMinimumMonths === after.olderThanMinimumMonths && before.gracePeriod === after.gracePeriod && before.joinDateUnknown === after.joinDateUnknown && before.exemptRoles === after.exemptRoles];
    }
  ];

  function run() {
    const results = cases.map((test) => { const [name, passed] = test(); return { name, passed }; });
    return { passed: results.every((item) => item.passed), results };
  }

  globalThis.MemberAuditLegacyScopeRepairFixtures = { run };
})();
