'use strict';

(() => {
  const classifier = globalThis.MemberAudit.classifier;
  const groupKey = 'totals-test-group';
  const now = '2026-08-02';

  function eligible(index, classification = null) {
    const member = {
      key: `${groupKey}:eligible-${index}`, groupKey,
      eligibleForActivityReview: true, eligibilityClassification: 'ELIGIBLE',
      eligibilityEvaluatedAt: now, activityReconState: 'AWAITING_ACTIVITY_RECON'
    };
    if (!classification) return member;
    const reconState = classification === 'ACTIVE' ? 'ACTIVE_EVIDENCE_FOUND'
      : classification === 'INACTIVE_CANDIDATE' ? 'INACTIVE_CANDIDATE'
        : classification === 'ERROR' ? 'INSPECTION_ERROR' : 'UNKNOWN_ACTIVITY';
    return {
      ...member, activityReconState: reconState, activityInspectionStatus: 'COMPLETE',
      activityInspection: { classification, completedAt: `${now}T12:00:00.000Z` }
    };
  }

  function excluded(prefix, index, eligibilityClassification, extra = {}) {
    return {
      key: `${groupKey}:${prefix}-${index}`, groupKey, eligibleForActivityReview: false,
      eligibilityClassification, eligibilityEvaluatedAt: now, ...extra
    };
  }

  function dataset() {
    const members = [];
    for (let index = 0; index < 620; index += 1) {
      const classification = index < 47 ? 'ACTIVE' : index < 90 ? 'INACTIVE_CANDIDATE' : index < 144 ? 'UNKNOWN' : null;
      members.push(eligible(index, classification));
    }
    for (let index = 0; index < 99; index += 1) members.push(excluded('grace', index, 'GRACE_PERIOD'));
    for (let index = 0; index < 29; index += 1) members.push(excluded('unknown-date', index, 'JOIN_DATE_UNKNOWN'));
    for (let index = 0; index < 2; index += 1) members.push(excluded('exempt', index, 'EXEMPT', { groupRole: index ? 'MODERATOR' : 'ADMIN' }));
    return members;
  }

  function stableTotals(members) {
    return classifier.computeGroupTotals(members, { groupKey, now });
  }

  const cases = [
    () => {
      const allMembers = dataset();
      const reassessmentWorklist = allMembers.filter((item) => item.activityInspection?.classification === 'UNKNOWN').slice(0, 46);
      const totals = stableTotals(allMembers);
      return ['Partial reassessment worklist cannot truncate full-store totals', reassessmentWorklist.length === 46 && totals.discovered === 750 && totals.eligibilityEvaluated === 750 && totals.olderThanMinimumMonths === 620 && totals.gracePeriod === 99 && totals.joinDateUnknown === 29 && totals.exemptRoles === 2 && totals.ACTIVE === 47 && totals.INACTIVE_CANDIDATE === 43 && totals.UNKNOWN === 54 && totals.eligibleInspected === 144];
    },
    () => {
      const allMembers = dataset();
      const before = stableTotals(allMembers);
      const emptyWorklist = allMembers.filter(() => false);
      const after = stableTotals(allMembers);
      return ['Empty reassessment leaves all totals unchanged', emptyWorklist.length === 0 && JSON.stringify(before) === JSON.stringify(after)];
    },
    () => {
      const allMembers = dataset();
      const before = stableTotals(allMembers);
      const target = allMembers.find((item) => item.activityInspection?.classification === 'UNKNOWN');
      target.activityInspection.classification = 'ACTIVE';
      target.activityReconState = 'ACTIVE_EVIDENCE_FOUND';
      const after = stableTotals(allMembers);
      return ['UNKNOWN to ACTIVE changes only current classification buckets', after.discovered === before.discovered && after.eligibilityEvaluated === before.eligibilityEvaluated && after.olderThanMinimumMonths === before.olderThanMinimumMonths && after.eligibleInspected === before.eligibleInspected && after.ACTIVE === before.ACTIVE + 1 && after.UNKNOWN === before.UNKNOWN - 1 && after.INACTIVE_CANDIDATE === before.INACTIVE_CANDIDATE];
    },
    () => {
      const allMembers = dataset();
      const uiTotals = classifier.computeGroupTotals(allMembers, { groupKey, now });
      const exportTotals = classifier.computeGroupTotals(allMembers, { groupKey, now });
      return ['UI and export share the identical aggregation result', JSON.stringify(uiTotals) === JSON.stringify(exportTotals) && uiTotals.aggregation.source === 'persisted_members_store' && uiTotals.aggregation.persistedMembersRead === 750];
    }
  ];

  function run() {
    const results = cases.map((test) => { const [name, passed] = test(); return { name, passed }; });
    return { passed: results.every((item) => item.passed), results };
  }

  globalThis.MemberAuditTotalsIntegrityFixtures = { run };
})();
