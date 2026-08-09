'use strict';

(() => {
  const real=globalThis.MemberAudit.realRemoval;
  const workflow=globalThis.MemberAudit.removalWorkflow;
  const version='1.7.2.1';
  const member=(extra={})=>({key:'g::m',memberId:'m',groupKey:'g',displayName:'Jane Example',eligibilityClassification:'ELIGIBLE',activityReconState:'INACTIVE_CANDIDATE',...extra});
  const decision=(extra={})=>({memberKey:'g::m',decision:'WOULD_REMOVE',...extra});
  const settings=(extra={})=>({realRemovalEnabled:true,realRemovalAcknowledgedVersion:version,...extra});
  const intent=(extra={})=>real.evaluateOneClickRemovalIntent({member:member(),decision:decision(),settings:settings(),extensionVersion:version,targetCount:1,explicitHumanRemove:true,...extra});
  const cases=[
    ()=>['Reviewed candidate with WOULD_REMOVE may start one-click flow',intent().allowed],
    ()=>{const x=intent({decision:null});return['Explicit REMOVE click can persist human WOULD_REMOVE intent',x.allowed&&x.requiresDecisionPersist&&x.humanIntentSource==='EXPLICIT_REMOVE_CLICK'];},
    ()=>['Classifier candidate alone cannot initiate removal',!intent({decision:null,explicitHumanRemove:false}).allowed&&intent({decision:null,explicitHumanRemove:false}).blockingReasons.includes('HUMAN_REMOVE_INTENT_REQUIRED')],
    ()=>['Real-removal feature gate remains required',intent({settings:settings({realRemovalEnabled:false})}).blockingReasons.includes('REAL_REMOVAL_DISABLED')],
    ()=>['One target remains required',intent({targetCount:2}).blockingReasons.includes('SINGLE_TARGET_REQUIRED')],
    ()=>['ACTIVE member cannot enter one-click removal',intent({member:member({activityReconState:'ACTIVE_EVIDENCE_FOUND'})}).blockingReasons.includes('CURRENT_CANDIDATE_REQUIRED')],
    ()=>['Normal one-click intent has no typed-name prerequisite',!Object.hasOwn(intent(),'typedNameRequired')&&intent().allowed],
    ()=>['K shortcut maps to Keep',workflow.reviewShortcutAction({key:'k',tagName:'DIV'})==='KEEP'],
    ()=>['R shortcut maps to Remove',workflow.reviewShortcutAction({key:'R',tagName:'BUTTON'})==='REMOVE'],
    ()=>['S/N/O shortcuts map to review actions',['SKIP','NEXT','OPEN_PROFILE'].every((action,index)=>workflow.reviewShortcutAction({key:['s','n','o'][index],tagName:'DIV'})===action)],
    ()=>['Shortcut is ignored in textarea',workflow.reviewShortcutAction({key:'r',tagName:'TEXTAREA'})===null],
    ()=>['Shortcut is ignored in input',workflow.reviewShortcutAction({key:'k',tagName:'INPUT'})===null],
    ()=>['Shortcut is ignored in editable content',workflow.reviewShortcutAction({key:'r',tagName:'DIV',contentEditable:true})===null],
    ()=>['Confirmed removal advances when enabled',workflow.shouldAdvanceAfterAction('REAL_REMOVE_CONFIRMED',true)],
    ()=>['Already absent advances when enabled',workflow.shouldAdvanceAfterAction('MEMBER_ALREADY_ABSENT',true)],
    ()=>['Unverified removal never advances',!workflow.shouldAdvanceAfterAction('REAL_REMOVE_UNVERIFIED',true)],
    ()=>['Failed removal never advances',!workflow.shouldAdvanceAfterAction('REAL_REMOVE_FAILED',true)],
    ()=>['Advance preference can disable confirmed advancement',!workflow.shouldAdvanceAfterAction('REAL_REMOVE_CONFIRMED',false)],
    ()=>['No bulk execution API exists',!Object.hasOwn(real,'executeQueue')&&!Object.hasOwn(real,'removeAll')]
  ];
  function run(){const results=cases.map((test)=>{try{const [name,passed]=test();return{name,passed:Boolean(passed),failure:passed?null:'Expected one-click workflow assertion failed.'}}catch(error){return{name:'Fixture threw',passed:false,failure:error.message}}});return{passed:results.every((item)=>item.passed),results};}
  globalThis.MemberAuditOneClickRemovalFixtures={run};
})();
