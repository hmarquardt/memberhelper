'use strict';

// v1.7.2.5 execution-handoff fixtures. A successful guarded preflight initiated
// by EXPLICIT_REVIEW_REMOVE_BUTTON continues automatically into action-time
// revalidation; PREFLIGHT_ONLY and legacy/historical records stop safely.
(() => {
  const api=globalThis.MemberAudit.realRemovalSession;
  const real=globalThis.MemberAudit.realRemoval;
  const now='2026-08-04T12:10:00.000Z';
  const readySession=(extra={})=>({id:'s1',sessionId:'s1',type:'real_removal_session',memberKey:'g::m',memberId:'m',groupKey:'g',displayName:'Jane Example',stage:api.STAGES.PREFLIGHT_READY,status:'PREFLIGHT_READY',preflightAuthorization:{validUntil:'2026-08-04T12:15:00.000Z'},preflightValidUntil:'2026-08-04T12:15:00.000Z',heartbeatAt:'2026-08-04T12:09:00.000Z',acquiredAt:'2026-08-04T12:05:00.000Z',createdAt:'2026-08-04T12:05:00.000Z',updatedAt:'2026-08-04T12:09:00.000Z',destructiveActionStarted:false,destructiveClickAttempted:false,...extra});
  const cases=[
    ()=>['Explicit intent constants exist for all workflow modes',['EXPLICIT_REVIEW_REMOVE_BUTTON','PREFLIGHT_ONLY','SIMULATION','DIAGNOSTIC_ONLY','LEGACY_MANUAL_CONFIRMATION'].every((value)=>Object.values(api.INTENTS).includes(value))],
    ()=>['Production REMOVE intent continues after preflight ready',api.readyHandoff(readySession({intent:'EXPLICIT_REVIEW_REMOVE_BUTTON'}))==='CONTINUE_TO_ACTION_REVALIDATION'],
    ()=>['Legacy one-click markers still map to production intent',api.normalizeIntent({autoExecute:true})==='EXPLICIT_REVIEW_REMOVE_BUTTON'&&api.normalizeIntent({interactionMode:'ONE_CLICK_REVIEWED_REMOVE'})==='EXPLICIT_REVIEW_REMOVE_BUTTON'],
    ()=>['Preflight-only intent stops at ready with zero continuation',api.readyHandoff(readySession({intent:'PREFLIGHT_ONLY'}))==='STOP_AT_PREFLIGHT_READY'],
    ()=>['Commissioning interaction mode maps to preflight-only',api.readyHandoff(readySession({interactionMode:'COMMISSIONING_PREFLIGHT'}))==='STOP_AT_PREFLIGHT_READY'],
    ()=>['Explicit intent field is authoritative over loose flags',api.normalizeIntent({intent:'PREFLIGHT_ONLY',autoExecute:true,interactionMode:'ONE_CLICK_REVIEWED_REMOVE'})==='PREFLIGHT_ONLY'],
    ()=>['Historical ready record without intent never auto-executes',api.readyHandoff(readySession())==='STOP_AT_PREFLIGHT_READY'&&api.normalizeIntent({})==='LEGACY_MANUAL_CONFIRMATION'],
    ()=>['Normalize persists the resolved intent on the session record',api.normalize(readySession({intent:'EXPLICIT_REVIEW_REMOVE_BUTTON'}),now).intent==='EXPLICIT_REVIEW_REMOVE_BUTTON'&&api.normalize(readySession(),now).intent==='LEGACY_MANUAL_CONFIRMATION'],
    ()=>{const restored=api.recoverAfterRestart(readySession({intent:'EXPLICIT_REVIEW_REMOVE_BUTTON'}),now,{localValid:true});return['Worker restart restores production intent and still continues',restored.stage===api.STAGES.PREFLIGHT_READY_RESTORED&&api.readyHandoff(restored)==='CONTINUE_TO_ACTION_REVALIDATION'];},
    ()=>{const restored=api.recoverAfterRestart(readySession({intent:'PREFLIGHT_ONLY'}),now,{localValid:true});return['Worker restart restores preflight-only intent and remains stopped',restored.stage===api.STAGES.PREFLIGHT_READY_RESTORED&&api.readyHandoff(restored)==='STOP_AT_PREFLIGHT_READY'];},
    ()=>{const restored=api.recoverAfterRestart(readySession(),now,{localValid:true});return['Worker restart never upgrades a historical ready record into execution',api.readyHandoff(restored)==='STOP_AT_PREFLIGHT_READY'];},
    ()=>{const uncertain=api.recoverAfterRestart(readySession({intent:'EXPLICIT_REVIEW_REMOVE_BUTTON',destructiveActionStarted:true,destructiveClickAttempted:true}),now,{localValid:true});return['Worker restart after destructive start stays uncertain, never resumes execution',uncertain.stage===api.STAGES.REAL_ACTION_STATE_UNCERTAIN];},
    ()=>{const reconciliation=api.reconcileForAcquisition([readySession({intent:'EXPLICIT_REVIEW_REMOVE_BUTTON'})],now);return['Double-click acquisition is blocked by the active session (one workflow only)',reconciliation.allowed===false&&Boolean(reconciliation.blockingSession)];},
    ()=>['Advanced tools open while idle, running, ready, failed, and succeeded',[
      readySession({stage:api.STAGES.ACQUIRED,status:'ACTIVE'}),
      readySession({stage:api.STAGES.DISCOVERING_TRIGGER,status:'ACTIVE'}),
      readySession({stage:api.STAGES.PREFLIGHT_READY,status:'PREFLIGHT_READY'}),
      readySession({stage:api.STAGES.ABORTED,status:'REAL_REMOVE_ABORTED'}),
      readySession({stage:api.STAGES.COMPLETED,status:'REAL_REMOVE_CONFIRMED',destructiveActionStarted:true,destructiveClickAttempted:true})
    ].every((session)=>api.canOpenAdvancedTools(session,now))],
    ()=>['Advanced tools stay closed only while a destructive click may be in flight',!api.canOpenAdvancedTools(readySession({stage:api.STAGES.REAL_ACTION_STARTED,status:'REAL_ACTION_STARTED',destructiveActionStarted:true,destructiveClickAttempted:true}),now)],
    ()=>['Production one-click intent has no typed-name prerequisite',(()=>{const intent=real.evaluateOneClickRemovalIntent({member:{eligibilityClassification:'ELIGIBLE',activityReconState:'INACTIVE_CANDIDATE'},decision:{decision:'WOULD_REMOVE'},settings:{realRemovalEnabled:true},extensionVersion:'1.7.2.7',targetCount:1,explicitHumanRemove:true});return intent.allowed&&!Object.hasOwn(intent,'typedNameRequired')&&!Object.hasOwn(intent,'typedName');})()],
    ()=>{const noClick=real.evaluateOneClickRemovalIntent({member:{eligibilityClassification:'ELIGIBLE',activityReconState:'INACTIVE_CANDIDATE'},decision:null,settings:{realRemovalEnabled:true},extensionVersion:'1.7.2.7',targetCount:1,explicitHumanRemove:false});const click=real.evaluateOneClickRemovalIntent({member:{eligibilityClassification:'ELIGIBLE',activityReconState:'INACTIVE_CANDIDATE'},decision:null,settings:{realRemovalEnabled:true},extensionVersion:'1.7.2.7',targetCount:1,explicitHumanRemove:true});return['Human click remains the execution trigger; candidate state alone is blocked',!noClick.allowed&&noClick.blockingReasons.includes('HUMAN_REMOVE_INTENT_REQUIRED')&&click.allowed&&click.humanIntentSource==='EXPLICIT_REMOVE_CLICK'];},
    ()=>['Ready handoff never continues for simulation or diagnostic intents',api.readyHandoff(readySession({intent:'SIMULATION'}))==='STOP_AT_PREFLIGHT_READY'&&api.readyHandoff(readySession({intent:'DIAGNOSTIC_ONLY'}))==='STOP_AT_PREFLIGHT_READY']
  ];
  function run(){const results=cases.map((test)=>{try{const [name,passed]=test();return{name,passed:Boolean(passed),failure:passed?null:'Expected execution-handoff assertion failed.'}}catch(error){return{name:'Fixture threw',passed:false,failure:error.message}}});return{passed:results.every((item)=>item.passed),results};}
  globalThis.MemberAuditExecutionHandoffFixtures={run};
})();
