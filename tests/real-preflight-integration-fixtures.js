'use strict';

(() => {
  const api = globalThis.MemberAudit.realRemoval;
  const member = (extra = {}) => ({ key:'g::m', memberId:'m', groupKey:'g', displayName:'Jane Example', eligibilityClassification:'ELIGIBLE', activityReconState:'INACTIVE_CANDIDATE', updatedAt:'2026-08-03T10:00:00.000Z', ...extra });
  const decision = (extra = {}) => ({ memberKey:'g::m', decision:'WOULD_REMOVE', decidedAt:'2026-08-03T09:00:00.000Z', ...extra });
  const settings = (extra = {}) => ({ realRemovalEnabled:true, realRemovalAcknowledgedVersion:'1.7.1.4', ...extra });
  const local = (extra = {}) => ({ allowed:true, blockingReasons:[], expectedIdentity:{expectedGroupKey:'g',expectedMemberId:'m'}, observedIdentity:{groupKey:'g',memberId:'m'}, facebookIdentityVerified:true, warningOrChallengeDetected:false, ...extra });
  const discovery = (extra = {}) => ({ result:'DIAGNOSTIC_SAFE_REMOVE_CONTROL_FOUND', selectedCandidate:{label:'Remove member',semanticIntent:'REMOVE_MEMBER_FROM_GROUP',allowlistMatch:true,denylistMatch:false}, observedControls:[{label:'Remove member',allowed:true}], triggerDiscovery:{selectedCandidate:{label:'Profile settings see more options'}}, menuDetection:{menuOpened:true}, neutralMenuClickCount:1, destructiveClickCount:0, destructiveClickAttempted:false, ...extra });
  const build = (d = discovery(), l = local()) => api.buildLivePreflightResult({localPreflight:l,discovery:d,preflightId:'p1',member:member(),startedAt:'2026-08-03T10:00:00.000Z',completedAt:'2026-08-03T10:01:00.000Z'});
  const cases = [
    () => { const x=build(); return ['Shared discovery success becomes ready for confirmation',x.allowed&&x.result===api.PREFLIGHT_STAGES.READY]; },
    () => { const x=build(); return ['Safe removal label is persisted explicitly',x.selectedRemovalControlLabel==='Remove member']; },
    () => { const x=build(); return ['Successful preflight records one neutral and zero destructive clicks',x.neutralMenuClickCount===1&&x.destructiveClickCount===0&&!x.destructiveClickAttempted]; },
    () => { const x=build(discovery({result:'DIAGNOSTIC_MENU_TRIGGER_NOT_FOUND',selectedCandidate:null})); return ['Trigger failure maps visibly',!x.allowed&&x.result==='REAL_PREFLIGHT_TRIGGER_NOT_FOUND']; },
    () => { const x=build(discovery({result:'DIAGNOSTIC_MENU_TRIGGER_AMBIGUOUS',selectedCandidate:null})); return ['Trigger ambiguity blocks',x.result==='REAL_PREFLIGHT_TRIGGER_AMBIGUOUS']; },
    () => { const x=build(discovery({result:'DIAGNOSTIC_MENU_OPEN_FAILED',selectedCandidate:null})); return ['Menu-open failure maps visibly',x.result==='REAL_PREFLIGHT_MENU_OPEN_FAILED']; },
    () => { const x=build(discovery({result:'DIAGNOSTIC_MENU_CONTEXT_AMBIGUOUS',selectedCandidate:null})); return ['Menu context ambiguity blocks',x.result==='REAL_PREFLIGHT_MENU_CONTEXT_AMBIGUOUS']; },
    () => { const x=build(discovery({result:'DIAGNOSTIC_REMOVE_CONTROL_NOT_FOUND',selectedCandidate:null})); return ['Missing safe control blocks',x.result==='REAL_PREFLIGHT_REMOVE_CONTROL_NOT_FOUND']; },
    () => { const x=build(discovery({result:'DIAGNOSTIC_REMOVE_CONTROL_AMBIGUOUS',selectedCandidate:null})); return ['Multiple safe controls block',x.result==='REAL_PREFLIGHT_REMOVE_CONTROL_AMBIGUOUS']; },
    () => { const x=build(discovery({result:'DIAGNOSTIC_UNSAFE_OPTIONS_ONLY',selectedCandidate:null})); return ['Unsafe-only controls block',x.result==='REAL_PREFLIGHT_UNSAFE_OPTIONS_ONLY']; },
    () => { const x=build(null,local({allowed:false,blockingReasons:['IDENTITY_MISMATCH']})); return ['Identity mismatch blocks before live discovery',!x.allowed&&x.localValidation.blockingReasons.includes('IDENTITY_MISMATCH')]; },
    () => { const x=build(); x.manualDecisionAt='2026-08-03T09:00:00.000Z'; x.latestReconAt='2026-08-03T10:00:00.000Z'; return ['Current successful preflight remains current',api.preflightStillCurrent(x,{member:member(),decision:decision(),settings:settings(),extensionVersion:'1.7.1.4'}).current]; },
    () => { const x=build(); return ['Candidate becoming ACTIVE invalidates preflight',api.preflightStillCurrent(x,{member:member({activityReconState:'ACTIVE_EVIDENCE_FOUND'}),decision:decision(),settings:settings(),extensionVersion:'1.7.1.4'}).reasons.includes('CLASSIFICATION_CHANGED')]; },
    () => { const x=build(); return ['Decision change invalidates preflight',api.preflightStillCurrent(x,{member:member(),decision:decision({decision:'KEEP'}),settings:settings(),extensionVersion:'1.7.1.4'}).reasons.includes('HUMAN_WOULD_REMOVE_REQUIRED')]; },
    () => { const x=build(); return ['Feature gate stop invalidates preflight',api.preflightStillCurrent(x,{member:member(),decision:decision(),settings:settings({realRemovalEnabled:false}),extensionVersion:'1.7.1.4'}).reasons.includes('REAL_REMOVAL_DISABLED')]; },
    () => { const x=build(); x.manualDecisionAt='old'; return ['Changed decision timestamp invalidates preflight as stale',api.preflightStillCurrent(x,{member:member(),decision:decision(),settings:settings(),extensionVersion:'1.7.1.4'}).reasons.includes('STALE_REVIEW')]; },
    () => ['Simulation and legacy typed-name helper remains exact-name gated',!globalThis.MemberAudit.removalWorkflow.confirmationMatches('Jane','Jane Example')&&globalThis.MemberAudit.removalWorkflow.confirmationMatches('  JANE   EXAMPLE ','Jane Example')],
    () => { const x=build(); return ['Shared trigger and menu diagnostics survive real-preflight normalization',x.triggerDiscovery.selectedCandidate.label==='Profile settings see more options'&&x.menuDetection.menuOpened===true]; },
    () => { const exported=globalThis.MemberAudit.removalWorkflow.normalizeExportReview({review:{realRemovalPreflights:[{preflightId:'p1'}],realRemovalSessions:[{sessionId:'s1'}]}});return ['Export/import normalization preserves real preflight and session diagnostics',exported.realRemovalPreflights[0]?.preflightId==='p1'&&exported.realRemovalSessions[0]?.sessionId==='s1']; }
  ];
  function run(){const results=cases.map((test)=>{try{const [name,passed]=test();return{name,passed:Boolean(passed),failure:passed?null:'Expected real-preflight integration assertion failed.'}}catch(error){return{name:'Fixture threw',passed:false,failure:error.message}}});return{passed:results.every((x)=>x.passed),results};}
  globalThis.MemberAuditRealPreflightIntegrationFixtures={run};
})();
