'use strict';

(() => {
  const root = globalThis.MemberAudit = globalThis.MemberAudit || {};
  const SAFETY_MODES = Object.freeze({ DRY: 'DRY_RUN_ONLY', REAL: 'REAL_REMOVAL_ENABLED' });
  const STATES = Object.freeze({ READY: 'REAL_REMOVAL_READY', PREFLIGHT: 'REAL_PREFLIGHT_COMPLETE', CONFIRMATION: 'REAL_CONFIRMATION_OPEN', STARTED: 'REAL_ACTION_STARTED', CONFIRMED: 'REAL_REMOVE_CONFIRMED', UNVERIFIED: 'REAL_REMOVE_UNVERIFIED', FAILED: 'REAL_REMOVE_FAILED', ABORTED: 'REAL_REMOVE_ABORTED', SAFETY_STOP: 'FACEBOOK_SAFETY_STOP', ABSENT: 'MEMBER_ALREADY_ABSENT' });
  const PREFLIGHT_STAGES = Object.freeze({
    LOCAL: 'REAL_PREFLIGHT_LOCAL_VALIDATION', OPENING: 'REAL_PREFLIGHT_OPENING_MEMBER',
    WAIT_ROUTE: 'REAL_PREFLIGHT_WAITING_FOR_ROUTE', WAIT_CONTENT: 'REAL_PREFLIGHT_WAITING_FOR_CONTENT_SCRIPT',
    WAIT_RENDER: 'REAL_PREFLIGHT_WAITING_FOR_MEMBER_PAGE_RENDER', WAIT_DOM: 'REAL_PREFLIGHT_WAITING_FOR_DOM_STABILITY',
    FOCUS_LOST:'ACTION_TAB_FOCUS_LOST', REACQUIRING:'REACQUIRING_ACTION_TAB',
    REVERIFYING_ROUTE:'REVERIFYING_ACTION_ROUTE', REDISCOVERING:'REDISCOVERING_TRIGGER',
    IDENTITY: 'REAL_PREFLIGHT_IDENTITY_VERIFICATION', TRIGGER: 'REAL_PREFLIGHT_TRIGGER_DISCOVERY',
    MENU_OPENING: 'REAL_PREFLIGHT_MENU_OPENING', MENU_VERIFY: 'REAL_PREFLIGHT_MENU_VERIFICATION',
    CONTROL: 'REAL_PREFLIGHT_REMOVE_CONTROL_DISCOVERY', READY: 'REAL_PREFLIGHT_READY_FOR_CONFIRMATION'
  });
  const DENY = /\b(?:ban|block|suspend|mute|report|restrict|decline)\b|\b(?:remove|delete)\s+(?:a\s+|the\s+)?(?:post|comment|content|activity|restriction)\b|\bremove\s+and\s+ban\b/i;
  const WARNING = /captcha|checkpoint|security challenge|temporarily blocked|action blocked|try again later|unusual activity|account warning|restriction warning|two[- ]factor|password/i;
  const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim();

  function realRemovalEnabled(settings = {}) {
    return settings.realRemovalEnabled === true;
  }

  function explicitMemberAbsenceText({ text = '', expectedDisplayName = '', identityVerified = false, displayNameVerified = false } = {}) {
    const rendered = clean(text);
    const bounded = rendered.slice(0, 30000);
    const established = bounded.match(/\b(?:former member|no longer a member|not in (?:this |the )?group|member not found)\b/i);
    if (established) return established[0];
    if (identityVerified !== true || !clean(expectedDisplayName)) return null;
    const escapedName = clean(expectedDisplayName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Search all rendered text only for the exact expected-name phrase. This
    // handles React splitting one visible sentence across nested spans without
    // accepting generic page-wide absence/unavailable wording.
    const removedByAdmin = rendered.match(new RegExp(`\\b${escapedName}\\s+was removed by an admin(?:\\s+on\\s+[A-Za-z]+\\s+\\d{1,2},\\s+\\d{4})?`, 'i'));
    if (removedByAdmin) return removedByAdmin[0];
    if (displayNameVerified !== true) return null;
    const firstName=clean(expectedDisplayName).split(/\s+/)[0] || '';
    if (!firstName || firstName.length < 2) return null;
    const escapedFirstName=firstName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const firstNameRemoval=rendered.match(new RegExp(`\\b${escapedFirstName}\\s+was removed by an admin(?:\\s+on\\s+[A-Za-z]+\\s+\\d{1,2},\\s+\\d{4})?`, 'i'));
    return firstNameRemoval?.[0] || null;
  }

  function selectExplicitMemberAbsenceCandidate(candidates = [], context = {}) {
    for (const candidate of candidates) {
      const text = clean(candidate?.text);
      if (candidate?.elementBacked !== true || candidate?.visible !== true || !text || text.length > 320) continue;
      const match = explicitMemberAbsenceText({ text, ...context });
      if (match) return { text:match, provenance:'VISIBLE_ELEMENT', source:candidate.source || null };
    }
    return null;
  }

  function selectExactVisibleIdentityCandidate(candidates = [], expectedDisplayName = '') {
    const expected=clean(expectedDisplayName).toLocaleLowerCase();
    if (!expected) return null;
    return candidates.find((candidate) => candidate?.elementBacked === true && candidate?.visible === true && clean(candidate.text).toLocaleLowerCase() === expected) || null;
  }

  function bindRenderedProfileRemoval({ renderedText = '', expectedDisplayName = '', routeIdentityVerified = false } = {}) {
    if (routeIdentityVerified !== true) return null;
    const rendered=clean(renderedText);
    const expected=clean(expectedDisplayName);
    const firstName=expected.split(/\s+/)[0] || '';
    if (!rendered || !expected || firstName.length < 2) return null;
    const lower=rendered.toLocaleLowerCase();
    const nameIndex=lower.indexOf(expected.toLocaleLowerCase());
    const phrase=`${firstName} was removed by an admin`.toLocaleLowerCase();
    const removalIndex=lower.indexOf(phrase,nameIndex < 0 ? 0 : nameIndex);
    if (nameIndex < 0 || removalIndex < nameIndex || removalIndex-nameIndex > 320) return null;
    const window=rendered.slice(removalIndex,removalIndex+160);
    const absenceText=explicitMemberAbsenceText({text:window,expectedDisplayName:expected,identityVerified:true,displayNameVerified:true});
    return absenceText ? { absenceText, identityText:expected, distance:removalIndex-nameIndex, provenance:'EXACT_ROUTE_RENDERED_PROFILE_WINDOW' } : null;
  }

  // Commissioning may exercise the complete discovery/preflight path while
  // the durable production gate remains off. This exception is intentionally
  // exact: no other intent can acquire a session with the gate disabled.
  function gateAllowsIntent(settings = {}, intent = null) {
    return realRemovalEnabled(settings) || intent === 'PREFLIGHT_ONLY';
  }

  function enableGate(settings = {}, confirmation, version = '1.7.2.7', now = new Date().toISOString()) {
    if (clean(confirmation) !== 'ENABLE REAL REMOVAL') throw new Error('REAL_REMOVAL_ENABLE_CONFIRMATION_REQUIRED');
    return { ...settings, key: 'global', realRemovalEnabled: true, realRemovalEnabledAt:settings.realRemovalEnabledAt||now, realRemovalAcknowledgedVersion: version, updatedAt: now };
  }

  function disableGate(settings = {}, now = new Date().toISOString()) {
    return { ...settings, key: 'global', realRemovalEnabled: false, realRemovalAcknowledgedVersion: null, updatedAt: now };
  }

  function settingsAfterAuditReset(settings = {}, resetAt = new Date().toISOString()) {
    return { ...settings, key:'global', realRemovalEnabled:settings.realRemovalEnabled === true, lastAuditResetAt:resetAt };
  }

  function evaluateOneClickRemovalIntent({ member = null, decision = null, settings = {}, extensionVersion = '1.7.2.7', targetCount = 1, explicitHumanRemove = false } = {}) {
    const blockingReasons=[];
    if(!realRemovalEnabled(settings,extensionVersion))blockingReasons.push('REAL_REMOVAL_DISABLED');
    if(targetCount!==1)blockingReasons.push('SINGLE_TARGET_REQUIRED');
    if(member?.eligibilityClassification!=='ELIGIBLE'||member?.activityReconState!=='INACTIVE_CANDIDATE')blockingReasons.push('CURRENT_CANDIDATE_REQUIRED');
    const hasDecision=decision?.decision==='WOULD_REMOVE';
    if(!hasDecision&&!explicitHumanRemove)blockingReasons.push('HUMAN_REMOVE_INTENT_REQUIRED');
    return {allowed:blockingReasons.length===0,blockingReasons,requiresDecisionPersist:!hasDecision&&explicitHumanRemove===true,humanIntentSource:hasDecision?'PERSISTED_WOULD_REMOVE':explicitHumanRemove?'EXPLICIT_REMOVE_CLICK':null,targetCount};
  }

  function assessRemovalControl(candidate = {}) {
    const label = clean(candidate.ariaLabel || candidate.label);
    const denylistMatch = DENY.test(label) || DENY.test(clean(candidate.contextDescription));
    const named = label.match(/^remove (.{1,120}) from (?:this )?group$/i);
    const expectedName = clean(candidate.expectedDisplayName);
    const namedMatch = Boolean(named && expectedName && clean(named[1]).toLocaleLowerCase() === expectedName.toLocaleLowerCase());
    const exact = /^remove member$/i.test(label) || /^remove from group$/i.test(label) || namedMatch;
    const contextMatch = candidate.memberIdentityMatch === true && candidate.groupIdentityMatch === true;
    const allowed = !denylistMatch && exact && contextMatch;
    return { ...candidate, controlLabel: label, semanticIntent: allowed ? 'REMOVE_MEMBER_FROM_GROUP' : 'UNSAFE_OR_AMBIGUOUS', allowlistMatch: exact, denylistMatch, allowed, rejectionReason: allowed ? null : denylistMatch ? 'UNSAFE_DESTRUCTIVE_OPTION' : !exact ? 'FACEBOOK_UI_AMBIGUOUS' : 'IDENTITY_MISMATCH' };
  }

  function assessConfirmationDialog(candidate = {}) {
    const text = clean(candidate.text);
    const rawControl = candidate.control || {};
    const label = clean(rawControl.ariaLabel || rawControl.label);
    const dialogClearlyScopesRemoval = /\bremove\b.{0,160}\b(?:member|from (?:this |the )?group)\b/i.test(text);
    const contextQualifiedRemove = /^remove$/i.test(label) && dialogClearlyScopesRemoval &&
      rawControl.memberIdentityMatch === true && rawControl.groupIdentityMatch === true;
    const control = contextQualifiedRemove
      ? { ...rawControl, controlLabel: label, semanticIntent: 'REMOVE_MEMBER_FROM_GROUP', allowlistMatch: true, denylistMatch: false, allowed: true, rejectionReason: null }
      : assessRemovalControl(rawControl);
    const extrasSelected = candidate.destructiveExtrasSelected === true;
    const unsafeText = DENY.test(text);
    return { allowed: control.allowed && !extrasSelected && !unsafeText, control, extrasSelected, unsafeText, rejectionReason: extrasSelected || unsafeText ? 'UNSAFE_DESTRUCTIVE_OPTION' : control.rejectionReason };
  }

  function evaluateLiveMembershipPresence({ identity = {}, memberPage = {}, memberSummary = {}, menuContext = {}, selectedRemovalControl = null } = {}) {
    const evidence = [];
    const exactIdentity = identity.facebookIdentityVerified === true ||
      (identity.expectedGroupKey && identity.expectedMemberId && identity.observedGroupKey === identity.expectedGroupKey && identity.observedMemberId === identity.expectedMemberId);
    const absenceText = clean(memberPage.absenceText || memberPage.text);
    const explicitlyAbsent = memberPage.explicitlyAbsent === true || /\b(?:former member|no longer a member|not in (?:this |the )?group|member not found)\b/i.test(absenceText);
    if (explicitlyAbsent) {
      evidence.push({ type: 'LIVE_EXPLICIT_MEMBER_ABSENCE', text: absenceText.slice(0, 240) || null });
      return { verified: false, status: 'MEMBER_ALREADY_ABSENT', evidence, strongestEvidence: 'LIVE_EXPLICIT_MEMBER_ABSENCE', alreadyAbsent: true };
    }
    const safeControl = selectedRemovalControl?.allowed === true &&
      selectedRemovalControl?.semanticIntent === 'REMOVE_MEMBER_FROM_GROUP' &&
      selectedRemovalControl?.denylistMatch !== true;
    const verifiedMenu = menuContext.verified === true || menuContext.menuContextVerified === true || menuContext.menuOpened === true;
    if (exactIdentity && verifiedMenu && safeControl) {
      evidence.push({
        type: 'LIVE_MEMBER_REMOVAL_CONTROL', label: clean(selectedRemovalControl.label || selectedRemovalControl.controlLabel),
        semanticIntent: selectedRemovalControl.semanticIntent, memberIdentityVerified: true,
        groupIdentityVerified: true, menuContextVerified: true
      });
      return { verified: true, status: 'CURRENT_MEMBER_VERIFIED', evidence, strongestEvidence: 'LIVE_MEMBER_REMOVAL_CONTROL', alreadyAbsent: false };
    }
    if (exactIdentity && memberSummary.currentMemberVerified === true) {
      evidence.push({ type: 'LIVE_MEMBER_SUMMARY', label: clean(memberSummary.label || 'Member summary').slice(0, 240) });
      return { verified: true, status: 'CURRENT_MEMBER_VERIFIED', evidence, strongestEvidence: 'LIVE_MEMBER_SUMMARY', alreadyAbsent: false };
    }
    if (exactIdentity && memberPage.explicitCurrentMemberWording === true) {
      evidence.push({ type: 'LIVE_CURRENT_MEMBERSHIP_WORDING', text: clean(memberPage.currentMemberText).slice(0, 240) });
      return { verified: true, status: 'CURRENT_MEMBER_VERIFIED', evidence, strongestEvidence: 'LIVE_CURRENT_MEMBERSHIP_WORDING', alreadyAbsent: false };
    }
    return { verified: false, status: 'MEMBER_PRESENCE_UNVERIFIED', evidence, strongestEvidence: null, alreadyAbsent: false };
  }

  function buildRealRemovalPreflight({ member, decision, workflow, classification, actions = [], settings = {}, extensionVersion = '1.7.2.7', observedIdentity = {}, facebookMemberPresent = null, membershipPresence = null, deferMembershipPresence = false, warningText = '', targetCount = 1, intent = null } = {}) {
    const local = root.removalWorkflow.buildRemovalPreflight(member, decision, workflow, actions, classification);
    // A completed simulation is intentionally not an idempotency block for a
    // separately gated real action. Real-action history is checked below.
    const blockingReasons = local.blockingReasons.filter((reason) => reason !== 'DUPLICATE_ACTION');
    if (!gateAllowsIntent(settings, intent)) blockingReasons.push('REAL_REMOVAL_DISABLED');
    if (targetCount !== 1) blockingReasons.push('SINGLE_TARGET_REQUIRED');
    const expected = local.identity;
    const facebookGroupVerified = Boolean(expected.expectedGroupKey && observedIdentity.groupKey === expected.expectedGroupKey);
    const facebookIdentityVerified = Boolean(expected.expectedMemberId && observedIdentity.memberId === expected.expectedMemberId && facebookGroupVerified);
    if (!facebookIdentityVerified) blockingReasons.push('IDENTITY_MISMATCH');
    const observedName = clean(observedIdentity.displayName);
    const expectedName = clean(expected.expectedDisplayName);
    if (observedName && expectedName && observedName.toLocaleLowerCase() !== expectedName.toLocaleLowerCase()) blockingReasons.push('IDENTITY_CHANGED');
    const normalizedPresence = membershipPresence || (facebookMemberPresent === true
      ? { verified: true, status: 'CURRENT_MEMBER_VERIFIED', evidence: [], strongestEvidence: 'LEGACY_EXPLICIT_PRESENCE', alreadyAbsent: false }
      : facebookMemberPresent === false
        ? { verified: false, status: 'MEMBER_ALREADY_ABSENT', evidence: [], strongestEvidence: 'LIVE_EXPLICIT_MEMBER_ABSENCE', alreadyAbsent: true }
        : { verified: false, status: 'MEMBER_PRESENCE_UNVERIFIED', evidence: [], strongestEvidence: null, alreadyAbsent: false });
    if (!deferMembershipPresence && normalizedPresence.verified !== true) blockingReasons.push(normalizedPresence.alreadyAbsent ? 'MEMBER_ALREADY_ABSENT' : 'MEMBER_PRESENCE_UNVERIFIED');
    const warningOrChallengeDetected = WARNING.test(clean(warningText));
    if (warningOrChallengeDetected) blockingReasons.push('FACEBOOK_SAFETY_STOP');
    if (actions.some((action) => action.memberKey === member?.key && ['REAL_REMOVE_CONFIRMED', 'REAL_REMOVE_UNVERIFIED'].includes(action.result))) blockingReasons.push('REAL_ACTION_ALREADY_ATTEMPTED');
    if ([STATES.STARTED, STATES.CONFIRMED, STATES.UNVERIFIED].includes(workflow?.removalWorkflowState)) blockingReasons.push('REAL_ACTION_ALREADY_ATTEMPTED');
    return { ...local, allowed: blockingReasons.length === 0, blockingReasons: [...new Set(blockingReasons)], expectedIdentity: expected, observedIdentity, facebookMemberPresent: normalizedPresence.verified ? true : normalizedPresence.alreadyAbsent ? false : null, membershipPresence: normalizedPresence, membershipPresenceDeferred: deferMembershipPresence === true, facebookIdentityVerified, facebookGroupVerified, warningOrChallengeDetected, targetCount, intent, preflightAt: new Date().toISOString(), safetyMode: realRemovalEnabled(settings) ? SAFETY_MODES.REAL : SAFETY_MODES.DRY };
  }

  function buildLivePreflightResult({ localPreflight = null, discovery = null, preflightId = null, member = null, startedAt = null, completedAt = new Date().toISOString() } = {}) {
    const blockingReasons = [...(localPreflight?.blockingReasons || [])];
    let stage = PREFLIGHT_STAGES.LOCAL;
    let result = 'REAL_PREFLIGHT_LOCAL_VALIDATION_FAILED';
    if (blockingReasons.includes('MEMBER_ALREADY_ABSENT')) result = 'MEMBER_ALREADY_ABSENT';
    else if (blockingReasons.includes('MEMBER_PRESENCE_UNVERIFIED')) result = 'MEMBER_PRESENCE_UNVERIFIED';
    if (!blockingReasons.length) {
      const diagnosticResult = discovery?.result;
      if (diagnosticResult === 'DIAGNOSTIC_SAFE_REMOVE_CONTROL_FOUND' && discovery?.selectedCandidate && discovery?.destructiveClickCount === 0) {
        stage = PREFLIGHT_STAGES.READY; result = PREFLIGHT_STAGES.READY;
      } else if (diagnosticResult === 'DIAGNOSTIC_MENU_TRIGGER_NOT_FOUND') { stage = PREFLIGHT_STAGES.TRIGGER; result = 'REAL_PREFLIGHT_TRIGGER_NOT_FOUND'; }
      else if (diagnosticResult === 'DIAGNOSTIC_MENU_TRIGGER_AMBIGUOUS') { stage = PREFLIGHT_STAGES.TRIGGER; result = 'REAL_PREFLIGHT_TRIGGER_AMBIGUOUS'; }
      else if (diagnosticResult === 'DIAGNOSTIC_MENU_OPEN_FAILED') { stage = PREFLIGHT_STAGES.MENU_VERIFY; result = 'REAL_PREFLIGHT_MENU_OPEN_FAILED'; }
      else if (diagnosticResult === 'DIAGNOSTIC_MENU_CONTEXT_AMBIGUOUS') { stage = PREFLIGHT_STAGES.MENU_VERIFY; result = 'REAL_PREFLIGHT_MENU_CONTEXT_AMBIGUOUS'; }
      else if (diagnosticResult === 'DIAGNOSTIC_REMOVE_CONTROL_AMBIGUOUS') { stage = PREFLIGHT_STAGES.CONTROL; result = 'REAL_PREFLIGHT_REMOVE_CONTROL_AMBIGUOUS'; }
      else if (diagnosticResult === 'DIAGNOSTIC_UNSAFE_OPTIONS_ONLY') { stage = PREFLIGHT_STAGES.CONTROL; result = 'REAL_PREFLIGHT_UNSAFE_OPTIONS_ONLY'; }
      else if (diagnosticResult === 'DIAGNOSTIC_FACEBOOK_WARNING') { stage = PREFLIGHT_STAGES.IDENTITY; result = 'REAL_PREFLIGHT_FACEBOOK_WARNING'; }
      else if (diagnosticResult === 'DIAGNOSTIC_ABORTED' && /^ACTION_(?:TAB|WINDOW)_/.test(discovery?.failureReason || '')) { stage = PREFLIGHT_STAGES.REACQUIRING; result = discovery.failureReason; }
      else if (diagnosticResult === 'DIAGNOSTIC_ABORTED' && discovery?.readiness?.failureReason) { stage = discovery.readiness.stage || PREFLIGHT_STAGES.TRIGGER; result = discovery.readiness.failureReason; }
      else if (diagnosticResult === 'DIAGNOSTIC_ABORTED') { stage = PREFLIGHT_STAGES.TRIGGER; result = 'REAL_PREFLIGHT_ABORTED'; }
      else { stage = PREFLIGHT_STAGES.CONTROL; result = 'REAL_PREFLIGHT_REMOVE_CONTROL_NOT_FOUND'; }
    }
    const allowed = result === PREFLIGHT_STAGES.READY;
    return {
      type: 'REAL_REMOVAL_PREFLIGHT', preflightId, memberKey: member?.key || null,
      memberId: member?.memberId || null, groupKey: member?.groupKey || null,
      stage, result, allowed, failureReason: allowed ? null : discovery?.failureReason || blockingReasons.join(', ') || result,
      localValidation: localPreflight ? { allowed: localPreflight.allowed === true, blockingReasons } : null,
      identity: localPreflight ? { expectedGroupKey: localPreflight.expectedIdentity?.expectedGroupKey || null, expectedMemberId: localPreflight.expectedIdentity?.expectedMemberId || null, observedGroupKey: localPreflight.observedIdentity?.groupKey || null, observedMemberId: localPreflight.observedIdentity?.memberId || null, verified: localPreflight.facebookIdentityVerified === true } : null,
      readiness: discovery?.readiness || null, triggerDiscovery: discovery?.triggerDiscovery || null, menuDetection: discovery?.menuDetection || null,
      focusRecovery: discovery?.focusRecovery || null,
      removalControlDiscovery: discovery ? { result: discovery.result, selectedCandidate: discovery.selectedCandidate || null, observedControls: discovery.observedControls || [] } : null,
      selectedRemovalControlLabel: discovery?.selectedCandidate?.label || null,
      membershipPresence: localPreflight?.membershipPresence || null,
      warningOrChallengeDetected: localPreflight?.warningOrChallengeDetected === true,
      neutralMenuClickCount: Number(discovery?.neutralMenuClickCount || 0), destructiveClickCount: 0,
      destructiveClickAttempted: false, startedAt: startedAt || completedAt, completedAt,
      manualDecisionAt: localPreflight?.decisionAt || null, latestReconAt: localPreflight?.latestReconAt || null
    };
  }

  function preflightStillCurrent(record, { member, decision, settings, extensionVersion = '1.7.2.7' } = {}) {
    const reasons = [];
    if (!record?.allowed || record?.result !== PREFLIGHT_STAGES.READY) reasons.push('PREFLIGHT_NOT_READY');
    if (!gateAllowsIntent(settings, record?.intent)) reasons.push('REAL_REMOVAL_DISABLED');
    if (record?.memberKey !== member?.key || String(record?.memberId) !== String(member?.memberId) || String(record?.groupKey) !== String(member?.groupKey)) reasons.push('IDENTITY_CHANGED');
    if (member?.eligibilityClassification !== 'ELIGIBLE' || member?.activityReconState !== 'INACTIVE_CANDIDATE') reasons.push('CLASSIFICATION_CHANGED');
    if (decision?.decision !== 'WOULD_REMOVE') reasons.push('HUMAN_WOULD_REMOVE_REQUIRED');
    if (record?.manualDecisionAt && decision?.decidedAt && record.manualDecisionAt !== decision.decidedAt) reasons.push('STALE_REVIEW');
    const latestReconAt = member?.activityRecon?.completedAt || member?.activityInspection?.completedAt || member?.updatedAt || null;
    if (record?.latestReconAt && latestReconAt && record.latestReconAt !== latestReconAt) reasons.push('STALE_REVIEW');
    return { current: reasons.length === 0, reasons: [...new Set(reasons)] };
  }

  function verificationOutcome({ successText = '', memberPresent = null, removalControlPresent = null, clickSent = false } = {}) {
    const explicit = /removed from (?:the )?group|member removed/i.test(clean(successText));
    const absent = memberPresent === false;
    if (!clickSent && absent) return STATES.ABSENT;
    if (clickSent && (explicit || (absent && removalControlPresent === false))) return STATES.CONFIRMED;
    if (clickSent) return STATES.UNVERIFIED;
    return STATES.FAILED;
  }

  function assertSingleTarget(targets) {
    if (!Array.isArray(targets) || targets.length !== 1) throw new Error('SINGLE_TARGET_REQUIRED');
    return targets[0];
  }

  // Workflow intents. The intent is fixed at the first persisted boundary —
  // the human click — and is never inferred later. A primary Review Queue
  // REMOVE must pass EXPLICIT_REVIEW_REMOVE_BUTTON explicitly; there is no
  // default that could silently produce PREFLIGHT_ONLY.
  const REAL_REMOVAL_INTENTS = Object.freeze({
    EXPLICIT_REVIEW_REMOVE_BUTTON:'EXPLICIT_REVIEW_REMOVE_BUTTON', PREFLIGHT_ONLY:'PREFLIGHT_ONLY',
    SIMULATION:'SIMULATION', DIAGNOSTIC_ONLY:'DIAGNOSTIC_ONLY', LEGACY_MANUAL_CONFIRMATION:'LEGACY_MANUAL_CONFIRMATION'
  });

  function buildRealRemovalSessionRequest({ member = null, profileUrl = null, intent = null, now = new Date().toISOString() } = {}) {
    if (!member?.key) throw new Error('REAL_REMOVAL_MEMBER_REQUIRED');
    if (!Object.values(REAL_REMOVAL_INTENTS).includes(intent)) throw new Error('REAL_REMOVAL_INTENT_REQUIRED');
    const production = intent === REAL_REMOVAL_INTENTS.EXPLICIT_REVIEW_REMOVE_BUTTON;
    return {
      id: `real-removal:${member.key}:${Date.now()}`, type: 'real_removal_session', status: STATES.READY,
      memberKey: member.key, memberId: member.memberId, groupKey: member.groupKey,
      displayName: member.displayName, profileUrl: profileUrl || member.profileUrl || null,
      requestedTargetCount: 1, destructiveClickCount: 0, neutralClickCount: 0,
      intent, autoExecute: production, interactionMode: production ? 'ONE_CLICK_REVIEWED_REMOVE' : 'COMMISSIONING_PREFLIGHT',
      preflightId: `real-preflight:${member.key}:${Date.now()}`,
      preflightStage: PREFLIGHT_STAGES.OPENING,
      createdAt: now, updatedAt: now
    };
  }

  // Facebook's native post-Remove-member confirmation modal. The modal is
  // expected behavior; MemberHelper validates it semantically, verifies every
  // optional unsafe action (ban / content deletion) is OFF, and only then may
  // click exactly one plain removal confirmation. MemberHelper never enables
  // an unsafe optional action.
  const CONFIRMATION_VERDICTS = Object.freeze({
    SAFE_TO_CONFIRM:'SAFE_TO_CONFIRM', UNSAFE_OPTION_SELECTED:'UNSAFE_OPTION_SELECTED',
    UNSAFE_OPTION_STATE_UNKNOWN:'UNSAFE_OPTION_STATE_UNKNOWN',
    AMBIGUOUS_CONFIRMATION:'AMBIGUOUS_CONFIRMATION', NO_SAFE_CONFIRMATION:'NO_SAFE_CONFIRMATION'
  });
  const CONFIRMATION_SOURCES = Object.freeze({
    MEMBERHELPER:'MEMBERHELPER', MANUAL_FACEBOOK_CONFIRMATION_OBSERVED:'MANUAL_FACEBOOK_CONFIRMATION_OBSERVED',
    FACEBOOK_ABSENCE_OBSERVED:'FACEBOOK_ABSENCE_OBSERVED'
  });

  function classifyConfirmationOptionSemantic(label = '') {
    const text = clean(label);
    if (/\b(?:ban|block)\b|prevent (?:from )?rejoin/i.test(text)) return 'BAN_MEMBER';
    if (/\b(?:delete|remove|clear)\b.{0,48}\b(?:posts?|comments?|content|activity|contributions)\b|\b(?:posts?|comments?|content)\b.{0,24}\b(?:deleted|removed)\b/i.test(text)) return 'DELETE_MEMBER_CONTENT';
    return 'NEUTRAL';
  }

  function assessConfirmationOption(option = {}) {
    const label = clean(option.ariaLabel || option.label || option.text);
    const semantic = classifyConfirmationOptionSemantic(label);
    const role = String(option.role || option.type || '').toLocaleLowerCase();
    const toggleable = ['checkbox', 'radio', 'switch', 'toggle'].includes(role) || option.type === 'checkbox' || option.type === 'radio';
    let selected = null;
    if (typeof option.checked === 'boolean') selected = option.checked;
    else if (option.ariaChecked === 'true') selected = true;
    else if (option.ariaChecked === 'false') selected = false;
    else if (option.selected === true) selected = true;
    else if (option.selected === false && toggleable) selected = false;
    const stateKnown = selected !== null;
    // MemberHelper may only turn an unsafe option OFF, and only when the exact
    // control and its current selected state are confidently known. Enabling
    // any unsafe option is impossible by construction.
    const safelyDeselectable = semantic !== 'NEUTRAL' && selected === true && toggleable && option.disabled !== true;
    return { label, semantic, selected, stateKnown, toggleable, disabled: option.disabled === true, safelyDeselectable };
  }

  function evaluateFacebookConfirmationSurface({ text = '', memberName = null, options = [], buttons = [] } = {}) {
    const dialogText = clean(text);
    const expectedName = clean(memberName);
    const memberNamed = Boolean(expectedName && dialogText.toLocaleLowerCase().includes(expectedName.toLocaleLowerCase()));
    const dialogClearlyScopesRemoval = /\bremove\b.{0,160}\b(?:member|from (?:this |the )?group)\b/i.test(dialogText);
    const memberContextVerified = memberNamed || dialogClearlyScopesRemoval;
    const assessedOptions = options.map(assessConfirmationOption);
    const unsafeOptions = assessedOptions.filter((item) => item.semantic !== 'NEUTRAL')
      .map((item) => ({ semantic: item.semantic, label: item.label, present: true, selected: item.selected, stateKnown: item.stateKnown, safelyDeselectable: item.safelyDeselectable }));
    const unsafeSelected = unsafeOptions.filter((item) => item.selected === true);
    const unsafeUnknown = unsafeOptions.filter((item) => item.selected === null);
    const neutralSelected = assessedOptions.filter((item) => item.semantic === 'NEUTRAL' && item.selected === true);
    const allUnsafeOptionsOff = unsafeSelected.length === 0 && unsafeUnknown.length === 0;
    const denyText = DENY.test(dialogText);
    const safeCandidates = buttons.filter((control) => {
      const label = clean(control.ariaLabel || control.label);
      if (!label || DENY.test(label) || denyText) return false;
      const contextQualifiedRemove = /^remove$/i.test(label) && dialogClearlyScopesRemoval;
      const plainConfirm = /^confirm$/i.test(label) && dialogClearlyScopesRemoval && allUnsafeOptionsOff && neutralSelected.length === 0;
      const allowlisted = /^remove member$/i.test(label) || /^remove from group$/i.test(label) ||
        Boolean(expectedName && new RegExp(`^remove ${expectedName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} from (?:this )?group$`, 'i').test(label));
      return contextQualifiedRemove || plainConfirm || allowlisted;
    });
    let verdict;
    if (unsafeSelected.length || neutralSelected.length) verdict = CONFIRMATION_VERDICTS.UNSAFE_OPTION_SELECTED;
    else if (unsafeUnknown.length) verdict = CONFIRMATION_VERDICTS.UNSAFE_OPTION_STATE_UNKNOWN;
    else if (safeCandidates.length > 1) verdict = CONFIRMATION_VERDICTS.AMBIGUOUS_CONFIRMATION;
    else if (safeCandidates.length === 1) verdict = CONFIRMATION_VERDICTS.SAFE_TO_CONFIRM;
    else verdict = CONFIRMATION_VERDICTS.NO_SAFE_CONFIRMATION;
    return {
      memberContextVerified, dialogClearlyScopesRemoval, memberNamed,
      unsafeOptions, allUnsafeOptionsOff,
      deselectableOptions: assessedOptions.filter((item) => item.safelyDeselectable).map((item) => ({ semantic: item.semantic, label: item.label })),
      safeConfirmationControl: verdict === CONFIRMATION_VERDICTS.SAFE_TO_CONFIRM && safeCandidates.length === 1 ? { label: clean(safeCandidates[0].ariaLabel || safeCandidates[0].label), semantic: 'CONFIRM_REMOVE_MEMBER' } : null,
      safeCandidateCount: safeCandidates.length,
      verdict, unsafeText: denyText
    };
  }

  root.realRemoval = { SAFETY_MODES, STATES, PREFLIGHT_STAGES, REAL_REMOVAL_INTENTS, CONFIRMATION_VERDICTS, CONFIRMATION_SOURCES, clean, realRemovalEnabled, explicitMemberAbsenceText, selectExplicitMemberAbsenceCandidate, selectExactVisibleIdentityCandidate, bindRenderedProfileRemoval, gateAllowsIntent, enableGate, disableGate, settingsAfterAuditReset, evaluateOneClickRemovalIntent, buildRealRemovalSessionRequest, assessRemovalControl, assessConfirmationDialog, assessConfirmationOption, classifyConfirmationOptionSemantic, evaluateFacebookConfirmationSurface, evaluateLiveMembershipPresence, buildRealRemovalPreflight, buildLivePreflightResult, preflightStillCurrent, verificationOutcome, assertSingleTarget, WARNING };
})();
