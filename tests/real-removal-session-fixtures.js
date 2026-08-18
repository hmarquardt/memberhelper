'use strict';

(() => {
  const api=globalThis.MemberAudit.realRemovalSession;
  const now='2026-08-03T12:10:00.000Z';
  const recent='2026-08-03T12:09:00.000Z';
  const stale='2026-08-03T11:59:00.000Z';
  const readyToken={preflightId:'p1',memberKey:'g::m',memberId:'m',groupKey:'g',decisionAt:'2026-08-03T11:55:00.000Z',reconAt:'2026-08-03T11:50:00.000Z',selectedRemovalSemantic:'REMOVE_MEMBER_FROM_GROUP',selectedRemovalLabel:'Remove member',identityVerified:true,membershipVerified:true,preflightCompletedAt:'2026-08-03T12:05:00.000Z',validUntil:'2026-08-03T12:15:00.000Z',destructiveActionStarted:false};
  const session=(extra={})=>api.normalize({id:'real:g::m:1',type:'real_removal_session',memberKey:'g::m',memberId:'m',groupKey:'g',displayName:'Jane Example',status:'ACTIVE',stage:api.STAGES.ACQUIRED,activeLock:true,acquiredAt:recent,updatedAt:recent,heartbeatAt:recent,destructiveActionStarted:false,destructiveClickAttempted:false,...extra},now);
  const safelyReleased=(reason,extra={})=>api.release(api.heartbeat(session(extra),api.STAGES.ABORTED,{status:'REAL_REMOVE_ABORTED'},now),reason,now);
  const cases=[
    ()=>['Persisted schema exposes explicit lifecycle and destructive flags',session().mode==='REAL_REMOVAL'&&session().destructiveActionStarted===false&&session().destructiveClickAttempted===false],
    ()=>['Healthy recent preflight blocks concurrent acquisition',!api.reconcileForAcquisition([session()],now).allowed],
    ()=>{const x=api.reconcileForAcquisition([session({heartbeatAt:stale,updatedAt:stale})],now);return['Stalled preflight beyond TTL auto-releases and next acquisition is allowed',x.allowed&&x.repaired[0]?.releasedAt===now];},
    ()=>['Trigger-discovery exception releases pre-destructive session',safelyReleased('UNEXPECTED_PREFLIGHT_EXCEPTION').releaseReason==='UNEXPECTED_PREFLIGHT_EXCEPTION'],
    ()=>['Identity mismatch releases pre-destructive session',safelyReleased('IDENTITY_MISMATCH').activeLock===false],
    ()=>['Menu not found releases pre-destructive session',safelyReleased('REAL_PREFLIGHT_TRIGGER_NOT_FOUND').status==='RELEASED'],
    ()=>['Menu-open failure releases pre-destructive session',safelyReleased('REAL_PREFLIGHT_MENU_OPEN_FAILED').stage===api.STAGES.RELEASED],
    ()=>['No safe remove control releases pre-destructive session',safelyReleased('REAL_PREFLIGHT_REMOVE_CONTROL_NOT_FOUND').releasedAt===now],
    ()=>['Successful preflight user cancel releases session',safelyReleased('USER_CANCEL').releaseReason==='USER_CANCEL'],
    ()=>['Review modal close releases waiting confirmation session',safelyReleased('USER_CANCELLED_REVIEW_MODAL',{stage:api.STAGES.WAITING_FOR_TYPED_CONFIRMATION}).activeLock===false],
    ()=>['Feature gate disable releases pre-destructive session',safelyReleased('FEATURE_GATE_DISABLED').status==='RELEASED'],
    ()=>['KEEP decision releases pre-destructive session',safelyReleased('DECISION_CHANGED').releaseReason==='DECISION_CHANGED'],
    ()=>['Action-tab close before destructive start releases',safelyReleased('TAB_CLOSED_PRE_DESTRUCTIVE').activeLock===false],
    ()=>{const x=api.markUncertain(session({destructiveActionStarted:true,destructiveClickAttempted:true}),'ACTION_TAB_CLOSED_AFTER_DESTRUCTIVE_START',now);return['Action-tab close after destructive start becomes uncertain and retained',x.status==='REAL_ACTION_STATE_UNCERTAIN'&&x.activeLock===true];},
    ()=>{const x=api.afterActionTabClosed(session({stage:api.STAGES.PREFLIGHT_READY_RESTORED,status:'PREFLIGHT_READY_RESTORED'}),now);return['Missing restored preflight action tab releases safely',x.status==='RELEASED'&&x.releaseReason==='ACTION_TAB_CLOSED'&&x.previousStage===api.STAGES.ABORTED];},
    ()=>{const x=api.afterActionTabClosed(session({destructiveActionStarted:true,destructiveClickAttempted:true}),now);return['Missing post-destructive action tab remains uncertain',x.status==='REAL_ACTION_STATE_UNCERTAIN'&&x.activeLock===true&&x.stopReason==='ACTION_TAB_CLOSED_AFTER_DESTRUCTIVE_START'];},
    ()=>{const x=api.recoverAfterRestart(session(),now,{localValid:true});return['Service-worker restart preserves recent in-progress preflight',x.activeLock===true&&x.stage===api.STAGES.ACQUIRED];},
    ()=>{const x=api.recoverAfterRestart(session({destructiveClickAttempted:true}),now);return['Service-worker restart after destructive attempt remains uncertain',x.status==='REAL_ACTION_STATE_UNCERTAIN'&&x.activeLock===true];},
    ()=>['Stale TTL classification is pre-destructive only',api.classify(session({heartbeatAt:stale,updatedAt:stale}),now).classification===api.CLASSIFICATIONS.STALE_PRE_DESTRUCTIVE],
    ()=>['TTL never clears destructive attempt',api.reconcileForAcquisition([session({heartbeatAt:stale,updatedAt:stale,destructiveClickAttempted:true})],now).blockingSession.classification===api.CLASSIFICATIONS.DESTRUCTIVE_STATE_UNCERTAIN],
    ()=>{const x=api.reconcileForAcquisition([session({status:'COMPLETED'})],now);return['Completed active flag is repaired and released',x.allowed&&x.repaired[0]?.releaseReason==='SESSION_STATE_REPAIR'];},
    ()=>{const x=api.reconcileForAcquisition([session({status:'REAL_REMOVE_ABORTED'})],now);return['Aborted active flag is repaired and released',x.allowed&&x.repaired.length===1];},
    ()=>['Clear stale is allowed only for provably pre-destructive stale session',api.canClearStale(session({heartbeatAt:stale,updatedAt:stale}),now)],
    ()=>['Clear stale is blocked after destructive click may have happened',!api.canClearStale(session({heartbeatAt:stale,destructiveClickAttempted:true}),now)],
    ()=>{let blocked=false;try{api.release(session({destructiveClickAttempted:true}),'FORCE',now)}catch(error){blocked=error.message==='UNCERTAIN_DESTRUCTIVE_SESSION_CANNOT_BE_CLEARED'}return['No generic release can clear uncertain destructive session',blocked];},
    ()=>['Released session permits next acquisition',api.reconcileForAcquisition([safelyReleased('TEST')],now).allowed],
    ()=>{const x=api.heartbeat(session(),api.STAGES.DISCOVERING_TRIGGER,{},now);return['Stage heartbeat updates stage and timestamps',x.stage===api.STAGES.DISCOVERING_TRIGGER&&x.heartbeatAt===now&&x.updatedAt===now];},
    ()=>['Action-start and click-attempt flags remain distinct',api.destructiveMayHaveStarted(session({destructiveActionStarted:true,destructiveClickAttempted:false}))&&session().destructiveClickAttempted===false],
    ()=>['Legacy unverified click-count session normalizes to uncertain',api.classify(session({status:'REAL_REMOVE_UNVERIFIED',destructiveClickCount:1}),now).classification===api.CLASSIFICATIONS.DESTRUCTIVE_STATE_UNCERTAIN],
    ()=>{const x=api.recoverAfterRestart(session({stage:api.STAGES.PREFLIGHT_READY,status:'PREFLIGHT_READY',preflightAuthorization:readyToken,preflightValidUntil:readyToken.validUntil}),now,{localValid:true});return['Successful fresh preflight restores after worker restart',x.stage===api.STAGES.PREFLIGHT_READY_RESTORED&&x.status==='PREFLIGHT_READY_RESTORED'&&x.activeLock];},
    ()=>{const x=api.classify(session({stage:api.STAGES.PREFLIGHT_READY,status:'PREFLIGHT_READY',preflightAuthorization:readyToken,preflightValidUntil:readyToken.validUntil}),now);return['UI disconnect or re-render does not release successful preflight',x.classification===api.CLASSIFICATIONS.ACTIVE_HEALTHY&&x.session.activeLock];},
    ()=>{const expired={...readyToken,validUntil:'2026-08-03T12:09:00.000Z'};const x=api.recoverAfterRestart(session({stage:api.STAGES.PREFLIGHT_READY,status:'PREFLIGHT_READY',preflightAuthorization:expired,preflightValidUntil:expired.validUntil}),now,{localValid:true});return['Expired successful preflight releases with TTL reason',x.releaseReason==='PREFLIGHT_TTL_EXPIRED'&&!x.activeLock];},
    ()=>{const x=api.release(session({stage:api.STAGES.PREFLIGHT_READY}),'EXPLICIT_MODAL_CANCEL',now,'REVIEW_MODAL');return['Explicit cancellation records source and previous stage',x.releaseSource==='REVIEW_MODAL'&&x.previousStage===api.STAGES.PREFLIGHT_READY&&x.releaseAt===now];},
    ()=>{const x=api.recoverAfterRestart(session({stage:api.STAGES.PREFLIGHT_READY,status:'PREFLIGHT_READY',preflightAuthorization:readyToken,preflightValidUntil:readyToken.validUntil}),now,{localValid:false});return['Invalid local state prevents restored authorization',x.releaseReason==='SERVICE_WORKER_RESTART_PRE_DESTRUCTIVE'&&!x.activeLock];}
  ];
  function run(){const results=cases.map((test)=>{try{const [name,passed]=test();return{name,passed:Boolean(passed),failure:passed?null:'Expected session lifecycle assertion failed.'}}catch(error){return{name:'Fixture threw',passed:false,failure:error.message}}});return{passed:results.every((x)=>x.passed),results};}
  globalThis.MemberAuditRealRemovalSessionFixtures={run};
})();
