'use strict';

(() => {
  const root = globalThis.MemberAudit = globalThis.MemberAudit || {};
  const events = new EventTarget();
  const state = {
    running: false,
    pausedReason: null,
    discovered: 0,
    inspected: 0,
    eligible: 0,
    eligibleInspected: 0,
    grace: 0,
    joinDateUnknown: 0,
    exempt: 0,
    classifications: {},
    failures: 0,
    group: null,
    settings: null,
    initialUrl: location.href,
    runId: null
  };
  let discoveryObserver = null;
  let discoveryTimer = null;
  let discoverySuspendedAfterReset = false;
  let resetPreparing = false;
  let activeAuditWrites = 0;
  const writeWaiters = [];
  let activeScannerOperations = 0;
  const operationWaiters = [];

  async function trackedAuditWrite(operation) {
    activeAuditWrites += 1;
    try { return await operation(); }
    finally {
      activeAuditWrites -= 1;
      if (!activeAuditWrites) while (writeWaiters.length) writeWaiters.shift()();
    }
  }
  const auditPut = (store, value) => trackedAuditWrite(() => root.db.put(store, value));
  const auditDelete = (store, key) => trackedAuditWrite(() => root.db.delete(store, key));
  const waitForAuditWrites = () => activeAuditWrites ? new Promise((resolve) => writeWaiters.push(resolve)) : Promise.resolve();
  async function trackedScannerOperation(operation) {
    activeScannerOperations += 1;
    try { return await operation(); }
    finally {
      activeScannerOperations -= 1;
      if (!activeScannerOperations) while (operationWaiters.length) operationWaiters.shift()();
    }
  }
  const waitForScannerOperations = () => activeScannerOperations ? new Promise((resolve) => operationWaiters.push(resolve)) : Promise.resolve();

  function emit() { events.dispatchEvent(new CustomEvent('state', { detail: getState() })); }
  function getState() { return structuredClone(state); }
  function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

  async function refreshCounts() {
    const members = (await root.db.getAll('members')).filter((item) => item.groupKey === state.group?.id || item.groupKey === state.group?.urlKey);
    const byKey = new Map(members.map((item) => [item.key, item]));
    const evaluationDay = root.classifier.shiftCalendarMonths(new Date(), 0);
    const currentEligibilityMembers = members.filter((item) =>
      item.eligibilityRuleVersion === 3 &&
      item.minimumMembershipMonths === state.settings?.gracePeriodMonths &&
      item.eligibilityEvaluationDate === evaluationDay
    );
    const classifications = (await root.db.getAll('classifications')).filter((item) => {
      const member = byKey.get(item.memberKey || item.key);
      return item.groupKey === (state.group?.id || state.group?.urlKey) && member &&
        item.eligibilityRuleVersion === 3 &&
        item.minimumMembershipMonths === state.settings?.gracePeriodMonths &&
        item.joinDateEvaluated === (member.joinDate || null) &&
        item.joinDateConfidenceEvaluated === (member.joinDateConfidence || null) &&
        item.joinDateRawEvaluated === (member.joinDateRaw || null) &&
        item.joinDatePrecisionEvaluated === (member.joinDatePrecision || null) &&
        item.membershipAgeMonthsApprox === (member.membershipAgeMonthsApprox ?? null) &&
        item.groupRoleEvaluated === (member.groupRole || null) &&
        item.activityEvidenceFingerprint === JSON.stringify(member.activity || {}) &&
        (!item.activityInspected || item.inactivityRecencyDays === state.settings?.inactivityRecencyDays) &&
        item.eligibilityEvaluationDate === evaluationDay;
    });
    state.discovered = members.length;
    state.eligible = currentEligibilityMembers.filter((item) => item.eligibleForActivityReview).length;
    state.grace = currentEligibilityMembers.filter((item) => item.eligibilityClassification === 'GRACE_PERIOD').length;
    state.joinDateUnknown = currentEligibilityMembers.filter((item) => item.eligibilityClassification === 'JOIN_DATE_UNKNOWN').length;
    state.exempt = currentEligibilityMembers.filter((item) => item.eligibilityClassification === 'EXEMPT').length;
    state.eligibleInspected = classifications.filter((item) => item.activityInspected).length;
    state.inspected = state.eligibleInspected;
    state.classifications = classifications.reduce((totals, item) => {
      if (['ACTIVE', 'INACTIVE_CANDIDATE', 'UNKNOWN'].includes(item.classification) && !item.activityInspected) return totals;
      totals[item.classification] = (totals[item.classification] || 0) + 1;
      return totals;
    }, {});
    emit();
    return { members, classifications };
  }

  async function persistMember(member) {
    const previous = await root.db.get('members', member.key);
    const preservedInspection = previous?.activityInspection?.completedAt ? previous.activityInspection : null;
    const preservedRecon = previous?.activityRecon?.completedAt ? previous.activityRecon : null;
    const merged = previous ? {
      ...previous,
      ...member,
      discoveryTimestamp: previous.discoveryTimestamp,
      activity: preservedInspection ? previous.activity : member.activity,
      ...(preservedInspection ? { activityInspection: preservedInspection, activityInspectionStatus: 'COMPLETE' } : {}),
      ...(preservedRecon ? { activityRecon: preservedRecon, activityReconState: previous.activityReconState } : {}),
      evidence: root.facebookRules.dedupeEvidence([...(previous.evidence || []), ...(member.evidence || [])]).slice(-30)
    } : member;
    await auditPut('members', merged);
    return !previous;
  }

  async function discoverCore(scope = document, mechanism = 'visible_semantic_dom') {
    const passive = mechanism === 'lazy_loaded_dom_observation';
    if (resetPreparing || (passive && discoverySuspendedAfterReset)) return 0;
    if (!passive) { discoverySuspendedAfterReset = false; beginPassiveDiscovery(); }
    if (!root.facebookRules.isAppropriatePage()) return 0;
    if (!root.facebookRules.isMemberManagementPage()) {
      throw new Error('A Members/People/admin membership-management context was not detected. Navigate there before discovery.');
    }
    state.group = root.facebookRules.detectGroup();
    state.settings = state.settings || await root.db.getSettings();
    if (!state.running) state.initialUrl = location.href;
    let added = 0;
    const anchors = root.facebookRules.findMemberAnchors(scope);
    for (const anchor of anchors) {
      if (resetPreparing) break;
      try {
        const member = root.facebookRules.extractMember(anchor, state.group, mechanism);
        if (member) {
          const gate = root.classifier.evaluateEligibility(member, state.settings);
          member.minimumMembershipMonths = gate.minimumMembershipMonths;
          member.eligibleForActivityReview = gate.eligibleForActivityReview;
          member.eligibilityReason = gate.eligibilityReason;
          member.eligibleDate = gate.eligibleDate;
          member.membershipAgeMonths = gate.membershipAgeMonths;
          member.membershipAgeMonthsApprox = gate.membershipAgeMonthsApprox;
          member.eligibilityEvaluatedAt = new Date().toISOString();
          member.eligibilityEvaluationDate = root.classifier.shiftCalendarMonths(new Date(), 0);
          member.eligibilityClassification = gate.classification || 'ELIGIBLE';
          member.eligibilityRuleVersion = gate.eligibilityRuleVersion;
          member.joinDateEvaluated = gate.joinDateEvaluated;
          member.joinDateConfidenceEvaluated = gate.joinDateConfidenceEvaluated;
          member.activityInspectionStatus = gate.eligibleForActivityReview ? 'AWAITING_RECON' : 'NOT_ELIGIBLE';
          member.activityReconState = gate.eligibleForActivityReview ? 'AWAITING_ACTIVITY_RECON' : 'NOT_ELIGIBLE';
          if (await persistMember(member)) added += 1;
        }
      } catch (error) {
        root.diagnostics.addError('member discovery', error);
      }
    }
    await refreshCounts();
    return added;
  }
  function discover(scope = document, mechanism = 'visible_semantic_dom') {
    return trackedScannerOperation(() => discoverCore(scope, mechanism));
  }

  function beginPassiveDiscovery() {
    if (discoveryObserver) return;
    discoveryObserver = new MutationObserver((mutations) => {
      if (!root.facebookRules.isMemberManagementPage()) return;
      const roots = mutations.flatMap((mutation) => [...mutation.addedNodes]).filter((node) => node.nodeType === Node.ELEMENT_NODE);
      if (roots.length && !discoveryTimer) {
        discoveryTimer = setTimeout(() => {
          discoveryTimer = null;
          discover(document, 'lazy_loaded_dom_observation').catch((error) => root.diagnostics.addError('lazy discovery', error));
        }, 600);
      }
    });
    discoveryObserver.observe(document.body, { childList: true, subtree: true });
  }

  async function classifyMemberCore(member) {
    const gate = root.classifier.evaluateEligibility(member, state.settings);
    let result = gate;
    if (!gate.classification && member.activityInspection?.completedAt) {
      const { classification: _classification, method: _method, evidence: _evidence, ...gateFields } = gate;
      const storedRecon = member.activityRecon || {};
      const storedPositiveEvidence = [...(storedRecon.positiveEvidence || []), ...(member.activityInspection.evidence || [])]
        .filter(root.classifier.isPositiveActivityEvidence);
      const primaryPositiveEvidence = storedPositiveEvidence.filter(root.classifier.isPrimaryPositiveActivityEvidence);
      const reassessmentPositiveEvidence = root.facebookRules.dedupeEvidence(primaryPositiveEvidence.length ? primaryPositiveEvidence : storedPositiveEvidence);
      const reassessed = (storedRecon.surfacesObserved?.length || reassessmentPositiveEvidence.length) ? root.classifier.inactivityAssessment(storedRecon.surfacesObserved || [], {
        positiveEvidence: reassessmentPositiveEvidence,
        surfaceAttempts: storedRecon.inactivityAssessment?.coverage?.surfacesAttempted || [],
        activityControlInteractions: storedRecon.activityControlInteractions || [],
        inactivityRecencyDays: state.settings.inactivityRecencyDays
      }) : null;
      const normalizedPositiveEvidence = reassessed?.normalizedPositiveEvidence || reassessmentPositiveEvidence;
      result = {
        classification: reassessed?.classification || member.activityInspection.classification,
        method: reassessed ? 'stored_surface_recency_reassessment' : member.activityInspection.method,
        evidence: reassessed ? root.facebookRules.dedupeEvidence([...normalizedPositiveEvidence, ...(reassessed.evidence || [])]) : member.activityInspection.evidence || gate.evidence,
        normalizedPositiveEvidence,
        reason: reassessed?.reason || member.activityInspection.reason,
        inactivityAssessment: reassessed || member.activityInspection.inactivityAssessment || null,
        ...gateFields,
        activityInspected: true
      };
    } else if (!gate.classification) {
      const { classification: _classification, method: _method, evidence: _evidence, ...gateFields } = gate;
      result = {
        classification: 'UNKNOWN',
        method: 'awaiting_activity_recon',
        evidence: [...gate.evidence, { type: 'missing_data', description: 'Member list does not expose useful participation metadata; queued for one-member activity reconnaissance', source: 'Facebook Members page observation' }],
        reason: 'Eligible member is awaiting read-only activity reconnaissance',
        ...gateFields,
        activityInspected: false
      };
    }
    const evaluatedAt = new Date().toISOString();
    const evaluationDate = root.classifier.shiftCalendarMonths(new Date(), 0);
    const record = {
      key: member.key,
      memberKey: member.key,
      groupKey: member.groupKey,
      displayName: member.displayName,
      classification: result.classification,
      method: result.method,
      reason: result.reason || null,
      evidence: result.evidence,
      eligibleForActivityReview: result.eligibleForActivityReview,
      eligibilityReason: result.eligibilityReason,
      minimumMembershipMonths: result.minimumMembershipMonths,
      eligibleDate: result.eligibleDate,
      membershipAgeMonths: result.membershipAgeMonths,
      membershipAgeMonthsApprox: result.membershipAgeMonthsApprox,
      joinDateEvaluated: result.joinDateEvaluated,
      joinDateConfidenceEvaluated: result.joinDateConfidenceEvaluated,
      joinDateRawEvaluated: result.joinDateRawEvaluated,
      joinDatePrecisionEvaluated: result.joinDatePrecisionEvaluated,
      joinParserRuleEvaluated: result.joinParserRuleEvaluated,
      groupRoleEvaluated: member.groupRole || null,
      activityEvidenceFingerprint: JSON.stringify(member.activity || {}),
      inactivityScore: result.inactivityAssessment?.inactivityScore ?? null,
      inactivityConfidence: result.inactivityAssessment?.confidence || null,
      inactivityRecencyDays: result.activityInspected ? state.settings.inactivityRecencyDays : null,
      recencyAssessment: result.inactivityAssessment?.recencyAssessment || null,
      inactivityAssessment: result.inactivityAssessment || null,
      eligibilityRuleVersion: result.eligibilityRuleVersion,
      activityInspected: result.activityInspected,
      eligibilityEvaluatedAt: evaluatedAt,
      eligibilityEvaluationDate: evaluationDate,
      inspectedAt: result.activityInspected ? evaluatedAt : null,
      sourcePage: root.facebookRules.sanitizedCurrentUrl()
    };
    const updatedMember = {
      ...member,
      minimumMembershipMonths: result.minimumMembershipMonths,
      eligibleForActivityReview: result.eligibleForActivityReview,
      eligibilityReason: result.eligibilityReason,
      eligibleDate: result.eligibleDate,
      membershipAgeMonths: result.membershipAgeMonths,
      membershipAgeMonthsApprox: result.membershipAgeMonthsApprox,
      eligibilityEvaluatedAt: evaluatedAt,
      eligibilityEvaluationDate: evaluationDate,
      eligibilityClassification: result.classification || 'ELIGIBLE',
      eligibilityRuleVersion: result.eligibilityRuleVersion,
      joinDateEvaluated: result.joinDateEvaluated,
      joinDateConfidenceEvaluated: result.joinDateConfidenceEvaluated,
      joinDateRawEvaluated: result.joinDateRawEvaluated,
      joinDatePrecisionEvaluated: result.joinDatePrecisionEvaluated,
      joinParserRuleEvaluated: result.joinParserRuleEvaluated,
      activityInspectionStatus: result.activityInspected ? 'COMPLETE' : result.eligibleForActivityReview ? 'AWAITING_RECON' : 'NOT_ELIGIBLE',
      activityInspection: result.activityInspected ? { ...(member.activityInspection || {}), classification: result.classification, reason: result.reason, evidence: result.evidence, inactivityAssessment: result.inactivityAssessment || member.activityInspection?.inactivityAssessment } : member.activityInspection,
      activityRecon: result.activityInspected && member.activityRecon ? { ...member.activityRecon, positiveEvidence: result.normalizedPositiveEvidence || member.activityRecon.positiveEvidence, finalClassification: result.classification, inactivityAssessment: result.inactivityAssessment || member.activityRecon.inactivityAssessment, reason: result.reason } : member.activityRecon,
      activityReconState: result.activityInspected ? (result.classification === 'ACTIVE' ? 'ACTIVE_EVIDENCE_FOUND' : result.classification === 'INACTIVE_CANDIDATE' ? 'INACTIVE_CANDIDATE' : result.classification === 'ERROR' ? 'INSPECTION_ERROR' : 'UNKNOWN_ACTIVITY') : result.eligibleForActivityReview ? 'AWAITING_ACTIVITY_RECON' : 'NOT_ELIGIBLE'
    };
    await auditPut('members', updatedMember);
    await auditPut('classifications', record);
    if (result.classification === 'ACTIVE') {
      const decision = await root.db.get('manualDecisions', member.key);
      const conflict = root.classifier.manualDecisionConflict(result.classification, decision);
      if (conflict) await auditPut('manualDecisions', { ...decision, conflict: { ...conflict, detectedAt: evaluatedAt }, updatedAt: evaluatedAt });
    }
    return result;
  }
  function classifyMember(member) { return trackedScannerOperation(() => classifyMemberCore(member)); }

  async function start() {
    if (state.running) return;
    state.group = root.facebookRules.detectGroup();
    state.initialUrl = location.href;
    state.settings = await root.db.getSettings();
    if (root.facebookRules.isMemberManagementPage()) await discover(document, 'scan_start_visible_dom');
    state.pausedReason = null;
    state.running = true;
    state.failures = 0;
    state.runId = state.runId || `scan-${Date.now()}`;
    await writeRun({
      groupKey: state.group?.id || state.group?.urlKey,
      startedAt: new Date().toISOString(),
      status: 'running',
      sourceUrl: root.facebookRules.sanitizedCurrentUrl()
    });
    emit();

    const { members } = await refreshCounts();
    const existing = new Map((await root.db.getAll('classifications')).map((item) => [item.key, item]));
    const evaluationDay = root.classifier.shiftCalendarMonths(new Date(), 0);
    for (const member of members) {
      if (!state.running) break;
      if (location.href !== state.initialUrl) { await pause('Navigation changed unexpectedly'); break; }
      const warning = root.facebookRules.detectSafetyWarning();
      if (warning) { await pause(warning); break; }
      const previous = existing.get(member.key);
      const canReuse = previous &&
        previous.eligibilityRuleVersion === 3 &&
        previous.minimumMembershipMonths === state.settings.gracePeriodMonths &&
        previous.joinDateEvaluated === (member.joinDate || null) &&
        previous.joinDateConfidenceEvaluated === (member.joinDateConfidence || null) &&
        previous.joinDateRawEvaluated === (member.joinDateRaw || null) &&
        previous.joinDatePrecisionEvaluated === (member.joinDatePrecision || null) &&
        previous.membershipAgeMonthsApprox === (member.membershipAgeMonthsApprox ?? null) &&
        previous.groupRoleEvaluated === (member.groupRole || null) &&
        previous.activityEvidenceFingerprint === JSON.stringify(member.activity || {}) &&
        (!previous.activityInspected || previous.inactivityRecencyDays === state.settings.inactivityRecencyDays) &&
        previous.eligibilityEvaluationDate === evaluationDay;
      if (canReuse) continue;
      try {
        const result = await classifyMember(member);
        state.failures = 0;
        await refreshCounts();
        if (result.activityInspected) await delay(Math.max(500, state.settings.operationDelayMs));
      } catch (error) {
        state.failures += 1;
        root.diagnostics.addError(`inspection of ${member.displayName}`, error);
        if (state.failures >= state.settings.maxConsecutiveFailures) {
          await pause(`${state.failures} consecutive inspection failures`);
          break;
        }
      }
    }
    if (state.running) {
      state.running = false;
      state.pausedReason = 'Scan complete for discovered members';
      await writeRun({ groupKey: state.group?.id || state.group?.urlKey, completedAt: new Date().toISOString(), status: 'complete' });
      emit();
    }
  }

  async function pause(reason = 'Paused by user') {
    state.running = false;
    state.pausedReason = reason;
    if (state.runId) await writeRun({ groupKey: state.group?.id || state.group?.urlKey, pausedAt: new Date().toISOString(), status: 'paused', reason });
    emit();
  }

  function mockMembers() {
    const groupKey = state.group?.id || state.group?.urlKey || 'mock-group';
    const now = new Date();
    const cutoff = root.classifier.eligibleDate(now, 6);
    const addDays = (iso, days) => {
      const [year, month, day] = iso.split('-').map(Number);
      const date = new Date(year, month - 1, day + days, 12);
      return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    };
    const twoYearsAgo = root.classifier.shiftCalendarMonths(now, -24);
    const sevenMonthsAgo = root.classifier.shiftCalendarMonths(now, -7);
    const fiveMonthsTwentyNineDaysAgo = addDays(cutoff, 1);
    const yesterday = addDays(root.classifier.shiftCalendarMonths(now, 0), -1);
    const base = (slug, displayName, fields = {}) => ({
      key: `${groupKey}::mock:${slug}`, groupKey, memberId: `mock-${slug}`,
      profileUrl: `https://www.facebook.com/${slug}`, displayName, groupRole: null,
      joinDate: twoYearsAgo, joinedText: `Joined ${twoYearsAgo}`, joinDateRaw: `Joined ${twoYearsAgo}`, joinDateSource: 'Synthetic test fixture',
      joinDateConfidence: 'explicit', joinDatePrecision: 'exact', joinParserRule: 'synthetic_exact_date', membershipAgeMonthsApprox: null,
      activity: { posts: null, comments: null, reactions: null },
      discoveryTimestamp: now.toISOString(), lastSeenAt: now.toISOString(), sourcePage: 'mock://synthetic',
      sourceMechanism: 'mock_test_data', visibleMetadataFields: ['joinDate'], evidence: [], ...fields
    });
    return [
      base('mock-two-years-active', 'Mock Joined 2 Years Ago — Active Poster', { activity: { posts: 2, comments: 0, reactions: 0 } }),
      base('mock-commenter', 'Mock Old Commenter Only', { activity: { posts: 0, comments: 4, reactions: 0 } }),
      base('mock-reactor', 'Mock Old Reactor Only', { activity: { posts: 0, comments: 0, reactions: 7 } }),
      base('mock-seven-months-inactive', 'Mock Joined 7 Months Ago — Inactive', { joinDate: sevenMonthsAgo, joinedText: `Joined ${sevenMonthsAgo}`, joinDateRaw: `Joined ${sevenMonthsAgo}`, activity: { posts: 0, comments: 0, reactions: 0 } }),
      base('mock-exactly-six-months', 'Mock Joined Exactly 6 Months Ago — Protected', { joinDate: cutoff, joinedText: `Joined ${cutoff}`, joinDateRaw: `Joined ${cutoff}`, activity: { posts: 9, comments: 9, reactions: 9 } }),
      base('mock-five-months-29-days', 'Mock Joined 5 Months 29 Days Ago — Protected', { joinDate: fiveMonthsTwentyNineDaysAgo, joinedText: `Joined ${fiveMonthsTwentyNineDaysAgo}`, joinDateRaw: `Joined ${fiveMonthsTwentyNineDaysAgo}`, activity: { posts: 9, comments: 9, reactions: 9 } }),
      base('mock-yesterday', 'Mock Joined Yesterday — Protected', { joinDate: yesterday, joinedText: `Joined ${yesterday}`, joinDateRaw: `Joined ${yesterday}`, activity: { posts: 9, comments: 9, reactions: 9 } }),
      base('mock-moderator', 'Mock Moderator', { groupRole: 'MODERATOR', activity: { posts: 0, comments: 0, reactions: 0 } }),
      base('mock-old-unknown-activity', 'Mock Old Member — Unknown Activity'),
      base('mock-relative-year', 'Mock Joined About a Year Ago', { joinDate: null, joinedText: 'Joined about a year ago', joinDateRaw: 'Joined about a year ago', joinDateConfidence: 'relative', joinDatePrecision: 'relative', joinParserRule: 'facebook_joined_relative_age', membershipAgeMonthsApprox: 12, activity: { posts: 1, comments: 0, reactions: 0 } }),
      base('mock-join-date-unknown', 'Mock Unknown Join Date', { joinDate: null, joinedText: null, joinDateRaw: null, joinDateSource: null, joinDateConfidence: 'unknown', joinDatePrecision: 'unknown', joinParserRule: 'no_join_text_matched', activity: { posts: 5, comments: 5, reactions: 5 } }),
      base('mock-malformed-join-date', 'Mock Malformed Join Date', { joinDate: '2026-02-30', joinedText: 'Joined February 30, 2026', joinDateRaw: 'Joined February 30, 2026', joinDateConfidence: 'malformed', joinDatePrecision: 'malformed', joinParserRule: 'synthetic_malformed_date', activity: { posts: 5, comments: 5, reactions: 5 } }),
      base('mock-approximate-join-date', 'Mock Joined About 5 Months Ago', { joinDate: null, joinedText: 'Joined about 5 months ago', joinDateRaw: 'Joined about 5 months ago', joinDateConfidence: 'relative', joinDatePrecision: 'relative', joinParserRule: 'facebook_joined_relative_age', membershipAgeMonthsApprox: 5, activity: { posts: 5, comments: 5, reactions: 5 } }),
      base('mock-leap-day', 'Mock Leap-Day Member', { joinDate: '2024-02-29', joinedText: 'Joined February 29, 2024', joinDateRaw: 'Joined February 29, 2024', activity: { posts: 0, comments: 0, reactions: 0 } }),
      { key: `${groupKey}::mock:malformed-record`, groupKey, displayName: '', sourceMechanism: 'mock_test_data' }
    ];
  }

  async function loadMockDataCore() {
    for (const member of mockMembers()) {
      if (resetPreparing) break;
      await auditPut('members', member);
    }
    await refreshCounts();
  }
  function loadMockData() { return trackedScannerOperation(loadMockDataCore); }

  async function normalizeStoredMemberSubroutes(groupKey) {
    const members = (await root.db.getAll('members')).filter((item) => item.groupKey === groupKey);
    for (const member of members) {
      const route = root.facebookRules.groupScopedMemberRouteInfo(member.profileUrl);
      const evidence = root.facebookRules.dedupeEvidence(member.evidence || []);
      if (!route) {
        const activityReconState = member.activityReconState || (member.eligibleForActivityReview ? 'AWAITING_ACTIVITY_RECON' : 'NOT_ELIGIBLE');
        if (evidence.length !== (member.evidence || []).length || activityReconState !== member.activityReconState) await auditPut('members', { ...member, evidence, activityReconState });
        continue;
      }
      const canonicalKey = `${groupKey}::group-user:${route.memberKey}`;
      const existing = canonicalKey === member.key ? null : await root.db.get('members', canonicalKey);
      const badSubrouteName = /(?:'s|’s)\s+(?:contributions?|activity|posts?|comments?)$/i.test(member.displayName || '');
      const merged = {
        ...member, ...(existing || {}), key: canonicalKey, memberId: /^\d+$/.test(route.memberKey) ? route.memberKey : (existing?.memberId || member.memberId || null),
        profileUrl: route.canonicalUrl,
        displayName: badSubrouteName && existing?.displayName ? existing.displayName : member.displayName,
        discoveryTimestamp: existing?.discoveryTimestamp || member.discoveryTimestamp,
        evidence: root.facebookRules.dedupeEvidence([...(existing?.evidence || []), ...evidence]),
        activityReconState: existing?.activityReconState || member.activityReconState || (member.eligibleForActivityReview ? 'AWAITING_ACTIVITY_RECON' : 'NOT_ELIGIBLE')
      };
      await auditPut('members', merged);
      if (canonicalKey !== member.key) {
        const classification = await root.db.get('classifications', member.key);
        if (classification && !(await root.db.get('classifications', canonicalKey))) await auditPut('classifications', { ...classification, key: canonicalKey, memberKey: canonicalKey });
        const decision = await root.db.get('manualDecisions', member.key);
        if (decision && !(await root.db.get('manualDecisions', canonicalKey))) await auditPut('manualDecisions', { ...decision, key: canonicalKey, memberKey: canonicalKey });
        await auditDelete('members', member.key);
        await auditDelete('classifications', member.key);
        await auditDelete('manualDecisions', member.key);
      }
    }
  }

  async function init() {
    state.group = root.facebookRules.detectGroup();
    state.settings = await root.db.getSettings();
    discoverySuspendedAfterReset = Boolean(state.settings.lastAuditResetAt);
    state.initialUrl = location.href;
    const groupKey = state.group?.id || state.group?.urlKey;
    await normalizeStoredMemberSubroutes(groupKey);
    const resumable = (await root.db.getAll('scanRuns'))
      .filter((run) => run.groupKey === groupKey && run.status === 'paused')
      .sort((a, b) => String(b.pausedAt || b.startedAt).localeCompare(String(a.pausedAt || a.startedAt)))[0];
    if (resumable) {
      state.runId = resumable.id;
      state.pausedReason = `Resumable scan found from ${resumable.pausedAt || resumable.startedAt}`;
    }
    if (state.settings.testMode) await loadMockData();
    beginPassiveDiscovery();
    await refreshCounts();
  }

  async function writeRun(patch) {
    const previous = state.runId ? await root.db.get('scanRuns', state.runId) : null;
    await auditPut('scanRuns', { ...(previous || {}), ...patch, id: state.runId });
  }

  async function prepareForReset() {
    resetPreparing = true;
    discoverySuspendedAfterReset = true;
    state.running = false;
    if (discoveryTimer) { clearTimeout(discoveryTimer); discoveryTimer = null; }
    discoveryObserver?.disconnect();
    discoveryObserver = null;
    await Promise.all([waitForScannerOperations(), waitForAuditWrites()]);
    emit();
  }

  function resetLocalState(resetAt) {
    resetPreparing = false;
    discoverySuspendedAfterReset = true;
    Object.assign(state, {
      running: false, pausedReason: 'Audit data cleared. Ready for a fresh discovery run.',
      discovered: 0, inspected: 0, eligible: 0, eligibleInspected: 0, grace: 0,
      joinDateUnknown: 0, exempt: 0, classifications: {}, failures: 0, runId: null,
      lastAuditResetAt: resetAt || new Date().toISOString()
    });
    emit();
  }

  root.scanner = { events, state: getState, init, discover, start, pause, refreshCounts, loadMockData, resetLocalState, prepareForReset };
})();
