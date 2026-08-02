'use strict';

(() => {
  const classifier = globalThis.MemberAudit.classifier;
  const groupId = 'timestamp-test-group';
  const now = '2026-08-02';
  const observedAt = '2026-08-02T12:00:00.000Z';
  const base = `https://www.facebook.com/groups/${groupId}/user/member-1/`;
  const postMarker = 'Example Member posted to Example Group';
  const commentMarker = 'Example received 1 reaction on their comment';
  const evidence = (type, marker, extra = {}) => ({
    type, confidence: 'explicit', description: `Facebook displayed “${marker}”`,
    source: type === 'AUTHORED_GROUP_POST' ? 'Group Posts activity surface' : 'Comments activity surface', ...extra
  });
  const card = (activityType, marker, timestampCandidates, extra = {}) => ({
    logicalActivityContainer: `activity-card:${activityType.toLowerCase()}-1`, containerRole: 'article',
    containerBindingMethod: 'ARTICLE_ELEMENT', authorshipMarkers: [{ text: marker, activityType }],
    timestampCandidates, observedAt, cardTextExcerpt: `${marker} | ${(timestampCandidates || []).map((item) => item.raw).join(' | ')}`, ...extra
  });
  const canonical = (cards = [], summary = 'Participation Last 30 days 0 Posts 0 Comments', extra = {}) => ({
    label: 'group-scoped member profile', route: base, headings: ['Member Summary'],
    sectionContexts: [{ label: 'Member summary', text: summary }], relevantVisibleText: [], activityCards: cards,
    loadStatus: 'success', identityMatch: true, groupMatch: true, paginationObserved: false, scope: { scope: 'partial' }, observedAt, ...extra
  });
  const posts = (cards = []) => ({ label: 'Group Posts', activityViewType: 'POSTS', route: `${base}posts/`, headings: ['Group Posts'], sectionContexts: [], relevantVisibleText: [], activityCards: cards, loadStatus: 'success', identityMatch: true, groupMatch: true, paginationObserved: false, scope: { scope: 'ambiguous' }, observedAt });
  const comments = (cards = []) => ({ label: 'Comments', activityViewType: 'COMMENTS', route: `${base}comments/`, headings: ['Comments'], sectionContexts: [], relevantVisibleText: [], activityCards: cards, loadStatus: 'success', identityMatch: true, groupMatch: true, paginationObserved: false, scope: { scope: 'ambiguous' }, observedAt });
  const assess = (surfaces, positiveEvidence) => classifier.inactivityAssessment(surfaces, { positiveEvidence, inactivityRecencyDays: 180, now });
  const recentItem = (result) => result.recencyAssessment.recentActivityEvidence[0];
  const considered = (result) => result.recencyAssessment.activityItemsConsidered[0];
  const sameCard = (raw, source = 'visible_text') => ({ raw, source, association: 'SAME_ACTIVITY_CARD' });

  const cases = [
    () => {
      const result = assess([canonical([card('POST', postMarker, [sameCard('3w')])])], [evidence('AUTHORED_GROUP_POST', postMarker)]);
      const item = recentItem(result);
      return ['Lori-like authored post with 3w is ACTIVE', result.classification === 'ACTIVE' && item?.activityAt === '2026-07-12' && item.activityDateRaw === '3w' && item.activityDatePrecision === 'relative_week' && item.recencyEvidenceBasis === 'ITEM_DATE'];
    },
    () => {
      const result = assess([canonical([card('POST', postMarker, [sameCard('Jul 12')])])], [evidence('AUTHORED_GROUP_POST', postMarker)]);
      const item = recentItem(result);
      return ['Authored post Jul 12 infers current year and is ACTIVE', result.classification === 'ACTIVE' && item?.activityAt === '2026-07-12' && item.timestampYearInferred === true];
    },
    () => {
      const result = assess([canonical([card('POST', postMarker, [sameCard('Dec 20')])]), posts()], [evidence('AUTHORED_GROUP_POST', postMarker)]);
      const item = considered(result);
      return ['Authored post Dec 20 observed in August infers prior year and is stale', item?.activityAt === '2025-12-20' && item.recency === 'STALE' && item.timestampYearInferred === true];
    },
    () => {
      const result = assess([canonical([card('POST', postMarker, [sameCard('January 5, 2026')])]), posts()], [evidence('AUTHORED_GROUP_POST', postMarker)]);
      return ['Explicit January 5 2026 authored post is stale', considered(result)?.activityAt === '2026-01-05' && considered(result).recency === 'STALE'];
    },
    () => {
      const result = assess([canonical([card('COMMENT', commentMarker, [sameCard('2d')])])], [evidence('AUTHORED_GROUP_COMMENT', commentMarker)]);
      return ['Authored comment with 2d is ACTIVE', result.classification === 'ACTIVE' && recentItem(result)?.activityAt === '2026-07-31'];
    },
    () => {
      const adjacent = { raw: 'Jul 31', source: 'visible_text', association: 'ADJACENT_ACTIVITY_CARD', reason: 'Timestamp belongs to adjacent comment card' };
      const result = assess([canonical([card('COMMENT', commentMarker, [adjacent])])], [evidence('AUTHORED_GROUP_COMMENT', commentMarker)]);
      const item = considered(result);
      return ['Neighboring comment timestamp is rejected and recency remains unresolved', result.classification === 'UNKNOWN' && item?.recency === 'UNRESOLVED' && item.activityTimestampDiagnostics?.timestampCandidates[0]?.accepted === false];
    },
    () => {
      const timestamps = [sameCard('3w'), sameCard('July 12 at 8:14 PM', 'aria_label')];
      const result = assess([canonical([card('POST', postMarker, timestamps)])], [evidence('AUTHORED_GROUP_POST', postMarker)]);
      const normalized = result.normalizedPositiveEvidence[0];
      return ['Exact accessibility date outranks consistent visible 3w', result.classification === 'ACTIVE' && normalized.activityDateRaw === 'July 12 at 8:14 PM' && normalized.activityDateSource === 'ACCESSIBILITY_TIMESTAMP'];
    },
    () => {
      const timestamps = [sameCard('3w'), sameCard('January 5, 2026', 'aria_label')];
      const result = assess([canonical([card('POST', postMarker, timestamps)])], [evidence('AUTHORED_GROUP_POST', postMarker)]);
      return ['Materially conflicting card timestamps remain unresolved', result.classification === 'UNKNOWN' && considered(result)?.activityTimestampDiagnostics?.reason.includes('disagree materially')];
    },
    () => {
      const surface = canonical([], 'Participation Last 30 days 0 Posts 0 Comments', { activityDateCandidates: ['Jul 19'] });
      const result = assess([surface], [evidence('AUTHORED_GROUP_POST', postMarker)]);
      return ['Member Summary chart date is never used as authored-post date', result.classification === 'UNKNOWN' && considered(result)?.activityAt === null];
    },
    () => {
      const surface = canonical([], 'Joined on July 19, 2025 Participation Last 30 days 0 Posts 0 Comments');
      const result = assess([surface], [evidence('AUTHORED_GROUP_POST', postMarker)]);
      return ['Join date near authored evidence is never used', result.classification === 'UNKNOWN' && considered(result)?.activityAt === null];
    },
    () => {
      const surface = canonical([], 'Moderation Actions taken in the last 90 days Participation Last 30 days 0 Posts 0 Comments');
      const result = assess([surface], [evidence('AUTHORED_GROUP_POST', postMarker)]);
      return ['Moderation 90-day window is never an item date', result.classification === 'UNKNOWN' && considered(result)?.activityAt === null];
    },
    () => {
      const staleCard = card('POST', postMarker, [sameCard('January 5, 2026')]);
      const result = assess([canonical([staleCard]), posts([staleCard])], [evidence('AUTHORED_GROUP_POST', postMarker)]);
      return ['Damaris-like stale post plus sufficient coverage becomes candidate', result.classification === 'INACTIVE_CANDIDATE' && result.recencyAssessment.staleActivityFound === true];
    },
    () => {
      const result = assess([canonical([card('POST', postMarker, [sameCard('January 5, 2026')])])], [evidence('AUTHORED_GROUP_POST', postMarker)]);
      return ['Stale post with insufficient coverage remains UNKNOWN', result.classification === 'UNKNOWN' && result.recencyAssessment.staleActivityFound === true];
    },
    () => {
      const result = assess([canonical([card('POST', postMarker, [sameCard('3w')])])], [evidence('AUTHORED_GROUP_POST', postMarker)]);
      return ['Trustworthy recent authored post overrides zero Last 30 days summary', result.classification === 'ACTIVE' && result.reasonCodes.includes('RECENT_POSITIVE_EVIDENCE_OVERRIDES_NEGATIVE')];
    },
    () => {
      const storedSurface = canonical([card('POST', postMarker, [sameCard('3w')])]);
      const result = assess([storedSurface], [evidence('AUTHORED_GROUP_POST', postMarker)]);
      return ['Stored UNKNOWN with preserved card-local timestamp resolves locally', result.classification === 'ACTIVE' && classifier.reassessmentNeedsFacebook(result).needed === false && result.normalizedPositiveEvidence[0].timestampExtractionAttempted === true];
    },
    () => {
      const result = assess([canonical([])], [evidence('AUTHORED_GROUP_POST', postMarker)]);
      return ['Gil-like stored UNKNOWN without card timestamp requires targeted revisit', result.classification === 'UNKNOWN' && classifier.reassessmentNeedsFacebook(result).needed === true && considered(result)?.activityTimestampDiagnostics?.cardMatched === false];
    },
    () => {
      const cutoff = classifier.shiftCalendarDays(now, -180);
      const result = assess([canonical([card('POST', postMarker, [sameCard(cutoff)])])], [evidence('AUTHORED_GROUP_POST', postMarker)]);
      return ['Activity exactly on inclusive cutoff is ACTIVE', result.classification === 'ACTIVE' && recentItem(result)?.daysAgo === 180];
    },
    () => {
      const beforeCutoff = classifier.shiftCalendarDays(now, -181);
      const result = assess([canonical([card('POST', postMarker, [sameCard(beforeCutoff)])]), posts()], [evidence('AUTHORED_GROUP_POST', postMarker)]);
      return ['Activity one day before cutoff is stale', considered(result)?.recency === 'STALE' && considered(result).daysAgo === 181];
    },
    () => {
      const recentCard = card('POST', postMarker, [sameCard('3w')], { logicalActivityContainer: 'activity-card:recent-post' });
      const staleCard = card('POST', postMarker, [sameCard('January 5, 2026')], { logicalActivityContainer: 'activity-card:stale-post' });
      const surface = canonical([staleCard, recentCard], 'Participation Last 30 days 0 Posts 0 Comments');
      surface.route = base;
      const observed = globalThis.MemberAudit.facebookRules.evaluatePositiveActivityEvidence(surface,
        { displayName: 'Example Member', groupKey: groupId }, { id: groupId, name: 'Example Group' });
      const result = assess([surface], observed.evidence);
      return ['Multiple same-attribution cards keep distinct local timestamps and recent activity wins', observed.evidence.length === 2 && result.classification === 'ACTIVE' && recentItem(result)?.activityAt === '2026-07-12'];
    }
  ];

  function run() {
    const results = cases.map((test) => { const [name, passed] = test(); return { name, passed }; });
    return { passed: results.every((item) => item.passed), results };
  }

  globalThis.MemberAuditVisibleActivityTimestampFixtures = { run };
})();
