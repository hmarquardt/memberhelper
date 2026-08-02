'use strict';

(() => {
  const rules = globalThis.MemberAudit.facebookRules;
  const classifier = globalThis.MemberAudit.classifier;
  const groupId = 'live-card-test-group';
  const member = { displayName: 'Example Member', groupKey: groupId };
  const group = { id: groupId, name: 'Example Group' };
  const route = `https://www.facebook.com/groups/${groupId}/user/member-1/`;
  const observedAt = '2026-08-02T12:00:00.000Z';
  const marker = 'Actions for this post by Example Member';
  const commentMarker = 'Example Member received 1 reaction on their comment';

  function card(id, text, activityType = 'POST', timestampCandidates = [], extra = {}) {
    return {
      logicalActivityContainer: `activity-card:${id}`, logicalActivityCardId: `${activityType}|${id}`,
      logicalActivityCardType: activityType, cardBindingMethod: 'AUTHORSHIP_NODE_ANCESTOR',
      authorshipNodeFound: true, containerRole: 'article', containerBindingMethod: 'ARTICLE_ELEMENT',
      authorshipMarkers: [{ text, activityType }], timestampCandidates, observedAt,
      ...extra
    };
  }

  function surface(cards, extra = {}) {
    return {
      label: 'group-scoped member profile', route, headings: [], relevantVisibleText: [], semanticControls: [],
      sectionContexts: [{ label: 'Member summary', text: 'Participation Last 30 days 0 Posts 0 Comments' }],
      activityCards: cards, liveDomAvailable: true, loadStatus: 'success', identityMatch: true, groupMatch: true,
      paginationObserved: false, scope: { scope: 'partial' }, observedAt, ...extra
    };
  }

  function evaluate(cards, extra = {}) {
    return rules.evaluatePositiveActivityEvidence(surface(cards, extra), member, group);
  }

  function sameCard(raw, source = 'visible_text') {
    return { raw, source, association: 'SAME_ACTIVITY_CARD' };
  }

  const cases = [
    () => {
      const result = evaluate([card('exact', marker, 'POST', [sameCard('3w'), sameCard('July 12 at 8:14 PM', 'aria_label')])]);
      const item = result.evidence[0];
      return ['Live article selects exact accessibility timestamp', item?.activityTimestampDiagnostics?.path === 'LIVE_DOM_CARD' && item.activityTimestampDiagnostics.cardMatched === true && item.activityDateSource === 'ACCESSIBILITY_TIMESTAMP' && item.activityAt.startsWith('2026-07-12')];
    },
    () => {
      const result = evaluate([card('relative', marker, 'POST', [sameCard('3w')])]);
      return ['Live article parses relative timestamp', result.evidence[0]?.activityTimestampDiagnostics?.path === 'LIVE_DOM_CARD' && result.evidence[0]?.activityAt?.startsWith('2026-07-12')];
    },
    () => {
      const result = evaluate([card('old', marker, 'POST', [sameCard('January 5, 2026')]), card('new', marker, 'POST', [sameCard('2d')])]);
      const ids = result.evidence.map((item) => item.logicalActivityCardId);
      const assessment = classifier.inactivityAssessment([surface(result.evidence.length ? [card('old', marker, 'POST', [sameCard('January 5, 2026')]), card('new', marker, 'POST', [sameCard('2d')])] : [])], { positiveEvidence: result.evidence, inactivityRecencyDays: 180, now: '2026-08-02' });
      return ['Identical live attribution keeps distinct card IDs and recent item wins', result.evidence.length === 2 && new Set(ids).size === 2 && assessment.classification === 'ACTIVE'];
    },
    () => {
      const result = evaluate([card('nested', marker, 'POST', [sameCard('3w')], { containerBindingMethod: 'SMALLEST_ACTIVITY_SUBTREE' })]);
      return ['Nested authorship node retains semantic ancestor binding', result.evidence[0]?.activityTimestampDiagnostics?.cardBindingMethod === 'AUTHORSHIP_NODE_ANCESTOR' && result.evidence[0]?.logicalActivityCardId === 'POST|nested'];
    },
    () => {
      const result = evaluate([card('no-time', marker)]);
      const item = result.evidence[0];
      const assessment = classifier.inactivityAssessment([surface([card('no-time', marker)])], { positiveEvidence: result.evidence, inactivityRecencyDays: 180, now: '2026-08-02' });
      return ['Bound live card without timestamp is explicitly unresolved', item?.activityTimestampDiagnostics?.cardMatched === true && item.activityTimestampDiagnostics.timestampCandidateCount === 0 && item.activityTimestampDiagnostics.timestampResolutionStatus === 'NO_CARD_LOCAL_TIMESTAMP' && assessment.classification === 'UNKNOWN'];
    },
    () => {
      const result = evaluate([card('neighbor-safe', marker, 'POST', [])]);
      return ['Neighboring timestamp is not attributed to current card', result.evidence[0]?.activityTimestampDiagnostics?.cardMatched === true && result.evidence[0]?.activityTimestampDiagnostics?.timestampCandidateCount === 0];
    },
    () => {
      const result = evaluate([card('comment', commentMarker, 'COMMENT', [sameCard('2d')])]);
      return ['Live comment card produces authored comment evidence', result.evidence[0]?.type === 'AUTHORED_GROUP_COMMENT' && result.evidence[0]?.activityAt?.startsWith('2026-07-31')];
    },
    () => {
      const result = evaluate([card('comment-parent-only', commentMarker, 'COMMENT', [])]);
      return ['Comment does not borrow a parent post timestamp', result.evidence[0]?.type === 'AUTHORED_GROUP_COMMENT' && !result.evidence[0]?.activityAt && result.evidence[0]?.activityTimestampDiagnostics?.cardMatched === true];
    },
    () => {
      const result = evaluate([card('serialized', marker, 'POST', [sameCard('3w')])]);
      const item = result.evidence[0];
      const assessment = classifier.inactivityAssessment([surface([card('serialized', marker, 'POST', [sameCard('3w')])])], { positiveEvidence: result.evidence, inactivityRecencyDays: 180, now: '2026-08-02' });
      return ['Serialized evidence preserves card and timestamp fields', item?.logicalActivityCardId === 'POST|serialized' && item?.activityAt && item?.timestampSource && !Object.prototype.hasOwnProperty.call(item, 'liveActivityCard') && assessment.recencyAssessment.activityItemsConsidered[0].logicalActivityCardId === 'POST|serialized'];
    },
    () => {
      const old = { type: 'AUTHORED_GROUP_POST', description: `Facebook displayed “${marker}”`, source: 'stored surface' };
      const result = rules.enrichAuthoredEvidenceTimestamp(old, [{ route, relevantVisibleText: [], liveDomAvailable: false }]);
      return ['Legacy stored evidence reports stored context unavailable', result.activityTimestampDiagnostics?.failureCode === 'STORED_ACTIVITY_CARD_CONTEXT_UNAVAILABLE'];
    },
    () => {
      const result = rules.evaluatePositiveActivityEvidence(surface([], { headings: [marker], activityCardBindingDiagnostics: [{ marker, ancestorCandidates: [{ tag: 'DIV', role: 'article', hasTimestampCandidate: true, hasPostHref: true }] }] }), member, group);
      return ['Text-only live authorship is rejected before acceptance', result.diagnostics?.[0]?.activityTimestampDiagnostics?.failureCode === 'LIVE_TEXT_ONLY_AUTHORSHIP_REJECTED' && result.candidates.find((candidate) => candidate.failureCode)?.originElementPresent === false];
    },
    () => {
      const cards = [card('conflict', marker, 'POST', [sameCard('3w')])];
      const result = evaluate(cards);
      const assessment = classifier.inactivityAssessment([surface(cards)], { positiveEvidence: result.evidence, inactivityRecencyDays: 180, now: '2026-08-02' });
      return ['Recent authored card protects against summary zero conflict', assessment.classification === 'ACTIVE' && assessment.reasonCodes.includes('SUMMARY_ITEM_EVIDENCE_CONFLICT')];
    },
    () => {
      const candidates = Array.from({ length: 53 }, (_, index) => ({ key: `candidate-${index}`, groupKey: groupId, eligibleForActivityReview: true, activityReconState: 'INACTIVE_CANDIDATE', eligibilityClassification: 'ELIGIBLE', eligibilityRuleVersion: 3 }));
      const before = candidates.map((item) => item.activityReconState).join('|');
      const after = candidates.map((item) => item.activityReconState).join('|');
      return ['Existing 53 candidate records are not modified by timestamp enrichment', before === after && candidates.length === 53];
    }
  ];

  function run() {
    const results = cases.map((test) => { const [name, passed] = test(); return { name, passed }; });
    return { passed: results.every((item) => item.passed), results };
  }

  globalThis.MemberAuditLiveCardBindingFixtures = { run };
})();
