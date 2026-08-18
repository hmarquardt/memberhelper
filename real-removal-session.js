'use strict';

// Pure lifecycle model shared by the MV3 service worker, content scripts, and
// fixtures. A session is recoverable only while both destructive flags remain
// false. Once a Facebook mutation may have been dispatched, automatic release
// is forbidden until a conclusive terminal result is recorded.
(() => {
  const root = globalThis.MemberAudit = globalThis.MemberAudit || {};
  const PRE_DESTRUCTIVE_SESSION_TTL_MS = 10 * 60 * 1000;
  const PREFLIGHT_TTL_MS = 10 * 60 * 1000;
  const STAGES = Object.freeze({
    ACQUIRED:'ACQUIRED', AUTO_PREFLIGHT:'AUTO_PREFLIGHT', LOCAL_PREFLIGHT:'LOCAL_PREFLIGHT', OPENING_MEMBER:'OPENING_MEMBER',
    WAITING_FOR_ROUTE:'WAITING_FOR_ROUTE', WAITING_FOR_CONTENT_SCRIPT:'WAITING_FOR_CONTENT_SCRIPT',
    WAITING_FOR_MEMBER_PAGE_RENDER:'WAITING_FOR_MEMBER_PAGE_RENDER', WAITING_FOR_DOM_STABILITY:'WAITING_FOR_DOM_STABILITY',
    VERIFYING_IDENTITY:'VERIFYING_IDENTITY', DISCOVERING_TRIGGER:'DISCOVERING_TRIGGER',
    ACTION_TAB_FOCUS_LOST:'ACTION_TAB_FOCUS_LOST', REACQUIRING_ACTION_TAB:'REACQUIRING_ACTION_TAB',
    REVERIFYING_ACTION_ROUTE:'REVERIFYING_ACTION_ROUTE', REDISCOVERING_TRIGGER:'REDISCOVERING_TRIGGER',
    OPENING_MENU:'OPENING_MENU', VERIFYING_MENU:'VERIFYING_MENU',
    DISCOVERING_REMOVE_CONTROL:'DISCOVERING_REMOVE_CONTROL', PREFLIGHT_READY:'PREFLIGHT_READY', PREFLIGHT_READY_RESTORED:'PREFLIGHT_READY_RESTORED',
    ACTION_REVALIDATION:'ACTION_REVALIDATION', FACEBOOK_CONFIRMATION:'FACEBOOK_CONFIRMATION',
    WAITING_FOR_TYPED_CONFIRMATION:'WAITING_FOR_TYPED_CONFIRMATION', REAL_ACTION_STARTED:'REAL_ACTION_STARTED',
    WAITING_FOR_FACEBOOK_CONFIRMATION:'WAITING_FOR_FACEBOOK_CONFIRMATION', VERIFYING_RESULT:'VERIFYING_RESULT',
    COMPLETED:'COMPLETED', UNVERIFIED:'UNVERIFIED', ABORTED:'ABORTED', FAILED:'FAILED', RELEASED:'RELEASED',
    INTERRUPTED_PRE_DESTRUCTIVE:'INTERRUPTED_PRE_DESTRUCTIVE', REAL_ACTION_STATE_UNCERTAIN:'REAL_ACTION_STATE_UNCERTAIN'
  });
  const CLASSIFICATIONS = Object.freeze({
    ACTIVE_HEALTHY:'ACTIVE_HEALTHY', STALE_PRE_DESTRUCTIVE:'STALE_PRE_DESTRUCTIVE',
    COMPLETED_BUT_NOT_RELEASED:'COMPLETED_BUT_NOT_RELEASED', ABORTED_BUT_NOT_RELEASED:'ABORTED_BUT_NOT_RELEASED',
    DESTRUCTIVE_STATE_UNCERTAIN:'DESTRUCTIVE_STATE_UNCERTAIN', RELEASED:'RELEASED'
  });
  // Explicit workflow intent. The persisted intent — not the UI location or a
  // loose flag — decides whether a successful preflight continues into guarded
  // execution. Historical records without an explicit intent map conservatively:
  // only the v1.7.2.x one-click markers (autoExecute / ONE_CLICK_REVIEWED_REMOVE,
  // which were only ever created by an explicit Review REMOVE click) continue;
  // everything else resolves to the inert legacy manual-confirmation mode.
  const INTENTS = Object.freeze({
    EXPLICIT_REVIEW_REMOVE:'EXPLICIT_REVIEW_REMOVE_BUTTON',
    EXPLICIT_REVIEW_REMOVE_BUTTON:'EXPLICIT_REVIEW_REMOVE_BUTTON',
    PREFLIGHT_ONLY:'PREFLIGHT_ONLY',
    SIMULATION:'SIMULATION', DIAGNOSTIC_ONLY:'DIAGNOSTIC_ONLY',
    LEGACY_MANUAL_CONFIRMATION:'LEGACY_MANUAL_CONFIRMATION'
  });
  function normalizeIntent(session = {}) {
    if (Object.values(INTENTS).includes(session.intent)) return session.intent;
    if (session.autoExecute === true || session.interactionMode === 'ONE_CLICK_REVIEWED_REMOVE') return INTENTS.EXPLICIT_REVIEW_REMOVE;
    if (session.interactionMode === 'COMMISSIONING_PREFLIGHT' || session.preflightOnly === true) return INTENTS.PREFLIGHT_ONLY;
    return INTENTS.LEGACY_MANUAL_CONFIRMATION;
  }
  // At REAL_PREFLIGHT_READY_FOR_CONFIRMATION: production continues into
  // action-time revalidation; every other intent stops with zero destructive
  // clicks. REAL_PREFLIGHT_READY_FOR_CONFIRMATION is a terminal state only for
  // non-production intents.
  function readyHandoff(session = {}) {
    return normalizeIntent(session) === INTENTS.EXPLICIT_REVIEW_REMOVE ? 'CONTINUE_TO_ACTION_REVALIDATION' : 'STOP_AT_PREFLIGHT_READY';
  }
  // Advanced/diagnostic tools stay available in every state except while a
  // destructive click may genuinely be in flight and unresolved.
  function canOpenAdvancedTools(session, now = new Date().toISOString()) {
    return classify(session, now).classification !== CLASSIFICATIONS.DESTRUCTIVE_STATE_UNCERTAIN;
  }
  // A fresh explicit human REMOVE click may upgrade/rebind a healthy
  // pre-destructive session (for example a PREFLIGHT_ONLY commissioning
  // session) to the requested production intent. Sessions that may already
  // have sent a destructive click are never replaced or upgraded; released or
  // non-healthy sessions are never resumed.
  function resolveProductionResume(session, requestedIntent, now = new Date().toISOString()) {
    const state = classify(session, now);
    if (state.classification === CLASSIFICATIONS.RELEASED) return { allowed:false, reason:'REAL_REMOVAL_SESSION_RELEASED', session:state.session };
    if (destructiveMayHaveStarted(state.session)) return { allowed:false, reason:'DESTRUCTIVE_STATE_UNCERTAIN', session:state.session };
    if (state.classification !== CLASSIFICATIONS.ACTIVE_HEALTHY) return { allowed:false, reason:'REAL_REMOVAL_SESSION_NOT_RESUMABLE', session:state.session };
    if (!Object.values(INTENTS).includes(requestedIntent)) return { allowed:false, reason:'REAL_REMOVAL_INTENT_REQUIRED', session:state.session };
    const previousIntent = normalizeIntent(state.session);
    return { allowed:true, reason:null, previousIntent, intent:requestedIntent, upgraded:previousIntent !== requestedIntent, session:state.session };
  }
  const CONCLUSIVE = new Set(['REAL_REMOVE_CONFIRMED','MEMBER_ALREADY_ABSENT','COMPLETED']);
  const NON_DESTRUCTIVE_TERMINAL = new Set([
    'REAL_REMOVE_ABORTED','REAL_REMOVE_FAILED','FACEBOOK_SAFETY_STOP','ABORTED','FAILED','COMPLETED','RELEASED',
    'REAL_PREFLIGHT_INVALIDATED','REAL_PREFLIGHT_LOCAL_VALIDATION_FAILED','REAL_PREFLIGHT_TRIGGER_NOT_FOUND',
    'REAL_PREFLIGHT_TRIGGER_AMBIGUOUS','REAL_PREFLIGHT_MENU_OPEN_FAILED','REAL_PREFLIGHT_MENU_CONTEXT_AMBIGUOUS',
    'REAL_PREFLIGHT_REMOVE_CONTROL_NOT_FOUND','REAL_PREFLIGHT_REMOVE_CONTROL_AMBIGUOUS','REAL_PREFLIGHT_UNSAFE_OPTIONS_ONLY',
    'REAL_PREFLIGHT_FACEBOOK_WARNING','REAL_PREFLIGHT_ABORTED'
  ]);
  const iso = (value) => new Date(value).toISOString();
  const time = (value) => { const parsed = Date.parse(value || ''); return Number.isFinite(parsed) ? parsed : 0; };
  const destructiveMayHaveStarted = (session = {}) => session.destructiveActionStarted === true || session.destructiveClickAttempted === true || Boolean(session.destructiveClickDispatchStartedAt);

  function normalize(session = {}, now = new Date().toISOString()) {
    const acquiredAt = session.acquiredAt || session.createdAt || now;
    const updatedAt = session.updatedAt || acquiredAt;
    const legacyDestructiveSignal=Number(session.destructiveClickCount||0)>0||Boolean(session.destructiveClickSentAt||session.destructiveClickDispatchStartedAt)||['REAL_ACTION_STARTED','REAL_REMOVE_UNVERIFIED'].includes(session.status);
    return {
      ...session, sessionId: session.sessionId || session.id || null, mode: 'REAL_REMOVAL',
      intent: normalizeIntent(session),
      stage: session.stage || session.preflightStage || STAGES.ACQUIRED,
      status: session.status || 'ACTIVE', activeLock: session.activeLock !== false && !session.releasedAt,
      acquiredAt, createdAt: session.createdAt || acquiredAt, updatedAt,
      heartbeatAt: session.heartbeatAt || updatedAt,
      destructiveActionStarted: session.destructiveActionStarted === true||legacyDestructiveSignal,
      destructiveClickAttempted: session.destructiveClickAttempted === true||legacyDestructiveSignal,
      destructiveClickSentAt: session.destructiveClickSentAt || null,
      destructiveClickDispatchStartedAt: session.destructiveClickDispatchStartedAt || null,
      destructiveClickDispatchCompletedAt: session.destructiveClickDispatchCompletedAt || null,
      ownerTabId: session.ownerTabId ?? session.controlTabId ?? null,
      ownerWindowId: session.ownerWindowId ?? null,
      actionTabId: session.actionTabId ?? null, actionWindowId: session.actionWindowId ?? null,
      preflightValidUntil: session.preflightValidUntil || session.preflightAuthorization?.validUntil || null,
      releaseReason: session.releaseReason || null, releaseSource: session.releaseSource || null,
      releaseAt: session.releaseAt || session.releasedAt || null, releasedAt: session.releasedAt || session.releaseAt || null,
      previousStage: session.previousStage || null
    };
  }

  function classify(session, now = new Date().toISOString()) {
    const value = normalize(session, now);
    if (value.releasedAt || value.activeLock === false || value.stage === STAGES.RELEASED || value.status === 'RELEASED') return { classification:CLASSIFICATIONS.RELEASED, session:value, stale:false, ageMs:0 };
    const destructive = destructiveMayHaveStarted(value);
    if (destructive) {
      if (CONCLUSIVE.has(value.status)) return { classification:CLASSIFICATIONS.COMPLETED_BUT_NOT_RELEASED, session:value, stale:false, ageMs:0 };
      return { classification:CLASSIFICATIONS.DESTRUCTIVE_STATE_UNCERTAIN, session:value, stale:false, ageMs:Math.max(0,time(now)-time(value.heartbeatAt)) };
    }
    if (CONCLUSIVE.has(value.status) || value.stage === STAGES.COMPLETED) return { classification:CLASSIFICATIONS.COMPLETED_BUT_NOT_RELEASED, session:value, stale:false, ageMs:0 };
    if (NON_DESTRUCTIVE_TERMINAL.has(value.status) || [STAGES.ABORTED,STAGES.FAILED,STAGES.INTERRUPTED_PRE_DESTRUCTIVE].includes(value.stage)) return { classification:CLASSIFICATIONS.ABORTED_BUT_NOT_RELEASED, session:value, stale:false, ageMs:0 };
    const ageMs = Math.max(0,time(now)-time(value.heartbeatAt));
    if ([STAGES.PREFLIGHT_READY,STAGES.PREFLIGHT_READY_RESTORED,STAGES.WAITING_FOR_TYPED_CONFIRMATION].includes(value.stage) && value.preflightValidUntil && time(now) > time(value.preflightValidUntil)) return { classification:CLASSIFICATIONS.STALE_PRE_DESTRUCTIVE, session:value, stale:true, ageMs };
    if (ageMs > PRE_DESTRUCTIVE_SESSION_TTL_MS) return { classification:CLASSIFICATIONS.STALE_PRE_DESTRUCTIVE, session:value, stale:true, ageMs };
    return { classification:CLASSIFICATIONS.ACTIVE_HEALTHY, session:value, stale:false, ageMs };
  }

  function heartbeat(session, stage, updates = {}, now = new Date().toISOString()) {
    const value = normalize(session, now);
    if (value.releasedAt && !destructiveMayHaveStarted(value)) throw new Error('REAL_REMOVAL_SESSION_RELEASED');
    return { ...value, ...updates, stage:stage || value.stage, updatedAt:now, heartbeatAt:now };
  }

  function release(session, reason, now = new Date().toISOString(), source = 'SESSION_LIFECYCLE') {
    const value = normalize(session, now);
    if (destructiveMayHaveStarted(value) && !CONCLUSIVE.has(value.status)) throw new Error('UNCERTAIN_DESTRUCTIVE_SESSION_CANNOT_BE_CLEARED');
    return { ...value, activeLock:false, previousStage:value.stage, stage:STAGES.RELEASED, status:'RELEASED', releaseReason:reason || 'SAFE_PRE_DESTRUCTIVE_RELEASE', releaseSource:source, releaseAt:now, releasedAt:now, updatedAt:now, heartbeatAt:now };
  }

  function markUncertain(session, reason, now = new Date().toISOString()) {
    const value = normalize(session, now);
    return { ...value, activeLock:true, stage:STAGES.REAL_ACTION_STATE_UNCERTAIN, status:'REAL_ACTION_STATE_UNCERTAIN', stopReason:reason || value.stopReason || null, updatedAt:now, heartbeatAt:now };
  }

  function afterActionTabClosed(session, now = new Date().toISOString()) {
    return destructiveMayHaveStarted(session)
      ? markUncertain(session,'ACTION_TAB_CLOSED_AFTER_DESTRUCTIVE_START',now)
      : release(heartbeat(session,STAGES.ABORTED,{status:'REAL_REMOVE_ABORTED',stopReason:'ACTION_TAB_CLOSED'},now),'ACTION_TAB_CLOSED',now,'ACTION_TAB_CLOSED');
  }

  function canClearStale(session, now = new Date().toISOString()) {
    const state = classify(session, now);
    return !destructiveMayHaveStarted(state.session) && [CLASSIFICATIONS.STALE_PRE_DESTRUCTIVE,CLASSIFICATIONS.COMPLETED_BUT_NOT_RELEASED,CLASSIFICATIONS.ABORTED_BUT_NOT_RELEASED].includes(state.classification);
  }

  function reconcileForAcquisition(sessions = [], now = new Date().toISOString()) {
    const repaired=[]; let blockingSession=null;
    for (const raw of sessions) {
      const state=classify(raw,now);
      if (state.classification===CLASSIFICATIONS.STALE_PRE_DESTRUCTIVE) repaired.push(release(state.session,'PREFLIGHT_TTL_EXPIRED',now,'SESSION_ACQUISITION'));
      else if ([CLASSIFICATIONS.COMPLETED_BUT_NOT_RELEASED,CLASSIFICATIONS.ABORTED_BUT_NOT_RELEASED].includes(state.classification)) repaired.push(release(state.session,'SESSION_STATE_REPAIR',now,'SESSION_ACQUISITION'));
      else if ([CLASSIFICATIONS.ACTIVE_HEALTHY,CLASSIFICATIONS.DESTRUCTIVE_STATE_UNCERTAIN].includes(state.classification) && !blockingSession) blockingSession=state;
    }
    return { allowed:!blockingSession, blockingSession, repaired };
  }

  function recoverAfterRestart(session, now = new Date().toISOString(), options = {}) {
    const state=classify(session,now);
    if (state.classification===CLASSIFICATIONS.RELEASED) return state.session;
    if (state.classification===CLASSIFICATIONS.DESTRUCTIVE_STATE_UNCERTAIN) return markUncertain(state.session,'SERVICE_WORKER_RESTART_AFTER_DESTRUCTIVE_START',now);
    if (state.classification===CLASSIFICATIONS.COMPLETED_BUT_NOT_RELEASED || state.classification===CLASSIFICATIONS.ABORTED_BUT_NOT_RELEASED || state.classification===CLASSIFICATIONS.STALE_PRE_DESTRUCTIVE) return release(state.session,state.classification===CLASSIFICATIONS.STALE_PRE_DESTRUCTIVE?'PREFLIGHT_TTL_EXPIRED':'SESSION_STATE_REPAIR',now,'SERVICE_WORKER_RECOVERY');
    if ([STAGES.PREFLIGHT_READY,STAGES.WAITING_FOR_TYPED_CONFIRMATION,STAGES.PREFLIGHT_READY_RESTORED].includes(state.session.stage) && state.session.preflightAuthorization && options.localValid !== false) {
      return heartbeat(state.session,STAGES.PREFLIGHT_READY_RESTORED,{status:'PREFLIGHT_READY_RESTORED',restoredAt:now},now);
    }
    if (state.classification===CLASSIFICATIONS.ACTIVE_HEALTHY && options.localValid !== false) return heartbeat(state.session,state.session.stage,{workerRestoredAt:now},now);
    const interrupted=heartbeat(state.session,STAGES.INTERRUPTED_PRE_DESTRUCTIVE,{status:'INTERRUPTED_PRE_DESTRUCTIVE'},now);
    return release(interrupted,'SERVICE_WORKER_RESTART_PRE_DESTRUCTIVE',now,'SERVICE_WORKER_RECOVERY');
  }

  root.realRemovalSession={PRE_DESTRUCTIVE_SESSION_TTL_MS,PREFLIGHT_TTL_MS,STAGES,CLASSIFICATIONS,NON_DESTRUCTIVE_TERMINAL,INTENTS,normalizeIntent,readyHandoff,canOpenAdvancedTools,resolveProductionResume,normalize,classify,heartbeat,release,markUncertain,afterActionTabClosed,canClearStale,reconcileForAcquisition,recoverAfterRestart,destructiveMayHaveStarted};
})();
