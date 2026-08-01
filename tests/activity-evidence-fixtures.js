'use strict';

// Browser-runnable synthetic regression fixtures derived from observed UI
// shapes. Names and identifiers are fictional; no audit export is included.
(() => {
  const rules = globalThis.MemberAudit.facebookRules;
  const group = { id: '123456789012345', urlKey: '123456789012345', name: 'Example Community Group' };
  const baseSurface = (memberId, fields = {}) => ({
    label: 'group-scoped member profile', route: `https://www.facebook.com/groups/${group.id}/user/${memberId}/`,
    headings: [], relevantVisibleText: [], semanticControls: [], sectionContexts: [], ...fields
  });
  const fixtures = [
    {
      name: 'Commenter Example has positive summary and authored post despite zero posts',
      member: { displayName: 'Commenter Example', memberId: 'member-a', groupKey: group.id },
      surface: baseSurface('member-a', {
        headings: ['Commenter Example posted to Example Community Group'],
        relevantVisibleText: ['Commenter Example posted to Example Community Group'],
        semanticControls: [{ label: 'Actions for this post by Commenter Example', ariaLabel: 'Actions for this post by Commenter Example' }],
        sectionContexts: [{ label: 'Member summary', text: '0 Posts 17 Comments' }]
      }),
      expectedTypes: ['MEMBER_ACTIVITY_SUMMARY', 'AUTHORED_GROUP_POST'], rejectedZero: true
    },
    {
      name: 'Poster Example positive post/comment summary stops on canonical surface',
      member: { displayName: 'Poster Example', memberId: 'member-b', groupKey: group.id },
      surface: baseSurface('member-b', {
        headings: ['Poster Example posted to Example Community Group'],
        relevantVisibleText: ['Poster Example posted to Example Community Group'],
        sectionContexts: [{ label: 'Recent activity', text: '10 Posts 16 Comments' }]
      }),
      expectedTypes: ['MEMBER_ACTIVITY_SUMMARY', 'AUTHORED_GROUP_POST']
    },
    {
      name: 'Contributions wording proves an authored comment',
      member: { displayName: 'Commenter Example', memberId: 'member-a', groupKey: group.id },
      surface: baseSurface('member-a', {
        label: 'contributions', route: `https://www.facebook.com/groups/${group.id}/user/member-a/contributions/`,
        relevantVisibleText: ['Commenter received 1 reaction on their comment.']
      }),
      expectedTypes: ['AUTHORED_GROUP_COMMENT']
    },
    {
      name: 'Generic engagement received is insufficient',
      member: { displayName: 'Commenter Example', memberId: 'member-a', groupKey: group.id },
      surface: baseSurface('member-a', { relevantVisibleText: ['Like: 3 people'] }),
      expectedTypes: [], rejectedGeneric: true
    }
  ];

  function run() {
    const results = fixtures.map((fixture) => {
      const result = rules.evaluatePositiveActivityEvidence(fixture.surface, fixture.member, group);
      const types = new Set(result.evidence.map((item) => item.type));
      const missing = fixture.expectedTypes.filter((type) => !types.has(type));
      const zeroRejected = !fixture.rejectedZero || result.candidates.some((item) => item.value === 0 && item.accepted === false);
      const genericRejected = !fixture.rejectedGeneric || result.candidates.some((item) => /Like: 3 people/i.test(item.candidate) && item.accepted === false);
      return { fixture: fixture.name, passed: missing.length === 0 && zeroRejected && genericRejected && (fixture.expectedTypes.length > 0 || result.evidence.length === 0), missing, evidence: result.evidence, candidates: result.candidates };
    });
    return { passed: results.every((item) => item.passed), results };
  }

  globalThis.MemberAuditActivityEvidenceFixtures = { fixtures, run };
})();
