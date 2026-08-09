'use strict';

// v1.7.2.4 action-tab visibility semantics. Chrome tab/window activation plus
// page visibility are authoritative; document.hasFocus() is diagnostics only.
(() => {
  const api=globalThis.MemberAudit.realRemovalFocus;
  const tab=(extra={})=>({id:123,active:true,windowId:7,...extra});
  const win=(extra={})=>({id:7,focused:true,state:'normal',...extra});
  const usable=(extra={})=>({tab:tab(),window:win(),visibilityState:'visible',documentHasFocus:true,exactRouteVerified:true,contentScriptReady:true,...extra});
  const success=(extra={})=>({result:'DIAGNOSTIC_SAFE_REMOVE_CONTROL_FOUND',failureReason:null,destructiveClickAttempted:false,triggerDiscovery:{selectedCandidate:{label:'Profile settings see more options',node:{id:'fresh'}}},...extra});
  const cases=[
    ()=>{const x=api.evaluateActionTabState(usable({documentHasFocus:false}));return['Live regression: action tab usable while document.hasFocus is false',x.actionable===true&&x.failureReason===null&&x.documentHasFocus===false&&x.tabActive===true&&x.windowFocused===true&&x.pageVisible===true];},
    ()=>{const x=api.evaluateActionTabState(usable({documentHasFocus:false}));return['Extension side-panel keyboard focus does not block the action tab',x.actionable===true&&x.pageVisibilityState==='visible'&&x.windowState==='normal'];},
    ()=>{const x=api.evaluateActionTabState(usable());return['document.hasFocus true remains a normal success',x.actionable===true&&x.documentHasFocus===true];},
    ()=>{const x=api.evaluateActionTabState(usable({tab:tab({active:false})}));return['Inactive action tab reports ACTION_TAB_NOT_ACTIVE',x.actionable===false&&x.failureReason==='ACTION_TAB_NOT_ACTIVE'];},
    ()=>{const x=api.evaluateActionTabState(usable({window:win({focused:false})}));return['Unfocused browser window reports ACTION_WINDOW_NOT_FOCUSED',x.actionable===false&&x.failureReason==='ACTION_WINDOW_NOT_FOCUSED'];},
    ()=>{const x=api.evaluateActionTabState(usable({window:win({state:'minimized',focused:false})}));return['Minimized window reports ACTION_WINDOW_MINIMIZED',x.actionable===false&&x.failureReason==='ACTION_WINDOW_MINIMIZED'&&x.windowMinimized===true];},
    ()=>{const x=api.evaluateActionTabState(usable({visibilityState:'hidden'}));return['Hidden page despite active tab reports ACTION_PAGE_NOT_VISIBLE',x.actionable===false&&x.failureReason==='ACTION_PAGE_NOT_VISIBLE'&&x.pageVisible===false];},
    ()=>{const x=api.evaluateActionTabState(usable({visibilityState:'prerender'}));return['Prerendered page is not actionable',x.actionable===false&&x.failureReason==='ACTION_PAGE_NOT_VISIBLE'];},
    ()=>{const x=api.evaluateActionTabState(usable({exactRouteVerified:false}));return['Wrong member route still fails when all focus conditions pass',x.actionable===false&&x.failureReason==='ACTION_TAB_ROUTE_CHANGED'];},
    ()=>{const x=api.evaluateActionTabState(usable({contentScriptReady:false}));return['Unresponsive content script reports ACTION_CONTENT_SCRIPT_UNAVAILABLE',x.actionable===false&&x.failureReason==='ACTION_CONTENT_SCRIPT_UNAVAILABLE'];},
    ()=>{const x=api.evaluateActionTabState(usable({documentHasFocus:false}));return['Diagnostics expose explicit tab/window/page/keyboard-focus fields',['tabActive','windowFocused','windowState','pageVisibilityState','pageVisible','documentHasFocus','actionable'].every((key)=>Object.hasOwn(x,key))];},
    async()=>{let ensures=0;const x=await api.discoverWithRecovery({discover:async()=>success({actionTabState:api.evaluateActionTabState(usable({documentHasFocus:false}))}),ensureForeground:async()=>{ensures+=1;return{ok:true}}});return['Live case needs zero recovery attempts when only document.hasFocus is false',x.result==='DIAGNOSTIC_SAFE_REMOVE_CONTROL_FOUND'&&ensures===0&&x.focusRecovery.attempts===0&&x.focusRecovery.wasRequired===false&&x.focusRecovery.documentHasFocus===false&&x.focusRecovery.pageVisible===true];},
    async()=>{let discoveries=0;const x=await api.discoverWithRecovery({discover:async()=>++discoveries===1?{result:'DIAGNOSTIC_ABORTED',failureReason:'ACTION_PAGE_NOT_VISIBLE',destructiveClickAttempted:false,actionTabState:api.evaluateActionTabState(usable({visibilityState:'hidden'}))}:success({actionTabState:api.evaluateActionTabState(usable({documentHasFocus:false}))}),ensureForeground:async()=>({ok:true,actionTabId:123,actionWindowId:7,tabActive:true,windowFocused:true,windowState:'normal',routeReverified:true,contentScriptReady:true})});return['Hidden page recovers once via designated tab/window activation, then stops',x.result==='DIAGNOSTIC_SAFE_REMOVE_CONTROL_FOUND'&&discoveries===2&&x.focusRecovery.attempts===1&&x.focusRecovery.result==='RECOVERED'&&x.focusRecovery.tabActive===true&&x.focusRecovery.windowFocused===true&&x.focusRecovery.documentHasFocus===false&&x.focusRecovery.triggerRediscovered===true];},
    ()=>['Page-not-visible is a recoverable pre-destructive condition',api.isFocusLoss({failureReason:'ACTION_PAGE_NOT_VISIBLE'})===true],
    ()=>['Route change is never treated as recoverable focus loss',api.isFocusLoss({failureReason:'ACTION_TAB_ROUTE_CHANGED'})===false],
    ()=>['Legacy foreground-focus wording remains recoverable for compatibility',api.isFocusLoss({failureReason:api.FOCUS_LOSS_REASON})===true],
    async()=>{let ensures=0;const x=await api.discoverWithRecovery({discover:async()=>({result:'DIAGNOSTIC_ABORTED',failureReason:'ACTION_PAGE_NOT_VISIBLE',destructiveClickAttempted:false}),ensureForeground:async()=>{ensures+=1;return{ok:true,routeReverified:true,contentScriptReady:true}}});return['Exhaustion remains bounded for genuine repeated visibility failure',x.failureReason==='ACTION_TAB_FOCUS_RECOVERY_EXHAUSTED'&&ensures===2&&x.destructiveClickAttempted===false];},
    ()=>['Recovery policy still never authorizes a Remove retry after a destructive click',api.recoveryPolicy({focusLost:true,destructiveActionStarted:true,destructiveClickAttempted:true})==='REACQUIRE_WITHOUT_REMOVE_RETRY']
  ];
  async function run(){const results=[];for(const test of cases){try{const [name,passed]=await test();results.push({name,passed:Boolean(passed),failure:passed?null:'Expected action-tab visibility assertion failed.'})}catch(error){results.push({name:'Fixture threw',passed:false,failure:error.message})}}return{passed:results.every((item)=>item.passed),results};}
  globalThis.MemberAuditActionTabVisibilityFixtures={run};
})();
