'use strict';

(() => {
  const rules = globalThis.MemberAudit.facebookRules;
  const classifier = globalThis.MemberAudit.classifier;
  const group = { id: 'fallback-group', name: 'Example Group' };
  const member = { displayName: 'Example Member', groupKey: group.id };
  const route = `https://www.facebook.com/groups/${group.id}/user/member-1/`;
  const base = (extra = {}) => ({ label: 'Group Posts', route, headings: [], relevantVisibleText: [], semanticControls: [], sectionContexts: [], activityCards: [], liveAuthorshipCandidates: [], liveDomAvailable: true, loadStatus: 'success', identityMatch: true, groupMatch: true, ...extra });
  const runEvidence = (surface) => rules.evaluatePositiveActivityEvidence(base(surface), member, group);
  const cases = [
    () => { const r = runEvidence({ headings: ['Example Member posted to Example Group'] }); return ['Heading-only post is diagnostic-only', !r.evidence.some((e) => e.type === 'AUTHORED_GROUP_POST') && r.diagnostics.some((d) => d.activityTimestampDiagnostics?.failureCode === 'LIVE_TEXT_ONLY_AUTHORSHIP_REJECTED')]; },
    () => { const r = runEvidence({ relevantVisibleText: ['Example Member posted to Example Group'] }); return ['Relevant-text-only post is rejected', !r.evidence.some((e) => e.type === 'AUTHORED_GROUP_POST') && r.candidates.some((c) => c.provenance === 'LIVE_TEXT_FALLBACK' && c.accepted === false)]; },
    () => { const r = runEvidence({ sectionContexts: [{ label: 'Activity', text: 'Example Member received 1 reaction on their comment' }] }); return ['Section-text-only comment is rejected', !r.evidence.some((e) => e.type === 'AUTHORED_GROUP_COMMENT') && r.candidates.some((c) => c.failureCode === 'LIVE_TEXT_ONLY_AUTHORSHIP_REJECTED')]; },
    () => { const r = runEvidence({ headings: ['Example Member posted to Example Group'], sectionContexts: [{ label: 'Member summary', text: 'Participation Last 30 days 0 Posts 0 Comments' }] }); return ['Fallback text plus zero summary cannot create ACTIVE authored evidence', !r.evidence.some((e) => /^AUTHORED_GROUP_/.test(e.type || ''))]; },
    () => { const r = runEvidence({ headings: ['Example Member posted to Example Group'], sectionContexts: [{ label: 'Member summary', text: 'Participation Last 30 days 1 Post 0 Comments' }] }); const a = classifier.inactivityAssessment([base({ headings: ['Example Member posted to Example Group'], sectionContexts: [{ label: 'Member summary', text: 'Participation Last 30 days 1 Post 0 Comments' }] })], { positiveEvidence: r.evidence, inactivityRecencyDays: 180, now: '2026-08-02' }); return ['Independent recent summary still establishes ACTIVE', r.evidence.some((e) => e.type === 'MEMBER_ACTIVITY_SUMMARY') && a.classification === 'ACTIVE']; }
  ];
  function run() { const results = cases.map((test) => { const [name, passed] = test(); return { name, passed, failure: passed ? null : 'Expected text-only fallback rejection assertion was not satisfied.' }; }); return { passed: results.every((item) => item.passed), results }; }
  globalThis.MemberAuditLiveTextFallbackFixtures = { run };
})();
