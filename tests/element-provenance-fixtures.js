'use strict';

// Browser fixture: exercises the live DOM candidate -> card -> timestamp path.
(() => {
  const rules = globalThis.MemberAudit.facebookRules;
  const classifier = globalThis.MemberAudit.classifier;
  const group = { id: 'element-provenance-group', name: 'Example Community Group' };
  const member = { displayName: 'Example Member', memberId: 'member-1', groupKey: group.id };
  const route = `https://www.facebook.com/groups/${group.id}/user/${member.memberId}/`;

  function render(html) {
    const host = document.querySelector('#fixture-host') || document.body;
    host.innerHTML = `<main>${html}</main>`;
    return rules.captureActivityCards('2026-08-02T12:00:00.000Z');
  }

  function surface(cards, extra = {}) {
    return {
      label: 'Group Posts', route, headings: [], relevantVisibleText: [], semanticControls: [], sectionContexts: [],
      activityCards: cards, liveAuthorshipCandidates: cards.liveAuthorshipCandidates || [], liveDomAvailable: true,
      loadStatus: 'success', identityMatch: true, groupMatch: true, observedAt: '2026-08-02T12:00:00.000Z', ...extra
    };
  }

  const cases = [
    () => {
      const cards = render('<article><span>Actions for this post by Example Member</span><a aria-label="July 12 at 8:14 PM">3w</a></article>');
      const result = rules.evaluatePositiveActivityEvidence(surface(cards), member, group);
      const item = result.evidence.find((e) => e.type === 'AUTHORED_GROUP_POST');
      return ['Element-backed post binds card and timestamp', cards.liveAuthorshipCandidates?.[0]?.node && item?.activityTimestampDiagnostics?.path === 'LIVE_DOM_CARD' && item.activityAt?.startsWith('2026-07-12')];
    },
    () => {
      const cards = render('<article><span>Actions for this post by Example Member</span><time datetime="2026-07-12T20:14:00Z">3w</time></article><article><span>Actions for this post by Example Member</span><time datetime="2026-06-01T20:14:00Z">9w</time></article>');
      const result = rules.evaluatePositiveActivityEvidence(surface(cards), member, group);
      const posts = result.evidence.filter((e) => e.type === 'AUTHORED_GROUP_POST');
      return ['Duplicate attribution keeps separate card identities', posts.length === 2 && new Set(posts.map((e) => e.logicalActivityCardId)).size === 2];
    },
    () => {
      const cards = render('<article><div role="comment"><span>Example Member received 1 reaction on their comment</span><time>2d</time></div></article>');
      const result = rules.evaluatePositiveActivityEvidence(surface(cards), member, group);
      const item = result.evidence.find((e) => e.type === 'AUTHORED_GROUP_COMMENT');
      return ['Comment origin binds without borrowing parent timestamp', item?.activityTimestampDiagnostics?.cardMatched === true && item?.type === 'AUTHORED_GROUP_COMMENT'];
    },
    () => {
      const cards = render('<article><span>Actions for this post by Example Member</span></article>');
      const result = rules.evaluatePositiveActivityEvidence(surface(cards), member, group);
      const item = result.evidence.find((e) => e.type === 'AUTHORED_GROUP_POST');
      return ['Bound card without timestamp is explicit unresolved evidence', item?.activityTimestampDiagnostics?.cardMatched === true && item.activityTimestampDiagnostics.timestampResolutionStatus === 'NO_CARD_LOCAL_TIMESTAMP'];
    },
    () => {
      const host = document.querySelector('#fixture-host') || document.body;
      host.innerHTML = '<main><div>Actions for this post by Example Member</div></main>';
      // Deliberately provide only serialized live text: this simulates a
      // detector that accepted a LIVE_DOM string after losing its Element.
      const surfaceRecord = { ...surface([]), headings: ['Actions for this post by Example Member'], liveAuthorshipCandidates: [], activityCards: [] };
      const result = rules.evaluatePositiveActivityEvidence(surfaceRecord, member, group);
      const assessment = classifier.inactivityAssessment([{ ...surfaceRecord, positiveEvidenceCandidates: result.candidates, liveAuthorshipDiagnostics: result.diagnostics }], { positiveEvidence: result.evidence, inactivityRecencyDays: 180, now: '2026-08-02' });
      return ['Text-only live candidate is rejected and blocks inactivity candidate', result.diagnostics?.[0]?.activityTimestampDiagnostics?.failureCode === 'LIVE_TEXT_ONLY_AUTHORSHIP_REJECTED' && assessment.classification === 'UNKNOWN'];
    }
  ];

  function run() {
    const results = cases.map((test) => {
      const [name, passed] = test();
      return { name, passed, failure: passed ? null : 'Expected element-provenance assertion was not satisfied.' };
    });
    return { passed: results.every((item) => item.passed), results };
  }

  globalThis.MemberAuditElementProvenanceFixtures = { run };
})();
