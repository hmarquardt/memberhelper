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

  function shiftCalendarDays(value, dayDelta) {
    const parts = dateParts(value);
    if (!parts || !Number.isInteger(dayDelta)) return null;
    const shifted = new Date(parts.year, parts.month - 1, parts.day + dayDelta, 12);
    return isoDate({ year: shifted.getFullYear(), month: shifted.getMonth() + 1, day: shifted.getDate() });
  }

  function calendarDayDistance(older, newer) {
    const start = dateParts(older);
    const end = dateParts(newer);
    if (!start || !end) return null;
    const startUtc = Date.UTC(start.year, start.month - 1, start.day);
    const endUtc = Date.UTC(end.year, end.month - 1, end.day);
    return Math.round((endUtc - startUtc) / 86400000);
  }

  const MONTHS = {
    january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
    july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
    jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12
  };

  function parsedActivityDate(raw, now = new Date()) {
    const text = String(raw || '').replace(/\s+/g, ' ').trim();
    const current = dateParts(now);
    if (!text || !current) return null;
    const currentIso = isoDate(current);
    const valid = (parts, rule, precision = 'exact', matchedText = text) => {
      const value = dateParts(isoDate(parts));
      return value ? { date: isoDate(value), raw: text, matchedText, rule, precision, approximate: precision === 'approximate' } : null;
    };
    let match = text.match(/\b(\d{4})-(\d{2})-(\d{2})(?=$|T|\s)/);
    if (match) return valid({ year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) }, 'iso_date', 'exact', match[0]);
    match = text.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/);
    if (match) return valid({ year: Number(match[3]), month: Number(match[1]), day: Number(match[2]) }, 'numeric_month_day_year', 'exact', match[0]);
    match = text.match(/\b(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/i);
    if (match) {
      let year = match[3] ? Number(match[3]) : current.year;
      let result = valid({ year, month: MONTHS[match[1].toLowerCase()], day: Number(match[2]) }, match[3] ? 'month_day_year' : 'month_day_inferred_year', match[3] ? 'exact' : 'inferred_year', match[0]);
      if (result && !match[3] && result.date > currentIso) {
        year -= 1;
        result = valid({ year, month: MONTHS[match[1].toLowerCase()], day: Number(match[2]) }, 'month_day_inferred_previous_year', 'inferred_year', match[0]);
      }
      return result;
    }
    if (/\btoday\b/i.test(text)) return { date: currentIso, raw: text, matchedText: 'today', rule: 'relative_today', precision: 'relative_exact', approximate: false };
    if (/\byesterday\b/i.test(text)) return { date: shiftCalendarDays(currentIso, -1), raw: text, matchedText: 'yesterday', rule: 'relative_yesterday', precision: 'relative_exact', approximate: false };
    match = text.match(/^\s*(\d+)\s*([hdw])\s*$/i);
    if (match) {
      const amount = Number(match[1]);
      const unit = match[2].toLowerCase();
      if (unit === 'h') return { date: currentIso, raw: text, matchedText: match[0], rule: 'compact_relative_hours', precision: 'relative_hour', approximate: false };
      return { date: shiftCalendarDays(currentIso, -(amount * (unit === 'w' ? 7 : 1))), raw: text, matchedText: match[0], rule: unit === 'w' ? 'compact_relative_weeks' : 'compact_relative_days', precision: unit === 'w' ? 'relative_week' : 'relative_day', approximate: false };
    }
    match = text.match(/\b(?:about\s+)?(\d+)\s+(days?|weeks?|months?|years?)\s+ago\b/i);
    if (match) {
      const amount = Number(match[1]);
      const unit = match[2].toLowerCase();
      if (/^day/.test(unit)) return { date: shiftCalendarDays(currentIso, -amount), raw: text, matchedText: match[0], rule: 'relative_days', precision: 'relative_exact', approximate: false };
      if (/^week/.test(unit)) return { date: shiftCalendarDays(currentIso, -(amount * 7)), raw: text, matchedText: match[0], rule: 'relative_weeks', precision: 'relative_exact', approximate: false };
      const months = /^year/.test(unit) ? amount * 12 : amount;
      return { date: shiftCalendarMonths(currentIso, -months), raw: text, matchedText: match[0], rule: /^year/.test(unit) ? 'relative_years' : 'relative_months', precision: 'approximate', approximate: true };
    }
    match = text.match(/\b(?:about\s+)?(?:a|one)\s+(day|week|month|year)\s+ago\b/i);
    if (match) {
      const unit = match[1].toLowerCase();
      if (unit === 'day') return { date: shiftCalendarDays(currentIso, -1), raw: text, matchedText: match[0], rule: 'relative_one_day', precision: 'relative_exact', approximate: false };
      if (unit === 'week') return { date: shiftCalendarDays(currentIso, -7), raw: text, matchedText: match[0], rule: 'relative_one_week', precision: 'relative_exact', approximate: false };
      return { date: shiftCalendarMonths(currentIso, unit === 'year' ? -12 : -1), raw: text, matchedText: match[0], rule: unit === 'year' ? 'relative_one_year' : 'relative_one_month', precision: 'approximate', approximate: true };
    }
    return null;
  }

  function parseVisibleActivityTimestamp(candidate = {}, observedAt = new Date()) {
    const raw = String(candidate.raw || '').replace(/\s+/g, ' ').trim();
    const observedDate = observedAt instanceof Date ? observedAt : new Date(observedAt);
    if (!raw || Number.isNaN(observedDate.getTime())) return null;
    const source = String(candidate.source || 'visible_text').toLowerCase();
    let activityAt = null;
    let activityDate = null;
    let precision = null;
    let parserRule = null;
    let yearInferred = false;
    if (source === 'data_utime' && /^\d{9,13}$/.test(raw)) {
      const numeric = Number(raw);
      const date = new Date(raw.length >= 13 ? numeric : numeric * 1000);
      if (!Number.isNaN(date.getTime())) {
        activityAt = date.toISOString(); activityDate = activityAt.slice(0, 10);
        precision = 'machine_time'; parserRule = 'unix_timestamp';
      }
    } else if (source === 'datetime') {
      const date = new Date(raw);
      if (!Number.isNaN(date.getTime())) {
        activityAt = date.toISOString(); activityDate = activityAt.slice(0, 10);
        precision = /T/.test(raw) ? 'machine_time' : 'day'; parserRule = 'datetime_attribute';
      }
    }
    const compact = raw.match(/^(\d+)\s*([hdw])$/i);
    if (!activityAt && compact) {
      const amount = Number(compact[1]);
      const unit = compact[2].toLowerCase();
      const milliseconds = amount * (unit === 'h' ? 3600000 : unit === 'd' ? 86400000 : 604800000);
      const date = new Date(observedDate.getTime() - milliseconds);
      activityAt = date.toISOString(); activityDate = activityAt.slice(0, 10);
      precision = unit === 'h' ? 'relative_hour' : unit === 'd' ? 'relative_day' : 'relative_week';
      parserRule = `compact_relative_${unit === 'h' ? 'hours' : unit === 'd' ? 'days' : 'weeks'}`;
    }
    if (!activityAt) {
      const parsed = parsedActivityDate(raw, observedDate);
      if (parsed) {
        activityDate = parsed.date;
        const clock = raw.match(/\bat\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i);
        if (clock) {
          let hour = Number(clock[1]) % 12;
          if (clock[3].toLowerCase() === 'pm') hour += 12;
          // Facebook's displayed clock is local UI time; preserve its calendar day
          // for recency decisions without inventing a timezone conversion.
          activityAt = `${parsed.date}T${String(hour).padStart(2, '0')}:${String(Number(clock[2] || 0)).padStart(2, '0')}:00.000Z`;
        } else activityAt = `${parsed.date}T00:00:00.000Z`;
        precision = parsed.precision === 'inferred_year' ? 'day' : parsed.precision;
        if (clock) precision = 'minute';
        parserRule = parsed.rule;
        yearInferred = /inferred/.test(parsed.rule || '');
      }
    }
    if (!activityAt || !activityDate) return null;
    const explicitFull = /\b\d{4}\b/.test(raw) || /\bat\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?\b/i.test(raw);
    const monthDay = /\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+\d{1,2}\b/i.test(raw);
    const priority = source === 'data_utime' || source === 'datetime' ? 50
      : explicitFull && ['aria_label', 'title'].includes(source) ? 45
        : explicitFull ? 40 : monthDay ? 30 : compact ? 20 : 25;
    return {
      raw, activityAt, activityDate, timestampPrecision: precision, timestampParserRule: parserRule,
      timestampYearInferred: yearInferred, source, priority
    };
  }

  function resolveActivityCardTimestamp(card = {}, options = {}) {
    const observedAt = card.observedAt || options.observedAt || new Date().toISOString();
    const parsedAt = options.parsedAt || new Date().toISOString();
    const diagnostics = [];
    const parsed = [];
    for (const candidate of (card.timestampCandidates || []).slice(0, 20)) {
      if (candidate.association && candidate.association !== 'SAME_ACTIVITY_CARD') {
        diagnostics.push({ raw: candidate.raw, source: candidate.source, accepted: false, reason: candidate.reason || 'Timestamp belongs to an adjacent or unrelated activity card' });
        continue;
      }
      const result = parseVisibleActivityTimestamp(candidate, observedAt);
      if (!result) {
        diagnostics.push({ raw: candidate.raw, source: candidate.source, accepted: false, reason: 'Timestamp format was not safely parsed' });
        continue;
      }
      parsed.push({ candidate, result });
    }
    const dates = [...new Set(parsed.map((item) => item.result.activityDate))];
    const materiallyConflicting = dates.some((date, index) => dates.slice(index + 1).some((other) => Math.abs(calendarDayDistance(date, other)) > 2));
    if (materiallyConflicting) {
      for (const item of parsed) diagnostics.push({ raw: item.candidate.raw, source: item.candidate.source, accepted: false, parsedActivityAt: item.result.activityAt, reason: 'Timestamp materially conflicts with another candidate in the same activity card' });
      return { selected: null, conflictDetected: true, diagnostics: { activityEvidenceType: options.activityEvidenceType || null, cardMatched: true, timestampCandidates: diagnostics, selectedTimestampRaw: null, selectedActivityAt: null, bindingMethod: 'SAME_ACTIVITY_CARD', reason: 'Multiple card-local timestamps disagree materially' } };
    }
    const selectedItem = parsed.sort((a, b) => b.result.priority - a.result.priority)[0] || null;
    for (const item of parsed) diagnostics.push({
      raw: item.candidate.raw, source: item.candidate.source,
      accepted: item === selectedItem, parsedActivityAt: item.result.activityAt,
      reason: item === selectedItem ? null : 'A more precise consistent timestamp candidate was selected'
    });
    if (!selectedItem) return { selected: null, conflictDetected: false, diagnostics: { activityEvidenceType: options.activityEvidenceType || null, cardMatched: true, timestampCandidates: diagnostics, selectedTimestampRaw: null, selectedActivityAt: null, bindingMethod: 'SAME_ACTIVITY_CARD', reason: 'No card-local timestamp could be parsed' } };
    const selected = selectedItem.result;
    return {
      selected: {
        activityAt: selected.activityAt, activityDateRaw: selected.raw, activityDatePrecision: selected.timestampPrecision,
        activityDateSource: ['data_utime', 'datetime'].includes(selected.source) ? 'MACHINE_READABLE_TIMESTAMP'
          : ['aria_label', 'title'].includes(selected.source) ? 'ACCESSIBILITY_TIMESTAMP' : 'VISIBLE_CARD_TIMESTAMP',
        timestampRaw: selected.raw, timestampParsedAt: parsedAt, timestampPrecision: selected.timestampPrecision,
        timestampSource: ['data_utime', 'datetime'].includes(selected.source) ? 'MACHINE_READABLE_TIMESTAMP'
          : ['aria_label', 'title'].includes(selected.source) ? 'ACCESSIBILITY_TIMESTAMP' : 'VISIBLE_CARD_TIMESTAMP',
        timestampObservedAt: observedAt, timestampYearInferred: selected.timestampYearInferred,
        timestampParserRule: selected.timestampParserRule
      },
      conflictDetected: false,
      diagnostics: { activityEvidenceType: options.activityEvidenceType || null, cardMatched: true, timestampCandidates: diagnostics, selectedTimestampRaw: selected.raw, selectedActivityAt: selected.activityAt, bindingMethod: 'SAME_ACTIVITY_CARD', reason: null }
    };
  }

  function activityTypeForEvidence(item = {}) {
    const value = `${item.activityType || ''} ${item.type || ''} ${item.description || ''}`;
    if (/comment/i.test(value)) return 'COMMENT';
    if (/reaction|like/i.test(value)) return 'REACTION';
    if (/post/i.test(value)) return 'POST';
    return 'ACTIVITY';
  }

  function unresolvedAuthorshipCandidates(surfaces = []) {
    const matches = [];
    for (const surface of surfaces || []) {
      for (const candidate of surface.positiveEvidenceCandidates || []) {
        const code = candidate.rejectionCode || candidate.failureCode;
        const plausibleType = /AUTHORED_GROUP_(?:POST|COMMENT)/.test(candidate.evidenceType || '') || /posted to|actions for this post by|received\s+\d+\s+(?:comments?|reactions?)\s+on\s+(?:her|his|their) comment/i.test(candidate.candidate || '');
        if ((candidate.provenance || candidate.candidateProvenance) === 'LIVE_TEXT_FALLBACK' && code === 'LIVE_TEXT_ONLY_AUTHORSHIP_REJECTED' && candidate.accepted === false && candidate.identityMatch === true && candidate.groupMatch === true && plausibleType) matches.push(candidate);
      }
      for (const diagnostic of surface.liveAuthorshipDiagnostics || []) {
        const code = diagnostic.rejectionCode || diagnostic.failureCode || diagnostic.activityTimestampDiagnostics?.failureCode;
        if ((diagnostic.provenance || diagnostic.candidateProvenance) === 'LIVE_TEXT_FALLBACK' && code === 'LIVE_TEXT_ONLY_AUTHORSHIP_REJECTED' && diagnostic.activityTimestampDiagnostics?.identityMatch === true && diagnostic.activityTimestampDiagnostics?.groupMatch === true) matches.push(diagnostic);
      }
    }
    return matches;
  }

  function unresolvedAuthorshipEvidence(surfaces = []) {
    const candidates = [...new Map(unresolvedAuthorshipCandidates(surfaces).map((candidate) => [
      `${candidate.candidate || candidate.candidateText || ''}|${candidate.evidenceType || ''}|${candidate.activityTimestampDiagnostics?.failureCode || candidate.rejectionCode || candidate.failureCode || ''}`,
      candidate
    ])).values()];
    return {
      found: candidates.length > 0,
      count: candidates.length,
      types: [...new Set(candidates.map((candidate) => /comment|received/i.test(`${candidate.evidenceType || ''} ${candidate.candidate || ''}`) ? 'AUTHORED_GROUP_COMMENT_PATTERN' : 'AUTHORED_GROUP_POST_PATTERN'))],
      candidates
    };
  }

  function isPositiveActivityEvidence(item = {}) {
    return /^(?:MEMBER_ACTIVITY_SUMMARY|MEMBER_REACTION_ACTIVITY|AUTHORED_GROUP_POST|AUTHORED_GROUP_COMMENT|RECENT_GROUP_|STALE_GROUP_|UNDATED_GROUP_)/.test(item.type || '');
  }

  function isPrimaryPositiveActivityEvidence(item = {}) {
    return /^(?:MEMBER_ACTIVITY_SUMMARY|MEMBER_REACTION_ACTIVITY|AUTHORED_GROUP_POST|AUTHORED_GROUP_COMMENT)$/.test(item.type || '');
  }

  function explicitSourceWindow(value) {
    const text = String(value || '').replace(/\s+/g, ' ').trim();
    const candidates = root.facebookRules?.semanticWindowCandidates?.(text) || [];
    const participation = candidates.filter((candidate) => candidate.semanticType === 'PARTICIPATION');
    if (participation.length !== 1) return null;
    return { ...participation[0], text };
  }

  function evidenceActivityValue(record = {}) {
    if (record.value !== null && record.value !== undefined && Number.isFinite(Number(record.value))) return Number(record.value);
    const type = activityTypeForEvidence(record).toLowerCase();
    const match = String(record.description || '').match(new RegExp(`\\b(\\d[\\d,.]*)\\s+${type}s?\\b`, 'i'));
    return match ? Number(match[1].replace(/,/g, '')) : null;
  }

  const SCOPE_PARSER_VERSION = 2;
  function trustedParserScope(record = {}) {
    if (Number(record.scopeParserVersion) < SCOPE_PARSER_VERSION) return false;
    if (record.scopeMigrationSource === 'CURRENT_LIVE_SURFACE') return true;
    return record.scopeMigrationSource === 'LEGACY_STORED_SURFACE' && ['SECTION_CONTEXT_REPAIR', 'STRUCTURED_SCOPE_REPAIR'].includes(record.scopeBindingMethod) && Number.isInteger(Number(record.sourceWindowDays));
  }

  function scopeRepairNeeded(record = {}) {
    return ['MEMBER_ACTIVITY_SUMMARY', 'MEMBER_REACTION_ACTIVITY'].includes(record.type) && Number(record.scopeParserVersion || 0) < SCOPE_PARSER_VERSION;
  }

  function evidenceSourceWindow(record, surfaces) {
    if (!['MEMBER_ACTIVITY_SUMMARY', 'MEMBER_REACTION_ACTIVITY'].includes(record.type)) return { selected: null, bindingMethod: 'UNRESOLVED', candidates: [], rejectionReasons: [] };
    const activityType = activityTypeForEvidence(record);
    const value = evidenceActivityValue(record);
    const previousDays = Number(record.scope?.explicitWindowDays ?? record.sourceWindowDays ?? record.explicitWindowDays ?? record.windowDays);
    const previousLabel = record.scope?.scopeLabel || record.sourceWindowLabel || null;
    if (trustedParserScope(record)) {
      return {
        selected: Number.isInteger(previousDays) && previousDays > 0 ? {
          days: previousDays, label: previousLabel || `Participation Last ${previousDays} days`, semanticType: 'PARTICIPATION',
          bindingMethod: record.scopeBindingMethod || 'STRUCTURED_SCOPE', sourceText: record.sourceSectionText || record.sourceText || record.description || null,
          sourceSurface: record.sourceWindowSource || record.sourceSurface || record.source || null,
          identityMatch: record.identityMatch ?? null, groupMatch: record.groupMatch ?? null
        } : null,
        trustedCurrent: true, candidates: record.scopeWindowCandidates || [], rejectionReasons: []
      };
    }
    const normalizedSource = String(record.source || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const bindings = [];
    const candidateWindows = [];
    const rejectionReasons = [];
    const parsedSections = [];
    for (const surface of surfaces) {
      if (surface.identityMatch === false || surface.groupMatch === false) continue;
      for (const context of surface.sectionContexts || []) {
        const contextText = String(context.text || '');
        const sourceMatches = normalizedSource && String(context.label || '').trim().toLowerCase() === normalizedSource;
        const valueMatches = Number.isFinite(value) && new RegExp(`\\b${value}\\s+${activityType.toLowerCase()}s?\\b`, 'i').test(contextText);
        if (!sourceMatches && !valueMatches) continue;
        const binding = root.facebookRules?.bindActivitySummaryWindow?.(context, activityType, value, { trustStructuredScope: false });
        if (!binding) continue;
        candidateWindows.push(...(binding.candidates || []));
        parsedSections.push(...(binding.parsedSections?.sections || []));
        for (const candidate of binding.candidates || []) if (candidate.rejectionReason) rejectionReasons.push(candidate.rejectionReason);
        if (binding.rejectionReason) rejectionReasons.push(binding.rejectionReason);
        if (binding.selected) bindings.push({
          ...binding.selected, bindingMethod: 'SECTION_CONTEXT_REPAIR', originalBindingMethod: binding.bindingMethod,
          sourceText: `${context.label || ''} ${context.text || ''}`.trim().slice(0, 600),
          sourceSurface: context.label || surface.label || record.source || null,
          scopeObservedAt: surface.observedAt || null,
          identityMatch: surface.identityMatch ?? null, groupMatch: surface.groupMatch ?? null
        });
      }
    }
    const uniqueBindings = [...new Map(bindings.map((binding) => [`${binding.days}|${binding.label}`, binding])).values()];
    if (uniqueBindings.length === 1) {
      const selected = uniqueBindings[0];
      const rejected = candidateWindows.find((candidate) => candidate.days === previousDays && candidate.semanticType !== 'PARTICIPATION');
      return {
        selected, candidates: candidateWindows, rejectionReasons, parsedSections,
        repair: {
          previousSourceWindowDays: Number.isInteger(previousDays) ? previousDays : null,
          previousSourceWindowLabel: previousLabel,
          repairedSourceWindowDays: selected.days,
          conflictDetected: Number.isInteger(previousDays) && previousDays !== selected.days,
          rejectedWindow: rejected ? { days: rejected.days, semanticType: rejected.semanticType, reason: rejected.rejectionReason } : null,
          selectedWindow: { days: selected.days, semanticType: 'PARTICIPATION', label: selected.label }
        }
      };
    }
    if (uniqueBindings.length > 1) rejectionReasons.push('Multiple section-local Participation windows matched this evidence; no duration was selected.');

    for (const valueText of [record.sourceSectionText, record.sourceText, record.description]) {
      if (!valueText) continue;
      const binding = root.facebookRules?.bindActivitySummaryWindow?.({ label: record.source || '', text: valueText }, activityType, value, { trustStructuredScope: false });
      if (!binding) continue;
      candidateWindows.push(...(binding.candidates || []));
      parsedSections.push(...(binding.parsedSections?.sections || []));
      for (const candidate of binding.candidates || []) if (candidate.rejectionReason) rejectionReasons.push(candidate.rejectionReason);
      if (binding.selected) {
        const selected = { ...binding.selected, bindingMethod: 'SECTION_CONTEXT_REPAIR', originalBindingMethod: binding.bindingMethod, sourceText: valueText, sourceSurface: record.sourceSurface || record.source || null, scopeObservedAt: record.scopeObservedAt || null, identityMatch: record.identityMatch ?? null, groupMatch: record.groupMatch ?? null };
        const rejected = candidateWindows.find((candidate) => candidate.days === previousDays && candidate.semanticType !== 'PARTICIPATION');
        return {
          selected, candidates: candidateWindows, rejectionReasons, parsedSections,
          repair: {
            previousSourceWindowDays: Number.isInteger(previousDays) ? previousDays : null,
            previousSourceWindowLabel: previousLabel,
            repairedSourceWindowDays: selected.days,
            conflictDetected: Number.isInteger(previousDays) && previousDays !== selected.days,
            rejectedWindow: rejected ? { days: rejected.days, semanticType: rejected.semanticType, reason: rejected.rejectionReason } : null,
            selectedWindow: { days: selected.days, semanticType: 'PARTICIPATION', label: selected.label }
          }
        };
      }
      if (binding.rejectionReason) rejectionReasons.push(binding.rejectionReason);
    }
    const explicitStructuredParticipation = Number.isInteger(previousDays) && previousDays > 0 &&
      new RegExp(`\\bparticipation(?:\\s*[·:–—-]\\s*|\\s+)?last\\s+${previousDays}\\s+days?\\b`, 'i').test(previousLabel || '') &&
      (record.sourceWindowSemanticType === 'PARTICIPATION' || record.scope?.semanticType === 'PARTICIPATION');
    if (explicitStructuredParticipation && !candidateWindows.length && !parsedSections.length) {
      const selected = {
        days: previousDays, label: previousLabel, semanticType: 'PARTICIPATION', bindingMethod: 'STRUCTURED_SCOPE_REPAIR',
        sourceText: record.sourceSectionText || record.sourceText || record.description || null,
        sourceSurface: record.sourceWindowSource || record.sourceSurface || record.source || null,
        scopeObservedAt: record.scopeObservedAt || null, identityMatch: record.identityMatch ?? null, groupMatch: record.groupMatch ?? null
      };
      return {
        selected, candidates: [], rejectionReasons, parsedSections,
        repair: {
          previousSourceWindowDays: previousDays, previousSourceWindowLabel: previousLabel,
          repairedSourceWindowDays: previousDays, conflictDetected: false, rejectedWindow: null,
          selectedWindow: { days: previousDays, semanticType: 'PARTICIPATION', label: previousLabel }
        }
      };
    }
    if (Number.isInteger(previousDays) && previousDays > 0) rejectionReasons.push(`Rejected stored ${previousDays}-day duration because legacy structured scope could not be validated against the Participation subsection containing the activity count.`);
    const rejected = candidateWindows.find((candidate) => candidate.days === previousDays && candidate.semanticType !== 'PARTICIPATION');
    return {
      selected: null, bindingMethod: 'UNRESOLVED', candidates: candidateWindows, rejectionReasons, parsedSections,
      repair: {
        previousSourceWindowDays: Number.isInteger(previousDays) ? previousDays : null, previousSourceWindowLabel: previousLabel,
        repairedSourceWindowDays: null, conflictDetected: Boolean(rejected),
        rejectedWindow: rejected ? { days: rejected.days, semanticType: rejected.semanticType, reason: rejected.rejectionReason } : null,
        selectedWindow: null
      }
    };
  }

  function normalizePositiveEvidenceScopes(positiveEvidence = [], surfaces = []) {
    return positiveEvidence.map((record) => {
      if (!['MEMBER_ACTIVITY_SUMMARY', 'MEMBER_REACTION_ACTIVITY'].includes(record.type)) return record;
      const resolution = evidenceSourceWindow(record, surfaces);
      if (resolution.trustedCurrent) return record;
      const window = resolution.selected;
      if (!window) {
        const scope = { ...(record.scope || {}) };
        delete scope.explicitWindowDays;
        delete scope.scopeLabel;
        delete scope.semanticType;
        const normalized = {
          ...record, scope, scopeBindingMethod: 'UNRESOLVED', scopeWindowCandidates: resolution.candidates,
          scopeBindingRejectionReasons: [...new Set(resolution.rejectionReasons)], scopeParserVersion: SCOPE_PARSER_VERSION,
          scopeMigrationSource: 'LEGACY_STORED_SURFACE', scopeRepair: { ...(resolution.repair || {}), repairedAt: new Date().toISOString() }
        };
        delete normalized.explicitWindowDays;
        delete normalized.windowDays;
        delete normalized.sourceWindowDays;
        delete normalized.sourceWindowLabel;
        delete normalized.sourceWindowSemanticType;
        delete normalized.sourceWindowSource;
        return normalized;
      }
      return {
        ...record,
        activityType: record.activityType || activityTypeForEvidence(record).toLowerCase(),
        value: Number.isFinite(evidenceActivityValue(record)) ? evidenceActivityValue(record) : record.value,
        scope: { ...(record.scope || {}), explicitWindowDays: window.days, scopeLabel: window.label, semanticType: 'PARTICIPATION' },
        sourceWindowDays: window.days, sourceWindowLabel: window.label,
        sourceWindowSemanticType: 'PARTICIPATION', sourceWindowSource: window.sourceSurface || record.sourceSurface || record.source || null,
        scopeBindingMethod: window.bindingMethod,
        scopeObservedAt: window.scopeObservedAt || record.scopeObservedAt || null,
        scopeParserVersion: SCOPE_PARSER_VERSION,
        scopeMigrationSource: 'LEGACY_STORED_SURFACE',
        scopeRepair: { ...(resolution.repair || {}), repairedAt: new Date().toISOString() },
        scopeWindowCandidates: resolution.candidates,
        scopeBindingRejectionReasons: [...new Set(resolution.rejectionReasons)],
        sourceSectionText: window.sourceText || record.sourceSectionText,
        sourceSurface: window.sourceSurface || record.sourceSurface,
        identityMatch: record.identityMatch ?? window.identityMatch ?? null, groupMatch: record.groupMatch ?? window.groupMatch ?? null,
        scopeMigrationRule: `semantic_${String(window.bindingMethod || 'unresolved').toLowerCase()}`
      };
    });
  }

  function recencyAssessmentForEvidence(positiveEvidence, surfaces, options, currentIso, policyDays) {
    const cutoffDate = shiftCalendarDays(currentIso, -policyDays);
    const explicitItems = Array.isArray(options.activityItems) ? options.activityItems : [];
    const items = [];
    const addItem = (item) => {
      const key = `${item.activityType}|${item.activityAt || ''}|${item.scopeWindowDays || ''}|${item.logicalActivityContainer || item.sourceText || ''}`;
      if (!items.some((existing) => existing.key === key)) items.push({ ...item, key });
    };
    for (const record of [...explicitItems, ...positiveEvidence]) {
      const activityType = record.activityType ? String(record.activityType).replace(/s$/i, '').toUpperCase() : activityTypeForEvidence(record);
      const sourceText = record.sourceText || record.description || record.raw || '';
      const parsed = record.activityAt ? parsedActivityDate(record.activityAt, currentIso) : parsedActivityDate(sourceText, currentIso);
      const windowDays = Number(record.scope?.explicitWindowDays ?? record.sourceWindowDays ?? record.explicitWindowDays ?? record.windowDays);
      const structuredAuthoredWindow = Number.isFinite(windowDays) && /^(?:AUTHORED_GROUP_POST|AUTHORED_GROUP_COMMENT|MEMBER_REACTION_ACTIVITY)$/.test(record.type || '');
      addItem({
        activityType, activityValue: Number.isFinite(evidenceActivityValue(record)) ? evidenceActivityValue(record) : null,
        evidenceType: record.type || null, originalEvidenceType: record.type || null,
        activityAt: parsed?.date || null, datePrecision: record.activityDatePrecision || parsed?.precision || null, dateParserRule: record.timestampParserRule || parsed?.rule || null,
        approximate: Boolean(parsed?.approximate), scopeWindowDays: Number.isFinite(windowDays) ? windowDays : null,
        sourceWindowLabel: record.scope?.scopeLabel || record.sourceWindowLabel || null,
        sourceWindowSemanticType: record.sourceWindowSemanticType || record.scope?.semanticType || (structuredAuthoredWindow ? 'PARTICIPATION' : null),
        sourceWindowSource: record.sourceWindowSource || record.sourceSurface || record.source || null,
        scopeBindingMethod: record.scopeBindingMethod || null,
        scopeObservedAt: record.scopeObservedAt || null,
        scopeParserVersion: record.scopeParserVersion || null,
        scopeMigrationSource: record.scopeMigrationSource || null,
        scopeRepair: record.scopeRepair || null,
        scopeWindowCandidates: record.scopeWindowCandidates || [],
        scopeBindingRejectionReasons: record.scopeBindingRejectionReasons || [],
        activityDateRaw: record.activityDateRaw || record.timestampRaw || null,
        activityDatePrecision: record.activityDatePrecision || record.timestampPrecision || null,
        activityDateSource: record.activityDateSource || record.timestampSource || null,
        timestampObservedAt: record.timestampObservedAt || record.observedAt || null,
        timestampYearInferred: record.timestampYearInferred === true,
        timestampParserRule: record.timestampParserRule || null,
        logicalActivityContainer: record.logicalActivityContainer || null,
        logicalActivityCardId: record.logicalActivityCardId || null,
        timestampExtractionPath: record.timestampExtractionPath || null,
        cardMatched: record.cardMatched ?? null,
        cardBindingMethod: record.cardBindingMethod || null,
        timestampCandidates: Array.isArray(record.timestampCandidates) ? record.timestampCandidates.slice(0, 20) : [],
        activityTimestampDiagnostics: record.activityTimestampDiagnostics || null,
        sourceSectionText: record.sourceSectionText || null, sourceSurface: record.sourceSurface || record.source || null,
        sourceText, source: record.source || null, identityMatch: record.identityMatch ?? null, groupMatch: record.groupMatch ?? null
      });
    }
    const considered = items.map((item) => {
      if (item.identityMatch === false || item.groupMatch === false) return { ...item, recency: 'UNRESOLVED', recencyEvidenceBasis: 'UNRESOLVED', recencyReason: 'Positive evidence did not retain a trusted same-member and same-group context' };
      if (Number.isFinite(item.scopeWindowDays) && item.sourceWindowSemanticType === 'PARTICIPATION' && item.scopeWindowDays <= policyDays) return { ...item, recency: 'RECENT', recencyEvidenceBasis: 'SOURCE_WINDOW', sourceWindowDays: item.scopeWindowDays, recencyReason: `Facebook explicitly scoped this positive activity to the last ${item.scopeWindowDays} days` };
      if (Number.isFinite(item.scopeWindowDays) && item.sourceWindowSemanticType === 'PARTICIPATION' && item.scopeWindowDays > policyDays && !item.activityAt) return { ...item, recency: 'UNRESOLVED', recencyEvidenceBasis: 'UNRESOLVED', sourceWindowDays: item.scopeWindowDays, recencyReason: `The explicit ${item.scopeWindowDays}-day source window is broader than the ${policyDays}-day inactivity policy` };
      if (!item.activityAt) return { ...item, recency: 'UNRESOLVED', recencyEvidenceBasis: 'UNRESOLVED', recencyReason: 'Positive activity had no interpretable date or explicit recent scope' };
      const daysAgo = calendarDayDistance(item.activityAt, currentIso);
      if (item.approximate && Math.abs(daysAgo - policyDays) <= 31) return { ...item, daysAgo, recency: 'UNRESOLVED', recencyEvidenceBasis: 'UNRESOLVED', recencyReason: 'Approximate activity date could straddle the policy cutoff' };
      return { ...item, daysAgo, recency: item.activityAt >= cutoffDate ? 'RECENT' : 'STALE', recencyEvidenceBasis: 'ITEM_DATE', recencyReason: item.activityAt >= cutoffDate ? 'Activity date is on or after the inclusive cutoff' : 'Activity date is before the cutoff' };
    });
    const dated = considered.filter((item) => item.activityAt);
    const mostRecent = dated.sort((a, b) => String(b.activityAt).localeCompare(String(a.activityAt)))[0] || null;
    return {
      recencyPolicyDays: policyDays, cutoffDate,
      recentActivityFound: considered.some((item) => item.recency === 'RECENT'),
      mostRecentActivityAt: mostRecent?.activityAt || null,
      mostRecentActivityType: mostRecent?.activityType || null,
      daysSinceMostRecentActivity: mostRecent?.daysAgo ?? null,
      staleActivityFound: considered.some((item) => item.recency === 'STALE'),
      staleActivityCount: considered.filter((item) => item.recency === 'STALE').length,
      undatedPositiveActivityFound: considered.some((item) => item.recency === 'UNRESOLVED'),
      recentActivityEvidence: considered.filter((item) => item.recency === 'RECENT').map(({ key: _key, ...item }) => item),
      activityItemsConsidered: considered.map(({ key: _key, ...item }) => item)
    };
  }

  function inactivityAssessment(surfaces = [], options = {}) {
    const inputPositiveEvidence = options.positiveEvidence || [];
    const configuredPolicyDays = Number(options.inactivityRecencyDays);
    const policyDays = Number.isInteger(configuredPolicyDays) && configuredPolicyDays >= 1 && configuredPolicyDays <= 3650 ? configuredPolicyDays : 180;
    const currentIso = shiftCalendarMonths(options.now || new Date(), 0);
    const logicalSurfaces = root.facebookRules?.dedupeLogicalSurfaces ? root.facebookRules.dedupeLogicalSurfaces(surfaces) : surfaces;
    const timestampEnrichedEvidence = root.facebookRules?.enrichAuthoredEvidenceTimestamps
      ? root.facebookRules.enrichAuthoredEvidenceTimestamps(inputPositiveEvidence, logicalSurfaces)
      : inputPositiveEvidence;
    const positiveEvidence = normalizePositiveEvidenceScopes(timestampEnrichedEvidence, logicalSurfaces);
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
    const materiallyIncomplete = successful.some((surface) => surface.ambiguityPenalty === true);

    const recency = recencyAssessmentForEvidence(positiveEvidence, logicalSurfaces, options, currentIso, policyDays);
    const unresolvedAuthorship = unresolvedAuthorshipEvidence(logicalSurfaces);
    if (recency.recentActivityFound) add('RECENT_POSITIVE_EVIDENCE_OVERRIDES_NEGATIVE', 0, 'Accepted activity within the configured recency window overrides every negative signal');
    else if (recency.staleActivityFound) add('STALE_ACTIVITY_OUTSIDE_POLICY_WINDOW', 0, 'Historical participation was found, but it predates the configured activity cutoff');
    if (recency.undatedPositiveActivityFound) add('UNDATED_ACTIVITY_RECENCY_UNKNOWN', 0, 'Accepted authored activity lacked an interpretable date or explicit recent scope');
    if (participation && explicitWindowDays === 30 && zeroPosts && zeroComments) add('LAST_30_DAYS_ZERO_POSTS_COMMENTS', 30, 'Facebook explicitly showed 0 posts and 0 comments for the last 30 days');
    else if (participation && zeroPosts && zeroComments) add('OTHER_EXPLICIT_WINDOW_ZERO_POSTS_COMMENTS', 0, `Facebook showed 0 posts and 0 comments for an explicit ${explicitWindowDays || 'unknown'}-day window, which does not satisfy the required 30-day summary`);
    if (participation && zeroPosts && zeroComments && recency.recentActivityFound) add('SUMMARY_ITEM_EVIDENCE_CONFLICT', 0, 'A direct dated or explicitly recent activity item contradicted the summary zero counts; the direct member-specific signal protects the member');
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
    if (materiallyIncomplete) reasonCodes.push('SURFACE_MATERIALLY_INCOMPLETE');
    if (paginationObserved) add('PAGINATION_NOT_EXHAUSTED', -15, 'Pagination or hidden-result coverage was detected and not exhausted');
    if (timedOut) add('INSPECTION_TIMEOUT', -10, 'DOM inspection timed out');
    if (unresolvedAuthorship.found) reasonCodes.push('UNRESOLVED_LIVE_AUTHORSHIP_TEXT');

    const score = Math.max(0, Math.min(100, components.reduce((total, item) => total + item.points, 0)));
    const minimumCoverage = {
      canonicalMemberProfileInspected: Boolean(canonical),
      explicitParticipationWindowObserved: explicitWindowDays === 30,
      explicitWindowDays,
      zeroPostsObserved: zeroPosts,
      zeroCommentsObserved: zeroComments,
      noContradictoryPositiveEvidence: !recency.recentActivityFound && !recency.undatedPositiveActivityFound,
      additionalMemberSurfaceInspected: independentAdditional >= 1
    };
    const minimumCoverageMet = Object.entries(minimumCoverage).filter(([key]) => key !== 'explicitWindowDays').every(([, value]) => value === true);
    const materialError = Boolean(options.materialError);
    const unsafeBoundControl = (options.activityControlInteractions || []).some((item) => item.contextBound === true && item.safeToClick === false && ['POSTS', 'COMMENTS'].includes(item.activityType));
    const technicalCoverageSound = !materialError && !failedAttempts.length && !identityUncertain && !groupUncertain && !paginationObserved && !timedOut && !unsafeBoundControl && !materiallyIncomplete;
    const evidenceBaseForNoRecentActivity = (participation && zeroPosts && zeroComments) || recency.staleActivityFound || independentAdditional >= 2;
    const inspectionSufficientForRecencyDecision = Boolean(canonical && independentAdditional >= 1 && evidenceBaseForNoRecentActivity && technicalCoverageSound && !recency.undatedPositiveActivityFound);
    if (inspectionSufficientForRecencyDecision) reasonCodes.push('RECENCY_INSPECTION_SUFFICIENT');
    else reasonCodes.push('RECENCY_INSPECTION_INSUFFICIENT');
    const classification = recency.recentActivityFound ? 'ACTIVE' : materialError ? 'ERROR' : unresolvedAuthorship.found ? 'UNKNOWN' : inspectionSufficientForRecencyDecision ? 'INACTIVE_CANDIDATE' : 'UNKNOWN';
    const confidence = classification === 'ACTIVE'
      ? (recency.activityItemsConsidered.some((item) => item.recency === 'RECENT' && (item.scopeWindowDays || item.datePrecision === 'exact' || item.datePrecision === 'relative_exact')) ? 'HIGH' : 'MEDIUM')
      : classification === 'INACTIVE_CANDIDATE'
        ? (!clearlyPartialOrAmbiguous && independentAdditional >= 2 ? 'HIGH' : independentAdditional >= 2 || (participation && zeroPosts && zeroComments) ? 'MEDIUM' : 'LOW')
        : 'LOW';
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
      description: `Facebook's Participation Last ${minimumCoverage.explicitWindowDays} days summary showed 0 posts and 0 comments; this is evidence about that window, not lifetime inactivity`,
      source: participation.label || 'Member Summary'
    }] : [];
    for (const item of recency.activityItemsConsidered) {
      const prefix = item.recency === 'RECENT' ? 'RECENT_GROUP_' : item.recency === 'STALE' ? 'STALE_GROUP_' : 'UNDATED_GROUP_';
      evidence.push({
        type: `${prefix}${item.activityType}`, confidence: item.recency === 'UNRESOLVED' ? 'ambiguous_recency' : 'explicit_recency',
        activityAt: item.activityAt, daysAgo: item.daysAgo ?? null, recencyPolicyDays: policyDays,
        recencyEvidenceBasis: item.recencyEvidenceBasis, sourceWindowDays: item.sourceWindowDays ?? null,
        sourceWindowLabel: item.sourceWindowLabel || null, sourceWindowSemanticType: item.sourceWindowSemanticType || null,
        sourceWindowSource: item.sourceWindowSource || null, scopeBindingMethod: item.scopeBindingMethod || null,
        scopeObservedAt: item.scopeObservedAt || null, scopeParserVersion: item.scopeParserVersion || null,
        scopeMigrationSource: item.scopeMigrationSource || null, scopeRepair: item.scopeRepair || null,
        activityDateRaw: item.activityDateRaw || null, activityDatePrecision: item.activityDatePrecision || null,
        activityDateSource: item.activityDateSource || null, timestampObservedAt: item.timestampObservedAt || null,
        timestampYearInferred: item.timestampYearInferred === true, timestampParserRule: item.timestampParserRule || null,
        logicalActivityContainer: item.logicalActivityContainer || null, logicalActivityCardId: item.logicalActivityCardId || null,
        timestampExtractionPath: item.timestampExtractionPath || null, cardMatched: item.cardMatched ?? null,
        cardBindingMethod: item.cardBindingMethod || null, timestampCandidates: item.timestampCandidates || [],
        activityTimestampDiagnostics: item.activityTimestampDiagnostics || null,
        scopeWindowCandidates: item.scopeWindowCandidates || [], scopeBindingRejectionReasons: item.scopeBindingRejectionReasons || [], activityType: item.activityType,
        value: item.activityValue ?? null, sourceSurface: item.sourceSurface || item.source || null,
        originalEvidenceType: item.originalEvidenceType || item.evidenceType || null,
        description: item.recency === 'RECENT' ? `${item.activityType} activity was within the last ${policyDays} days`
          : item.recency === 'STALE' ? `${item.activityType} activity was last dated ${item.daysAgo} days ago, outside the ${policyDays}-day window`
            : `${item.activityType} activity was observed but its date could not establish recency`,
        source: item.source || 'Facebook rendered member activity surface'
      });
    }
    const recencyAssessment = {
      ...recency, inspectionSufficientForRecencyDecision, confidence, classification,
      unresolvedCoverageProblems: [
        ...(failedAttempts.length ? ['SURFACE_LOAD_FAILURE'] : []), ...(identityUncertain ? ['IDENTITY_MATCH_UNCERTAIN'] : []),
        ...(groupUncertain ? ['GROUP_MATCH_UNCERTAIN'] : []), ...(paginationObserved ? ['PAGINATION_NOT_EXHAUSTED'] : []),
        ...(timedOut ? ['INSPECTION_TIMEOUT'] : []), ...(unsafeBoundControl ? ['ACTIVITY_CONTROL_UNSAFE_OR_AMBIGUOUS'] : []),
        ...(materiallyIncomplete ? ['SURFACE_MATERIALLY_INCOMPLETE'] : []),
        ...(recency.undatedPositiveActivityFound ? ['UNDATED_ACTIVITY_RECENCY_UNKNOWN'] : []),
        ...(unresolvedAuthorship.found ? ['UNRESOLVED_LIVE_AUTHORSHIP_TEXT'] : [])
      ]
    };
    const recentSourceWindow = recency.recentActivityEvidence.find((item) => item.recencyEvidenceBasis === 'SOURCE_WINDOW');
    const recentItemDate = recency.recentActivityEvidence.find((item) => item.recencyEvidenceBasis === 'ITEM_DATE');
    const reason = classification === 'INACTIVE_CANDIDATE'
      ? `No meaningful group participation was detected within the configured ${policyDays}-day inactivity window; this is not a lifetime-inactivity claim.${recency.mostRecentActivityAt ? ` Last detected participation was ${recency.daysSinceMostRecentActivity} days ago.` : ''}`
      : classification === 'ACTIVE' ? recentSourceWindow
        ? `Recent activity was confirmed within Facebook's ${recentSourceWindow.sourceWindowLabel || `Last ${recentSourceWindow.sourceWindowDays} days`} participation summary`
        : recentItemDate
          ? `Member-authored group ${String(recentItemDate.activityType || 'activity').toLowerCase()} was observed ${recentItemDate.daysAgo} days ago`
          : `Trustworthy member-specific participation was found within the configured ${policyDays}-day window`
      : unresolvedAuthorship.found ? 'Facebook showed activity that appears to belong to this member, but the audit could not verify it well enough to decide.'
        : materialError ? 'Inspection failed materially'
          : `The inspection could not reliably determine whether meaningful participation occurred within the configured ${policyDays}-day window.`;
    return {
      schemaVersion: 5, positiveEvidenceFound: positiveEvidence.length > 0, normalizedPositiveEvidence: positiveEvidence,
      scopeRepairs: positiveEvidence.map((item) => item.scopeRepair ? { evidenceType: item.type, activityType: item.activityType || null, value: item.value ?? null, ...item.scopeRepair } : null).filter(Boolean),
      activityTimestampDiagnostics: positiveEvidence.map((item) => item.activityTimestampDiagnostics ? {
        evidenceType: item.type, logicalActivityContainer: item.logicalActivityContainer || null, ...item.activityTimestampDiagnostics
      } : null).filter(Boolean),
      recentPositiveEvidenceFound: recency.recentActivityFound, coverage, coverageScore: score, confidenceScore: score, inactivityScore: score,
      scoreComponents: components, confidence, reasonCodes, minimumCoverage, minimumCoverageMet, classification, reason, evidence,
      unresolvedAuthorshipEvidenceFound: unresolvedAuthorship.found,
      unresolvedAuthorshipEvidenceCount: unresolvedAuthorship.count,
      unresolvedAuthorshipEvidenceTypes: unresolvedAuthorship.types,
      recencyAssessment: { ...recencyAssessment, unresolvedAuthorshipEvidenceFound: unresolvedAuthorship.found, unresolvedAuthorshipEvidenceCount: unresolvedAuthorship.count, unresolvedAuthorshipEvidenceTypes: unresolvedAuthorship.types }
    };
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
    const missingMaterialCoverage = missingActivityTypes.length > 0 && assessment.recencyAssessment?.inspectionSufficientForRecencyDecision !== true;
    const technicalAmbiguity = coverage.paginationObserved || coverage.timedOut || assessment.reasonCodes?.includes('SURFACE_LOAD_FAILURE') || assessment.recencyAssessment?.undatedPositiveActivityFound;
    const storedCardContextMissing = (assessment.normalizedPositiveEvidence || []).some((item) => item.activityTimestampDiagnostics?.failureCode === 'STORED_ACTIVITY_CARD_CONTEXT_UNAVAILABLE') ||
      (assessment.evidence || []).some((item) => item.activityTimestampDiagnostics?.failureCode === 'STORED_ACTIVITY_CARD_CONTEXT_UNAVAILABLE');
    const unresolvedText = assessment.unresolvedAuthorshipEvidenceFound === true || assessment.recencyAssessment?.unresolvedAuthorshipEvidenceFound === true;
    const needed = Boolean(missingMaterialCoverage || technicalAmbiguity || storedCardContextMissing || unresolvedText || assessment.recencyAssessment?.inspectionSufficientForRecencyDecision !== true);
    return {
      needed, missingActivityTypes, potentialScore,
      reason: needed
        ? unresolvedText ? 'Unresolved text-only authorship requires a live DOM revisit' : storedCardContextMissing ? 'Stored activity-card context is unavailable; a live DOM revisit is required' : missingMaterialCoverage ? `Live ${missingActivityTypes.join(' and ')} coverage could materially change the stored UNKNOWN assessment` : 'Stored assessment contains loading, timeout, or pagination ambiguity'
        : 'Stored coverage is sufficient for a recency-policy decision'
    };
  }

  function reassessmentTotals(records = []) {
    return records.reduce((totals, record) => {
      if (record.activityInspected === true) {
        totals.eligibleInspected += 1;
        if (record.classification === 'ACTIVE') totals.active += 1;
        else if (record.classification === 'INACTIVE_CANDIDATE') totals.inactiveCandidates += 1;
        else if (record.classification === 'UNKNOWN') totals.unknown += 1;
        else if (record.classification === 'ERROR') totals.errors += 1;
      }
      if (record.activityReconState === 'AWAITING_ACTIVITY_RECON') totals.awaitingActivityRecon += 1;
      return totals;
    }, { active: 0, inactiveCandidates: 0, unknown: 0, errors: 0, eligibleInspected: 0, awaitingActivityRecon: 0 });
  }

  const TERMINAL_ACTIVITY_CLASSIFICATIONS = new Set(['ACTIVE', 'INACTIVE_CANDIDATE', 'UNKNOWN', 'ERROR']);
  function memberEligibilityState(member = {}) {
    if (member.eligibleForActivityReview === true) return 'ELIGIBLE';
    if (member.groupRole === 'ADMIN' || member.groupRole === 'MODERATOR') return 'EXEMPT';
    if (['GRACE_PERIOD', 'JOIN_DATE_UNKNOWN', 'EXEMPT', 'ERROR'].includes(member.eligibilityClassification)) return member.eligibilityClassification;
    return member.eligibleForActivityReview === false ? (member.eligibilityClassification || 'JOIN_DATE_UNKNOWN') : 'NOT_EVALUATED';
  }

  function memberActivityClassification(member = {}) {
    const candidates = [
      member.activityReconState === 'ACTIVE_EVIDENCE_FOUND' ? 'ACTIVE' : null,
      member.activityReconState === 'INACTIVE_CANDIDATE' ? 'INACTIVE_CANDIDATE' : null,
      ['UNKNOWN_ACTIVITY', 'NO_ACTIVITY_EVIDENCE_YET'].includes(member.activityReconState) ? 'UNKNOWN' : null,
      member.activityReconState === 'INSPECTION_ERROR' ? 'ERROR' : null,
      member.activityRecon?.finalClassification,
      member.activityInspection?.classification
    ];
    return candidates.find((value) => TERMINAL_ACTIVITY_CLASSIFICATIONS.has(value)) || null;
  }

  function memberInspectionComplete(member = {}, classification = memberActivityClassification(member)) {
    if (!classification || member.eligibleForActivityReview !== true) return false;
    return member.activityInspectionStatus === 'COMPLETE' || Boolean(member.activityInspection?.completedAt) ||
      ['ACTIVE_EVIDENCE_FOUND', 'INACTIVE_CANDIDATE', 'UNKNOWN_ACTIVITY', 'NO_ACTIVITY_EVIDENCE_YET', 'INSPECTION_ERROR'].includes(member.activityReconState);
  }

  function computeGroupTotals(members = [], options = {}) {
    const groupKey = options.groupKey ?? null;
    const groupMembers = groupKey === null ? [...members] : members.filter((member) => member.groupKey === groupKey);
    const totals = {
      discovered: groupMembers.length,
      eligibilityEvaluated: 0,
      olderThanMinimumMonths: 0,
      eligibleInspected: 0,
      gracePeriod: 0,
      joinDateUnknown: 0,
      exemptRoles: 0,
      ACTIVE: 0,
      INACTIVE_CANDIDATE: 0,
      UNKNOWN: 0,
      ERROR: 0,
      GRACE_PERIOD: 0,
      JOIN_DATE_UNKNOWN: 0,
      EXEMPT: 0,
      ELIGIBLE_AWAITING_RECON: 0,
      NOT_EVALUATED: 0,
      OTHER_EXCLUDED: 0
    };
    const eligibilityStates = {};
    const activityStates = {};
    for (const member of groupMembers) {
      const eligibility = memberEligibilityState(member);
      eligibilityStates[eligibility] = (eligibilityStates[eligibility] || 0) + 1;
      const evaluated = Boolean(member.eligibilityEvaluatedAt || member.eligibilityEvaluationDate || member.eligibilityRuleVersion || eligibility !== 'NOT_EVALUATED');
      if (evaluated) totals.eligibilityEvaluated += 1;
      if (eligibility === 'ELIGIBLE') totals.olderThanMinimumMonths += 1;
      else if (eligibility === 'GRACE_PERIOD') { totals.gracePeriod += 1; totals.GRACE_PERIOD += 1; }
      else if (eligibility === 'JOIN_DATE_UNKNOWN') { totals.joinDateUnknown += 1; totals.JOIN_DATE_UNKNOWN += 1; }
      else if (eligibility === 'EXEMPT') { totals.exemptRoles += 1; totals.EXEMPT += 1; }
      else if (eligibility === 'ERROR') totals.ERROR += 1;
      else if (eligibility === 'NOT_EVALUATED') totals.NOT_EVALUATED += 1;
      else if (eligibility !== 'ELIGIBLE') totals.OTHER_EXCLUDED += 1;

      const activityState = member.activityReconState || member.activityInspectionStatus || 'NOT_STARTED';
      activityStates[activityState] = (activityStates[activityState] || 0) + 1;
      if (eligibility !== 'ELIGIBLE') continue;
      const classification = memberActivityClassification(member);
      if (memberInspectionComplete(member, classification)) {
        totals.eligibleInspected += 1;
        totals[classification] += 1;
      } else totals.ELIGIBLE_AWAITING_RECON += 1;
    }
    totals.aggregation = {
      source: 'persisted_members_store', groupKey,
      aggregatedAt: options.now ? shiftCalendarMonths(options.now, 0) : new Date().toISOString(),
      persistedMembersRead: groupMembers.length,
      eligibilityStates,
      activityStates
    };
    // Compatibility aliases used by existing status messages. Canonical export/UI
    // classification keys remain the uppercase fields above.
    totals.active = totals.ACTIVE;
    totals.inactiveCandidates = totals.INACTIVE_CANDIDATE;
    totals.unknown = totals.UNKNOWN;
    totals.errors = totals.ERROR;
    totals.awaitingActivityRecon = totals.ELIGIBLE_AWAITING_RECON;
    return totals;
  }

  root.classifier = { classify, evaluateEligibility, eligibleDate, inactivityAssessment, manualDecisionConflict, reassessmentNeedsFacebook, reassessmentTotals, computeGroupTotals, memberEligibilityState, memberActivityClassification, normalizePositiveEvidenceScopes, scopeRepairNeeded, unresolvedAuthorshipCandidates, unresolvedAuthorshipEvidence, isPositiveActivityEvidence, isPrimaryPositiveActivityEvidence, membershipAgeMonths, shiftCalendarMonths, shiftCalendarDays, calendarDayDistance, parsedActivityDate, parseVisibleActivityTimestamp, resolveActivityCardTimestamp };
})();
