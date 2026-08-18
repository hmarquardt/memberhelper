'use strict';

// The only executable Facebook member-removal path. It is activated solely by
// a persisted, foreground, one-member real_removal_session and never runs in a
// queue. It does not inspect or replay network requests.
(() => {
  const root = globalThis.MemberAudit;
  let activeConfirmationInput=null;
  let activeConfirmationButton=null;
  let activePageSession=null;
  let activeExecuteRemoval=null;
  let autoExecutionInProgress=false;
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const labelOf = (node) => root.realRemoval.clean(node?.getAttribute?.('aria-label') || node?.getAttribute?.('title') || node?.innerText || node?.textContent).slice(0, 240);
  const visible = (node) => Boolean(node && !node.hidden && node.getAttribute('aria-hidden') !== 'true' && getComputedStyle(node).display !== 'none' && getComputedStyle(node).visibility !== 'hidden' && node.getClientRects().length);
  function preflightFailureMessage(result) {
    if (/^ACTION_(?:TAB|WINDOW|PAGE|CONTENT)_/.test(result || '')) return 'Could not regain control of the Facebook member tab. No removal action was performed.';
    if (['MEMBER_ROUTE_TIMEOUT','MEMBER_PAGE_RENDER_TIMEOUT','DOM_STABILITY_TIMEOUT','CONTENT_SCRIPT_READY_TIMEOUT','BRIDGE_READY_TIMEOUT'].includes(result)) return 'Facebook’s member page did not finish loading in time. No removal action was performed.';
    if (['REAL_PREFLIGHT_TRIGGER_NOT_FOUND','TRIGGER_NOT_FOUND_AFTER_READY'].includes(result)) return 'The member page loaded, but MemberHelper could not find the member-actions control. No removal action was performed.';
    if (result === 'REAL_PREFLIGHT_TRIGGER_AMBIGUOUS') return 'MemberHelper found more than one plausible member-actions control and stopped safely. No removal action was performed.';
    return `${result || 'Real-removal preflight failed'}. No removal action was performed.`;
  }

  async function activeSession() {
    const tab = await chrome.runtime.sendMessage({ type: 'GET_TAB_CONTEXT' });
    const sessions = await root.db.getAll('scanRuns');
    return sessions.find((item) => item.type === 'real_removal_session' && item.actionTabId === tab.tabId && root.realRemovalSession.classify(item).classification !== root.realRemovalSession.CLASSIFICATIONS.RELEASED) || null;
  }

  async function saveSession(session, updates) {
    const stage = updates.stage || session.stage || root.realRemovalSession.STAGES.LOCAL_PREFLIGHT;
    const response = await chrome.runtime.sendMessage({ type:'UPDATE_REAL_REMOVAL_SESSION',sessionId:session.id,stage,updates });
    if (!response?.ok) throw new Error(response?.error || 'REAL_REMOVAL_SESSION_UPDATE_FAILED');
    Object.assign(session, updates, { stage, updatedAt:new Date().toISOString(), heartbeatAt:new Date().toISOString() });
  }

  async function releaseSession(session, reason) {
    const response=await chrome.runtime.sendMessage({type:'RELEASE_REAL_REMOVAL_SESSION',sessionId:session.id,reason,releaseSource:'FACEBOOK_ACTION_PAGE'});
    if(!response?.ok)throw new Error(response?.error||'REAL_REMOVAL_SESSION_RELEASE_FAILED');
    Object.assign(session,response.result||{});
    return response.result;
  }

  async function notifyActionResult(session, result, details = {}) {
    await chrome.runtime.sendMessage({type:'FORWARD_REAL_ACTION_RESULT',sessionId:session.id,payload:{memberKey:session.memberKey,memberId:session.memberId,groupKey:session.groupKey,displayName:session.displayName,result,...details,completedAt:new Date().toISOString()}}).catch(()=>null);
  }

  function lifecycleStage(preflightStage) {
    const stages=root.realRemovalSession.STAGES;
    return ({
      REAL_PREFLIGHT_LOCAL_VALIDATION:stages.LOCAL_PREFLIGHT,REAL_PREFLIGHT_OPENING_MEMBER:stages.OPENING_MEMBER,
      REAL_PREFLIGHT_WAITING_FOR_ROUTE:stages.WAITING_FOR_ROUTE,
      REAL_PREFLIGHT_WAITING_FOR_CONTENT_SCRIPT:stages.WAITING_FOR_CONTENT_SCRIPT,
      REAL_PREFLIGHT_WAITING_FOR_MEMBER_PAGE_RENDER:stages.WAITING_FOR_MEMBER_PAGE_RENDER,
      REAL_PREFLIGHT_WAITING_FOR_DOM_STABILITY:stages.WAITING_FOR_DOM_STABILITY,
      ACTION_TAB_FOCUS_LOST:stages.ACTION_TAB_FOCUS_LOST,REACQUIRING_ACTION_TAB:stages.REACQUIRING_ACTION_TAB,
      REVERIFYING_ACTION_ROUTE:stages.REVERIFYING_ACTION_ROUTE,REDISCOVERING_TRIGGER:stages.REDISCOVERING_TRIGGER,
      REAL_PREFLIGHT_IDENTITY_VERIFICATION:stages.VERIFYING_IDENTITY,REAL_PREFLIGHT_TRIGGER_DISCOVERY:stages.DISCOVERING_TRIGGER,
      REAL_PREFLIGHT_MENU_OPENING:stages.OPENING_MENU,REAL_PREFLIGHT_MENU_VERIFICATION:stages.VERIFYING_MENU,
      REAL_PREFLIGHT_REMOVE_CONTROL_DISCOVERY:stages.DISCOVERING_REMOVE_CONTROL,
      REAL_PREFLIGHT_READY_FOR_CONFIRMATION:stages.PREFLIGHT_READY
    })[preflightStage]||stages.LOCAL_PREFLIGHT;
  }

  async function publishPreflight(session, payload) {
    const update = { preflightId: session.preflightId || session.id, memberKey: session.memberKey, ...payload, updatedAt: new Date().toISOString() };
    await saveSession(session, { stage:lifecycleStage(update.stage),preflightStage: update.stage, preflightResult: update.result || null, preflightFailureReason: update.failureReason || null, preflightReadiness:update.readiness||session.preflightReadiness||null });
    await chrome.runtime.sendMessage({ type: 'FORWARD_REAL_PREFLIGHT_UPDATE', sessionId: session.id, payload: update }).catch(() => null);
    return update;
  }

  async function persistLivePreflight(session, context, record) {
    const persisted = { ...record, diagnosticId: record.preflightId, extensionVersion: chrome.runtime.getManifest().version };
    await root.db.put('diagnostics', persisted);
    const preflightValidUntil=record.allowed?new Date(Date.parse(record.completedAt)+root.realRemovalSession.PREFLIGHT_TTL_MS).toISOString():null;
    const preflightAuthorization=record.allowed?{
      preflightId:record.preflightId,memberKey:session.memberKey,memberId:session.memberId,groupKey:session.groupKey,
      decisionAt:record.manualDecisionAt||context.decision?.decidedAt||null,
      reconAt:record.latestReconAt||context.member?.activityRecon?.completedAt||context.member?.activityInspection?.completedAt||context.member?.updatedAt||null,
      selectedRemovalSemantic:'REMOVE_MEMBER_FROM_GROUP',selectedRemovalLabel:record.selectedRemovalControlLabel,
      identityVerified:record.identity?.verified===true,membershipVerified:record.membershipPresence?.verified===true,
      preflightCompletedAt:record.completedAt,validUntil:preflightValidUntil,destructiveActionStarted:false
    }:null;
    await saveSession(session, { preflightId: record.preflightId, preflightStage: record.stage, preflightResult: record.result, preflightFailureReason:record.failureReason||null, preflightCompletedAt: record.completedAt, preflightValidUntil, preflightAuthorization, preflightReadiness:record.readiness||null, triggerDiscovery:record.triggerDiscovery||null, menuDetection:record.menuDetection||null, focusRecovery:record.focusRecovery||null, selectedRemovalControlLabel: record.selectedRemovalControlLabel, neutralClickCount: record.neutralMenuClickCount, destructiveClickCount: 0 });
    return persisted;
  }

  async function persistUnexpectedPreflightFailure(session, error) {
    const completedAt = new Date().toISOString();
    const failureReason = error?.message || session.preflightFailureReason || 'UNEXPECTED_PREFLIGHT_EXCEPTION';
    const record = {
      type:'REAL_REMOVAL_PREFLIGHT', diagnosticId:session.preflightId||session.id,
      preflightId:session.preflightId||session.id, memberKey:session.memberKey,
      memberId:session.memberId, groupKey:session.groupKey, displayName:session.displayName||null,
      stage:session.preflightStage||root.realRemoval.PREFLIGHT_STAGES.TRIGGER,
      result:'REAL_PREFLIGHT_ABORTED', allowed:false, failureReason,
      readiness:session.preflightReadiness||null, triggerDiscovery:session.triggerDiscovery||null,
      focusRecovery:session.focusRecovery||session.actionFocusRecovery||null,
      menuDetection:session.menuDetection||null, removalControlDiscovery:null,
      neutralMenuClickCount:Number(session.neutralClickCount||0), destructiveClickCount:0,
      destructiveClickAttempted:false, startedAt:session.createdAt||session.acquiredAt||completedAt,
      completedAt, extensionVersion:chrome.runtime.getManifest().version
    };
    await root.db.put('diagnostics',record);
    await saveSession(session,{preflightStage:record.stage,preflightResult:record.result,preflightFailureReason:failureReason,preflightReadiness:record.readiness,triggerDiscovery:record.triggerDiscovery});
    return record;
  }

  async function ensureActionTabForeground(session) {
    const response=await chrome.runtime.sendMessage({type:'ENSURE_REAL_REMOVAL_ACTION_TAB_FOREGROUND',sessionId:session.id});
    if(!response?.ok)return{ok:false,failureReason:response?.error||'ACTION_TAB_ACTIVATION_FAILED'};
    return response.result;
  }

  async function ensureActionFocusRecorded(session, phase) {
    const startedAt=new Date().toISOString();
    // Authoritative loss signal: the page must be visible. Keyboard focus may
    // legitimately remain in the extension Review UI; document.hasFocus() is
    // recorded as diagnostics only and never vetoes the action tab.
    const focusWasLost=document.visibilityState!=='visible';
    const result=await ensureActionTabForeground(session);
    const pageState=root.realRemovalFocus.evaluateActionTabState({visibilityState:document.visibilityState,documentHasFocus:document.hasFocus()});
    const stillHidden=result?.ok===true&&pageState.pageVisible!==true;
    const ok=result?.ok===true&&!stillHidden;
    const failureReason=ok?null:stillHidden?root.realRemovalFocus.PAGE_NOT_VISIBLE_REASON:result?.failureReason||'ACTION_TAB_ACTIVATION_FAILED';
    const record={
      wasRequired:result?.wasRequired===true||focusWasLost,attempts:result?.wasRequired===true||focusWasLost?1:0,
      actionTabId:result?.actionTabId??session.actionTabId??null,actionWindowId:result?.actionWindowId??session.actionWindowId??null,
      phase,focusLostAt:focusWasLost?startedAt:null,reacquireStartedAt:focusWasLost?startedAt:null,
      reacquiredAt:result?.reacquiredAt||null,routeReverified:result?.routeReverified===true,
      contentScriptReady:result?.contentScriptReady===true,triggerRediscovered:false,
      tabActive:result?.ok===true,windowFocused:result?.ok===true,windowState:result?.windowState||null,
      pageVisibilityState:pageState.pageVisibilityState,pageVisible:pageState.pageVisible===true,documentHasFocus:pageState.documentHasFocus===true,
      actionable:ok,
      result:ok?'RECOVERED':failureReason,failureReason,completedAt:new Date().toISOString()
    };
    await saveSession(session,{actionFocusRecovery:record}).catch(()=>null);
    return{...result,ok,failureReason,focusRecovery:record};
  }

  async function discoverWithFocusRecovery(session, member, options = {}) {
    return root.realRemovalFocus.discoverWithRecovery({
      actionTabId:session.actionTabId,actionWindowId:session.actionWindowId,
      discover:()=>root.removalControlDiagnosticDom.discoverMemberRemovalSurface({member,...options}),
      ensureForeground:()=>ensureActionTabForeground(session),
      onStage:async(stage,detail={})=>{
        await saveSession(session,{stage:lifecycleStage(stage),preflightStage:stage,focusRecovery:detail.focusRecovery||null});
        await publishPreflight(session,{stage,result:null,focusRecovery:detail.focusRecovery||null});
      }
    });
  }

  async function setSafetyStop(session, reason) {
    const workflow = await root.db.get('removalWorkflows', session.memberKey);
    if (workflow) await root.db.put('removalWorkflows', { ...workflow, removalWorkflowState: root.realRemoval.STATES.SAFETY_STOP, stopReason: reason, safetyMode: root.realRemoval.SAFETY_MODES.REAL, updatedAt: new Date().toISOString() });
    await saveSession(session, { status: root.realRemoval.STATES.SAFETY_STOP, stopReason: reason });
  }

  async function saveWorkflowState(context, state, extra = {}) {
    if (!context.member) return;
    await root.db.put('removalWorkflows', {
      ...(context.workflow || {}), key: context.member.key, memberKey: context.member.key,
      memberId: context.member.memberId, groupKey: context.member.groupKey,
      displayName: context.member.displayName, profileUrl: context.member.profileUrl,
      removalWorkflowState: state, safetyMode: root.realRemoval.SAFETY_MODES.REAL,
      ...extra, updatedAt: new Date().toISOString()
    });
  }

  function warningText() {
    const existing = root.facebookRules.detectInspectionSafetyStop?.();
    if (existing) return existing;
    const text = root.realRemoval.clean(document.body?.innerText).slice(0, 30000);
    const match = text.match(root.realRemoval.WARNING);
    return match?.[0] || '';
  }

  function challengeWarningText() {
    const text = root.realRemoval.clean(document.body?.innerText).slice(0, 30000);
    return text.match(root.realRemoval.WARNING)?.[0] || '';
  }

  async function contextFor(session) {
    const [member, decision, workflow, classification, settings, actions] = await Promise.all([
      root.db.get('members', session.memberKey), root.db.get('manualDecisions', session.memberKey),
      root.db.get('removalWorkflows', session.memberKey), root.db.get('classifications', session.memberKey),
      root.db.getSettings(), root.db.getAll('moderationActions')
    ]);
    const route = root.facebookRules.groupScopedMemberRouteInfo(location.href);
    const warning = warningText();
    const renderedPageText = root.realRemoval.clean(document.body?.innerText);
    const pageText = renderedPageText.slice(0, 30000);
    const expectedName = root.realRemoval.clean(member?.displayName).toLocaleLowerCase();
    const routeIdentityVerified = Boolean(member?.groupKey && member?.memberId && String(route?.groupKey) === String(member.groupKey) && String(route?.memberKey) === String(member.memberId));
    const identityCandidate=root.realRemoval.selectExactVisibleIdentityCandidate(
      [...document.querySelectorAll('h1, h2, [role="heading"], a[href*="/user/"], span')].slice(0,10000).map((node)=>({
        text:node.textContent,elementBacked:true,visible:visible(node),source:node.getAttribute('role')||node.tagName.toLowerCase()
      })),
      member?.displayName
    );
    const observedName = identityCandidate ? root.realRemoval.clean(identityCandidate.text) : null;
    const renderedProfileRemoval=root.realRemoval.bindRenderedProfileRemoval({renderedText:renderedPageText,expectedDisplayName:member?.displayName,routeIdentityVerified});
    const displayNameVerified = Boolean(observedName || renderedProfileRemoval?.identityText);
    const absenceNeedle = `${expectedName} was removed by an admin`;
    const elementAbsence = routeIdentityVerified ? root.realRemoval.selectExplicitMemberAbsenceCandidate(
      [...document.querySelectorAll('[role="main"] [dir="auto"], [role="main"] span, [role="main"] div, body p, body span, body div')]
        .filter((node) => root.realRemoval.clean(node.textContent).toLocaleLowerCase().includes(absenceNeedle))
        .slice(0, 20)
        .map((node) => ({ text:node.innerText || node.textContent, elementBacked:true, visible:visible(node), source:node.getAttribute('role') || node.tagName.toLowerCase() })),
      { expectedDisplayName:member?.displayName, identityVerified:true, displayNameVerified }
    ) : null;
    const absenceText = elementAbsence?.text || renderedProfileRemoval?.absenceText || root.realRemoval.explicitMemberAbsenceText({ text:renderedPageText, expectedDisplayName:member?.displayName, identityVerified:routeIdentityVerified, displayNameVerified });
    const absentText = Boolean(absenceText);
    const observedIdentity = { groupKey: route?.groupKey || null, memberId: route?.memberKey || null, displayName: observedName || renderedProfileRemoval?.identityText || null };
    const identity = {
      expectedGroupKey: member?.groupKey || null, expectedMemberId: member?.memberId || null,
      observedGroupKey: observedIdentity.groupKey, observedMemberId: observedIdentity.memberId,
      facebookIdentityVerified: Boolean(member?.groupKey && member?.memberId && observedIdentity.groupKey === member.groupKey && observedIdentity.memberId === member.memberId)
    };
    const memberSummaryNode = [...document.querySelectorAll('[role="heading"], h1, h2, h3')].filter(visible)
      .find((node) => /\bmember summary\b/i.test(labelOf(node)));
    const membershipPresence = root.realRemoval.evaluateLiveMembershipPresence({
      identity,
      memberPage: { explicitlyAbsent: absentText, absenceText },
      memberSummary: { currentMemberVerified: Boolean(memberSummaryNode && identity.facebookIdentityVerified), label: labelOf(memberSummaryNode) }
    });
    const intent = root.realRemovalSession.normalizeIntent(session);
    const preflight = root.realRemoval.buildRealRemovalPreflight({
      member, decision, workflow, classification, actions, settings, extensionVersion: chrome.runtime.getManifest().version,
      observedIdentity, membershipPresence, deferMembershipPresence: !membershipPresence.verified && !membershipPresence.alreadyAbsent,
      warningText: warning, targetCount: session.requestedTargetCount, intent
    });
    return { member, decision, workflow, classification, settings, actions, route, warning, observedIdentity, identity, membershipPresence, preflight, intent };
  }

  function preflightWithMembershipPresence(context, membershipPresence) {
    return root.realRemoval.buildRealRemovalPreflight({
      member: context.member, decision: context.decision, workflow: context.workflow,
      classification: context.classification, actions: context.actions, settings: context.settings,
      extensionVersion: chrome.runtime.getManifest().version, observedIdentity: context.observedIdentity,
      membershipPresence, warningText: context.warning, targetCount: context.preflight.targetCount, intent: context.intent
    });
  }

  function discoverRemovalMenuControls(member, route, menuRoot = null) {
    const menuRoots = menuRoot ? [menuRoot].filter(visible) : [...document.querySelectorAll('[role="menu"]')].filter(visible);
    const nodes = menuRoots.flatMap((menu) => [...menu.querySelectorAll('[role="menuitem"], button, [role="button"]')]).filter(visible);
    return [...new Set(nodes)].map((node) => {
      const candidate = root.realRemoval.assessRemovalControl({
        node, label: labelOf(node), ariaLabel: node.getAttribute('aria-label') || null,
        role: node.getAttribute('role') || node.tagName.toLowerCase(), contextDescription: 'Visible member-specific action menu',
        expectedDisplayName: member.displayName,
        memberIdentityMatch: route?.memberKey === member.memberId, groupIdentityMatch: route?.groupKey === member.groupKey
      });
      return candidate;
    }).filter((item) => item.controlLabel);
  }

  function discoverRemoveControls(member, route) {
    return discoverRemovalMenuControls(member, route)
      .filter((item) => /remove|ban|block|suspend|mute|delete/i.test(item.controlLabel));
  }

  function dispatchDestructiveClick(node, context = {}) {
    root.removalControlDiagnostic.assertNoDestructiveClick(context);
    if (!node || typeof node.click !== 'function') throw new Error('DESTRUCTIVE_CONTROL_UNAVAILABLE');
    node.click();
  }

  function boundedDiagnostic(item) {
    return { controlLabel: item.controlLabel, role: item.role, ariaLabel: item.ariaLabel, contextDescription: item.contextDescription, memberIdentityMatch: item.memberIdentityMatch, groupIdentityMatch: item.groupIdentityMatch, semanticIntent: item.semanticIntent, allowlistMatch: item.allowlistMatch, denylistMatch: item.denylistMatch, observedAt: new Date().toISOString() };
  }

  function boundedConfirmationDiagnostic(item) {
    return {
      controlLabel: item.control?.controlLabel || null,
      role: item.control?.role || null,
      semanticIntent: item.control?.semanticIntent || 'UNSAFE_OR_AMBIGUOUS',
      allowlistMatch: item.control?.allowlistMatch === true,
      denylistMatch: item.control?.denylistMatch === true || item.unsafeText === true,
      destructiveExtrasSelected: item.extrasSelected === true,
      allowed: item.allowed === true,
      rejectionReason: item.rejectionReason || null,
      observedAt: new Date().toISOString()
    };
  }

  const optionLabelOf = (node) => {
    if (!node) return null;
    const labelledBy = node.getAttribute?.('aria-labelledby');
    if (labelledBy) {
      const labelNode = document.getElementById(labelledBy);
      if (labelNode && root.realRemoval.clean(labelNode.textContent)) return root.realRemoval.clean(labelNode.textContent).slice(0, 240);
    }
    const closestLabel = node.closest?.('label');
    if (closestLabel && root.realRemoval.clean(closestLabel.textContent)) return root.realRemoval.clean(closestLabel.textContent).slice(0, 240);
    const sibling = node.parentElement?.querySelector?.('label, span, div');
    if (sibling && sibling !== node && root.realRemoval.clean(sibling.textContent)) return root.realRemoval.clean(sibling.textContent).slice(0, 240);
    return labelOf(node) || null;
  };

  // Bounded semantic inventory of Facebook's confirmation modal. Only dialogs;
  // only option-like controls and buttons inside them; no raw HTML, no global
  // document scraping.
  function discoverConfirmationSurfaces(member) {
    const dialogs = [...document.querySelectorAll('[role="dialog"], dialog, [aria-modal="true"]')].filter(visible);
    return dialogs.map((dialog) => {
      const optionNodes = [...dialog.querySelectorAll('input[type="checkbox"], input[type="radio"], [role="checkbox"], [role="radio"], [role="switch"]')].filter(visible);
      const options = optionNodes.map((node) => ({
        node, label: optionLabelOf(node), ariaLabel: node.getAttribute?.('aria-label') || null,
        type: node.getAttribute?.('type') || null, role: node.getAttribute?.('role') || null,
        checked: typeof node.checked === 'boolean' ? node.checked : null,
        ariaChecked: node.getAttribute?.('aria-checked') || null,
        disabled: node.disabled === true || node.getAttribute?.('aria-disabled') === 'true'
      }));
      const buttons = [...dialog.querySelectorAll('button, [role="button"]')].filter(visible)
        .map((node) => ({ node, label: labelOf(node), ariaLabel: node.getAttribute('aria-label') || null, role: node.getAttribute('role') || node.tagName.toLowerCase() }));
      return { dialog, text: root.realRemoval.clean(dialog.innerText).slice(0, 4000), options, buttons, memberNamePresent: Boolean(member?.displayName && root.realRemoval.clean(dialog.innerText).toLocaleLowerCase().includes(root.realRemoval.clean(member.displayName).toLocaleLowerCase())) };
    });
  }

  async function waitForConfirmationDialog(timeoutMs = 3500) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const surfaces = discoverConfirmationSurfaces(null);
      if (surfaces.length) return surfaces;
      await wait(150);
    }
    return discoverConfirmationSurfaces(null);
  }

  // Canonical local reconciliation for a member whose removal/absence has been
  // established. The historical member record is retained and enriched — never
  // deleted — so audit history and export remain intact.
  async function reconcileMemberRemoval(session, context, { result, source, actionId = null, at = new Date().toISOString() } = {}) {
    const terminal = result === root.realRemoval.STATES.CONFIRMED ? 'REAL_REMOVE_CONFIRMED' : result === root.realRemoval.STATES.ABSENT ? 'MEMBER_ALREADY_ABSENT' : null;
    if (!terminal) return null;
    const member = context?.member || (session.memberKey ? await root.db.get('members', session.memberKey) : null);
    if (!member) return null;
    const membershipStatus = terminal === 'REAL_REMOVE_CONFIRMED' ? 'REMOVED' : 'ABSENT';
    const workflow = context?.workflow || await root.db.get('removalWorkflows', session.memberKey).catch(() => null);
    const reconciled = {
      ...member,
      membershipStatus, removalStatus: terminal, removedAt: at,
      removedByActionId: actionId || member.removedByActionId || null,
      removedByWorkflowId: workflow?.workflowId || workflow?.id || workflow?.key || member.removedByWorkflowId || null,
      removalConfirmationSource: source || member.removalConfirmationSource || null,
      updatedAt: at
    };
    await root.db.put('members', reconciled);
    if (workflow || session.memberKey) {
      await root.db.put('removalWorkflows', { ...(workflow || {}), key: session.memberKey, memberKey: session.memberKey, removalWorkflowState: terminal, removedAt: at, removalConfirmationSource: source || null, lastActionId: actionId || workflow?.lastActionId || null, updatedAt: at, safetyMode: root.realRemoval.SAFETY_MODES.REAL });
    }
    return { membershipStatusBefore: member.membershipStatus || 'CURRENT', membershipStatusAfter: membershipStatus, removalResult: terminal, reconciliationApplied: true, removedAt: at };
  }

  async function logAction(session, context, result, extras = {}) {
    const at = new Date().toISOString();
    const suppliedDiagnostics = extras.controlDiagnostics;
    const controlDiagnostics = suppliedDiagnostics && !Array.isArray(suppliedDiagnostics) ? suppliedDiagnostics : {
      removalMenu: suppliedDiagnostics || session.controlDiagnostics || [],
      facebookConfirmation: session.facebookConfirmationDiagnostics || session.facebookConfirmationSurface || []
    };
    const action = {
      actionId: `real-remove:${session.memberKey}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
      actionType: 'REMOVE_GROUP_MEMBER', memberKey: session.memberKey, memberId: session.memberId, groupKey: session.groupKey,
      displayName: context.member?.displayName || session.displayName, profileUrl: context.member?.profileUrl || session.profileUrl,
      reviewDecision: context.decision?.decision || null, reviewDecisionAt: context.decision?.decidedAt || null,
      classificationAtAction: context.preflight?.currentClassification || null, eligibilityAtAction: context.member?.eligibilityClassification || null,
      preflightAt: context.preflight?.preflightAt || null, facebookIdentityVerified: context.preflight?.facebookIdentityVerified === true,
      identityVerification: {
        expectedIdentity: context.preflight?.expectedIdentity || null,
        observedIdentity: context.preflight?.observedIdentity || null,
        identityVerified: context.preflight?.facebookIdentityVerified === true,
        verificationReason: context.preflight?.facebookIdentityVerified === true ? 'FACEBOOK_GROUP_AND_MEMBER_ID_MATCH' : 'IDENTITY_MISMATCH'
      },
      membershipPresence: context.membershipPresence || context.preflight?.membershipPresence || null,
      focusRecovery: session.actionFocusRecovery || session.focusRecovery || null,
      confirmationMethod: extras.confirmationMethod || (extras.confirmationAt ? 'TYPED_DISPLAY_NAME' : null), confirmationAt: extras.confirmationAt || null,
      confirmationSource: extras.confirmationSource || null,
      extensionConfirmationClickSent: extras.extensionConfirmationClickSent === true,
      confirmationDeselectionClicks: Number(extras.confirmationDeselectionClicks || 0),
      facebookConfirmation: extras.facebookConfirmation || session.facebookConfirmationSurface || null,
      selectedRemovalControlLabel: context.preflight?.selectedRemovalControlLabel || session.selectedRemovalControlLabel || null,
      controlDiagnostics,
      startedAt: extras.startedAt || at, completedAt: at, result, failureReason: extras.failureReason || null,
      verification: extras.verification || null, extensionVersion: chrome.runtime.getManifest().version,
      safetyMode: root.realRemoval.SAFETY_MODES.REAL
    };
    await root.db.put('moderationActions', action);
    await root.db.put('removalWorkflows', { ...(context.workflow || {}), key: session.memberKey, memberKey: session.memberKey, removalWorkflowState: result, lastActionId: action.actionId, updatedAt: at, safetyMode: root.realRemoval.SAFETY_MODES.REAL });
    let reconciliation = null;
    if ([root.realRemoval.STATES.CONFIRMED,root.realRemoval.STATES.ABSENT].includes(result)) {
      reconciliation = await reconcileMemberRemoval(session, context, { result, source: extras.confirmationSource || null, actionId: action.actionId, at });
      action.reconciliation = reconciliation;
      await root.db.put('moderationActions', action);
      await saveSession(session,{stage:root.realRemovalSession.STAGES.COMPLETED,status:result,actionId:action.actionId,reconciliation});
      await releaseSession(session,'REAL_ACTION_COMPLETED');
    } else if (root.realRemovalSession.destructiveMayHaveStarted(session)) {
      await saveSession(session,{stage:root.realRemovalSession.STAGES.REAL_ACTION_STATE_UNCERTAIN,status:'REAL_ACTION_STATE_UNCERTAIN',actionId:action.actionId,stopReason:result});
    } else await releaseSession(session,result||'REAL_ACTION_ABORTED_PRE_DESTRUCTIVE');
    return action;
  }

  // Resolves a DESTRUCTIVE_STATE_UNCERTAIN session when fresh read-only
  // Facebook evidence explicitly establishes the member is no longer in the
  // group (for example after the moderator completed Facebook's confirmation
  // modal manually). Missing controls alone never resolve uncertainty.
  async function reconcileUncertainSession(session) {
    const startedAt=Date.now();
    let context=null;
    let attempts=0;
    do {
      attempts+=1;
      context=await contextFor(session);
      if(context.membershipPresence?.alreadyAbsent)break;
      if(Date.now()-startedAt>=8000)return null;
      await wait(250);
    } while(true);
    const at = new Date().toISOString();
    const source = root.realRemoval.CONFIRMATION_SOURCES.MANUAL_FACEBOOK_CONFIRMATION_OBSERVED;
    const actions = await root.db.getAll('moderationActions');
    const latestAction = actions.filter((item) => item.memberKey === session.memberKey)
      .sort((a, b) => String(b.completedAt || b.startedAt || '').localeCompare(String(a.completedAt || a.startedAt || '')))[0] || null;
    const reconciliation = await reconcileMemberRemoval(session, context, { result: root.realRemoval.STATES.CONFIRMED, source, actionId: latestAction?.actionId || null, at });
    if (latestAction) {
      await root.db.put('moderationActions', { ...latestAction, postActionReconciliation: { reconciledAt: at, membershipStatusAfter: reconciliation?.membershipStatusAfter || 'REMOVED', removalResult: 'REAL_REMOVE_CONFIRMED', reconciliationSource: source, note: 'Member absence verified after manual Facebook confirmation' } });
    }
    await saveSession(session, { stage: root.realRemovalSession.STAGES.COMPLETED, status: root.realRemoval.STATES.CONFIRMED, actionId: latestAction?.actionId || session.actionId || null, reconciliation, stopReason: null });
    await releaseSession(session, 'RECONCILED_MANUAL_CONFIRMATION_OBSERVED');
    return { result: root.realRemoval.STATES.CONFIRMED, reconciliation, actionId: latestAction?.actionId || null };
  }

  async function reconcileUncertainSessionEntry() {
    const session = activePageSession || await activeSession();
    if (!session) return { reconciled: false, reason: 'REAL_REMOVAL_SESSION_NOT_FOUND' };
    if (root.realRemovalSession.classify(session).classification !== root.realRemovalSession.CLASSIFICATIONS.DESTRUCTIVE_STATE_UNCERTAIN) return { reconciled: false, reason: 'REAL_REMOVAL_SESSION_NOT_UNCERTAIN' };
    const result = await reconcileUncertainSession(session);
    return result ? { reconciled: true, result: result.result, reconciliation: result.reconciliation } : { reconciled: false, reason: 'MEMBER_ABSENCE_NOT_ESTABLISHED' };
  }

  async function mount(session) {
    activePageSession=session;
    const sessionIntents=root.realRemovalSession.INTENTS;
    const intent=root.realRemovalSession.normalizeIntent(session);
    session.intent=intent;
    const isProduction=intent===sessionIntents.EXPLICIT_REVIEW_REMOVE;
    document.getElementById('fbga-panel')?.remove();
    const panel = document.createElement('aside'); panel.id = 'fbga-panel'; panel.className = 'fbga-panel fbga-inspection-panel';
    panel.innerHTML = '<header class="fbga-header"><div><strong>REAL MEMBER REMOVAL</strong><small>ONE MEMBER · FOREGROUND ONLY</small></div></header><div class="fbga-body"><p class="fbga-status" data-real-status>Loading fresh preflight…</p><div data-real-details></div><div class="fbga-actions" data-real-actions></div><p class="fbga-safety">Only exact Remove Member semantics are permitted. Ban, block, suspend, mute, content deletion, and ambiguous controls are blocked.</p></div>';
    document.documentElement.append(panel);
    const status = panel.querySelector('[data-real-status]'), details = panel.querySelector('[data-real-details]'), actionsNode = panel.querySelector('[data-real-actions]');
    let currentContext = null;
    const makeButton = (text, fn, className = '') => { const button = document.createElement('button'); button.type='button'; button.className=`fbga-button ${className}`; button.textContent=text; button.addEventListener('click',()=>Promise.resolve(fn()).catch(async(error)=>{status.textContent=error.message;if(!session.actionId&&root.realRemovalSession.destructiveMayHaveStarted(session)){await logAction(session,currentContext,root.realRemoval.STATES.UNVERIFIED,{failureReason:error.message,controlDiagnostics:session.controlDiagnostics})}else if(!session.actionId){await persistUnexpectedPreflightFailure(session,error).catch(()=>null);await releaseSession(session,'REAL_PREFLIGHT_ABORTED').catch(()=>null);await notifyActionResult(session,'REAL_PREFLIGHT_ABORTED',{failureReason:error.message,stage:session.preflightStage||root.realRemoval.PREFLIGHT_STAGES.TRIGGER,destructiveClickAttempted:false}).catch(()=>null)}})); return button; };
    const panic = makeButton('CANCEL CURRENT REMOVAL', async()=>{await chrome.runtime.sendMessage({type:'CANCEL_CURRENT_REAL_REMOVAL',reason:'Moderator cancelled current removal'});status.textContent='CURRENT REMOVAL CANCELLED. The durable real-removal preference remains enabled.'},'fbga-danger');
    await saveSession(session,{stage:isProduction?root.realRemovalSession.STAGES.AUTO_PREFLIGHT:root.realRemovalSession.STAGES.LOCAL_PREFLIGHT,status:'ACTIVE',intent});
    const context = await contextFor(session);
    currentContext = context;
    details.textContent = `${context.member?.displayName || session.displayName} · Group ${session.groupKey} · Member ${session.memberId}`;
    if(root.realRemovalSession.classify(session).classification===root.realRemovalSession.CLASSIFICATIONS.DESTRUCTIVE_STATE_UNCERTAIN){
      status.textContent='Checking this member’s current Facebook membership…';
      let reconciled=null;
      try{reconciled=await reconcileUncertainSession(session);}catch(_){reconciled=null;}
      if(reconciled){status.textContent=`RECONCILED. ${session.displayName||'Member'} is no longer in the group. The completed removal was recorded and the local audit state updated.`;return;}
      status.textContent='A previous real-removal action may have been sent. Verify this member’s Facebook membership before continuing. Automatic retry and session clearing are blocked.';return;
    }
    actionsNode.append(panic);
    if (session.status === root.realRemoval.STATES.STARTED) {
      const bodyText = root.realRemoval.clean(document.body?.innerText).slice(0, 30000);
      const outcome = root.realRemoval.verificationOutcome({ successText: bodyText, memberPresent: context.preflight.facebookMemberPresent, removalControlPresent: null, clickSent: true });
      const verification = { explicitSuccess: /removed from (?:the )?group|member removed/i.test(bodyText), memberAbsent: context.preflight.facebookMemberPresent === false, removalControlPresent: null, verifiedAt: new Date().toISOString(), resumedAfterNavigation: true };
      await logAction(session, context, outcome, { failureReason: outcome === root.realRemoval.STATES.UNVERIFIED ? 'Action page changed after a destructive click before verification completed' : null, verification });
      status.textContent = outcome === root.realRemoval.STATES.CONFIRMED ? 'REAL REMOVE CONFIRMED.' : 'REAL REMOVE UNVERIFIED. Do not retry automatically; resolve this attempt manually.';
      return;
    }
    if (session.status === root.realRemoval.STATES.CONFIRMATION) {
      const invalidated = { type:'REAL_REMOVAL_PREFLIGHT', preflightId:session.preflightId||session.id, memberKey:session.memberKey, memberId:session.memberId, groupKey:session.groupKey, stage:root.realRemoval.PREFLIGHT_STAGES.MENU_VERIFY, result:'REAL_PREFLIGHT_INVALIDATED', allowed:false, failureReason:'The Facebook action page reloaded after preflight; run a fresh preflight', neutralMenuClickCount:Number(session.neutralClickCount||0), destructiveClickCount:0, destructiveClickAttempted:false, startedAt:session.createdAt, completedAt:new Date().toISOString() };
      await persistLivePreflight(session,context,invalidated);await publishPreflight(session,invalidated);await releaseSession(session,'TAB_NAVIGATION_INVALIDATED');
      status.textContent='Preflight invalidated because the Facebook action page reloaded. Return to Review Removal and run a fresh preflight. No removal action was performed.';
      return;
    }
    if (context.warning) {
      await setSafetyStop(session, context.warning);
      const failed = root.realRemoval.buildLivePreflightResult({ localPreflight: context.preflight, preflightId: session.id, member: context.member, startedAt: session.createdAt });
      failed.result = 'REAL_PREFLIGHT_FACEBOOK_WARNING'; failed.failureReason = context.warning;
      await persistLivePreflight(session, context, failed); await publishPreflight(session, failed);
      await releaseSession(session,'FACEBOOK_WARNING_BEFORE_ACTION');
      status.textContent=`FACEBOOK SAFETY STOP: ${context.warning}`; return;
    }
    if (context.preflight.blockingReasons.length) {
      const failed = root.realRemoval.buildLivePreflightResult({ localPreflight: context.preflight, preflightId: session.id, member: context.member, startedAt: session.createdAt });
      await persistLivePreflight(session, context, failed); await publishPreflight(session, failed);
      await releaseSession(session,context.preflight.blockingReasons[0]||'PREFLIGHT_FAILED');
      status.textContent=`Preflight blocked: ${context.preflight.blockingReasons.join(', ')}. No removal action was performed.`; return;
    }
    await publishPreflight(session, { stage: root.realRemoval.PREFLIGHT_STAGES.IDENTITY, result: null });
    status.textContent='Verifying member identity…';
    const stageMap = {
      TRIGGER_DISCOVERY: root.realRemoval.PREFLIGHT_STAGES.TRIGGER,
      MENU_OPENING: root.realRemoval.PREFLIGHT_STAGES.MENU_OPENING,
      MENU_VERIFICATION: root.realRemoval.PREFLIGHT_STAGES.MENU_VERIFY,
      REMOVE_CONTROL_DISCOVERY: root.realRemoval.PREFLIGHT_STAGES.CONTROL
      ,ACTION_TAB_FOCUS_LOST:root.realRemoval.PREFLIGHT_STAGES.FOCUS_LOST
      ,REACQUIRING_ACTION_TAB:root.realRemoval.PREFLIGHT_STAGES.REACQUIRING
      ,REVERIFYING_ACTION_ROUTE:root.realRemoval.PREFLIGHT_STAGES.REVERIFYING_ROUTE
      ,REDISCOVERING_TRIGGER:root.realRemoval.PREFLIGHT_STAGES.REDISCOVERING
    };
    const stageText = {
      REAL_PREFLIGHT_WAITING_FOR_ROUTE: 'Opening member…',
      REAL_PREFLIGHT_WAITING_FOR_CONTENT_SCRIPT: 'Waiting for Facebook…',
      REAL_PREFLIGHT_WAITING_FOR_MEMBER_PAGE_RENDER: 'Checking member…',
      REAL_PREFLIGHT_WAITING_FOR_DOM_STABILITY: 'Waiting for Facebook…',
      TRIGGER_DISCOVERY: 'Finding member actions…', MENU_OPENING: 'Opening the verified member-actions menu…',
      MENU_VERIFICATION: 'Verifying the member-actions menu…', REMOVE_CONTROL_DISCOVERY: 'Inspecting Facebook removal controls…'
      ,ACTION_TAB_FOCUS_LOST:'Preparing Facebook…',REACQUIRING_ACTION_TAB:'Preparing Facebook…',REVERIFYING_ACTION_ROUTE:'Checking member…',REDISCOVERING_TRIGGER:'Finding member actions…'
    };
    let discovery;
    try {
      discovery = await discoverWithFocusRecovery(session,context.member,{
        neutralMenuClickCount: session.neutralClickCount, navigationStartedAt:session.navigationStartedAt||session.createdAt,
        onStage: async (sharedStage, detail={}) => {
          status.textContent = stageText[sharedStage] || status.textContent;
          const preflightStage=stageMap[sharedStage]||sharedStage;
          await publishPreflight(session, { stage: preflightStage, result: null, readiness:detail.readiness||null });
        }
      });
    } catch (error) {
      discovery = { result: root.removalControlDiagnostic.RESULTS.ABORTED, failureReason: error.message, neutralMenuClickCount: Number(session.neutralClickCount || 0), destructiveClickCount: 0, destructiveClickAttempted: false, observedControls: [] };
    }
    if (discovery.destructiveClickCount !== 0 || discovery.destructiveClickAttempted === true) throw new Error('PREFLIGHT_DESTRUCTIVE_CLICK_FORBIDDEN');
    session.neutralClickCount = discovery.neutralMenuClickCount;
    const membershipPresence = root.realRemoval.evaluateLiveMembershipPresence({
      identity: context.identity,
      memberPage: { explicitlyAbsent: context.membershipPresence?.alreadyAbsent === true },
      memberSummary: context.membershipPresence?.strongestEvidence === 'LIVE_MEMBER_SUMMARY' ? { currentMemberVerified: true, label: 'Member summary' } : {},
      menuContext: { verified: discovery.menuOpened === true && discovery.menuDetection?.menuOpened === true },
      selectedRemovalControl: discovery.selectedCandidate
    });
    const completedPreflight = discovery.result === root.removalControlDiagnostic.RESULTS.SAFE_FOUND
      ? preflightWithMembershipPresence(context, membershipPresence)
      : context.preflight;
    context.preflight = completedPreflight;
    context.membershipPresence = membershipPresence;
    const record = root.realRemoval.buildLivePreflightResult({ localPreflight: completedPreflight, discovery, preflightId: session.id, member: context.member, startedAt: session.createdAt });
    record.membershipPresence = membershipPresence;
    record.manualDecisionAt = context.decision?.decidedAt || null;
    record.latestReconAt = context.member?.activityRecon?.completedAt || context.member?.activityInspection?.completedAt || context.member?.updatedAt || null;
    record.intent = intent;
    record.continuedToExecution = record.allowed === true && isProduction;
    const { runtime, ...persistableDiscovery } = discovery;
    record.readiness = persistableDiscovery.readiness;
    record.triggerDiscovery = persistableDiscovery.triggerDiscovery;
    record.menuDetection = persistableDiscovery.menuDetection;
    record.focusRecovery = persistableDiscovery.focusRecovery;
    await persistLivePreflight(session, context, record); await publishPreflight(session, record);
    if (!record.allowed) {
      const userMessage=preflightFailureMessage(record.result||record.failureReason);
      status.textContent = userMessage;
      if(record.result==='MEMBER_ALREADY_ABSENT'){
        const reconciliation=await reconcileMemberRemoval(session,context,{result:root.realRemoval.STATES.ABSENT,source:root.realRemoval.CONFIRMATION_SOURCES.FACEBOOK_ABSENCE_OBSERVED}).catch(()=>null);
        if(reconciliation)status.textContent=`${context.member?.displayName||'Member'} is already absent from the group. Local audit state reconciled; no destructive action was performed.`;
      }
      await releaseSession(session,record.result||'PREFLIGHT_FAILED');
      await notifyActionResult(session,record.result,{failureReason:record.failureReason||record.result,userMessage,destructiveClickAttempted:false});
      return;
    }
    const safeLabel = record.selectedRemovalControlLabel;
    session.controlDiagnostics = (discovery.observedControls || []).map((item) => ({ ...item, observedAt: new Date().toISOString() }));
    const preflightReadyAt=new Date().toISOString();
    await saveSession(session,{stage:isProduction||intent===sessionIntents.PREFLIGHT_ONLY?root.realRemovalSession.STAGES.PREFLIGHT_READY:root.realRemovalSession.STAGES.WAITING_FOR_TYPED_CONFIRMATION,status:isProduction||intent===sessionIntents.PREFLIGHT_ONLY?'PREFLIGHT_READY':root.realRemoval.STATES.CONFIRMATION,intent,preflightReadyAt,continuedToExecution:record.continuedToExecution,controlDiagnostics:session.controlDiagnostics,membershipPresence});
    await saveWorkflowState(context, root.realRemoval.STATES.CONFIRMATION, { realPreflightAt: record.completedAt, realPreflightId: record.preflightId });
    status.textContent=`REAL REMOVAL PREFLIGHT PASSED. Current membership verified. Safe Facebook control: ${safeLabel}. No removal has occurred yet.`;
    const summary=document.createElement('div');
    summary.innerHTML='<p><strong>Member identity: Verified</strong></p><p><strong>Current membership: Verified</strong></p><p>Member actions menu found</p><p>No Facebook warning detected</p>';
    const controlsDetails=document.createElement('details');const controlsSummary=document.createElement('summary');controlsSummary.textContent='Observed Facebook controls';controlsDetails.append(controlsSummary);
    for(const item of discovery.observedControls||[]){const row=document.createElement('p');row.textContent=`${item.label} — ${item.allowed?'Accepted as group-member removal':`Rejected: ${item.rejectionReason||item.semanticIntent}`}`;controlsDetails.append(row)}
    details.replaceChildren(summary,controlsDetails);
    const fresh=context;
    const executeRemoval=async({typedName=null,requireTypedName=false}={})=>{
        const actionRevalidationStartedAt=new Date().toISOString();
        const initialFocus=await ensureActionFocusRecorded(session,'ACTION_REVALIDATION_START');if(!initialFocus?.ok)throw new Error(initialFocus?.failureReason||'ACTION_TAB_ACTIVATION_FAILED');
        if(requireTypedName&&!root.removalWorkflow.confirmationMatches(typedName,fresh.member.displayName))throw new Error('Typed name does not match');
        await saveSession(session,{stage:root.realRemovalSession.STAGES.ACTION_REVALIDATION,status:'ACTION_REVALIDATION',actionRevalidationStartedAt});
        status.textContent='Checking member and revalidating Facebook controls…';
        const finalContext=await contextFor(session);currentContext=finalContext;if(!finalContext.preflight.allowed)throw new Error(`Preflight changed: ${finalContext.preflight.blockingReasons.join(', ')}`);
        const currentPreflight=root.realRemoval.preflightStillCurrent(record,{member:finalContext.member,decision:finalContext.decision,settings:finalContext.settings,extensionVersion:chrome.runtime.getManifest().version});if(!currentPreflight.current)throw new Error(`Preflight invalidated: ${currentPreflight.reasons.join(', ')}`);
        let liveMenuRoot=initialFocus.wasRequired?null:runtime?.menuRoot;
        let refreshed=liveMenuRoot&&liveMenuRoot.isConnected&&visible(liveMenuRoot)
          ? discoverRemovalMenuControls(finalContext.member,finalContext.route,liveMenuRoot).filter((item)=>item.allowed&&item.controlLabel===safeLabel)
          : [];
        const rediscoverActionControl=async()=>{
          const actionSurface=await discoverWithFocusRecovery(session,finalContext.member,{neutralMenuClickCount:0});
          if(actionSurface.destructiveClickCount!==0||actionSurface.destructiveClickAttempted===true)throw new Error('ACTION_REVALIDATION_DESTRUCTIVE_CLICK_FORBIDDEN');
          if(actionSurface.result!==root.removalControlDiagnostic.RESULTS.SAFE_FOUND||actionSurface.selectedCandidate?.label!==safeLabel)throw new Error('FACEBOOK_UI_AMBIGUOUS');
          liveMenuRoot=actionSurface.runtime?.menuRoot;
          refreshed=liveMenuRoot&&visible(liveMenuRoot)?discoverRemovalMenuControls(finalContext.member,finalContext.route,liveMenuRoot).filter((item)=>item.allowed&&item.controlLabel===safeLabel):[];
          if(refreshed.length!==1)throw new Error('FACEBOOK_UI_AMBIGUOUS');
          await saveSession(session,{actionNeutralMenuClickCount:Number(actionSurface.neutralMenuClickCount||0),actionRevalidationAt:new Date().toISOString(),actionFocusRecovery:actionSurface.focusRecovery||null});
        };
        if(refreshed.length!==1)await rediscoverActionControl();
        const actionPresence=root.realRemoval.evaluateLiveMembershipPresence({identity:finalContext.identity,menuContext:{verified:true},selectedRemovalControl:refreshed[0]});
        finalContext.membershipPresence=actionPresence;finalContext.preflight=preflightWithMembershipPresence(finalContext,actionPresence);
        if(!finalContext.preflight.allowed)throw new Error(`Preflight changed: ${finalContext.preflight.blockingReasons.join(', ')}`);
        const finalFocus=await ensureActionFocusRecorded(session,'BEFORE_REMOVE_MEMBER_CLICK');if(!finalFocus?.ok)throw new Error(finalFocus?.failureReason||'ACTION_TAB_ACTIVATION_FAILED');if(finalFocus.wasRequired){await rediscoverActionControl();finalFocus.focusRecovery.triggerRediscovered=true;await saveSession(session,{actionFocusRecovery:finalFocus.focusRecovery})}
        await saveSession(session,{removeControlValidatedAt:new Date().toISOString()});
        const startedAt=new Date().toISOString(),confirmationAt=startedAt,confirmationMethod=intent===sessionIntents.LEGACY_MANUAL_CONFIRMATION?'TYPED_DISPLAY_NAME':intent;session.destructiveClickCount=(session.destructiveClickCount||0)+1;if(session.destructiveClickCount>2)throw new Error('Destructive click budget exceeded');status.textContent='Removing member…';await saveSession(session,{stage:root.realRemovalSession.STAGES.REAL_ACTION_STARTED,status:root.realRemoval.STATES.STARTED,destructiveClickCount:session.destructiveClickCount,destructiveActionStarted:true,destructiveClickAttempted:true,destructiveClickDispatchStartedAt:startedAt});await saveWorkflowState(finalContext,root.realRemoval.STATES.STARTED,{realActionStartedAt:startedAt});dispatchDestructiveClick(refreshed[0].node,{diagnosticOnly:false,destructiveClickAllowed:true,mode:'REAL_REMOVAL_EXECUTION'});await saveSession(session,{stage:root.realRemovalSession.STAGES.FACEBOOK_CONFIRMATION,destructiveClickSentAt:new Date().toISOString(),destructiveClickDispatchCompletedAt:new Date().toISOString()});await wait(900);
        const postClickFocus=await ensureActionFocusRecorded(session,'AFTER_REMOVE_MEMBER_CLICK');if(!postClickFocus?.ok)throw new Error(postClickFocus?.failureReason||'REAL_ACTION_STATE_UNCERTAIN');
        // Facebook's native confirmation modal is expected behavior. Discover it
        // semantically, verify every optional unsafe action (ban / content
        // deletion) is OFF, then click exactly one plain confirmation. If the
        // moderator completes the modal manually, observe that and let fresh
        // membership evidence decide the terminal outcome.
        const confirmationSources=root.realRemoval.CONFIRMATION_SOURCES;
        const verdicts=root.realRemoval.CONFIRMATION_VERDICTS;
        let confirmationSource=null,extensionConfirmationClickSent=false,confirmationDeselectionClicks=0,confirmationSurface=null;
        const surfaceDiagnostic=(surface,evaluation)=>({dialogFound:true,memberContextVerified:evaluation.memberContextVerified===true,unsafeOptions:evaluation.unsafeOptions,safeConfirmationControl:evaluation.safeConfirmationControl,safeCandidateCount:evaluation.safeCandidateCount,verdict:evaluation.verdict,optionCount:surface.options.length,buttonCount:surface.buttons.length,observedAt:new Date().toISOString()});
        const evaluateCurrent=()=>{const current=discoverConfirmationSurfaces(finalContext.member);if(!current.length)return null;const surface=current[0];const evaluation=root.realRemoval.evaluateFacebookConfirmationSurface({text:surface.text,memberName:finalContext.member.displayName,options:surface.options,buttons:surface.buttons});return{surface,evaluation};};
        const persistSurface=async(state)=>{confirmationSurface=surfaceDiagnostic(state.surface,state.evaluation);session.facebookConfirmationSurface=confirmationSurface;await saveSession(session,{facebookConfirmationSurface:confirmationSurface,confirmationDeselectionClicks});};
        let dialogState=null;
        const initialSurfaces=await waitForConfirmationDialog(3500);
        if(initialSurfaces.length){
          await saveSession(session,{facebookConfirmationFoundAt:new Date().toISOString()});
          dialogState=evaluateCurrent();
        }
        if(dialogState){
          await persistSurface(dialogState);
          while(dialogState&&dialogState.evaluation.verdict===verdicts.UNSAFE_OPTION_SELECTED&&dialogState.evaluation.deselectableOptions.length&&confirmationDeselectionClicks<2){
            const target=dialogState.surface.options.map((option)=>({option,assessed:root.realRemoval.assessConfirmationOption(option)})).find((item)=>item.assessed.safelyDeselectable);
            if(!target||typeof target.option.node?.click!=='function')break;
            target.option.node.click();confirmationDeselectionClicks+=1;
            await wait(300);
            dialogState=evaluateCurrent();
            if(dialogState)await persistSurface(dialogState);
          }
          const liveWarning=challengeWarningText();
          if(liveWarning){await setSafetyStop(session,liveWarning);await logAction(session,finalContext,root.realRemoval.STATES.SAFETY_STOP,{startedAt,confirmationAt,confirmationMethod,failureReason:liveWarning,controlDiagnostics:session.controlDiagnostics,facebookConfirmation:confirmationSurface,confirmationDeselectionClicks});throw new Error(`FACEBOOK SAFETY STOP: ${liveWarning}`);}
          const gateSettings=await root.db.getSettings();
          if(!root.realRemoval.realRemovalEnabled(gateSettings,chrome.runtime.getManifest().version)){await logAction(session,finalContext,root.realRemoval.STATES.ABORTED,{startedAt,confirmationAt,confirmationMethod,failureReason:'REAL_REMOVAL_DISABLED',controlDiagnostics:session.controlDiagnostics,facebookConfirmation:confirmationSurface,confirmationDeselectionClicks});throw new Error('Real removal was stopped before Facebook confirmation');}
          if(!dialogState){
            confirmationSource=confirmationSources.MANUAL_FACEBOOK_CONFIRMATION_OBSERVED;
            await saveSession(session,{confirmationSource,extensionConfirmationClickSent:false});
          } else if(dialogState.evaluation.verdict===verdicts.SAFE_TO_CONFIRM){
            const confirmationFocus=await ensureActionFocusRecorded(session,'BEFORE_FACEBOOK_CONFIRMATION_CLICK');if(!confirmationFocus?.ok)throw new Error(confirmationFocus?.failureReason||'REAL_ACTION_STATE_UNCERTAIN');
            const revalidated=evaluateCurrent();
            if(revalidated&&revalidated.evaluation.verdict===verdicts.SAFE_TO_CONFIRM){
              const safeLabelTarget=revalidated.evaluation.safeConfirmationControl?.label;
              const safeButton=revalidated.surface.buttons.find((item)=>root.realRemoval.clean(item.ariaLabel||item.label)===safeLabelTarget);
              if(!safeLabelTarget||!safeButton)throw new Error('FACEBOOK_CONFIRMATION_CHANGED');
              session.destructiveClickCount+=1;if(session.destructiveClickCount>2)throw new Error('Destructive click budget exceeded');
              await persistSurface(revalidated);
              await saveSession(session,{stage:root.realRemovalSession.STAGES.FACEBOOK_CONFIRMATION,destructiveClickCount:session.destructiveClickCount});
              dispatchDestructiveClick(safeButton.node,{diagnosticOnly:false,destructiveClickAllowed:true,mode:'REAL_REMOVAL_EXECUTION'});
              extensionConfirmationClickSent=true;confirmationSource=confirmationSources.MEMBERHELPER;
              await saveSession(session,{facebookConfirmationClickedAt:new Date().toISOString(),extensionConfirmationClickSent:true,confirmationSource,destructiveClickDispatchCompletedAt:new Date().toISOString()});
            } else if(!revalidated){
              confirmationSource=confirmationSources.MANUAL_FACEBOOK_CONFIRMATION_OBSERVED;
              await saveSession(session,{confirmationSource,extensionConfirmationClickSent:false});
            } else {
              await persistSurface(revalidated);
              await logAction(session,finalContext,root.realRemoval.STATES.ABORTED,{startedAt,confirmationAt,confirmationMethod,failureReason:'FACEBOOK_CONFIRMATION_CHANGED',controlDiagnostics:session.controlDiagnostics,facebookConfirmation:confirmationSurface,confirmationDeselectionClicks});
              throw new Error('Facebook confirmation changed before the confirmation click');
            }
          } else {
            const failureReason=dialogState.evaluation.verdict===verdicts.UNSAFE_OPTION_SELECTED?'FACEBOOK_CONFIRMATION_UNSAFE_OPTION_SELECTED'
              :dialogState.evaluation.verdict===verdicts.UNSAFE_OPTION_STATE_UNKNOWN?'FACEBOOK_CONFIRMATION_UNSAFE_OPTION_STATE_UNKNOWN'
              :dialogState.evaluation.verdict===verdicts.AMBIGUOUS_CONFIRMATION?'FACEBOOK_CONFIRMATION_AMBIGUOUS'
              :'FACEBOOK_CONFIRMATION_NOT_FOUND';
            await logAction(session,finalContext,root.realRemoval.STATES.ABORTED,{startedAt,confirmationAt,confirmationMethod,failureReason,controlDiagnostics:session.controlDiagnostics,facebookConfirmation:confirmationSurface,confirmationDeselectionClicks});
            throw new Error(`Facebook confirmation blocked: ${failureReason}`);
          }
        }
        status.textContent='Verifying removal…';await saveSession(session,{stage:root.realRemovalSession.STAGES.VERIFYING_RESULT,verificationStartedAt:new Date().toISOString()});await wait(1500);
        const bodyText=root.realRemoval.clean(document.body.innerText).slice(0,30000);
        const absent=/(?:is not|isn't|no longer) a member|member removed|former member/i.test(bodyText);
        const remaining=discoverRemoveControls(finalContext.member,finalContext.route).some((item)=>item.allowed);
        const outcome=root.realRemoval.verificationOutcome({successText:bodyText,memberPresent:absent?false:null,removalControlPresent:remaining,clickSent:true});
        if(outcome===root.realRemoval.STATES.CONFIRMED&&!confirmationSource)confirmationSource=extensionConfirmationClickSent?confirmationSources.MEMBERHELPER:confirmationSources.MANUAL_FACEBOOK_CONFIRMATION_OBSERVED;
        const verification={explicitSuccess:/removed from (?:the )?group|member removed/i.test(bodyText),memberAbsent:absent,removalControlPresent:remaining,confirmationSource,extensionConfirmationClickSent,verifiedAt:new Date().toISOString()};
        await logAction(session,finalContext,outcome,{startedAt,confirmationAt,confirmationMethod,controlDiagnostics:session.controlDiagnostics,verification,confirmationSource,extensionConfirmationClickSent,confirmationDeselectionClicks,facebookConfirmation:confirmationSurface});
        status.textContent=outcome===root.realRemoval.STATES.CONFIRMED?`MEMBER REMOVED. ${finalContext.member.displayName} was removed from the Facebook group. Facebook action verified.`:outcome===root.realRemoval.STATES.ABSENT?`${finalContext.member.displayName} is already absent from the group. Local state reconciled.`:'Removal could not be verified. No automatic retry will be attempted.';
        await notifyActionResult(session,outcome,{verification,destructiveClickAttempted:true});
        if([root.realRemoval.STATES.CONFIRMED,root.realRemoval.STATES.ABSENT].includes(outcome))actionsNode.prepend(makeButton('DONE',()=>panel.remove(),'fbga-subtle'));
    };
    activeExecuteRemoval=executeRemoval;
    if(isProduction){
      // EXPLICIT_REVIEW_REMOVE_BUTTON: the Review Queue REMOVE click is the
      // human confirmation. REAL_PREFLIGHT_READY_FOR_CONFIRMATION is only an
      // internal milestone here — continue straight into guarded execution.
      status.textContent='Preflight passed. Continuing the reviewed one-click removal…';
      autoExecutionInProgress=true;try{await executeRemoval();}catch(error){if(root.realRemovalSession.destructiveMayHaveStarted(session)&&!session.actionId&&currentContext)await logAction(session,currentContext,root.realRemoval.STATES.UNVERIFIED,{failureReason:error.message,controlDiagnostics:session.controlDiagnostics});throw error;}finally{autoExecutionInProgress=false;}
      return;
    }
    if(intent===sessionIntents.PREFLIGHT_ONLY){
      // Advanced commissioning: stopping at REAL_PREFLIGHT_READY_FOR_CONFIRMATION
      // is the intended terminal state. Zero destructive clicks, no typed name.
      status.textContent=`REAL REMOVAL PREFLIGHT PASSED (preflight only). Current membership verified. Safe Facebook control: ${safeLabel}. No removal action was performed.`;
      return;
    }
    // LEGACY_MANUAL_CONFIRMATION: historical commissioning sessions only. The
    // typed-name mechanism never gates the production one-click flow.
    const label=document.createElement('label');label.className='fbga-confirm-label';label.textContent=`Type “${fresh.member.displayName}” to confirm`;
    const input=document.createElement('input');input.autocomplete='off';activeConfirmationInput=input;label.append(input);panel.querySelector('.fbga-body').insertBefore(label,actionsNode);
    const remove=makeButton('REMOVE MEMBER FROM FACEBOOK\nTHIS IS A REAL ACTION',async()=>{remove.disabled=true;await executeRemoval({typedName:input.value,requireTypedName:true});remove.remove();input.disabled=true;},'fbga-danger');
    activeConfirmationButton=remove;remove.disabled=true;input.addEventListener('input',()=>{remove.disabled=!root.removalWorkflow.confirmationMatches(input.value,fresh.member.displayName)});actionsNode.prepend(remove);input.focus();
  }

  async function reconcileUncertainSessionEntry(){
    const session=activePageSession||await activeSession();
    if(!session)return{reconciled:false,reason:'REAL_REMOVAL_SESSION_NOT_FOUND'};
    if(root.realRemovalSession.classify(session).classification!==root.realRemovalSession.CLASSIFICATIONS.DESTRUCTIVE_STATE_UNCERTAIN)return{reconciled:false,reason:'REAL_REMOVAL_SESSION_NOT_UNCERTAIN'};
    const result=await reconcileUncertainSession(session);
    return result?{reconciled:true,result:result.result}:{reconciled:false,reason:'MEMBERSHIP_ABSENCE_NOT_ESTABLISHED'};
  }

  async function initActionPage() { const session=await activeSession();if(!session)return false;try{await mount(session)}catch(error){const destructive=root.realRemovalSession.destructiveMayHaveStarted(session);if(destructive){await saveSession(session,{stage:root.realRemovalSession.STAGES.REAL_ACTION_STATE_UNCERTAIN,status:'REAL_ACTION_STATE_UNCERTAIN',stopReason:error.message}).catch(()=>null)}else{await persistUnexpectedPreflightFailure(session,error).catch(()=>null);await releaseSession(session,'REAL_PREFLIGHT_ABORTED').catch(()=>null)}await notifyActionResult(session,destructive?root.realRemoval.STATES.UNVERIFIED:'REAL_PREFLIGHT_ABORTED',{failureReason:error.message,stage:session.preflightStage||root.realRemoval.PREFLIGHT_STAGES.TRIGGER,destructiveClickAttempted:destructive}).catch(()=>null);throw error}return true; }
  async function stopActiveSession(reason = 'Real removal stopped') { const session=await activeSession();if(!session)return false;if(root.realRemovalSession.destructiveMayHaveStarted(session))await saveSession(session,{stage:root.realRemovalSession.STAGES.REAL_ACTION_STATE_UNCERTAIN,status:'REAL_ACTION_STATE_UNCERTAIN',stopReason:reason});else await releaseSession(session,reason);return true; }
  async function resumeOneClick(){const session=activePageSession||await activeSession();if(!session)return false;if(root.realRemovalSession.normalizeIntent(session)!==root.realRemovalSession.INTENTS.EXPLICIT_REVIEW_REMOVE)return false;session.autoExecute=true;session.intent=root.realRemovalSession.INTENTS.EXPLICIT_REVIEW_REMOVE;if(autoExecutionInProgress)return true;if(activeExecuteRemoval){autoExecutionInProgress=true;try{await activeExecuteRemoval();}finally{autoExecutionInProgress=false;}return true;}
    // An in-flight mount shares activePageSession and will continue by intent
    // at the preflight-ready handoff. Without a live mount there is nothing to
    // resume; returning false lets the worker reload the action tab instead of
    // silently stalling at the ready state.
    return Boolean(activePageSession);}
  function handleSessionReleased(payload={}){if(activeConfirmationInput){activeConfirmationInput.value='';activeConfirmationInput.disabled=true}if(activeConfirmationButton)activeConfirmationButton.disabled=true;const status=document.querySelector('[data-real-status]');if(status)status.textContent=`Real-removal session released: ${payload.releaseReason||'reason unavailable'}${payload.previousStage?` (from ${payload.previousStage})`:''}.`;}
  root.realRemovalDom={initActionPage,discoverRemoveControls,discoverRemovalMenuControls,dispatchDestructiveClick,stopActiveSession,resumeOneClick,reconcileUncertainSession,reconcileUncertainSessionEntry,handleSessionReleased};
})();
