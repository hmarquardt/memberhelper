'use strict';

(() => {
  const root = globalThis.MemberAudit = globalThis.MemberAudit || {};

  const ACTIVITY_PATTERNS = {
    posts: [/(\d[\d,.]*)\s+(?:group\s+)?posts?\b/i, /posts?\s*[:·-]\s*(\d[\d,.]*)/i],
    comments: [/(\d[\d,.]*)\s+comments?\b/i, /comments?\s*[:·-]\s*(\d[\d,.]*)/i],
    reactions: [/(\d[\d,.]*)\s+(?:reactions?|likes?)\b/i, /(?:reactions?|likes?)\s*[:·-]\s*(\d[\d,.]*)/i]
  };
  const ROLE_PATTERNS = [
    { role: 'ADMIN', pattern: /\badmin(?:istrator)?\b/i },
    { role: 'MODERATOR', pattern: /\bmoderator\b/i }
  ];
  const WARNING_PATTERNS = [
    /you(?:'re| are) temporarily blocked/i,
    /try again later/i,
    /we limit how often/i,
    /unusual activity/i,
    /security check/i,
    /confirm (?:that )?you(?:'re| are) human/i,
    /captcha/i
  ];
  const DESTRUCTIVE_CONTROL_PATTERNS = [
    /\bremove(?: member)?\b/i, /\bban\b/i, /\bsuspend\b/i, /\bmute\b/i,
    /\bdelete\b/i, /\bblock\b/i, /\binvite\b/i, /\bmessage\b/i,
    /\bpromote\b/i, /\bdemote\b/i, /\bapprove\b/i, /\bdecline\b/i,
    /\brestrict\b/i, /\breport\b/i, /\bwarn\b/i, /\bsend\b/i, /\bkick\b/i,
    /\bmake\s+(?:an?\s+)?(?:admin|administrator|moderator)\b/i,
    /\badd\s+(?:as\s+)?(?:an?\s+)?(?:admin|administrator|moderator)\b/i,
    /\bchange\s+(?:member\s+)?role\b/i
  ];
  const READ_ONLY_DETAIL_PATTERN = /^(?:view|see|open)?\s*(?:(?:member|group)\s+)?(?:activity|activity log|contributions?|details|moderation history|history)$/i;

  function cleanText(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }

  function isVisible(node) {
    if (!node || node.hidden || node.getAttribute?.('aria-hidden') === 'true') return false;
    const style = getComputedStyle(node);
    return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0' && node.getClientRects().length > 0;
  }

  function controlLabel(node) {
    return cleanText(node?.getAttribute?.('aria-label') || node?.getAttribute?.('title') || node?.innerText || node?.textContent).slice(0, 240);
  }

  function assessReadOnlyControl(node) {
    const label = controlLabel(node);
    if (!label) return { allowed: false, label: '', reason: 'Control has no reliable text or ARIA label' };
    const deniedPattern = DESTRUCTIVE_CONTROL_PATTERNS.find((pattern) => pattern.test(label));
    if (deniedPattern) return { allowed: false, label, reason: `Control label matches destructive/state-changing denylist: ${deniedPattern}` };
    return { allowed: true, label, reason: 'Label did not match the destructive/state-changing denylist' };
  }

  function activityControlType(label) {
    const match = cleanText(label).match(/^(?:\d[\d,.]*\s+)?(posts?|comments?)$/i);
    if (!match) return null;
    return /comment/i.test(match[1]) ? 'COMMENTS' : 'POSTS';
  }

  function assessActivityControlCandidates(candidates = []) {
    const normalized = candidates.map((candidate) => {
      const activityType = candidate.activityType || activityControlType(candidate.label);
      let reason = null;
      if (!activityType) reason = 'Control label is not an exact Posts or Comments activity label';
      else if (!candidate.contextBound) reason = 'Control is not inside a Member Summary or Participation region';
      else if (candidate.identityMatch !== true) reason = 'Current member identity is not confirmed';
      else if (candidate.groupMatch !== true) reason = 'Current group identity is not confirmed';
      else if (candidate.readOnlyAllowed !== true) reason = candidate.readOnlyReason || 'Control did not pass the read-only denylist';
      return { ...candidate, activityType, safeToClick: !reason, safeDecisionReason: reason || 'Unique member-scoped activity control passed identity, group, context, and denylist checks' };
    });
    for (const type of ['POSTS', 'COMMENTS']) {
      const safe = normalized.filter((candidate) => candidate.activityType === type && candidate.safeToClick);
      if (safe.length <= 1) continue;
      for (const candidate of safe) {
        candidate.safeToClick = false;
        candidate.safeDecisionReason = `Multiple ambiguous ${type === 'COMMENTS' ? 'Comments' : 'Posts'} controls matched the member activity region`;
      }
    }
    return normalized;
  }

  function findMemberActivityControls(member, group, scope = document) {
    const current = groupScopedMemberRouteInfo(location.href);
    const expected = groupScopedMemberRouteInfo(member?.profileUrl || '');
    const expectedGroup = String(group?.id || group?.urlKey || member?.groupKey || '');
    const exactControls = [...scope.querySelectorAll('button, a[href], [role="button"], [role="tab"], [role="link"]')]
      .filter(isVisible).filter((node) => activityControlType(controlLabel(node))).slice(0, 40);
    const records = exactControls.map((node) => {
      let regionHeading = null;
      let region = node.parentElement;
      for (let depth = 0; region && depth < 8; depth += 1, region = region.parentElement) {
        const headings = [...region.querySelectorAll('h1, h2, h3, [role="heading"], [aria-label]')].filter(isVisible);
        const candidateHeading = headings.map(controlLabel).find((label) => /^(?:member summary|participation(?:\s+last\s+\d+\s+days?)?|recent activity|member activity)$/i.test(label)) || null;
        if (candidateHeading && cleanText(region.innerText).length <= 12000) regionHeading = candidateHeading;
        if (regionHeading) break;
      }
      const readonly = assessReadOnlyControl(node);
      const role = node.getAttribute('role') || node.tagName?.toLowerCase() || null;
      return {
        node,
        label: controlLabel(node),
        role,
        activityType: activityControlType(controlLabel(node)),
        domContext: regionHeading ? `${regionHeading} activity region` : 'Outside recognized member activity region',
        contextBound: Boolean(regionHeading),
        memberIdentityMatch: Boolean(current && expected && current.memberKey === expected.memberKey),
        identityMatch: Boolean(current && expected && current.memberKey === expected.memberKey),
        groupMatch: Boolean(current && expectedGroup && current.groupKey === expectedGroup),
        currentRoute: location.pathname,
        readOnlyAllowed: readonly.allowed,
        readOnlyReason: readonly.reason
      };
    });
    return assessActivityControlCandidates(records);
  }

  function compactHash(value) {
    let hash = 2166136261;
    for (const character of cleanText(value).toLowerCase()) {
      hash ^= character.charCodeAt(0);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  }

  function surfaceContentSignature(surface = {}, activityType = null) {
    const concept = activityType === 'COMMENTS' ? /comment/i : activityType === 'POSTS' ? /post/i : /activity|post|comment|reaction|contribution/i;
    const text = [...(surface.headings || []), ...(surface.relevantVisibleText || []), ...(surface.sectionContexts || []).flatMap((item) => [item.label, item.text])]
      .filter((item) => concept.test(item)).join(' ').slice(0, 12000);
    return compactHash(text || `${surface.route || ''}|${activityType || surface.label || ''}`);
  }

  function logicalSurfaceIdentity(surface = {}) {
    if (surface.logicalSurfaceIdentity) return surface.logicalSurfaceIdentity;
    const labelText = `${surface.activityViewType || ''} ${surface.label || ''} ${(surface.headings || []).join(' ')}`;
    const canonicalRoute = /^\/groups\/[^/]+\/(?:user|member)\/[^/]+\/?$/i.test(String(surface.route || ''));
    const type = canonicalRoute && !surface.activityViewType ? 'PROFILE' : /comment/i.test(labelText) ? 'COMMENTS' : /group posts?|\bposts\b/i.test(labelText) ? 'POSTS' : /contribution/i.test(labelText) ? 'CONTRIBUTIONS' : 'PROFILE';
    return `${type}|${surfaceContentSignature(surface, type)}`;
  }

  function dedupeLogicalSurfaces(surfaces = []) {
    const byIdentity = new Map();
    for (const surface of surfaces) {
      const key = logicalSurfaceIdentity(surface);
      const previous = byIdentity.get(key);
      const quality = (item) => Number((item.loadStatus || 'success') === 'success') * 4 + Number(item.identityMatch !== false) * 2 + Number(item.groupMatch !== false) + Number(Boolean(item.controlInteraction));
      if (!previous || quality(surface) >= quality(previous)) byIdentity.set(key, surface);
    }
    return [...byIdentity.values()];
  }

  function sanitizedCurrentUrl() {
    try {
      const url = new URL(location.href);
      return `${url.origin}${url.pathname}`;
    } catch (_) { return 'unavailable'; }
  }

  function parseCount(value) {
    const normalized = value.replace(/,/g, '');
    const parsed = Number(normalized);
    return Number.isFinite(parsed) ? parsed : null;
  }

  function semanticWindowCandidates(value) {
    const text = cleanText(value);
    const lower = text.toLowerCase();
    const candidates = [];
    for (const match of text.matchAll(/\blast\s+(\d+)\s+days?\b/gi)) {
      const days = Number(match[1]);
      const index = match.index;
      const participationIndex = lower.lastIndexOf('participation', index);
      const moderationIndex = Math.max(
        lower.lastIndexOf('moderation', index), lower.lastIndexOf('actions taken', index),
        lower.lastIndexOf('restriction', index), lower.lastIndexOf('admin action', index)
      );
      const participationNearby = participationIndex >= 0 && index - participationIndex <= 90 && participationIndex > moderationIndex;
      const moderationNearby = moderationIndex >= 0 && index - moderationIndex <= 160 && moderationIndex > participationIndex;
      const semanticType = participationNearby ? 'PARTICIPATION' : moderationNearby ? 'MODERATION' : 'UNKNOWN';
      const labelStart = semanticType === 'PARTICIPATION' ? participationIndex : semanticType === 'MODERATION' ? moderationIndex : index;
      candidates.push({
        days, label: text.slice(labelStart, index + match[0].length), semanticType,
        index, endIndex: index + match[0].length,
        rejectionReason: semanticType === 'MODERATION'
          ? `Rejected ${days}-day window because it belongs to Moderation Actions, not Participation.`
          : semanticType === 'UNKNOWN' ? `Rejected ${days}-day window because no explicit Participation section owns it.` : null
      });
    }
    return candidates;
  }

  function parseMemberSummarySections(context = {}) {
    const text = cleanText(context.text || '');
    const label = cleanText(context.label || '');
    const combined = cleanText(`${label} ${text}`);
    const markerPattern = /\b(participation(?:\s*[·:–—-]\s*|\s+)?last\s+\d+\s+days?|moderation actions?|restrictions?)\b/gi;
    const markers = [...combined.matchAll(markerPattern)].map((match) => ({
      index: match.index, label: cleanText(match[0]),
      semanticType: /^participation/i.test(match[0]) ? 'PARTICIPATION' : /^moderation/i.test(match[0]) ? 'MODERATION' : 'RESTRICTION'
    }));
    const sections = markers.map((marker, index) => {
      const endIndex = markers[index + 1]?.index ?? combined.length;
      const sectionText = combined.slice(marker.index, endIndex).trim();
      const windowMatch = sectionText.match(/\blast\s+(\d+)\s+days?\b/i);
      const counts = {};
      for (const count of sectionText.matchAll(/\b(\d[\d,.]*)\s+(posts?|comments?|reactions?|likes?)\b/gi)) {
        const type = /post/i.test(count[2]) ? 'POST' : /comment/i.test(count[2]) ? 'COMMENT' : 'REACTION';
        counts[type] = parseCount(count[1]);
      }
      return {
        ...marker, endIndex, text: sectionText,
        windowDays: windowMatch ? Number(windowMatch[1]) : null,
        windowLabel: windowMatch && marker.semanticType === 'PARTICIPATION'
          ? cleanText(sectionText.slice(0, windowMatch.index + windowMatch[0].length)) : windowMatch?.[0] || null,
        counts
      };
    });
    return {
      text: combined, sections,
      participation: sections.filter((section) => section.semanticType === 'PARTICIPATION'),
      moderation: sections.filter((section) => section.semanticType === 'MODERATION'),
      restrictions: sections.filter((section) => section.semanticType === 'RESTRICTION')
    };
  }

  function bindActivitySummaryWindow(context = {}, activityType, value, options = {}) {
    const text = cleanText(context.text || '');
    const label = cleanText(context.label || '');
    const combined = `${label} ${text}`;
    const candidates = semanticWindowCandidates(combined);
    const normalizedType = /comment/i.test(activityType) ? 'comments?' : /reaction|like/i.test(activityType) ? '(?:reactions?|likes?)' : 'posts?';
    const normalizedActivityType = /comment/i.test(activityType) ? 'COMMENT' : /reaction|like/i.test(activityType) ? 'REACTION' : 'POST';
    const valuePattern = Number.isFinite(Number(value)) ? String(Number(value)) : '\\d[\\d,.]*';
    const countPattern = new RegExp(`\\b${valuePattern}\\s+${normalizedType}\\b`, 'gi');
    const countIndices = [...text.matchAll(countPattern)].map((match) => match.index + label.length + 1);
    const considered = candidates.map((candidate) => ({ ...candidate }));
    const parsedSections = parseMemberSummarySections(context);
    const sectionMatches = parsedSections.participation.filter((section) =>
      Number.isInteger(section.windowDays) && section.counts[normalizedActivityType] === Number(value)
    );
    if (sectionMatches.length === 1) {
      const section = sectionMatches[0];
      return {
        selected: {
          days: section.windowDays, label: section.windowLabel || `Participation Last ${section.windowDays} days`,
          semanticType: 'PARTICIPATION', index: section.index, sectionText: section.text
        },
        bindingMethod: /\bparticipation\b/i.test(label) ? 'SECTION_CONTEXT' : 'LOCAL_TEXT_BLOCK',
        candidates: considered, parsedSections
      };
    }
    if (sectionMatches.length > 1) {
      return {
        selected: null, bindingMethod: 'UNRESOLVED', candidates: considered, parsedSections,
        rejectionReason: 'Multiple Participation subsections contain the same positive activity count; section ownership is ambiguous.'
      };
    }
    const structuredDays = Number(context.scope?.explicitWindowDays ?? context.explicitWindowDays);
    const structuredSemantic = context.sourceWindowSemanticType || context.scope?.semanticType;
    if (options.trustStructuredScope !== false && Number.isInteger(structuredDays) && structuredDays > 0 && structuredSemantic === 'PARTICIPATION' && countIndices.length && !parsedSections.participation.length) {
      return { selected: { days: structuredDays, label: context.scope?.scopeLabel || `Participation Last ${structuredDays} days`, semanticType: 'PARTICIPATION' }, bindingMethod: 'STRUCTURED_SCOPE', candidates: considered, parsedSections };
    }
    const labelParticipation = semanticWindowCandidates(label).filter((candidate) => candidate.semanticType === 'PARTICIPATION');
    if (labelParticipation.length === 1 && countIndices.length) {
      return { selected: labelParticipation[0], bindingMethod: 'SECTION_CONTEXT', candidates: considered, parsedSections };
    }
    const localSelections = [];
    for (const countIndex of countIndices) {
      const preceding = considered.filter((candidate) => candidate.index <= countIndex).sort((a, b) => b.index - a.index);
      if (!preceding.length) continue;
      const nearest = preceding[0];
      if (nearest.semanticType === 'PARTICIPATION') localSelections.push(nearest);
    }
    const uniqueLocal = [...new Map(localSelections.map((candidate) => [`${candidate.days}|${candidate.label}`, candidate])).values()];
    if (uniqueLocal.length === 1 && localSelections.length === countIndices.length) {
      return { selected: uniqueLocal[0], bindingMethod: 'LOCAL_TEXT_BLOCK', candidates: considered, parsedSections };
    }
    const participationCandidates = considered.filter((candidate) => candidate.semanticType === 'PARTICIPATION');
    if (!localSelections.length && countIndices.length && participationCandidates.length === 1 && considered.length === 1) {
      return { selected: participationCandidates[0], bindingMethod: 'UNAMBIGUOUS_SURFACE_FALLBACK', candidates: considered, parsedSections };
    }
    return {
      selected: null, bindingMethod: 'UNRESOLVED', candidates: considered, parsedSections,
      rejectionReason: participationCandidates.length > 1
        ? 'Multiple Participation windows were present and the positive count could not be bound to one section.'
        : 'No section-local explicit Participation window could be bound to the positive count.'
    };
  }

  function stableEvidenceKey(item) {
    const value = item?.value === undefined ? '' : JSON.stringify(item.value);
    const activityContainer = /^AUTHORED_GROUP_(?:POST|COMMENT)$/.test(item?.type || '') ? cleanText(item?.logicalActivityContainer).toLowerCase() : '';
    return `${cleanText(item?.type).toLowerCase()}|${cleanText(item?.source).toLowerCase()}|${cleanText(item?.description).toLowerCase()}|${value}|${activityContainer}`;
  }

  function dedupeEvidence(items) {
    const seen = new Set();
    return (items || []).filter((item) => {
      const key = stableEvidenceKey(item);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function groupScopedMemberRouteInfo(rawUrl) {
    try {
      const url = new URL(rawUrl, location.href);
      if (!/(^|\.)facebook\.com$/.test(url.hostname)) return null;
      const match = url.pathname.match(/^\/groups\/([^/]+)\/(?:user|member)\/([^/]+)(?:\/(.*))?\/?$/i);
      if (!match) return null;
      const subroute = cleanText(match[3]).replace(/^\/+|\/+$/g, '') || null;
      return {
        groupKey: decodeURIComponent(match[1]),
        memberKey: decodeURIComponent(match[2]),
        subroute,
        canonicalUrl: `${url.origin}/groups/${match[1]}/user/${match[2]}/`
      };
    } catch (_) { return null; }
  }

  function normalizeProfileUrl(href) {
    try {
      const url = new URL(href, location.href);
      if (!/(^|\.)facebook\.com$/.test(url.hostname)) return null;
      const scoped = groupScopedMemberRouteInfo(url.toString());
      if (scoped) return scoped.canonicalUrl;
      url.hash = '';
      const allowed = new URLSearchParams();
      if (url.searchParams.has('id')) allowed.set('id', url.searchParams.get('id'));
      url.search = allowed.toString();
      return url.toString();
    } catch (_) { return null; }
  }

  function profileIdentity(profileUrl) {
    try {
      const url = new URL(profileUrl);
      const id = url.searchParams.get('id');
      if (id && /^\d+$/.test(id)) return { memberId: id, identity: `id:${id}` };
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts[0] === 'profile.php') return { memberId: null, identity: profileUrl };
      if (parts[0] === 'groups') {
        const userIndex = parts.findIndex((part) => part === 'user');
        const userValue = userIndex >= 0 ? parts[userIndex + 1] : null;
        if (userValue) return { memberId: /^\d+$/.test(userValue) ? userValue : null, identity: `group-user:${userValue}` };
        return { memberId: null, identity: profileUrl };
      }
      const username = parts[0];
      return username ? { memberId: null, identity: `username:${username.toLowerCase()}` } : { memberId: null, identity: profileUrl };
    } catch (_) { return { memberId: null, identity: profileUrl }; }
  }

  function isLikelyProfileLink(anchor) {
    const href = anchor.getAttribute('href') || '';
    if (!href || href.startsWith('#')) return false;
    try {
      const url = new URL(href, location.href);
      const path = url.pathname;
      if (!/(^|\.)facebook\.com$/.test(url.hostname)) return false;
      if (/^\/groups\/[^/]+\/(?:user|member)\/[^/]+\/?$/.test(path)) return true;
      if (path === '/profile.php' && /^\d+$/.test(url.searchParams.get('id') || '')) return true;
      const first = path.split('/').filter(Boolean)[0];
      const excluded = new Set(['groups', 'help', 'settings', 'privacy', 'notifications', 'messages', 'marketplace', 'watch', 'events', 'friends', 'search', 'photo', 'photos']);
      return Boolean(first && !excluded.has(first.toLowerCase()));
    } catch (_) { return false; }
  }

  function chooseCard(anchor) {
    let fallbackCandidate = null;
    let node = anchor;
    for (let depth = 0; node && depth < 11; depth += 1, node = node.parentElement) {
      const text = cleanText(node.innerText);
      const links = node.querySelectorAll ? node.querySelectorAll('a[href]').length : 0;
      if (text.length < 3 || text.length > 2000 || links < 1) continue;
      if (links > 12) break;
      if (/\b(?:joined|member since)\b|\badded by\b.{0,140}\bon\s+(?:january|february|march|april|may|june|july|august|september|october|november|december)\b/i.test(text)) return node;
      if (/^(?:listitem|row)$/i.test(node.getAttribute('role') || '')) return node;
      if (!fallbackCandidate && depth >= 3) fallbackCandidate = node;
    }
    return fallbackCandidate || anchor.closest('[role="listitem"], [role="row"]') || anchor.parentElement;
  }

  function detectRole(text) {
    for (const candidate of ROLE_PATTERNS) if (candidate.pattern.test(text)) return candidate.role;
    return null;
  }

  function extractActivity(text) {
    const activity = { posts: null, comments: null, reactions: null };
    const visibleFields = [];
    for (const [field, patterns] of Object.entries(ACTIVITY_PATTERNS)) {
      for (const pattern of patterns) {
        const match = text.match(pattern);
        if (match) {
          activity[field] = parseCount(match[1]);
          visibleFields.push(field);
          break;
        }
      }
    }
    return { activity, visibleFields };
  }

  function extractVisibleActivity(anchor) {
    const card = chooseCard(anchor);
    const cardText = cleanText(card?.innerText).slice(0, 1600);
    const { activity, visibleFields } = extractActivity(cardText);
    return {
      activity,
      visibleFields,
      evidence: visibleFields.map((field) => ({
        type: 'activity_summary',
        description: `Visible member record reports ${activity[field]} ${field}`,
        source: 'Facebook rendered member record'
      }))
    };
  }

  function extractActivityFromText(text, source = 'Facebook member activity view') {
    const { activity, visibleFields } = extractActivity(cleanText(text));
    return {
      activity,
      visibleFields,
      evidence: visibleFields.map((field) => ({ type: `${field.replace(/s$/, '')}_count`, value: activity[field], description: `Facebook visibly reports ${activity[field]} ${field}`, source }))
    };
  }

  const MONTHS = {
    january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
    july: 7, august: 8, september: 9, october: 10, november: 11, december: 12
  };

  function validIsoDate(year, month, day) {
    const check = new Date(year, month - 1, day, 12);
    if (check.getFullYear() !== year || check.getMonth() !== month - 1 || check.getDate() !== day) return null;
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  function joinResult(raw, rule, precision, fields = {}) {
    return {
      joinedText: raw,
      joinDateRaw: raw,
      joinDate: null,
      joinDateSource: raw ? 'Facebook member management UI' : null,
      joinDateConfidence: precision === 'exact' ? 'explicit' : precision,
      joinDatePrecision: precision,
      joinParserRule: rule,
      membershipAgeMonthsApprox: null,
      ...fields
    };
  }

  function extractJoined(text) {
    const normalized = cleanText(text);
    const monthNames = '(January|February|March|April|May|June|July|August|September|October|November|December)';
    const addedBy = normalized.match(new RegExp(`\\bAdded by\\s+.{1,120}?\\s+on\\s+${monthNames}\\s+(\\d{1,2}),?\\s+(\\d{4})\\b`, 'i'));
    if (addedBy) {
      const joinDate = validIsoDate(Number(addedBy[3]), MONTHS[addedBy[1].toLowerCase()], Number(addedBy[2]));
      return joinResult(addedBy[0], 'facebook_added_by_explicit_named_date', joinDate ? 'exact' : 'malformed', { joinDate });
    }
    const named = normalized.match(new RegExp(`\\b(?:Joined|Member since)\\s+(?:on\\s+)?${monthNames}\\s+(\\d{1,2}),?\\s+(\\d{4})\\b`, 'i'));
    if (named) {
      const joinDate = validIsoDate(Number(named[3]), MONTHS[named[1].toLowerCase()], Number(named[2]));
      return joinResult(named[0], 'facebook_joined_explicit_named_date', joinDate ? 'exact' : 'malformed', { joinDate });
    }
    const numeric = normalized.match(/\b(?:joined|member since)\s+(?:on\s+)?(\d{1,2})\/(\d{1,2})\/(\d{4})\b/i);
    if (numeric) {
      const joinDate = validIsoDate(Number(numeric[3]), Number(numeric[1]), Number(numeric[2]));
      return joinResult(numeric[0], 'facebook_joined_explicit_numeric_date', joinDate ? 'exact' : 'malformed', { joinDate });
    }
    const relative = normalized.match(/\b(?:joined|member since)\s+(?:(?:about|approximately)\s+)?(a|an|\d+)\s+(day|week|month|year)s?\s+ago\b/i);
    if (relative) {
      const amount = /^(?:a|an)$/i.test(relative[1]) ? 1 : Number(relative[1]);
      const unit = relative[2].toLowerCase();
      const approximateMonths = unit === 'year' ? amount * 12 : unit === 'month' ? amount : unit === 'week' ? amount * 7 / 30.4375 : amount / 30.4375;
      return joinResult(relative[0], 'facebook_joined_relative_age', 'relative', { membershipAgeMonthsApprox: Number(approximateMonths.toFixed(2)) });
    }
    const monthYear = normalized.match(new RegExp(`\\b(?:Joined|Member since)\\s+(?:about\\s+|approximately\\s+)?${monthNames}\\s+(\\d{4})\\b`, 'i'));
    if (monthYear) return joinResult(monthYear[0], 'facebook_joined_month_year_unresolved', 'approximate');
    return joinResult(null, 'no_join_text_matched', 'unknown');
  }

  function diagnosticExcerpt(cardText, joinRaw) {
    if (!joinRaw) return cardText.slice(0, 320);
    const index = cardText.toLowerCase().indexOf(joinRaw.toLowerCase());
    if (index < 0) return cardText.slice(0, 320);
    return cardText.slice(Math.max(0, index - 100), Math.min(cardText.length, index + joinRaw.length + 140));
  }

  function extractName(anchor) {
    const candidates = [anchor.innerText, anchor.getAttribute('aria-label'), anchor.getAttribute('title')];
    return cleanText(candidates.find((value) => cleanText(value).length >= 2 && cleanText(value).length <= 120));
  }

  function extractMember(anchor, group, mechanism = 'visible_semantic_dom') {
    const profileUrl = normalizeProfileUrl(anchor.href);
    const displayName = extractName(anchor);
    if (!profileUrl || !displayName) return null;
    const card = chooseCard(anchor);
    const cardText = cleanText(card?.innerText).slice(0, 1600);
    const identity = profileIdentity(profileUrl);
    const joined = extractJoined(cardText);
    const now = new Date().toISOString();
    const key = `${group.id || group.urlKey || 'unknown'}::${identity.identity}`;
    return {
      key,
      groupKey: group.id || group.urlKey || 'unknown',
      memberId: identity.memberId,
      profileUrl,
      displayName,
      groupRole: detectRole(cardText),
      ...joined,
      memberContainerTextExcerpt: diagnosticExcerpt(cardText, joined.joinDateRaw),
      activity: { posts: null, comments: null, reactions: null },
      visibleMetadataFields: [
        ...(joined.joinedText ? ['joinDate'] : []),
        ...(detectRole(cardText) ? ['groupRole'] : [])
      ],
      discoveryTimestamp: now,
      lastSeenAt: now,
      sourcePage: sanitizedCurrentUrl(),
      sourceMechanism: mechanism,
      evidence: [
        ...(joined.joinedText ? [{
          type: 'join_date',
          description: `${joined.joinDateConfidence} join-date evidence: ${joined.joinedText}`,
          source: joined.joinDateSource
        }] : [])
      ]
    };
  }

  function detectGroup() {
    const pathMatch = location.pathname.match(/^\/groups\/([^/]+)/);
    const urlKey = pathMatch ? pathMatch[1] : null;
    const numericId = urlKey && /^\d+$/.test(urlKey) ? urlKey : null;
    const rootPath = urlKey ? `/groups/${urlKey}` : null;
    const rejected = /^(facebook|home|notifications|members|people|manage|groups|group|search|menu)$/i;
    const usable = (value) => {
      const text = cleanText(value).replace(/\s*[|·-]\s*Facebook\s*$/i, '');
      return text && text.length <= 180 && !rejected.test(text) ? text : null;
    };
    const anchors = [...document.querySelectorAll('[role="main"] h1 a[href], h1 a[href], [role="main"] [role="heading"][aria-level="1"] a[href]')];
    for (const anchor of anchors) {
      try {
        const url = new URL(anchor.href, location.href);
        if (rootPath && url.pathname.replace(/\/$/, '') === rootPath) {
          const name = usable(anchor.innerText || anchor.getAttribute('aria-label') || anchor.getAttribute('title'));
          if (name) return { id: numericId, urlKey, name, nameSource: 'group_header_anchor' };
        }
      } catch (_) {}
    }
    const metadata = [
      document.querySelector('meta[property="og:title"]')?.getAttribute('content'),
      document.querySelector('meta[name="title"]')?.getAttribute('content')
    ];
    for (const value of metadata) {
      const name = usable(value);
      if (name) return { id: numericId, urlKey, name, nameSource: 'group_page_metadata' };
    }
    return { id: numericId, urlKey, name: null, nameSource: 'not_reliably_detected' };
  }

  function findMemberAnchors(scope = document) {
    return [...scope.querySelectorAll('a[href]')].filter(isLikelyProfileLink);
  }

  function findMemberAnchor(member, group) {
    for (const anchor of findMemberAnchors()) {
      try {
        const extracted = extractMember(anchor, group, 'recon_row_match');
        if (extracted?.key === member.key) return anchor;
      } catch (_) {}
    }
    return null;
  }

  function canonicalMemberUrl(member, group) {
    const scoped = groupScopedMemberRouteInfo(member?.profileUrl);
    if (scoped) return scoped.canonicalUrl;
    const groupKey = group?.id || group?.urlKey || member?.groupKey;
    const memberKey = member?.memberId;
    if (groupKey && memberKey) return `https://www.facebook.com/groups/${encodeURIComponent(groupKey)}/user/${encodeURIComponent(memberKey)}/`;
    return member?.profileUrl || null;
  }

  function findMemberMenuControls(member, group) {
    const anchor = findMemberAnchor(member, group);
    if (!anchor) return { anchor: null, container: null, candidates: [] };
    const container = chooseCard(anchor);
    const controls = [...container.querySelectorAll('button, [role="button"], [aria-haspopup="menu"]')].filter(isVisible);
    const candidates = controls.map((node) => ({ node, ...assessReadOnlyControl(node) })).filter((item) => item.allowed && /(?:more|options|actions|menu|\.\.\.|…|⋯)/i.test(item.label));
    return { anchor, container, candidates };
  }

  function visibleMenuItems() {
    return [...document.querySelectorAll('[role="menuitem"], [role="menu"] [role="button"]')]
      .filter(isVisible)
      .map((node) => ({ node, ...assessReadOnlyControl(node), readOnlyDetailCandidate: READ_ONLY_DETAIL_PATTERN.test(controlLabel(node)) }));
  }

  function activitySurfaces() {
    const nodes = [...document.querySelectorAll('[role="dialog"], [aria-modal="true"], [role="complementary"], [role="region"][aria-label*="activity" i], [role="region"][aria-label*="member" i], [role="main"]')].filter(isVisible);
    return nodes.map((node) => {
      const text = String(node.innerText || '');
      const ariaLabel = controlLabel(node);
      const isMain = node.getAttribute('role') === 'main';
      const headings = [...node.querySelectorAll('h1, h2, h3, [role="heading"]')].filter(isVisible).map(controlLabel).filter(Boolean).slice(0, 20);
      const relevantText = text.split(/\n+/).map(cleanText).filter((line) =>
        /^(?:member|group) activity\b|\b(?:posts?|comments?|reactions?|likes?|contributions?)\s*[:·-]?\s*\d+\b|\b\d+\s+(?:posts?|comments?|reactions?|likes?|contributions?)\b|\bno\s+(?:posts?|comments?|reactions?|likes?|contributions?)\b/i.test(line)
      ).map((line) => line.slice(0, 240)).slice(0, 80);
      return { node, isMain, ariaLabel, headings, relevantText, textForClassification: relevantText.join(' ') };
    }).filter((surface) => {
      const context = `${surface.ariaLabel} ${surface.headings.join(' ')}`;
      if (surface.isMain) return /member activity|group activity|contributions?|member details/i.test(context);
      return surface.relevantText.length || /activity|contribution|member details/i.test(context);
    });
  }

  function assessActivityScope(text) {
    const normalized = cleanText(text);
    if (/\b(?:last|past|recent|this)\s+(?:\d+\s+)?(?:days?|weeks?|months?|year)|selected (?:period|range)/i.test(normalized)) return { scope: 'partial', reason: 'View appears limited to a recent or selected time range' };
    if (/\b(?:all[- ]time|lifetime|since (?:joining|they joined))\b/i.test(normalized)) return { scope: 'group_wide_lifetime', reason: 'View contains explicit lifetime/all-time wording' };
    if (/\b(?:member activity|group activity|activity in (?:this|the) group)\b/i.test(normalized)) return { scope: 'group_specific_ambiguous_time_range', reason: 'View appears group-specific but does not establish a lifetime/all-time range' };
    return { scope: 'ambiguous', reason: 'No reliable lifetime/group-wide scope wording was found' };
  }

  function waitForDomStability({ quietMs = 1200, timeoutMs = 15000 } = {}) {
    return new Promise((resolve) => {
      let quietTimer;
      let finished = false;
      const finish = (reason) => {
        if (finished) return;
        finished = true;
        clearTimeout(quietTimer);
        clearTimeout(timeoutTimer);
        observer.disconnect();
        resolve({ reason, at: new Date().toISOString() });
      };
      const schedule = () => { clearTimeout(quietTimer); quietTimer = setTimeout(() => finish('dom_quiet'), quietMs); };
      const observer = new MutationObserver(schedule);
      const timeoutTimer = setTimeout(() => finish('stability_timeout'), timeoutMs);
      observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true });
      schedule();
    });
  }

  function detectInspectionSafetyStop() {
    const warning = detectSafetyWarning();
    if (warning) return warning;
    if (/\/(?:login|checkpoint|challenge)(?:\/|$)/i.test(location.pathname)) return `Unexpected Facebook authentication/challenge route: ${location.pathname}`;
    for (const dialog of [...document.querySelectorAll('[role="dialog"], [aria-modal="true"]')].filter(isVisible)) {
      const denied = [...dialog.querySelectorAll('button, [role="button"], [role="menuitem"]')].map(assessReadOnlyControl).find((item) => !item.allowed && item.label);
      if (denied) return `Unexpected destructive/state-changing dialog detected: ${denied.label}`;
    }
    return null;
  }

  const CARD_AUTHORSHIP_PATTERN = /\bposted to\b|\bactions for this post by\b|\breceived\s+\d+\s+(?:comments?|reactions?)\s+on\s+(?:her|his|their)\s+comment\b|\bcomment by\b|(?:'s|’s)\s+comment\b/i;
  const CARD_TIMESTAMP_PATTERN = /^(?:\d+\s*[hdw]|today|yesterday)$/i;
  const CARD_DATE_PATTERN = /\b(?:(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+\d{1,2}(?:,?\s+\d{4})?(?:\s+at\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?)?|\d{1,2}\/\d{1,2}\/\d{4}|\d{4}-\d{2}-\d{2}(?:T[^\s]+)?)\b/i;

  function timestampCandidateValue(value) {
    const text = cleanText(value);
    if (CARD_TIMESTAMP_PATTERN.test(text)) return text;
    return text.match(CARD_DATE_PATTERN)?.[0] || null;
  }

  function timestampCandidatesInCard(card) {
    const records = [];
    const seen = new Set();
    const add = (raw, source) => {
      const value = source === 'data_utime' ? cleanText(raw) : timestampCandidateValue(raw);
      if (!value) return;
      const key = `${source}|${value.toLowerCase()}`;
      if (seen.has(key)) return;
      seen.add(key);
      records.push({ raw: value.slice(0, 120), source, association: 'SAME_ACTIVITY_CARD' });
    };
    for (const node of [...card.querySelectorAll('[data-utime], time, abbr, a, span')].filter(isVisible).slice(0, 500)) {
      add(node.getAttribute('data-utime'), 'data_utime');
      add(node.getAttribute('datetime'), 'datetime');
      add(node.getAttribute('aria-label'), 'aria_label');
      add(node.getAttribute('title'), 'title');
      add(node.textContent, 'visible_text');
    }
    return records.slice(0, 20);
  }

  function logicalActivityCard(node) {
    const explicit = node.closest?.('article, [role="article"]');
    let ancestor = node.parentElement;
    for (let depth = 0; ancestor && depth < 10; depth += 1, ancestor = ancestor.parentElement) {
      if (ancestor.matches?.('[role="main"], main, body')) break;
      const text = cleanText(ancestor.innerText || ancestor.textContent);
      if (text.length > 20000) break;
      if (text.length >= 10 && timestampCandidatesInCard(ancestor).length) return { node: ancestor, method: ancestor === explicit ? (explicit.matches('article') ? 'ARTICLE_ELEMENT' : 'ARIA_ARTICLE') : 'SMALLEST_ACTIVITY_SUBTREE' };
      if (ancestor === explicit) break;
    }
    if (explicit && isVisible(explicit)) return { node: explicit, method: explicit.matches('article') ? 'ARTICLE_ELEMENT' : 'ARIA_ARTICLE' };
    return null;
  }

  function cardAncestorDiagnostics(node) {
    const summary = [];
    let current = node?.parentElement;
    for (let depth = 0; current && depth < 8; depth += 1, current = current.parentElement) {
      const candidates = timestampCandidatesInCard(current);
      const href = [...current.querySelectorAll?.('a[href]') || []].find((anchor) => /\/groups\/|permalink|comment|story_fbid|posts?/i.test(anchor.getAttribute('href') || ''));
      summary.push({ tag: String(current.tagName || '').slice(0, 20), role: cleanText(current.getAttribute?.('role')).slice(0, 40) || null, hasTimestampCandidate: candidates.length > 0, hasPostHref: Boolean(href) });
      if (current.matches?.('[role="main"], main, body')) break;
    }
    return summary.slice(0, 8);
  }

  function captureActivityCards(observedAt = new Date().toISOString()) {
    const main = document.querySelector('[role="main"], main');
    if (!main) return [];
    // Keep the originating node attached to each live candidate until the
    // authorship/card/timestamp pipeline has completed.  The bounded div/li
    // additions cover Facebook feed units whose attribution is not exposed
    // through a heading, button, link, or span.
    const markerCandidates = [...main.querySelectorAll('h1, h2, h3, [role="heading"], button, [role="button"], a, [aria-label], article, [role="article"], div, li, span')]
      .filter(isVisible).slice(0, 6000).map((node) => ({ node, text: controlLabel(node) }))
      .filter((item) => item.text && item.text.length <= 1600 && CARD_AUTHORSHIP_PATTERN.test(item.text));
    // Broad feed containers are capture fallbacks, not independent authorship
    // origins. When a more specific visible descendant already carries the
    // authored signal, keep that element-backed origin and bind it upward to
    // the card. This avoids serializing the same signal once from the article
    // text aggregate and again from its authored span/button/link.
    const markerNodes = markerCandidates.filter((candidate) => {
      if (!candidate.node.matches?.('article, [role="article"], div, li')) return true;
      return !markerCandidates.some((other) => other.node !== candidate.node && candidate.node.contains(other.node));
    });
    const byContainer = new Map();
    const unboundAuthorshipDiagnostics = [];
    const liveAuthorshipCandidates = [];
    for (const marker of markerNodes) {
      const markerType = /comment/i.test(marker.text) && !/post by/i.test(marker.text) ? 'COMMENT' : 'POST';
      liveAuthorshipCandidates.push({ text: marker.text.slice(0, 320), node: marker.node, activityType: markerType });
      const commentContainer = markerType === 'COMMENT'
        ? marker.node.closest?.('[role="comment"], [data-comment-id], [data-testid*="comment"]')
        : null;
      const card = commentContainer && isVisible(commentContainer)
        ? { node: commentContainer, method: 'COMMENT_CONTAINER' }
        : logicalActivityCard(marker.node);
      if (!card) {
        unboundAuthorshipDiagnostics.push({ marker: marker.text.slice(0, 240), originNode: marker.node, originElementPresent: true, ancestorCandidates: cardAncestorDiagnostics(marker.node) });
        continue;
      }
      const commentScoped = markerType === 'COMMENT' && Boolean(
        card.node.getAttribute?.('data-comment-id') || /comment/i.test(card.node.getAttribute?.('data-testid') || '') ||
        card.node.matches?.('[role="comment"]') || [...card.node.querySelectorAll?.('a[href]') || []].some((anchor) => /comment/i.test(anchor.getAttribute('href') || ''))
      );
      const timestampCandidates = markerType === 'COMMENT' && card.method !== 'SMALLEST_ACTIVITY_SUBTREE' && !commentScoped ? [] : timestampCandidatesInCard(card.node);
      const stableHref = [...card.node.querySelectorAll?.('a[href]') || []]
        .map((anchor) => anchor.getAttribute('href') || '')
        .find((href) => /\/groups\/|permalink|comment|story_fbid|posts?/i.test(href)) || '';
      const logicalActivityCardId = `${markerType}|${compactHash(`${stableHref}|${marker.text}|${timestampCandidates.map((item) => `${item.source}:${item.raw}`).join('|')}`)}`;
      const existing = byContainer.get(card.node) || {
        logicalActivityContainer: `activity-card:${logicalActivityCardId}`, logicalActivityCardId, logicalActivityCardType: markerType,
        containerRole: card.node.getAttribute('role') || card.node.tagName?.toLowerCase() || null,
        containerBindingMethod: card.method, cardBindingMethod: 'AUTHORSHIP_NODE_ANCESTOR', originElementPresent: true, authorshipNodeFound: true,
        sourceNode: marker.node, cardNode: card.node, ancestorCandidates: cardAncestorDiagnostics(marker.node), authorshipMarkers: [], timestampCandidates: [], observedAt
      };
      if (!existing.authorshipMarkers.some((item) => item.text === marker.text)) existing.authorshipMarkers.push({ text: marker.text.slice(0, 320), activityType: markerType });
      existing.timestampCandidates = timestampCandidates;
      existing.cardTextExcerpt = cleanText([...existing.authorshipMarkers.map((item) => item.text), ...existing.timestampCandidates.map((item) => item.raw)].join(' | ')).slice(0, 800);
      byContainer.set(card.node, existing);
    }
    const cards = [...byContainer.values()].slice(0, 40);
    cards.unboundAuthorshipDiagnostics = unboundAuthorshipDiagnostics.slice(0, 12);
    cards.liveAuthorshipCandidates = liveAuthorshipCandidates.slice(0, 80);
    return cards;
  }

  function authoredEvidenceMarker(record = {}) {
    const description = cleanText(record.description || '');
    const quoted = description.match(/[“"](.+?)[”"]/)?.[1];
    return cleanText(quoted || description.replace(/^Facebook (?:displayed|exposed comment control)\s*/i, ''));
  }

  function storedLineActivityCards(surface = {}) {
    const observedAt = surface.observedAt || null;
    return (surface.relevantVisibleText || []).filter((line) => CARD_AUTHORSHIP_PATTERN.test(line)).map((line) => {
      const candidates = [];
      const explicit = cleanText(line).match(CARD_DATE_PATTERN)?.[0] || null;
      const compact = cleanText(line).match(/\b(?:\d+\s*[hdw]|today|yesterday)\b/i)?.[0] || null;
      if (explicit) candidates.push({ raw: explicit, source: 'visible_text', association: 'SAME_ACTIVITY_CARD' });
      if (compact && compact !== explicit) candidates.push({ raw: compact, source: 'visible_text', association: 'SAME_ACTIVITY_CARD' });
      return {
        logicalActivityContainer: `stored-line-card:${compactHash(line)}`, containerRole: null,
        containerBindingMethod: 'STORED_SAME_LINE_CONTEXT',
        authorshipMarkers: [{ text: cleanText(line).slice(0, 320), activityType: /comment/i.test(line) && !/post by/i.test(line) ? 'COMMENT' : 'POST' }],
        timestampCandidates: candidates, observedAt, cardTextExcerpt: cleanText(line).slice(0, 500)
      };
    }).filter((card) => card.timestampCandidates.length);
  }

  function enrichAuthoredEvidenceTimestamp(record, surfaces = [], options = {}) {
    if (!['AUTHORED_GROUP_POST', 'AUTHORED_GROUP_COMMENT'].includes(record?.type)) return record;
    if (record.activityAt && record.activityTimestampDiagnostics) return record;
    const marker = normalizeIdentityText(authoredEvidenceMarker(record));
    const activityType = record.type === 'AUTHORED_GROUP_COMMENT' ? 'COMMENT' : 'POST';
    const liveSurface = surfaces.some((surface) => surface.liveDomAvailable === true);
    const liveBindingDiagnostics = surfaces.flatMap((surface) => surface.activityCardBindingDiagnostics || [])
      .find((item) => normalizeIdentityText(item.marker).includes(marker) || marker.includes(normalizeIdentityText(item.marker)));
    const liveCard = record.liveActivityCard || null;
    if (liveCard) {
      const resolved = root.classifier?.resolveActivityCardTimestamp?.(liveCard, { activityEvidenceType: record.type, parsedAt: options.parsedAt });
      const liveDiagnostics = {
        path: 'LIVE_DOM_CARD', evidenceType: record.type, originElementPresent: liveCard.originElementPresent !== false, authorshipAccepted: true, authorshipNodeFound: liveCard.authorshipNodeFound !== false,
        cardMatched: true, cardBindingMethod: liveCard.cardBindingMethod || 'AUTHORSHIP_NODE_ANCESTOR', logicalActivityCardId: liveCard.logicalActivityCardId || liveCard.logicalActivityContainer || null,
        timestampExtractionAttempted: true, timestampCandidateCount: (liveCard.timestampCandidates || []).length,
        ...(resolved?.diagnostics || {})
      };
      const { liveActivityCard: _liveActivityCard, ...serialized } = record;
      if (!resolved?.selected) return {
        ...serialized, originElementPresent: liveCard.originElementPresent !== false, logicalActivityContainer: liveCard.logicalActivityContainer, logicalActivityCardId: liveCard.logicalActivityCardId || null,
        timestampExtractionAttempted: true, timestampExtractionPath: 'LIVE_DOM_CARD', cardMatched: true,
        cardBindingMethod: liveCard.cardBindingMethod || 'AUTHORSHIP_NODE_ANCESTOR', timestampCandidates: (liveCard.timestampCandidates || []).slice(0, 20),
        activityTimestampDiagnostics: { ...liveDiagnostics, timestampResolutionStatus: 'NO_CARD_LOCAL_TIMESTAMP' }
      };
      return {
        ...serialized, ...resolved.selected, originElementPresent: liveCard.originElementPresent !== false, activityType: activityType.toLowerCase(),
        logicalActivityContainer: liveCard.logicalActivityContainer, logicalActivityCardId: liveCard.logicalActivityCardId || null,
        timestampExtractionAttempted: true, timestampExtractionPath: 'LIVE_DOM_CARD', cardMatched: true,
        cardBindingMethod: liveCard.cardBindingMethod || 'AUTHORSHIP_NODE_ANCESTOR', timestampCandidates: (liveCard.timestampCandidates || []).slice(0, 20),
        activityTimestampDiagnostics: liveDiagnostics
      };
    }
    const rawCards = surfaces.flatMap((surface) => {
      const cards = surface.activityCards?.length ? surface.activityCards : storedLineActivityCards(surface);
      return cards.map((card) => ({ ...card, surfaceRoute: surface.route }));
    });
    const allCards = [...rawCards.reduce((byCard, card) => {
      const key = card.logicalActivityContainer || `${(card.authorshipMarkers || []).map((item) => `${item.activityType}:${normalizeIdentityText(item.text)}`).join('|')}|${(card.timestampCandidates || []).map((item) => `${item.source}:${item.raw}`).join('|')}`;
      if (!byCard.has(key)) byCard.set(key, card);
      return byCard;
    }, new Map()).values()];
    const matches = allCards.filter((card) => {
      if (record.logicalActivityContainer) return card.logicalActivityContainer === record.logicalActivityContainer;
      return (card.authorshipMarkers || []).some((item) => item.activityType === activityType && (() => {
        const cardMarker = normalizeIdentityText(item.text);
        return marker && cardMarker && (marker.includes(cardMarker) || cardMarker.includes(marker));
      })());
    });
    if (matches.length !== 1) return {
      ...record,
      timestampExtractionAttempted: true, timestampExtractionPath: liveSurface ? 'LIVE_DOM' : 'STORED', cardMatched: false,
      activityTimestampDiagnostics: {
        path: liveSurface ? 'LIVE_DOM' : 'STORED', activityEvidenceType: record.type, authorshipAccepted: true, authorshipNodeFound: false,
        cardMatched: false, failureCode: liveSurface ? 'LIVE_ACTIVITY_CARD_NOT_BOUND' : 'STORED_ACTIVITY_CARD_CONTEXT_UNAVAILABLE', timestampCandidates: [], selectedTimestampRaw: null,
        selectedActivityAt: null, bindingMethod: 'SAME_ACTIVITY_CARD',
        reason: matches.length > 1 ? 'Multiple logical activity cards matched the authorship evidence' : liveSurface ? 'Live authorship evidence was accepted but no logical activity card was bound' : 'Stored activity-card context was unavailable for reassessment',
        ancestorCandidates: liveSurface ? (liveBindingDiagnostics?.ancestorCandidates || []) : []
      }
    };
    const card = matches[0];
    const resolved = root.classifier?.resolveActivityCardTimestamp?.(card, { activityEvidenceType: record.type, parsedAt: options.parsedAt });
    if (!resolved?.selected) return {
      ...record, logicalActivityContainer: card.logicalActivityContainer, timestampExtractionAttempted: true, timestampExtractionPath: liveSurface ? 'LIVE_DOM_CARD' : 'STORED_CARD_CONTEXT', cardMatched: true,
      timestampCandidates: (card.timestampCandidates || []).slice(0, 20),
      activityTimestampDiagnostics: { path: liveSurface ? 'LIVE_DOM_CARD' : 'STORED_CARD_CONTEXT', ...(resolved?.diagnostics || { activityEvidenceType: record.type, cardMatched: true, timestampCandidates: [], selectedTimestampRaw: null, selectedActivityAt: null, bindingMethod: 'SAME_ACTIVITY_CARD', reason: 'Timestamp resolver was unavailable' }), timestampResolutionStatus: 'NO_CARD_LOCAL_TIMESTAMP' }
    };
    return {
      ...record, ...resolved.selected, activityType: activityType.toLowerCase(),
      logicalActivityContainer: card.logicalActivityContainer, timestampExtractionAttempted: true, timestampExtractionPath: liveSurface ? 'LIVE_DOM_CARD' : 'STORED_CARD_CONTEXT', cardMatched: true,
      timestampCandidates: (card.timestampCandidates || []).slice(0, 20),
      activityTimestampDiagnostics: { path: liveSurface ? 'LIVE_DOM_CARD' : 'STORED_CARD_CONTEXT', ...resolved.diagnostics }
    };
  }

  function enrichAuthoredEvidenceTimestamps(records = [], surfaces = [], options = {}) {
    return records.map((record) => enrichAuthoredEvidenceTimestamp(record, surfaces, options));
  }

  function inspectGroupMemberSurface(member) {
    const currentUrl = new URL(location.href);
    const currentRoute = groupScopedMemberRouteInfo(currentUrl.toString());
    const base = groupScopedMemberRouteInfo(member.profileUrl) || currentRoute;
    const headings = [...document.querySelectorAll('h1, h2, h3, [role="heading"]')].filter(isVisible).map(controlLabel).filter(Boolean).slice(0, 30);
    const conceptPattern = /activity|posts?|comments?|reactions?|likes?|contributions?|engagement|participation|moderation history|recent|actions for this post by/i;
    const controls = [...document.querySelectorAll('a[href], button, [role="button"], [role="tab"], [role="link"]')].filter(isVisible);
    const semanticControls = controls.map((node) => ({
      label: controlLabel(node),
      role: node.getAttribute('role') || node.tagName?.toLowerCase() || null,
      ariaLabel: cleanText(node.getAttribute('aria-label')) || null,
      href: node.href ? (() => { try { return new URL(node.href, location.href).pathname; } catch (_) { return null; } })() : null
    })).filter((item) => conceptPattern.test(`${item.label} ${item.ariaLabel || ''}`)).slice(0, 100);
    const routes = [];
    const routeKeys = new Set();
    for (const node of controls.filter((item) => item.href)) {
      const info = groupScopedMemberRouteInfo(node.href);
      if (!info || !base || info.groupKey !== base.groupKey || info.memberKey !== base.memberKey) continue;
      const label = controlLabel(node);
      if (!label || DESTRUCTIVE_CONTROL_PATTERNS.some((pattern) => pattern.test(label))) continue;
      const path = new URL(node.href, location.href).pathname;
      if (routeKeys.has(path)) continue;
      routeKeys.add(path);
      routes.push({ label, route: path, subroute: info.subroute, semanticStatus: 'UNKNOWN', note: info.subroute === 'contributions' ? 'Observed contributions route; its coverage and meaning are not assumed.' : 'Observed group-scoped member route; semantics require evidence from the rendered view.' });
    }
    const rawText = String(document.querySelector('[role="main"]')?.innerText || document.body?.innerText || '');
    const lines = rawText.split(/\n+/).map(cleanText).filter(Boolean);
    const attributionPattern = /\bposted to\b|\bactions for this post by\b|\breceived\s+\d+\s+(?:comments?|reactions?)\s+on\s+(?:her|his|their)\s+comment\b|\bcomment by\b|(?:'s|’s)\s+comment\b/i;
    const activityDatePattern = /\b(?:today|yesterday|(?:about\s+)?(?:\d+|a|one)\s+(?:days?|weeks?|months?|years?)\s+ago|(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2}(?:,\s*\d{4})?|\d{1,2}\/\d{1,2}\/\d{4}|\d{4}-\d{2}-\d{2})\b/i;
    const relevantLines = lines.filter((line) => /^(?:member|group|recent) activity\b|\b(?:posts?|comments?|reactions?|likes?|contributions?|engagement|participation)\s*[:·-]?\s*\d+\b|\b\d+\s+(?:posts?|comments?|reactions?|likes?|contributions?)\b|\bno\s+(?:activity|posts?|comments?|reactions?|contributions?)\b|\blike\s*:\s*\d+\s+(?:people|persons?)\b/i.test(line) || attributionPattern.test(line)).map((line) => line.slice(0, 320)).slice(0, 140);
    const sectionContexts = [];
    const sectionPattern = /^(?:member summary|participation(?:\s+last\s+\d+\s+days?)?|recent activity|group posts?|comments?|contributions?|member activity|group activity)$/i;
    const sectionNodes = [...new Set([...document.querySelectorAll('h1, h2, h3, [role="heading"], [aria-label]')])].filter(isVisible);
    for (const heading of sectionNodes) {
      const label = controlLabel(heading);
      if (!sectionPattern.test(label)) continue;
      let node = heading;
      let selectedText = '';
      for (let depth = 0; node && depth < 10; depth += 1, node = node.parentElement) {
        const text = cleanText(node.innerText).slice(0, 8000);
        if (text.length >= label.length && /\b\d+\s+(?:posts?|comments?|reactions?)\b|\bposted to\b|\bactions for this post by\b/i.test(text)) { selectedText = text; break; }
      }
      sectionContexts.push({ label, text: selectedText || label });
    }
    const combined = `${headings.join(' ')} ${relevantLines.join(' ')}`;
    const observation = extractActivityFromText(combined, 'Facebook group-scoped member surface');
    const activityTypesObserved = ['posts', 'comments', 'reactions'].filter((field) => Number.isFinite(observation.activity[field]));
    const paginationObserved = controls.some((node) => /^(?:next|previous|see more|show more|load more)$/i.test(controlLabel(node)));
    const filterLabels = semanticControls.filter((item) => /filter|recent|posts?|comments?|contributions?/i.test(item.label)).map((item) => item.label).slice(0, 30);
    const activeFilterLabels = controls.filter((node) => node.getAttribute('aria-selected') === 'true' || node.getAttribute('aria-pressed') === 'true')
      .map(controlLabel).filter((label) => /posts?|comments?|activity|contributions?/i.test(label)).slice(0, 10);
    const rangeIndicators = relevantLines.filter((line) => /last|past|recent|this (?:week|month|year)|all[- ]time|lifetime|since joining/i.test(line)).slice(0, 20);
    const emptyStateText = relevantLines.find((line) => /\bno\s+(?:activity|posts?|comments?|reactions?|contributions?)\b/i.test(line)) || null;
    const scope = assessActivityScope(combined);
    const activityDateCandidates = [...new Set([...document.querySelectorAll('[role="main"] time, [role="main"] abbr, [role="main"] a[aria-label], [role="main"] span[aria-label]')]
      .filter(isVisible).map((node) => cleanText(node.getAttribute('aria-label') || node.textContent)).map((text) => text.match(activityDatePattern)?.[0] || null).filter(Boolean))].slice(0, 50);
    const observedAt = new Date().toISOString();
    const activityCards = captureActivityCards(observedAt);
    return {
      label: currentRoute?.subroute || 'group-scoped member profile', route: currentUrl.pathname, heading: headings[0] || null, headings,
      semanticControls, candidateRoutes: routes, relevantVisibleText: relevantLines, sectionContexts, activity: observation.activity,
      activityEvidence: observation.evidence, activityTypesObserved, paginationObserved, filterLabels, activeFilterLabels, rangeIndicators, emptyStateText, scope,
      semantics: {
        status: 'UNKNOWN',
        observed: [`Rendered route ${currentUrl.pathname}`, ...(headings[0] ? [`Page heading: ${headings[0]}`] : []), ...(activityTypesObserved.length ? [`Explicit activity fields visible: ${activityTypesObserved.join(', ')}`] : []), ...(emptyStateText ? [`Empty-state wording: ${emptyStateText}`] : [])],
        inferred: [],
        unknown: ['Whether this surface covers all group participation', 'Whether results are ranked, selected, filtered, or time-bounded unless explicitly stated', 'Whether absent activity types are represented elsewhere']
      },
      activityDateCandidates, activityCards, liveAuthorshipCandidates: activityCards.liveAuthorshipCandidates || [], activityCardBindingDiagnostics: activityCards.unboundAuthorshipDiagnostics || [], observedAt, liveDomAvailable: true
    };
  }

  function normalizeIdentityText(value) {
    return cleanText(value).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[’']/g, "'").replace(/[^a-z0-9' -]/gi, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  function evaluatePositiveActivityEvidence(surface, member, group) {
    const evidence = [];
    const diagnostics = [];
    const candidates = [];
    const route = groupScopedMemberRouteInfo(surface.route || '');
    const expectedGroup = String(group?.id || group?.urlKey || member?.groupKey || '');
    const groupMatch = Boolean(route && expectedGroup && route.groupKey === expectedGroup);
    const memberName = cleanText(member?.displayName);
    const normalizedMember = normalizeIdentityText(memberName);
    const firstName = normalizedMember.split(/\s+/).filter(Boolean)[0] || '';
    const add = (candidate, accepted, reason, record = null) => {
      const provenance = candidate.provenance || (record?.liveActivityCard ? 'LIVE_ELEMENT' : surface.liveDomAvailable === true ? 'LIVE_TEXT_FALLBACK' : 'STORED_SERIALIZED');
      candidates.push({ ...candidate, provenance, candidateProvenance: candidate.candidateProvenance || provenance, identityMatch: candidate.identityMatch ?? null, groupMatch, accepted, acceptedForPositiveEvidence: accepted, rejectionCode: candidate.rejectionCode || candidate.failureCode || null, reason: accepted ? null : reason, evidenceType: record?.type || null });
      if (accepted && record) evidence.push(enrichAuthoredEvidenceTimestamp(record, [surface]));
      if (!accepted && candidate.failureCode && surface.liveDomAvailable === true) diagnostics.push({
        type: 'LIVE_BINDING_DIAGNOSTIC', candidate: candidate.candidate, provenance, candidateProvenance: provenance, evidenceType: candidate.evidenceType || null,
        activityTimestampDiagnostics: {
          path: 'LIVE_DOM', authorshipPatternMatched: true, acceptedForPositiveEvidence: false, originElementPresent: candidate.originElementPresent === true,
          authorshipNodeFound: candidate.originElementPresent === true, cardMatched: false, identityMatch: candidate.identityMatch === true, groupMatch,
          failureCode: candidate.failureCode,
          timestampExtractionAttempted: false, timestampCandidates: [], selectedTimestampRaw: null, selectedActivityAt: null
        }
      });
    };
    const countPattern = /\b(\d[\d,.]*)\s+(posts?|comments?|reactions?|likes?)\b/gi;
    const canonical = Boolean(route && !route.subroute);
    for (const context of surface.sectionContexts || []) {
      if (!/member summary|recent activity|member activity|group activity/i.test(context.label || '')) continue;
      for (const match of String(context.text || '').matchAll(countPattern)) {
        const value = parseCount(match[1]);
        const activityType = /post/i.test(match[2]) ? 'posts' : /comment/i.test(match[2]) ? 'comments' : 'reactions';
        const windowBinding = bindActivitySummaryWindow(context, activityType, value);
        const explicitWindowDays = windowBinding.selected?.days || null;
        const candidate = { candidate: match[0], context: context.label, identityMatch: true, activityType, value };
        const nearby = String(context.text || '').slice(Math.max(0, match.index - 80), match.index + match[0].length + 100);
        if (/received\s+\d+\s+(?:comments?|reactions?)\s+on\s+(?:her|his|their)\s+comment/i.test(nearby)) add(candidate, false, 'This count represents engagement received by a comment, not a reaction/comment action performed by the inspected member');
        else if (!canonical || !groupMatch) add(candidate, false, 'Summary was not on the canonical current group-scoped member page');
        else if (!(value > 0)) add(candidate, false, 'Zero counts do not establish lifetime inactivity or positive activity');
        else add(candidate, true, null, {
          type: activityType === 'reactions' ? 'MEMBER_REACTION_ACTIVITY' : 'MEMBER_ACTIVITY_SUMMARY', confidence: 'explicit', activityType, value,
          explicitWindowDays,
          ...(explicitWindowDays ? {
            scope: { explicitWindowDays, scopeLabel: windowBinding.selected.label, semanticType: 'PARTICIPATION' },
            sourceWindowDays: explicitWindowDays, sourceWindowLabel: windowBinding.selected.label,
            sourceWindowSemanticType: 'PARTICIPATION', sourceWindowSource: context.label,
            scopeBindingMethod: windowBinding.bindingMethod
          } : { scopeBindingMethod: 'UNRESOLVED' }),
          scopeObservedAt: surface.observedAt || new Date().toISOString(),
          scopeParserVersion: 2,
          scopeMigrationSource: 'CURRENT_LIVE_SURFACE',
          scopeWindowCandidates: windowBinding.candidates,
          scopeBindingRejectionReason: windowBinding.rejectionReason || null,
          sourceSectionText: (() => {
            const text = String(context.text || '');
            const selectedIndex = windowBinding.selected?.index;
            const start = Math.max(0, Math.min(selectedIndex ?? match.index, match.index) - 80);
            return text.slice(start, Math.min(text.length, match.index + match[0].length + 160));
          })(),
          sourceSurface: surface.label || 'group-scoped member profile', identityMatch: true, groupMatch,
          description: `${context.label} displayed ${match[0]}${explicitWindowDays ? ` within Facebook's ${windowBinding.selected.label} context` : ''}`, source: context.label
        });
      }
    }
    const cardMarkerKeys = new Set();
    const liveCandidateFor = (text, activityType) => {
      if (surface.liveDomAvailable !== true) return null;
      const normalized = normalizeIdentityText(text);
      return (surface.liveAuthorshipCandidates || []).find((candidate) => candidate.activityType === activityType && (() => {
        const candidateText = normalizeIdentityText(candidate.text);
        return candidateText && (candidateText === normalized || candidateText.includes(normalized) || normalized.includes(candidateText));
      })()) || null;
    };
    const liveCardFor = (candidate) => {
      if (!candidate) return null;
      const candidateText = normalizeIdentityText(candidate.text);
      return (surface.activityCards || []).find((card) => card.sourceNode === candidate.node || (card.authorshipMarkers || []).some((marker) => {
        const markerText = normalizeIdentityText(marker.text);
        return markerText && (markerText === candidateText || markerText.includes(candidateText) || candidateText.includes(markerText));
      })) || null;
    };
    const liveBinding = (text, activityType) => {
      if (surface.liveDomAvailable !== true) return { accepted: true, candidate: null, card: null };
      const candidate = liveCandidateFor(text, activityType);
      if (!candidate) return { accepted: false, candidate: null, card: null, failureCode: 'LIVE_TEXT_ONLY_AUTHORSHIP_REJECTED' };
      if (!candidate.node) return { accepted: false, candidate, card: null, failureCode: 'LIVE_AUTHORSHIP_ACCEPTED_WITHOUT_ORIGIN_ELEMENT' };
      const card = liveCardFor(candidate);
      if (!card) return { accepted: false, candidate, card: null, failureCode: 'LIVE_ACTIVITY_CARD_NOT_BOUND' };
      return { accepted: true, candidate, card };
    };
    const liveRecord = (base, type, binding) => binding.candidate === null
      ? { ...base, candidateProvenance: 'STORED_SERIALIZED', originElementPresent: false }
      : binding.accepted && binding.card ? { ...base, liveActivityCard: binding.card } : null;
    for (const card of surface.activityCards || []) {
      for (const marker of card.authorshipMarkers || []) {
        const text = cleanText(marker.text);
        const normalized = normalizeIdentityText(text);
        if (!text) continue;
        cardMarkerKeys.add(normalized);
        if (/\bposted to\b/i.test(text)) {
          const identityMatch = normalized.startsWith(`${normalizedMember} posted to `);
          const normalizedGroup = normalizeIdentityText(group?.name || '');
          const namedGroupMatch = groupMatch && Boolean(normalizedGroup && normalized.includes(` posted to ${normalizedGroup}`));
          add({ candidate: text, context: 'Group post activity card', identityMatch, groupNameMatch: namedGroupMatch }, identityMatch && namedGroupMatch,
            !identityMatch ? 'Post attribution did not match the inspected member' : 'Displayed group name did not match the current group',
            { type: 'AUTHORED_GROUP_POST', confidence: 'explicit', candidateProvenance: 'LIVE_ELEMENT', originElementPresent: true, logicalActivityContainer: card.logicalActivityContainer, liveActivityCard: card, description: `Facebook displayed “${text}”`, source: 'group-scoped member profile' });
        } else if (/\bactions for this post by\b/i.test(text)) {
          const attributed = normalizeIdentityText(text.replace(/^.*?actions for this post by\s*/i, ''));
          const identityMatch = attributed === normalizedMember || attributed.startsWith(`${normalizedMember} `);
          add({ candidate: text, context: 'Group Posts activity card', identityMatch }, identityMatch && groupMatch,
            !identityMatch ? 'Post action attribution did not match the inspected member' : 'Route did not match the current group',
            { type: 'AUTHORED_GROUP_POST', confidence: 'explicit', candidateProvenance: 'LIVE_ELEMENT', originElementPresent: true, logicalActivityContainer: card.logicalActivityContainer, liveActivityCard: card, description: `Facebook displayed “${text}”`, source: 'Group Posts activity surface' });
        } else {
          const receivedOnComment = normalized.match(/^(.+?) received \d+ (?:comment|comments|reaction|reactions) on (?:her|his|their) comment\b/);
          const directComment = normalized.includes(`by ${normalizedMember}`) || normalized.includes(`${normalizedMember}'s comment`);
          if (receivedOnComment || directComment) {
            const subject = receivedOnComment?.[1];
            const identityMatch = directComment || subject === normalizedMember || (firstName.length >= 2 && subject === firstName);
            add({ candidate: text, context: 'Member comment activity card', identityMatch }, identityMatch && groupMatch,
              !identityMatch ? 'Comment attribution did not match the inspected member' : 'Route did not match the current group',
              { type: 'AUTHORED_GROUP_COMMENT', confidence: 'explicit', candidateProvenance: 'LIVE_ELEMENT', originElementPresent: true, logicalActivityContainer: card.logicalActivityContainer, liveActivityCard: card, description: `Facebook displayed “${text}”`, source: surface.label || 'group-scoped member activity surface' });
          }
        }
      }
    }
    const observedText = [
      ...(surface.headings || []),
      ...(surface.relevantVisibleText || []),
      ...(surface.sectionContexts || []).map((item) => item.text).filter(Boolean),
      ...(surface.semanticControls || []).map((item) => item.ariaLabel || item.label).filter(Boolean)
    ];
    for (const text of observedText) {
      const normalized = normalizeIdentityText(text);
      const cardBound = cardMarkerKeys.has(normalized);
      if (!cardBound && /\bposted to\b/i.test(text)) {
        const identityMatch = normalized.startsWith(`${normalizedMember} posted to `);
        const normalizedGroup = normalizeIdentityText(group?.name || '');
        const namedGroupMatch = groupMatch && Boolean(normalizedGroup && normalized.includes(` posted to ${normalizedGroup}`));
        const binding = liveBinding(text, 'POST');
        const accepted = identityMatch && namedGroupMatch && binding.accepted;
        add({ candidate: text, context: 'Group post heading', identityMatch, groupNameMatch: namedGroupMatch, originElementPresent: Boolean(binding.candidate?.node), ...(binding.failureCode ? { failureCode: binding.failureCode } : {}) }, accepted,
          !identityMatch ? 'Post attribution did not match the inspected member' : !namedGroupMatch ? 'Displayed group name did not match the current group' : binding.failureCode || 'Live authorship card binding failed',
          liveRecord({ type: 'AUTHORED_GROUP_POST', confidence: 'explicit', description: `Facebook displayed “${text}”`, source: 'group-scoped member profile' }, 'POST', binding));
      }
      if (!cardBound && /\bactions for this post by\b/i.test(text)) {
        const attributed = normalizeIdentityText(text.replace(/^.*?actions for this post by\s*/i, ''));
        const identityMatch = attributed === normalizedMember || attributed.startsWith(`${normalizedMember} `);
        const binding = liveBinding(text, 'POST');
        const accepted = identityMatch && groupMatch && binding.accepted;
        add({ candidate: text, context: 'Group Posts control', identityMatch, originElementPresent: Boolean(binding.candidate?.node), ...(binding.failureCode ? { failureCode: binding.failureCode } : {}) }, accepted,
          !identityMatch ? 'Post action attribution did not match the inspected member' : !groupMatch ? 'Route did not match the current group' : binding.failureCode || 'Live authorship card binding failed',
          liveRecord({ type: 'AUTHORED_GROUP_POST', confidence: 'explicit', description: `Facebook displayed “${text}”`, source: 'Group Posts activity surface' }, 'POST', binding));
      }
      const receivedOnComment = normalized.match(/^(.+?) received \d+ (?:comment|comments|reaction|reactions) on (?:her|his|their) comment\b/);
      if (!cardBound && receivedOnComment) {
        const subject = receivedOnComment[1];
        const identityMatch = subject === normalizedMember || (firstName.length >= 2 && subject === firstName);
        const binding = liveBinding(text, 'COMMENT');
        const accepted = identityMatch && groupMatch && binding.accepted;
        add({ candidate: text, context: 'Member activity wording', identityMatch, originElementPresent: Boolean(binding.candidate?.node), ...(binding.failureCode ? { failureCode: binding.failureCode } : {}) }, accepted,
          !identityMatch ? 'Comment-owner wording did not match the inspected member' : !groupMatch ? 'Route did not match the current group' : binding.failureCode || 'Live authorship card binding failed',
          liveRecord({ type: 'AUTHORED_GROUP_COMMENT', confidence: 'explicit', description: `Facebook displayed “${text}”`, source: surface.label || 'group-scoped member activity surface' }, 'COMMENT', binding));
      }
      if (/\blike\s*:\s*\d+\s+(?:people|persons?)\b/i.test(text)) add({ candidate: text, context: 'Generic content engagement', identityMatch: false }, false, 'This represents engagement received by displayed content, not an action authored by the inspected member');
    }
    for (const control of surface.semanticControls || []) {
      const text = cleanText(control.ariaLabel || control.label);
      if (!/\bcomments?\b/i.test(text) || !/\bby\b|(?:'s|’s)\s+comment/i.test(text)) continue;
      const normalized = normalizeIdentityText(text);
      if (cardMarkerKeys.has(normalized)) continue;
      const identityMatch = normalized.includes(`by ${normalizedMember}`) || normalized.includes(`${normalizedMember}'s comment`);
      if (surface.liveDomAvailable === true) {
        add({ candidate: text, context: 'Comment link/control', provenance: 'LIVE_TEXT_FALLBACK', identityMatch, failureCode: 'LIVE_TEXT_ONLY_AUTHORSHIP_REJECTED' }, false,
          'LIVE_TEXT_ONLY_AUTHORSHIP_REJECTED');
        continue;
      }
      add({ candidate: text, context: 'Comment link/control', identityMatch }, identityMatch && groupMatch,
        !identityMatch ? 'Comment link did not explicitly attribute the comment to the inspected member' : 'Route did not match the current group',
        { type: 'AUTHORED_GROUP_COMMENT', confidence: 'explicit', description: `Facebook exposed comment control “${text}”`, source: 'group-scoped member activity surface' });
    }
    const candidateKeys = new Set();
    return { evidence: dedupeEvidence(evidence), diagnostics, candidates: candidates.filter((item) => {
      const key = `${item.candidate}|${item.context}|${item.accepted}|${item.reason || ''}|${item.evidenceType || ''}`;
      if (candidateKeys.has(key)) return false;
      candidateKeys.add(key);
      return true;
    }) };
  }

  function detectSafetyWarning() {
    const text = cleanText(document.body?.innerText).slice(0, 200000);
    const pattern = WARNING_PATTERNS.find((candidate) => candidate.test(text));
    return pattern ? `Facebook safety/rate-limit warning matched: ${pattern}` : null;
  }

  function isAppropriatePage() {
    return /^\/groups\/[^/]+/.test(location.pathname);
  }

  function classifyPageRoute(rawUrl = location.href) {
    const memberRoute = groupScopedMemberRouteInfo(rawUrl);
    if (memberRoute) return memberRoute.subroute ? 'SAME_MEMBER_SUBROUTE' : 'MEMBER_INSPECTION_PAGE';
    try {
      const url = new URL(rawUrl, location.href);
      if (/^\/groups\/[^/]+\/(?:members|people|manage|member-requests|participant_requests)(?:\/|$)/i.test(url.pathname)) return 'CONTROL_PAGE';
    } catch (_) {}
    return 'UNSUPPORTED';
  }

  function isMemberManagementPage() {
    if (/\/(members|people|manage|member-requests|participant_requests)(?:\/|$)/i.test(location.pathname)) return true;
    return [...document.querySelectorAll('h1, h2, [role="heading"]')].some((node) => {
      const text = cleanText(node.innerText || node.getAttribute('aria-label'));
      return /^(members|people|membership|participants)(?:\s|$)/i.test(text);
    });
  }

  root.facebookRules = {
    ACTIVITY_PATTERNS,
    DESTRUCTIVE_CONTROL_PATTERNS,
    READ_ONLY_DETAIL_PATTERN,
    assessActivityScope,
    assessActivityControlCandidates,
    assessReadOnlyControl,
    activitySurfaces,
    canonicalMemberUrl,
    classifyPageRoute,
    cleanText,
    controlLabel,
    sanitizedCurrentUrl,
    detectGroup,
    detectInspectionSafetyStop,
    detectSafetyWarning,
    dedupeEvidence,
    extractJoined,
    extractActivityFromText,
    extractMember,
    evaluatePositiveActivityEvidence,
    extractVisibleActivity,
    findMemberAnchors,
    findMemberActivityControls,
    findMemberAnchor,
    findMemberMenuControls,
    groupScopedMemberRouteInfo,
    inspectGroupMemberSurface,
    isAppropriatePage,
    isMemberManagementPage,
    normalizeProfileUrl,
    dedupeLogicalSurfaces,
    logicalSurfaceIdentity,
    surfaceContentSignature,
    stableEvidenceKey,
    semanticWindowCandidates,
    parseMemberSummarySections,
    bindActivitySummaryWindow,
    captureActivityCards,
    enrichAuthoredEvidenceTimestamp,
    enrichAuthoredEvidenceTimestamps,
    waitForDomStability,
    visibleMenuItems
  };
})();
