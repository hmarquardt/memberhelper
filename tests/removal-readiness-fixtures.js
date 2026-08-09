'use strict';

(() => {
  const real=globalThis.MemberAudit.realRemoval;
  const diagnostic=globalThis.MemberAudit.removalControlDiagnostic;
  const member={key:'g::m',memberId:'m',groupKey:'g',displayName:'Jane Example'};
  const local={allowed:true,blockingReasons:[],expectedIdentity:{expectedGroupKey:'g',expectedMemberId:'m'},observedIdentity:{groupKey:'g',memberId:'m'},facebookIdentityVerified:true};
  const readiness=(extra={})=>({ready:true,routeVerified:true,contentScriptReady:true,bridgeReady:false,bridgeRequired:false,memberPageRendered:true,domStable:true,attempts:2,elapsedMs:1000,observedSignals:['GROUP_POSTS_TAB','PROFILE_SETTINGS_MENU_TRIGGER'],navigationStartedAt:'2026-08-04T10:00:00.000Z',routeVerifiedAt:'2026-08-04T10:00:00.100Z',contentScriptReadyAt:'2026-08-04T10:00:00.120Z',memberPageRenderedAt:'2026-08-04T10:00:00.500Z',domStableAt:'2026-08-04T10:00:00.900Z',triggerDiscoveryStartedAt:'2026-08-04T10:00:01.000Z',triggerDiscoveryCompletedAt:'2026-08-04T10:00:01.050Z',result:'MEMBER_REMOVAL_SURFACE_READY',failureReason:null,...extra});
  const failed=(reason,stage)=>real.buildLivePreflightResult({localPreflight:local,member,discovery:{result:diagnostic.RESULTS.ABORTED,failureReason:reason,readiness:readiness({ready:false,result:reason,failureReason:reason,stage})}});
  const cases=[
    ()=>['Explicit route/content/render/stability preflight stages exist',['WAIT_ROUTE','WAIT_CONTENT','WAIT_RENDER','WAIT_DOM'].every((key)=>Boolean(real.PREFLIGHT_STAGES[key]))],
    ()=>['Route readiness timeout remains explicit',failed('MEMBER_ROUTE_TIMEOUT',real.PREFLIGHT_STAGES.WAIT_ROUTE).result==='MEMBER_ROUTE_TIMEOUT'],
    ()=>['Member render timeout remains explicit',failed('MEMBER_PAGE_RENDER_TIMEOUT',real.PREFLIGHT_STAGES.WAIT_RENDER).result==='MEMBER_PAGE_RENDER_TIMEOUT'],
    ()=>['DOM stability timeout remains explicit',failed('DOM_STABILITY_TIMEOUT',real.PREFLIGHT_STAGES.WAIT_DOM).result==='DOM_STABILITY_TIMEOUT'],
    ()=>{const x=failed('MEMBER_PAGE_RENDER_TIMEOUT',real.PREFLIGHT_STAGES.WAIT_RENDER);return['Readiness timing survives real-preflight normalization',x.readiness.attempts===2&&x.readiness.routeVerifiedAt&&x.destructiveClickCount===0];},
    ()=>{const r=readiness();return['Trigger discovery timing starts after DOM stability',Date.parse(r.triggerDiscoveryStartedAt)>=Date.parse(r.domStableAt)];},
    ()=>{const x=real.buildLivePreflightResult({localPreflight:local,member,discovery:{result:diagnostic.RESULTS.TRIGGER_NOT_FOUND,failureReason:'TRIGGER_NOT_FOUND_AFTER_READY',readiness:readiness(),triggerDiscovery:{candidatesObserved:4,candidates:[]}}});return['Stable missing trigger is classified after readiness',x.result==='REAL_PREFLIGHT_TRIGGER_NOT_FOUND'&&x.failureReason==='TRIGGER_NOT_FOUND_AFTER_READY'];},
    ()=>{const r=readiness();return['MAIN-world bridge is diagnostic, not required by DOM locator',r.bridgeReady===false&&r.bridgeRequired===false&&r.ready===true];},
    ()=>{const r=diagnostic.buildRecord({session:{memberKey:'g::m',memberId:'m',groupKey:'g'},member,readiness:readiness(),extensionVersion:'1.7.2.1'});return['Diagnostic export preserves bounded readiness timing',r.readiness.domStableAt&&r.extensionVersion==='1.7.2.1'];},
    ()=>{const x=failed('MEMBER_ROUTE_TIMEOUT',real.PREFLIGHT_STAGES.WAIT_ROUTE);return['Readiness failure remains non-destructive',x.destructiveClickAttempted===false&&x.neutralMenuClickCount===0];}
  ];
  function run(){const results=cases.map((test)=>{try{const [name,passed]=test();return{name,passed:Boolean(passed),failure:passed?null:'Expected readiness assertion failed.'}}catch(error){return{name:'Fixture threw',passed:false,failure:error.message}}});return{passed:results.every((item)=>item.passed),results};}
  globalThis.MemberAuditRemovalReadinessFixtures={run};
})();
