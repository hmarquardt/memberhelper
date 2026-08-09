'use strict';

(() => {
  const api = globalThis.MemberAudit.removalControlDiagnostic;
  const routeContext = { memberAnchorConfidence: 'HIGH', memberAnchorReasons: ['EXACT_GROUP_MEMBER_ROUTE'], routeIdentityVerified: true };
  const profile = (extra = {}) => ({ tagName:'DIV',role:'button',text:'',ariaLabel:'Profile settings see more options',hasPopup:'menu',expanded:'false',visible:true,enabled:true,memberContextMatch:false,groupContextMatch:true,nearMemberAnchor:false,boundingRegion:'MEMBER_PAGE',...extra });
  const rank = (items, context = routeContext) => api.rankTriggerCandidates(items, {limit:20,...context});
  const cases = [
    () => { const x=rank([profile()]).selectedCandidate;return ['Exact live profile-settings wording is eligible',x?.eligible&&x.neutralIntent==='PROFILE_SETTINGS_MORE_OPTIONS']; },
    () => ['Punctuation variation is accepted',rank([profile({ariaLabel:'Profile settings: see more options'})]).result===api.RESULTS.TRIGGER_FOUND],
    () => ['Case variation is accepted',rank([profile({ariaLabel:'PROFILE SETTINGS SEE MORE OPTIONS'})]).result===api.RESULTS.TRIGGER_FOUND],
    () => ['Generic More options does not gain route fallback',rank([profile({ariaLabel:'More options'})]).result===api.RESULTS.TRIGGER_NOT_FOUND],
    () => ['Profile settings without more-options meaning is rejected',rank([profile({ariaLabel:'Profile settings'})]).result===api.RESULTS.TRIGGER_NOT_FOUND],
    () => { const x=rank([profile({hasPopup:'dialog'})]).candidates[0];return ['Profile settings trigger requires menu popup type',!x.eligible&&x.rejectionReason==='POPUP_TYPE_NOT_MENU']; },
    () => { const x=rank([profile({memberContextMatch:true})],{...routeContext,routeIdentityVerified:false}).candidates[0];return ['Unverified member route blocks even DOM-bound profile semantic',!x.eligible&&x.rejectionReason==='EXACT_MEMBER_ROUTE_CONTEXT_REQUIRED']; },
    () => { const x=rank([profile({groupContextMatch:false})]).candidates[0];return ['Wrong group blocks trigger',!x.eligible&&x.rejectionReason==='GROUP_CONTEXT_NOT_ESTABLISHED']; },
    () => ['Hidden profile-settings trigger is rejected',rank([profile({visible:false})]).result===api.RESULTS.TRIGGER_NOT_FOUND],
    () => ['Disabled profile-settings trigger is rejected',rank([profile({enabled:false})]).result===api.RESULTS.TRIGGER_NOT_FOUND],
    () => { const x=rank([profile(),profile({ariaLabel:'Profile settings: see more options'})]);return ['Duplicate equivalent profile-setting controls are ambiguous with no selection',x.result===api.RESULTS.TRIGGER_AMBIGUOUS&&x.selectedCandidate===null]; },
    () => { const x=rank([profile(),profile({ariaLabel:'Options',hasPopup:'dialog'})]);return ['Profile-settings trigger wins while generic Options stays rejected',x.selectedCandidate?.neutralIntent==='PROFILE_SETTINGS_MORE_OPTIONS'&&x.candidates.find(c=>c.label==='Options')?.eligible===false]; },
    () => { const x=rank([profile()]).selectedCandidate;return ['Route fallback preserves original context and records binding method',x.memberContextMatch===false&&x.memberContextSatisfied===true&&x.memberContextBindingMethod==='EXACT_GROUP_MEMBER_ROUTE_FALLBACK']; },
    () => { const x=rank([profile()]).selectedCandidate;return ['Accepted diagnostics expose explicit route and semantic signals',['PROFILE_SETTINGS_MORE_OPTIONS_SEMANTIC','EXACT_MEMBER_ROUTE_CONTEXT','ROUTE_AUTHORITATIVE_MEMBER_CONTEXT'].every(s=>x.positiveSignals.includes(s))]; }
  ];
  function run(){const results=cases.map((test)=>{try{const [name,passed]=test();return{name,passed:Boolean(passed),failure:passed?null:'Expected profile-settings trigger assertion failed.'}}catch(error){return{name:'Fixture threw',passed:false,failure:error.message}}});return{passed:results.every(x=>x.passed),results}}
  globalThis.MemberAuditProfileSettingsTriggerFixtures={run};
})();
