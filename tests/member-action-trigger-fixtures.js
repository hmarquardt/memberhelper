'use strict';

(() => {
  const api = globalThis.MemberAudit.removalControlDiagnostic;
  const candidate = (extra = {}) => ({ tagName: 'BUTTON', role: 'button', text: 'More options', ariaLabel: '', title: '', hasPopup: 'menu', expanded: 'false', visible: true, enabled: true, memberContextMatch: true, groupContextMatch: true, nearMemberAnchor: true, boundingRegion: 'MEMBER_PAGE', ...extra });
  const rank = (...items) => api.rankTriggerCandidates(items);
  const cases = [
    () => ['Text More options button in member header is selected', rank(candidate()).result===api.RESULTS.TRIGGER_FOUND],
    () => ['Icon-only ARIA-labelled menu button is selected', rank(candidate({text:'',ariaLabel:'More options'})).selectedCandidate?.label==='More options'],
    () => ['Page-global More is rejected', rank(candidate({text:'More',memberContextMatch:false,nearMemberAnchor:false,boundingRegion:'GLOBAL_HEADER'})).result===api.RESULTS.TRIGGER_NOT_FOUND],
    () => { const x=rank(candidate({text:'More',scoreHint:0}),candidate({text:'More',memberContextMatch:false,nearMemberAnchor:false,boundingRegion:'POST'}));return ['Member-header More outranks post-card More',x.selectedCandidate?.boundingRegion==='MEMBER_PAGE']; },
    () => ['Equally plausible member controls are ambiguous', rank(candidate({text:'More'}),candidate({text:'Actions'})).result===api.RESULTS.TRIGGER_AMBIGUOUS],
    () => ['Strong-context Actions qualifies without aria-haspopup', rank(candidate({text:'Actions',hasPopup:null})).result===api.RESULTS.TRIGGER_FOUND],
    () => ['Hidden trigger is rejected', rank(candidate({visible:false})).result===api.RESULTS.TRIGGER_NOT_FOUND],
    () => ['Disabled trigger is rejected', rank(candidate({enabled:false})).result===api.RESULTS.TRIGGER_NOT_FOUND],
    () => ['New tied menu surface verifies open', api.verifyOpenedMenu({newSurfaces:[{visible:true,menuItemCount:3,appearedAfterClick:true}]}).result===api.RESULTS.MENU_OPENED],
    () => ['Trigger click without menu fails', api.verifyOpenedMenu({newSurfaces:[]}).result===api.RESULTS.MENU_OPEN_FAILED],
    () => ['Pre-existing menu without new surface fails', api.verifyOpenedMenu({beforeSurfaceCount:1,newSurfaces:[]}).result===api.RESULTS.MENU_OPEN_FAILED],
    () => ['New role-menu descriptor verifies', api.verifyOpenedMenu({newSurfaces:[{visible:true,menuItemCount:2,role:'menu',appearedAfterClick:true}]}).menuOpened],
    () => ['Expanded transition plus menu items verifies', api.verifyOpenedMenu({expandedChanged:true,newSurfaces:[{visible:true,menuItemCount:1}]}).menuOpened],
    () => ['Untied popover is context-ambiguous', api.verifyOpenedMenu({newSurfaces:[{visible:true,menuItemCount:2,appearedAfterClick:false}]}).result===api.RESULTS.MENU_CONTEXT_AMBIGUOUS],
    () => ['Navigation trigger is rejected', rank(candidate({boundingRegion:'NAVIGATION'})).result===api.RESULTS.TRIGGER_NOT_FOUND],
    () => ['Chat trigger is rejected', rank(candidate({boundingRegion:'CHAT'})).result===api.RESULTS.TRIGGER_NOT_FOUND],
    () => ['Post trigger is rejected', rank(candidate({boundingRegion:'POST'})).result===api.RESULTS.TRIGGER_NOT_FOUND],
    () => { const x=rank(candidate({text:'More',memberContextMatch:false,nearMemberAnchor:false,boundingRegion:'UNKNOWN'}));return ['Generic fallback retains plausible candidate without accepting it',x.candidates.length===1&&!x.candidates[0].accepted]; },
    () => ['Candidate inventory is bounded to twenty', rank(...Array.from({length:30},(_,i)=>candidate({text:i===0?'More options':'More',memberContextMatch:false,nearMemberAnchor:false,boundingRegion:'UNKNOWN'}))).candidates.length===20],
    () => ['No unique trigger implies zero-click authorization', rank(candidate({memberContextMatch:false})).selectedCandidate===null],
    () => { let blocked=false;try{api.assertNoDestructiveClick({diagnosticOnly:true,destructiveClickAllowed:false})}catch(_){blocked=true}return ['Unique neutral selection never authorizes a destructive click',rank(candidate()).selectedCandidate!==null&&blocked]; },
    () => { const discovery=api.boundedTriggerDiscovery(rank(candidate({node:{runtimeOnly:true}})));const record=api.buildRecord({session:{memberKey:'g::m',memberId:'m',groupKey:'g'},triggerDiscovery:discovery});return ['Export record preserves bounded trigger discovery without DOM nodes',record.triggerDiscovery.result===api.RESULTS.TRIGGER_FOUND&&!Object.hasOwn(record.triggerDiscovery.selectedCandidate,'node')]; },
    () => ['Trigger href diagnostics discard query and fragment', rank(candidate({href:'https://www.facebook.com/groups/1/user/2/?token=secret#fragment'})).selectedCandidate.href==='https://www.facebook.com/groups/1/user/2/']
  ];
  function run(){const results=cases.map((test)=>{try{const [name,passed]=test();return{name,passed:Boolean(passed),failure:passed?null:'Expected trigger-discovery assertion failed.'}}catch(error){return{name:'Fixture threw',passed:false,failure:error.message}}});return{passed:results.every((item)=>item.passed),results}}
  globalThis.MemberAuditMemberActionTriggerFixtures={run};
})();
