'use strict';

(() => {
  const root = globalThis.MemberAudit = globalThis.MemberAudit || {};

  function evidence(type, description, source = 'local classifier') {
    return { type, description, source };
  }

  function pad(value) { return String(value).padStart(2, '0'); }

  function dateParts(value) {
    if (value instanceof Date && !Number.isNaN(value.getTime())) {
      return { year: value.getFullYear(), month: value.getMonth() + 1, day: value.getDate() };
    }
    const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return null;
    const parts = { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
    const check = new Date(parts.year, parts.month - 1, parts.day, 12);
    return check.getFullYear() === parts.year && check.getMonth() === parts.month - 1 && check.getDate() === parts.day ? parts : null;
  }

  function isoDate(parts) { return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`; }

  function shiftCalendarMonths(value, monthDelta) {
    const parts = dateParts(value);
    if (!parts || !Number.isInteger(monthDelta)) return null;
    const first = new Date(parts.year, parts.month - 1 + monthDelta, 1, 12);
    const lastDay = new Date(first.getFullYear(), first.getMonth() + 1, 0, 12).getDate();
    return isoDate({ year: first.getFullYear(), month: first.getMonth() + 1, day: Math.min(parts.day, lastDay) });
  }

  function eligibleDate(now, months) {
    return shiftCalendarMonths(now, -months);
  }

  function membershipAgeMonths(joinDate, now = new Date()) {
    const joined = dateParts(joinDate);
    const current = dateParts(now);
    if (!joined || !current) return null;
    let months = (current.year - joined.year) * 12 + current.month - joined.month;
    if (months < 0) return null;
    const anniversary = shiftCalendarMonths(joinDate, months);
    if (anniversary > isoDate(current)) months -= 1;
    return Math.max(0, months);
  }

  function eligibilityFields(eligible, reason, member, settings, now, extra = {}) {
    return {
      eligibleForActivityReview: eligible,
      eligibilityReason: reason,
      minimumMembershipMonths: settings.gracePeriodMonths,
      eligibleDate: eligibleDate(now, settings.gracePeriodMonths),
      membershipAgeMonths: member.joinDate ? membershipAgeMonths(member.joinDate, now) : null,
      membershipAgeMonthsApprox: Number.isFinite(member.membershipAgeMonthsApprox) ? member.membershipAgeMonthsApprox : null,
      joinDateEvaluated: member.joinDate || null,
      joinDateConfidenceEvaluated: member.joinDateConfidence || null,
      joinDateRawEvaluated: member.joinDateRaw || null,
      joinDatePrecisionEvaluated: member.joinDatePrecision || null,
      joinParserRuleEvaluated: member.joinParserRule || null,
      eligibilityRuleVersion: 3,
      activityInspected: eligible,
      ...extra
    };
  }

  function evaluateEligibility(member, settings, now = new Date()) {
    const configuredMonths = Number(settings?.gracePeriodMonths);
    const effectiveSettings = { ...settings, gracePeriodMonths: Number.isInteger(configuredMonths) && configuredMonths >= 0 ? configuredMonths : 6 };
    if (!member || !member.key || !member.displayName || !member.profileUrl) {
      return {
        classification: 'ERROR', method: 'record_validation',
        evidence: [evidence('error', 'Member record is missing a key, display name, or profile URL')],
        ...eligibilityFields(false, 'Member record is malformed; eligibility could not be evaluated', member || {}, effectiveSettings, now, { activityInspected: false })
      };
    }

    if (member.groupRole === 'ADMIN' || member.groupRole === 'MODERATOR') {
      return {
        classification: 'EXEMPT', method: 'visible_group_role',
        evidence: [evidence('role', `Visible group role is ${member.groupRole}`, 'Facebook rendered member record')],
        ...eligibilityFields(false, `Protected group role: ${member.groupRole}`, member, effectiveSettings, now, { activityInspected: false })
      };
    }

    if (member.joinDatePrecision === 'malformed' || member.joinDateConfidence === 'malformed') {
      return {
        classification: 'JOIN_DATE_UNKNOWN', method: 'malformed_join_date',
        evidence: [evidence('join_date', `Visible join date “${member.joinedText || member.joinDate || 'unknown'}” is malformed; participation was not inspected`, member.joinDateSource || 'Facebook rendered member record')],
        ...eligibilityFields(false, 'Join date is malformed; excluded from activity review', member, effectiveSettings, now, { activityInspected: false })
      };
    }

    if (member.joinDatePrecision === 'relative' && Number.isFinite(member.membershipAgeMonthsApprox)) {
      const months = member.membershipAgeMonthsApprox;
      if (months > effectiveSettings.gracePeriodMonths) {
        const relativeEligible = eligibilityFields(true, `Facebook reports “${member.joinDateRaw}”, safely beyond the ${effectiveSettings.gracePeriodMonths}-month threshold`, member, effectiveSettings, now, { activityInspected: false });
        return {
          classification: null,
          method: 'eligible_by_conservative_relative_age',
          evidence: [evidence('membership_age', `Relative join evidence “${member.joinDateRaw}” indicates approximately ${months} months, which is more than ${effectiveSettings.gracePeriodMonths}`, member.joinDateSource || 'Facebook rendered member record')],
          ...relativeEligible
        };
      }
      return {
        classification: 'GRACE_PERIOD', method: 'relative_membership_age_gate',
        evidence: [evidence('membership_age', `Relative join evidence “${member.joinDateRaw}” indicates approximately ${months} months; strict eligibility requires more than ${effectiveSettings.gracePeriodMonths}`, member.joinDateSource || 'Facebook rendered member record')],
        ...eligibilityFields(false, `Facebook reports “${member.joinDateRaw}”; this does not safely exceed the ${effectiveSettings.gracePeriodMonths}-month threshold`, member, effectiveSettings, now, { activityInspected: false })
      };
    }

    const isExact = member.joinDate && (member.joinDatePrecision === 'exact' || member.joinDateConfidence === 'explicit');
    if (!isExact) {
      const detail = member.joinDateRaw ? `Visible join information could not safely establish age: “${member.joinDateRaw}”` : 'Facebook did not expose recognizable join information';
      return {
        classification: 'JOIN_DATE_UNKNOWN', method: member.joinDateRaw ? 'unresolved_join_text' : 'join_date_not_exposed',
        evidence: [evidence('join_date', `${detail}; participation was not inspected`, member.joinDateSource || 'Facebook rendered member record')],
        ...eligibilityFields(false, 'Join evidence does not safely establish membership older than the configured threshold; excluded from activity review', member, effectiveSettings, now, { activityInspected: false })
      };
    }

    const joined = dateParts(member.joinDate);
    const cutoff = eligibleDate(now, effectiveSettings.gracePeriodMonths);
    if (!joined || !cutoff) {
      return {
        classification: 'JOIN_DATE_UNKNOWN', method: 'malformed_join_date',
        evidence: [evidence('join_date', `Stored join date “${member.joinDate}” is invalid; participation was not inspected`, member.joinDateSource || 'stored member record')],
        ...eligibilityFields(false, 'Join date is malformed; excluded from activity review', member, effectiveSettings, now, { activityInspected: false })
      };
    }

    if (member.joinDate >= cutoff) {
      return {
        classification: 'GRACE_PERIOD', method: 'calendar_month_membership_gate',
        evidence: [evidence('membership_age', `Joined ${member.joinDate}; members must have joined before ${cutoff} to be eligible`, member.joinDateSource || 'Facebook rendered member record')],
        ...eligibilityFields(false, `Member has not been in the group for more than ${effectiveSettings.gracePeriodMonths} calendar months`, member, effectiveSettings, now, { activityInspected: false })
      };
    }

    const eligible = eligibilityFields(true, `Explicit join date is more than ${effectiveSettings.gracePeriodMonths} calendar months ago`, member, effectiveSettings, now, { activityInspected: false });
    return {
      classification: null,
      method: 'eligible_by_calendar_month_gate',
      evidence: [evidence('membership_age', `Eligibility passed: joined ${member.joinDate}, before ${eligible.eligibleDate}`, member.joinDateSource || 'Facebook rendered member record')],
      ...eligible
    };
  }

  function classify(member, settings, now = new Date()) {
    const gate = evaluateEligibility(member, settings, now);
    if (gate.classification) return gate;
    const { classification: _classification, method: _method, evidence: _evidence, ...gateFields } = gate;
    const eligible = { ...gateFields, activityInspected: true };
    const activity = member.activity || {};
    const explicit = ['posts', 'comments', 'reactions'].filter((field) => Number.isFinite(activity[field]));
    const activeField = explicit.find((field) => activity[field] > 0);
    if (activeField) {
      return {
        classification: 'ACTIVE', method: 'explicit_visible_activity_count',
        evidence: [
          ...gate.evidence,
          evidence(activeField.replace(/s$/, ''), `Facebook rendered member record explicitly reports ${activity[activeField]} ${activeField}`, 'Facebook rendered member record')
        ], ...eligible
      };
    }

    const missing = ['posts', 'comments', 'reactions'].filter((field) => !Number.isFinite(activity[field]));
    return {
      classification: 'UNKNOWN', method: 'insufficient_visible_evidence',
      evidence: [
        ...gate.evidence,
        evidence('missing_data', explicit.length === 3 && explicit.every((field) => activity[field] === 0)
          ? 'Visible zero counts are not enough to establish lifetime inactivity; secondary surface coverage is required'
          : `Could not find explicit group-specific counts for: ${missing.join(', ') || 'a complete activity summary'}`, 'Facebook rendered member record')
      ], ...eligible
    };
  }

  function routePath(value) {
    try { return new URL(value, 'https://www.facebook.com').pathname; } catch (_) { return String(value || ''); }
  }

  function inactivityAssessment(surfaces = [], options = {}) {
    const positiveEvidence = options.positiveEvidence || [];
    const logicalSurfaces = root.facebookRules?.dedupeLogicalSurfaces ? root.facebookRules.dedupeLogicalSurfaces(surfaces) : surfaces;
    const attempts = options.surfaceAttempts || logicalSurfaces.map((surface) => ({ route: surface.route, status: surface.loadStatus || 'success' }));
    const successful = logicalSurfaces.filter((surface) => (surface.loadStatus || 'success') === 'success');
    const trustedSuccessful = successful.filter((surface) => surface.identityMatch !== false && surface.groupMatch !== false);
    const components = [];
    const reasonCodes = [];
    const add = (code, points, description) => { components.push({ code, points, description }); reasonCodes.push(code); };
    const canonical = trustedSuccessful.find((surface) => /^\/groups\/[^/]+\/(?:user|member)\/[^/]+\/?$/i.test(routePath(surface.route)));
    const contexts = successful.flatMap((surface) => (surface.sectionContexts || []).map((context) => ({ ...context, surface })));
    const participation = contexts.find((context) => /participation\s+last\s+\d+\s+days?/i.test(context.text || '')) || null;
    const windowMatch = String(participation?.text || '').match(/participation\s+last\s+(\d+)\s+days?/i);
    const explicitWindowDays = windowMatch ? Number(windowMatch[1]) : null;
    const zeroPosts = Boolean(participation && /\b0\s+posts?\b/i.test(participation.text || ''));
    const zeroComments = Boolean(participation && /\b0\s+comments?\b/i.test(participation.text || ''));
    const acceptedTypes = new Set(positiveEvidence.map((item) => item.type));
    const textFor = (surface) => `${surface.label || ''} ${(surface.headings || []).join(' ')} ${(surface.sectionContexts || []).map((item) => item.label).join(' ')}`;
    const groupPostsSurface = trustedSuccessful.find((surface) => surface.activityViewType === 'POSTS' || /group posts?/i.test(textFor(surface)) || /\/(?:posts|group_posts)\/?$/i.test(routePath(surface.route)));
    const commentsSurface = trustedSuccessful.find((surface) => surface.activityViewType === 'COMMENTS' || /^(?:comments?|member comments?|comment activity)$/i.test(surface.label || '') || /\/(?:comments|comment_activity)\/?$/i.test(routePath(surface.route)));
    const contributionsSurface = trustedSuccessful.find((surface) => /contributions?/i.test(textFor(surface)) || /\/contributions\/?$/i.test(routePath(surface.route)));
    const failedAttempts = attempts.filter((item) => item.status === 'failed' || item.status === 'timeout');
    const identityUncertain = successful.some((surface) => surface.identityMatch === false);
    const groupUncertain = successful.some((surface) => surface.groupMatch === false);
    const paginationObserved = successful.some((surface) => surface.paginationObserved);
    const timedOut = successful.some((surface) => surface.domStability?.reason === 'stability_timeout') || attempts.some((item) => item.status === 'timeout');
    const clearlyPartialOrAmbiguous = successful.some((surface) => surface.ambiguityPenalty === true || ['partial', 'ambiguous'].includes(surface.scope?.scope));

    if (positiveEvidence.length) add('POSITIVE_EVIDENCE_OVERRIDES_NEGATIVE', 0, 'Accepted positive activity evidence overrides every negative signal');
    if (participation && explicitWindowDays === 30 && zeroPosts && zeroComments) add('LAST_30_DAYS_ZERO_POSTS_COMMENTS', 30, 'Facebook explicitly showed 0 posts and 0 comments for the last 30 days');
    else if (participation && zeroPosts && zeroComments) add('OTHER_EXPLICIT_WINDOW_ZERO_POSTS_COMMENTS', 0, `Facebook showed 0 posts and 0 comments for an explicit ${explicitWindowDays || 'unknown'}-day window, which does not satisfy the required 30-day summary`);
    if (groupPostsSurface && !acceptedTypes.has('AUTHORED_GROUP_POST')) add('GROUP_POSTS_SURFACE_NO_AUTHORED_POST_FOUND', 20, 'Group Posts surface rendered without accepted member-authored post evidence');
    if (commentsSurface && !acceptedTypes.has('AUTHORED_GROUP_COMMENT')) add('COMMENTS_SURFACE_NO_AUTHORED_COMMENT_FOUND', 15, 'Member-specific comments surface rendered without accepted authored-comment evidence');
    if (contributionsSurface && !positiveEvidence.length) add('CONTRIBUTIONS_NO_POSITIVE_ACTIVITY_FOUND', 10, 'Contributions rendered without accepted authored activity; completeness remains unknown');
    const independentAdditional = [groupPostsSurface, commentsSurface, contributionsSurface].filter(Boolean).length;
    if (independentAdditional >= 2) add('MULTIPLE_SURFACES_AGREE', 10, 'Multiple member-specific surfaces contained no contradictory positive activity evidence');
    if (!failedAttempts.length && !paginationObserved && !timedOut) add('INSPECTION_COMPLETED_WITHOUT_COVERAGE_ERROR', 5, 'Inspection completed without loading, timeout, or pagination ambiguity');
    if (failedAttempts.length) add('SURFACE_LOAD_FAILURE', -25, `${failedAttempts.length} attempted surface(s) failed or timed out`);
    if (identityUncertain) add('IDENTITY_MATCH_UNCERTAIN', -20, 'At least one inspected surface did not reliably match the member identity');
    if (groupUncertain) add('GROUP_MATCH_UNCERTAIN', -20, 'At least one inspected surface did not reliably match the group identity');
    if (clearlyPartialOrAmbiguous) add('SURFACE_SEMANTICS_AMBIGUOUS', -15, 'A relied-upon surface was clearly partial or semantically ambiguous');
    if (paginationObserved) add('PAGINATION_NOT_EXHAUSTED', -15, 'Pagination or hidden-result coverage was detected and not exhausted');
    if (timedOut) add('INSPECTION_TIMEOUT', -10, 'DOM inspection timed out');

    const score = Math.max(0, Math.min(100, components.reduce((total, item) => total + item.points, 0)));
    const minimumCoverage = {
      canonicalMemberProfileInspected: Boolean(canonical),
      explicitParticipationWindowObserved: explicitWindowDays === 30,
      explicitWindowDays,
      zeroPostsObserved: zeroPosts,
      zeroCommentsObserved: zeroComments,
      noContradictoryPositiveEvidence: positiveEvidence.length === 0,
      additionalMemberSurfaceInspected: independentAdditional >= 1
    };
    const minimumCoverageMet = Object.entries(minimumCoverage).filter(([key]) => key !== 'explicitWindowDays').every(([, value]) => value === true);
    const materialError = Boolean(options.materialError);
    const classification = positiveEvidence.length ? 'ACTIVE' : materialError ? 'ERROR' : score >= 70 && minimumCoverageMet ? 'INACTIVE_CANDIDATE' : 'UNKNOWN';
    const confidence = classification === 'ACTIVE' ? 'EXPLICIT_POSITIVE' : score >= 85 && minimumCoverageMet ? 'HIGH' : score >= 70 && minimumCoverageMet ? 'MODERATE' : score >= 40 ? 'LOW' : 'INSUFFICIENT';
    const coverage = {
      memberSummary: { observed: Boolean(participation), explicitWindowDays: minimumCoverage.explicitWindowDays, posts: zeroPosts ? 0 : null, comments: zeroComments ? 0 : null },
      groupPostsSurface: { attempted: attempts.some((item) => /posts?/i.test(`${item.activityType || ''} ${item.route || ''}`)), observed: Boolean(groupPostsSurface), memberIdentityConfirmed: groupPostsSurface?.identityMatch === true, groupConfirmed: groupPostsSurface?.groupMatch === true, authoredPostsFound: acceptedTypes.has('AUTHORED_GROUP_POST'), emptyStateObserved: Boolean(groupPostsSurface?.emptyStateText), paginationObserved: Boolean(groupPostsSurface?.paginationObserved), scopeKnown: groupPostsSurface?.scope?.scope === 'group_wide_lifetime', semanticsStatus: groupPostsSurface?.semantics?.status || 'UNKNOWN', logicalSurfaceIdentity: groupPostsSurface ? root.facebookRules?.logicalSurfaceIdentity?.(groupPostsSurface) || null : null },
      commentsSurface: { attempted: attempts.some((item) => /comments?/i.test(`${item.activityType || ''} ${item.route || ''}`)), observed: Boolean(commentsSurface), memberIdentityConfirmed: commentsSurface?.identityMatch === true, groupConfirmed: commentsSurface?.groupMatch === true, explicitWindowDays: commentsSurface?.explicitWindowDays ?? null, authoredCommentsFound: acceptedTypes.has('AUTHORED_GROUP_COMMENT'), emptyStateObserved: Boolean(commentsSurface?.emptyStateText), paginationObserved: Boolean(commentsSurface?.paginationObserved), scopeKnown: commentsSurface?.scope?.scope === 'group_wide_lifetime', semanticsStatus: commentsSurface?.semantics?.status || 'UNKNOWN', logicalSurfaceIdentity: commentsSurface ? root.facebookRules?.logicalSurfaceIdentity?.(commentsSurface) || null : null },
      contributionsSurface: { observed: Boolean(contributionsSurface), positiveEvidenceFound: Boolean(positiveEvidence.length), semanticsComplete: false },
      surfacesAttempted: attempts.map((item) => ({ route: routePath(item.route), status: item.status || 'unknown', reason: item.reason || null })),
      surfacesSuccessfullyLoaded: successful.map((surface) => routePath(surface.route)),
      paginationObserved,
      timedOut,
      identityMatchCertain: !identityUncertain,
      groupMatchCertain: !groupUncertain
    };
    const evidence = participation && zeroPosts && zeroComments ? [{
      type: 'RECENT_PARTICIPATION_ZERO', confidence: 'explicit_window_only', windowDays: minimumCoverage.explicitWindowDays,
      description: `Facebook's Participation Last ${minimumCoverage.explicitWindowDays} days summary showed 0 posts and 0 comments; this does not establish lifetime inactivity`,
      source: participation.label || 'Member Summary'
    }] : [];
    const reason = classification === 'INACTIVE_CANDIDATE'
      ? `No posts or comments shown in Facebook's Last ${minimumCoverage.explicitWindowDays} days participation summary; no authored activity found on additional inspected surfaces.`
      : classification === 'ACTIVE' ? 'Accepted member-specific positive activity evidence was found'
        : materialError ? 'Inspection failed materially'
          : `Available negative evidence scored ${score}/100${minimumCoverageMet ? '' : ' but minimum coverage was not met'}; no lifetime-inactivity claim is made.`;
    return { schemaVersion: 2, positiveEvidenceFound: positiveEvidence.length > 0, coverage, coverageScore: score, inactivityScore: score, scoreComponents: components, confidence, reasonCodes, minimumCoverage, minimumCoverageMet, classification, reason, evidence };
  }

  function manualDecisionConflict(classification, manualDecision) {
    return classification === 'ACTIVE' && manualDecision?.decision === 'WOULD_REMOVE'
      ? { type: 'ACTIVE_AFTER_WOULD_REMOVE', warning: 'Member now has accepted ACTIVE evidence but was previously marked WOULD_REMOVE. Human review is required.' }
      : null;
  }

  function reassessmentNeedsFacebook(assessment = {}) {
    if (assessment.classification !== 'UNKNOWN') return { needed: false, missingActivityTypes: [], potentialScore: assessment.inactivityScore ?? 0, reason: 'Stored assessment is not UNKNOWN' };
    const coverage = assessment.coverage || {};
    const missingComments = coverage.commentsSurface?.observed !== true;
    const missingPosts = coverage.groupPostsSurface?.observed !== true;
    const missingActivityTypes = [...(missingComments ? ['COMMENTS'] : []), ...(missingPosts ? ['POSTS'] : [])];
    const observedIndependent = [coverage.groupPostsSurface?.observed, coverage.commentsSurface?.observed, coverage.contributionsSurface?.observed].filter(Boolean).length;
    const possibleIndependent = observedIndependent + missingActivityTypes.length;
    let potentialScore = Number(assessment.inactivityScore || 0) + (missingComments ? 15 : 0) + (missingPosts ? 20 : 0);
    if (observedIndependent < 2 && possibleIndependent >= 2 && !assessment.reasonCodes?.includes('MULTIPLE_SURFACES_AGREE')) potentialScore += 10;
    potentialScore = Math.min(100, potentialScore);
    const missingMaterialCoverage = missingActivityTypes.length > 0 && (potentialScore >= 70 || assessment.minimumCoverageMet !== true);
    const technicalAmbiguity = coverage.paginationObserved || coverage.timedOut || assessment.reasonCodes?.includes('SURFACE_LOAD_FAILURE');
    const needed = Boolean(missingMaterialCoverage || technicalAmbiguity);
    return {
      needed, missingActivityTypes, potentialScore,
      reason: needed
        ? missingMaterialCoverage ? `Live ${missingActivityTypes.join(' and ')} coverage could materially change the stored UNKNOWN assessment` : 'Stored assessment contains loading, timeout, or pagination ambiguity'
        : 'Stored coverage is sufficient for reassessment and missing activity controls cannot reach the candidate threshold'
    };
  }

  root.classifier = { classify, evaluateEligibility, eligibleDate, inactivityAssessment, manualDecisionConflict, reassessmentNeedsFacebook, membershipAgeMonths, shiftCalendarMonths };
})();
