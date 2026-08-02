'use strict';

(() => {
  const rules = globalThis.MemberAudit.facebookRules;
  const classifier = globalThis.MemberAudit.classifier;
  const group = { id: '123456789012345', urlKey: '123456789012345', name: 'Example Community Group' };
  const member = { key: `${group.id}::group-user:123`, groupKey: group.id, memberId: '123', displayName: 'Example Member' };
  const base = `https://www.facebook.com/groups/${group.id}/user/123/`;
  const canonical = () => ({
    label: 'group-scoped member profile', route: base, headings: ['Member Summary'],
    sectionContexts: [
      { label: 'Member summary', text: 'Participation Last 30 days 0 Posts 0 Comments' },
      { label: 'Group Posts', text: 'Group Posts No posts to show' }
    ], relevantVisibleText: [], semanticControls: [], scope: { scope: 'partial' },
    loadStatus: 'success', identityMatch: true, groupMatch: true, paginationObserved: false
  });
  const contributions = () => ({
    label: 'contributions', route: `${base}contributions/`, headings: ['Contributions'], sectionContexts: [],
    relevantVisibleText: [], semanticControls: [], scope: { scope: 'ambiguous' }, loadStatus: 'success', identityMatch: true, groupMatch: true, paginationObserved: false
  });
  const comments = (extra = {}) => ({
    label: 'Comments', activityViewType: 'COMMENTS', route: base, headings: ['Comments'], sectionContexts: [],
    relevantVisibleText: [], semanticControls: [], scope: { scope: 'ambiguous' }, loadStatus: 'success', identityMatch: true, groupMatch: true,
    paginationObserved: false, logicalSurfaceIdentity: 'COMMENTS|fixture-comments', ...extra
  });
  const posts = (extra = {}) => ({
    label: 'Group Posts', activityViewType: 'POSTS', route: base, headings: ['Group Posts'], sectionContexts: [],
    relevantVisibleText: [], semanticControls: [], scope: { scope: 'ambiguous' }, loadStatus: 'success', identityMatch: true, groupMatch: true,
    paginationObserved: false, logicalSurfaceIdentity: 'POSTS|same-content', ...extra
  });
  const storedSixty = () => classifier.inactivityAssessment([canonical(), contributions()], { positiveEvidence: [] });

  const cases = [
    () => {
      const surface = comments({ relevantVisibleText: ['Example received 1 reaction on their comment 20 days ago.'] });
      const positive = rules.evaluatePositiveActivityEvidence(surface, member, group);
      const assessment = classifier.inactivityAssessment([canonical(), surface], { positiveEvidence: positive.evidence });
      return ['Comments control positive authored comment becomes ACTIVE', positive.evidence.some((item) => item.type === 'AUTHORED_GROUP_COMMENT') && assessment.classification === 'ACTIVE'];
    },
    () => {
      const assessment = classifier.inactivityAssessment([canonical(), comments(), contributions()], { positiveEvidence: [] });
      return ['Valid empty member Comments view earns negative coverage', assessment.coverage.commentsSurface.observed && assessment.reasonCodes.includes('COMMENTS_SURFACE_NO_AUTHORED_COMMENT_FOUND')];
    },
    () => {
      const [control] = rules.assessActivityControlCandidates([{ label: 'Comments', role: 'button', contextBound: false, identityMatch: true, groupMatch: true, readOnlyAllowed: true }]);
      return ['Generic unrelated Comments control is not safe to click', control.safeToClick === false];
    },
    () => {
      const [control] = rules.assessActivityControlCandidates([{ label: 'Comments', role: 'button', contextBound: true, identityMatch: false, groupMatch: true, readOnlyAllowed: true }]);
      return ['Identity-ambiguous Comments control is not safe to click', control.safeToClick === false];
    },
    () => {
      const assessment = classifier.inactivityAssessment([canonical(), comments({ groupMatch: false }), contributions()], { positiveEvidence: [] });
      return ['Group-mismatched Comments surface receives no negative credit', !assessment.reasonCodes.includes('COMMENTS_SURFACE_NO_AUTHORED_COMMENT_FOUND') && assessment.classification === 'UNKNOWN'];
    },
    () => {
      const assessment = classifier.inactivityAssessment([canonical(), comments({ paginationObserved: true }), contributions()], { positiveEvidence: [] });
      return ['Unexhausted Comments pagination remains UNKNOWN with penalty', assessment.classification === 'UNKNOWN' && assessment.reasonCodes.includes('PAGINATION_NOT_EXHAUSTED')];
    },
    () => {
      const equivalent = [posts(), posts({ route: `${base}posts/`, activeFilterLabels: ['Posts'] })];
      const unique = rules.dedupeLogicalSurfaces(equivalent);
      const assessment = classifier.inactivityAssessment([canonical(), ...equivalent, comments(), contributions()], { positiveEvidence: [] });
      return ['Equivalent Posts controls/routes are one logical surface', unique.length === 1 && assessment.scoreComponents.filter((item) => item.code === 'GROUP_POSTS_SURFACE_NO_AUTHORED_POST_FOUND').length === 1];
    },
    () => {
      const assessment = storedSixty();
      const revisit = classifier.reassessmentNeedsFacebook(assessment);
      return ['Stored 60-point case is now policy-decidable without Comments revisit', assessment.inactivityScore === 60 && assessment.classification === 'INACTIVE_CANDIDATE' && revisit.needed === false];
    },
    () => {
      const assessment = classifier.inactivityAssessment([canonical(), comments(), contributions()], { positiveEvidence: [] });
      const revisit = classifier.reassessmentNeedsFacebook(assessment);
      return ['Stored assessment with valid Comments needs no revisit', assessment.coverage.commentsSurface.observed && revisit.needed === false];
    },
    () => {
      const before = storedSixty();
      const after = classifier.inactivityAssessment([canonical(), comments(), contributions()], { positiveEvidence: [] });
      return ['Realistic 60 gains Comments and becomes 75-point candidate', before.inactivityScore === 60 && after.inactivityScore === 75 && after.classification === 'INACTIVE_CANDIDATE'];
    },
    () => {
      const positive = [{ type: 'AUTHORED_GROUP_COMMENT', confidence: 'explicit', explicitWindowDays: 30, description: 'Member-authored comment appeared during live Comments inspection in the Last 30 days context', source: 'Comments' }];
      const assessment = classifier.inactivityAssessment([canonical(), comments(), contributions()], { positiveEvidence: positive });
      return ['Live positive comment overrides all negative evidence', assessment.classification === 'ACTIVE'];
    },
    () => {
      const [control] = rules.assessActivityControlCandidates([{ label: 'Comments', role: 'button', contextBound: true, identityMatch: true, groupMatch: true, readOnlyAllowed: false, readOnlyReason: 'Destructive control denylist match' }]);
      const destructiveNamesAbsent = typeof globalThis.removeFacebookMember === 'undefined' && typeof globalThis.banFacebookMember === 'undefined';
      return ['Activity-control flow cannot invoke destructive action', !control.safeToClick && destructiveNamesAbsent];
    }
  ];

  function run() {
    const results = cases.map((test) => { const [name, passed] = test(); return { name, passed }; });
    return { passed: results.every((item) => item.passed), results };
  }

  globalThis.MemberAuditActivityControlFixtures = { run };
})();
