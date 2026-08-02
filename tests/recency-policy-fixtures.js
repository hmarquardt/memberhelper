'use strict';

(() => {
  const classifier = globalThis.MemberAudit.classifier;
  const now = '2026-08-01';
  const groupId = '123456789012345';
  const base = `/groups/${groupId}/user/123/`;
  const canonical = (extra = {}) => ({
    label: 'group-scoped member profile', route: base, headings: [], relevantVisibleText: [], semanticControls: [],
    sectionContexts: [{ label: 'Member summary', text: 'Participation Last 30 days 0 Posts 0 Comments' }],
    loadStatus: 'success', identityMatch: true, groupMatch: true, paginationObserved: false, scope: { scope: 'partial' }, ...extra
  });
  const comments = (extra = {}) => ({
    label: 'Comments', activityViewType: 'COMMENTS', route: `${base}comments/`, headings: ['Comments'], relevantVisibleText: [], sectionContexts: [],
    loadStatus: 'success', identityMatch: true, groupMatch: true, paginationObserved: false, scope: { scope: 'ambiguous' }, ...extra
  });
  const posts = (extra = {}) => ({
    label: 'Group Posts', activityViewType: 'POSTS', route: `${base}posts/`, headings: ['Group Posts'], relevantVisibleText: [], sectionContexts: [],
    loadStatus: 'success', identityMatch: true, groupMatch: true, paginationObserved: false, scope: { scope: 'ambiguous' }, ...extra
  });
  const surfaces = () => [canonical(), posts(), comments()];
  const evidenceAt = (type, date) => [{ type, confidence: 'explicit', activityAt: date, description: `${type} dated ${date}`, source: 'fixture member activity surface' }];
  const assess = (positiveEvidence = [], extra = {}) => classifier.inactivityAssessment(surfaces(), { positiveEvidence, inactivityRecencyDays: 180, now, ...extra });
  const cutoff = classifier.shiftCalendarDays(now, -180);
  const cases = [
    () => ['Comment 20 days ago is ACTIVE', assess(evidenceAt('AUTHORED_GROUP_COMMENT', classifier.shiftCalendarDays(now, -20))).classification === 'ACTIVE'],
    () => ['Post 179 days ago is ACTIVE', assess(evidenceAt('AUTHORED_GROUP_POST', classifier.shiftCalendarDays(now, -179))).classification === 'ACTIVE'],
    () => ['Post exactly 180 days ago is ACTIVE on inclusive boundary', assess(evidenceAt('AUTHORED_GROUP_POST', cutoff)).classification === 'ACTIVE'],
    () => ['Comment 181 days ago is INACTIVE_CANDIDATE', assess(evidenceAt('AUTHORED_GROUP_COMMENT', classifier.shiftCalendarDays(now, -181))).classification === 'INACTIVE_CANDIDATE'],
    () => ['Only activity one year ago is INACTIVE_CANDIDATE', assess(evidenceAt('AUTHORED_GROUP_POST', '2025-08-01')).classification === 'INACTIVE_CANDIDATE'],
    () => ['No activity with sound zero summary and surfaces is INACTIVE_CANDIDATE', assess().classification === 'INACTIVE_CANDIDATE'],
    () => ['No recent activity with failed inspection is UNKNOWN', assess([], { surfaceAttempts: [{ route: `${base}comments/`, status: 'failed' }] }).classification === 'UNKNOWN'],
    () => ['Undated authored post with unknown scope is UNKNOWN', assess([{ type: 'AUTHORED_GROUP_POST', confidence: 'explicit', description: 'Member posted to current group', source: 'Group Posts' }]).classification === 'UNKNOWN'],
    () => ['Positive Last 30 days summary is ACTIVE', assess([{ type: 'MEMBER_ACTIVITY_SUMMARY', activityType: 'comments', value: 2, explicitWindowDays: 30, description: 'Participation Last 30 days displayed 2 Comments', source: 'Member summary' }]).classification === 'ACTIVE'],
    () => ['Zero 30-day summary plus comment 120 days ago is ACTIVE', assess(evidenceAt('AUTHORED_GROUP_COMMENT', classifier.shiftCalendarDays(now, -120))).classification === 'ACTIVE'],
    () => ['Zero 30-day summary plus comment 240 days ago is candidate', assess(evidenceAt('AUTHORED_GROUP_COMMENT', classifier.shiftCalendarDays(now, -240))).classification === 'INACTIVE_CANDIDATE'],
    () => {
      const evidence = evidenceAt('AUTHORED_GROUP_COMMENT', classifier.shiftCalendarDays(now, -240));
      return ['Changing policy 180 to 365 makes 240-day comment ACTIVE', assess(evidence).classification === 'INACTIVE_CANDIDATE' && classifier.inactivityAssessment(surfaces(), { positiveEvidence: evidence, inactivityRecencyDays: 365, now }).classification === 'ACTIVE'];
    },
    () => {
      const stored = assess(); const revisit = classifier.reassessmentNeedsFacebook(stored);
      return ['Stored UNKNOWN-style coverage can become candidate without revisit', stored.classification === 'INACTIVE_CANDIDATE' && revisit.needed === false];
    },
    () => {
      const insufficient = classifier.inactivityAssessment([canonical({ sectionContexts: [] })], { positiveEvidence: [], inactivityRecencyDays: 180, now });
      return ['Insufficient stored recency evidence requires targeted revisit', insufficient.classification === 'UNKNOWN' && classifier.reassessmentNeedsFacebook(insufficient).needed === true];
    },
    () => ['WOULD_REMOVE plus later recent ACTIVE raises conflict', classifier.manualDecisionConflict('ACTIVE', { decision: 'WOULD_REMOVE' })?.type === 'ACTIVE_AFTER_WOULD_REMOVE'],
    () => {
      const parsed = [
        classifier.parsedActivityDate('today', now)?.date === now,
        classifier.parsedActivityDate('yesterday', now)?.date === '2026-07-31',
        classifier.parsedActivityDate('3 weeks ago', now)?.date === '2026-07-11',
        classifier.parsedActivityDate('February 2, 2026', now)?.date === cutoff,
        classifier.parsedActivityDate('July 15', now)?.date === '2026-07-15',
        classifier.parsedActivityDate('December 15', now)?.date === '2025-12-15',
        classifier.parsedActivityDate('about a year ago', now)?.date === '2025-08-01'
      ];
      return ['Supported activity date formats parse without fabricated timestamps', parsed.every(Boolean)];
    }
  ];
  function run() {
    const results = cases.map((test) => { const [name, passed] = test(); return { name, passed }; });
    return { passed: results.every((item) => item.passed), boundary: { cutoff, semantics: 'activityAt >= cutoff is recent' }, results };
  }
  globalThis.MemberAuditRecencyPolicyFixtures = { run };
})();
