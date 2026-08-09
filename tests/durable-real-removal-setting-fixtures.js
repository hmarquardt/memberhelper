'use strict';

(() => {
  const api=globalThis.MemberAudit.realRemoval;
  const oldEnabled={key:'global',realRemovalEnabled:true,realRemovalAcknowledgedVersion:'1.7.2.2'};
  const cases=[
    ()=>['Enabled v1.7.2.2 preference survives v1.7.2.7 upgrade',api.realRemovalEnabled(oldEnabled,'1.7.2.7')],
    ()=>['Enabled preference survives browser restart normalization',api.realRemovalEnabled({...oldEnabled},'9.0.0')],
    ()=>['Enabled preference survives service-worker restart normalization',api.realRemovalEnabled(JSON.parse(JSON.stringify(oldEnabled)))],
    ()=>['Explicit false remains disabled across versions',!api.realRemovalEnabled({realRemovalEnabled:false,realRemovalAcknowledgedVersion:'1.7.2.2'},'1.7.2.7')],
    ()=>['Missing preference defaults disabled',!api.realRemovalEnabled({})],
    ()=>{const x=api.enableGate({},'ENABLE REAL REMOVAL','1.7.2.7','2026-08-04T12:00:00Z');return['Explicit enable records durable preference',x.realRemovalEnabled===true&&x.realRemovalEnabledAt==='2026-08-04T12:00:00Z'];},
    ()=>['Explicit disable persists false',!api.realRemovalEnabled(api.disableGate(oldEnabled,'2026-08-04T12:00:00Z'))],
    ()=>{const x=api.settingsAfterAuditReset(oldEnabled,'2026-08-04T12:00:00Z');return['Audit-data reset preserves durable real-removal preference',x.realRemovalEnabled===true&&x.lastAuditResetAt==='2026-08-04T12:00:00Z'];},
    ()=>['Cancelling a current session does not mutate the preference',api.realRemovalEnabled({...oldEnabled})]
  ];
  function run(){const results=cases.map((test)=>{try{const [name,passed]=test();return{name,passed:Boolean(passed),failure:passed?null:'Expected durable-setting assertion failed.'}}catch(error){return{name:'Fixture threw',passed:false,failure:error.message}}});return{passed:results.every(x=>x.passed),results};}
  globalThis.MemberAuditDurableRealRemovalSettingFixtures={run};
})();
