'use strict';

(() => {
  const api = globalThis.MemberAudit.removalWorkflow;
  const groupKey = 'workflow-group';
  const now = '2026-08-02T12:00:00.000Z';
  const member = (extra = {}) => ({ key: `${groupKey}::member-1`, memberId: 'member-1', groupKey, displayName: 'Jane Example', profileUrl: `https://www.facebook.com/groups/${groupKey}/user/member-1/`, joinedText: 'Joined 2 years ago', eligibilityClassification: 'ELIGIBLE', eligibleForActivityReview: true, activityReconState: 'INACTIVE_CANDIDATE', ...extra });
  const classification = (extra = {}) => ({ key: `${groupKey}::member-1`, memberKey: `${groupKey}::member-1`, groupKey, classification: 'INACTIVE_CANDIDATE', inspectedAt: '2026-08-01T12:00:00.000Z', inactivityAssessment: { confidence: 'MEDIUM', coverage: { memberSummary: { posts: 0, comments: 0 } } }, recencyAssessment: { recencyPolicyDays: 180, recentActivityFound: false }, ...extra });
  const setup = () => { const m=member(); const c=classification(); const d=api.buildDecision(m,c,null,'WOULD_REMOVE','Looks inactive','2026-08-02T10:00:00.000Z'); const w=api.workflowForDecision(m,d,null,'2026-08-02T10:00:00.000Z'); return {m,c,d,w}; };
  const cases = [
    () => ['Candidate without decision not queued', api.buildRemovalQueue([member()], [], [], [classification()], groupKey).length === 0],
    () => { const {m,c,d,w}=setup(); return ['WOULD_REMOVE enters ready queue', api.buildRemovalQueue([m],[d],[w],[c],groupKey).length===1&&w.removalWorkflowState===api.STATES.READY]; },
    () => { const m=member(),c=classification(),d=api.buildDecision(m,c,null,'KEEP','',now); return ['KEEP not queued', api.buildRemovalQueue([m],[d],[],[c],groupKey).length===0]; },
    () => { const m=member(),c=classification(),d=api.buildDecision(m,c,null,'SKIP','',now); return ['SKIP not queued', api.buildRemovalQueue([m],[d],[],[c],groupKey).length===0]; },
    () => { const {m,c,d,w}=setup(); return ['Verified identity allows preflight', api.buildRemovalPreflight(m,d,w,[],c,now).allowedForSimulation]; },
    () => { const {m,c,d,w}=setup(); const wrong=member({memberId:'wrong'}); return ['Wrong member ID blocks identity', api.buildRemovalPreflight(wrong,d,w,[],c,now).blockingReasons.includes('IDENTITY_MISMATCH')]; },
    () => { const {m,c,d,w}=setup(); const active=member({activityReconState:'ACTIVE_EVIDENCE_FOUND'}); return ['ACTIVE after decision blocked', api.buildRemovalPreflight(active,d,w,[],c,now).blockingReasons.includes('ACTIVE_AFTER_WOULD_REMOVE')]; },
    () => { const {m,c,d,w}=setup(); const unknown=member({activityReconState:'UNKNOWN_ACTIVITY'}); return ['UNKNOWN after decision blocked', api.buildRemovalPreflight(unknown,d,w,[],c,now).blockingReasons.includes('UNKNOWN_AFTER_WOULD_REMOVE')]; },
    () => { const {c,d,w}=setup(); return ['Missing member blocked', api.buildRemovalPreflight(null,d,w,[],c,now).blockingReasons.includes('MEMBER_NOT_FOUND')]; },
    () => ['Incorrect typed name rejected', !api.confirmationMatches('Jane', 'Jane Example')],
    () => ['Typed name normalizes case and whitespace', api.confirmationMatches('  jane   EXAMPLE ', 'Jane Example')],
    () => { const {m,c,d,w}=setup(),p=api.buildRemovalPreflight(m,d,w,[],c,now),r=api.simulateRemoveMember(p,'Jane Example',m,d,w,now,'1.7.0'); return ['Successful simulation creates action and complete state', r.action.result==='SIMULATED_SUCCESS'&&r.workflow.removalWorkflowState===api.STATES.COMPLETE]; },
    () => { const {m,c,d,w}=setup(); const action={memberKey:m.key,result:'SIMULATED_SUCCESS'}; return ['Duplicate simulation blocked', api.buildRemovalPreflight(m,d,w,[action],c,now).blockingReasons.includes('DUPLICATE_ACTION')]; },
    () => { const {m,c,d,w}=setup(); const keep=api.buildDecision(m,c,d,'KEEP','Changed mind',now); return ['WOULD_REMOVE to KEEP cancels workflow', api.workflowForDecision(m,keep,w,now).removalWorkflowState===api.STATES.CANCELLED]; },
    () => { const {m,c,d,w}=setup(); const p=api.buildRemovalPreflight(m,d,w,[],c,now),r=api.simulateRemoveMember(p,m.displayName,m,d,w,now,'1.7.0'),keep=api.buildDecision(m,c,d,'KEEP','',now); return ['KEEP after simulation preserves historical action', api.workflowForDecision(m,keep,r.workflow,now).removalWorkflowState===api.STATES.CANCELLED&&r.action.result==='SIMULATED_SUCCESS']; },
    () => { const {d}=setup(); return ['Decision note persists', d.note==='Looks inactive']; },
    () => { const {d}=setup(); return ['Evidence snapshot persists', d.evidenceSnapshot.classification==='INACTIVE_CANDIDATE'&&d.evidenceSnapshot.recencyPolicyDays===180]; },
    () => { const {m,d,w}=setup(); const changed=classification({inspectedAt:'2026-08-02T11:00:00.000Z',recencyAssessment:{recencyPolicyDays:180,recentActivityFound:true,mostRecentActivityAt:'2026-08-02'}}); return ['Material newer evidence becomes stale review', api.buildRemovalPreflight(m,d,w,[],changed,now).blockingReasons.includes('STALE_REVIEW')]; },
    () => { const {m,c,d,w}=setup(); const newer={...c,inspectedAt:'2026-08-02T11:00:00.000Z'}; return ['Nonmaterial newer recon remains allowed', api.buildRemovalPreflight(m,d,w,[],newer,now).allowedForSimulation]; },
    () => ['Reset model yields empty workflow collections', api.normalizeExportReview({review:{decisions:[],removalWorkflow:[],moderationActions:[]}}).moderationActions.length===0],
    () => { const m1=member(),m2=member({key:`${groupKey}::member-2`,memberId:'member-2'}),c=classification(),d1=api.buildDecision(m1,c,null,'WOULD_REMOVE','',now),d2=api.buildDecision(m2,{...c,key:m2.key,memberKey:m2.key},null,'WOULD_REMOVE','',now); return ['Same display name members remain independent', api.buildRemovalQueue([m1,m2],[d1,d2],[],[c,{...c,key:m2.key,memberKey:m2.key}],groupKey).length===2]; },
    () => { const {d,w}=setup(); const payload={manualDecisions:[d],removalWorkflow:[w],moderationActions:[{actionId:'a'}]}; const x=api.normalizeExportReview(payload); return ['Export round trip preserves workflow sections', x.decisions.length===1&&x.removalWorkflow.length===1&&x.moderationActions.length===1]; },
    () => { const x=api.normalizeExportReview({manualDecisions:[]}); return ['Legacy export defaults workflow data empty', x.removalWorkflow.length===0&&x.moderationActions.length===0]; },
    () => { const {m,c,d,w}=setup(),p=api.buildRemovalPreflight(m,d,w,[],c,now); let blocked=false; try{api.simulateRemoveMember(p,m.displayName,m,d,{...w,safetyMode:'INVALID'},now,'1.7.0')}catch(_){blocked=true} return ['DRY_RUN_ONLY assertion blocks invalid safety mode',blocked]; },
    () => ['Classifier candidate alone never becomes execution instruction', api.buildRemovalQueue([member()],[],[],[classification()],groupKey).length===0]
  ];
  function run() {
    const results = cases.map((test) => {
      try {
        const [name, passed] = test();
        return { name, passed, failure: passed ? null : 'Expected removal-workflow assertion failed.' };
      } catch (error) {
        return { name: 'Fixture threw', passed: false, failure: error.message };
      }
    });
    return { passed: results.every((item) => item.passed), results };
  }
  globalThis.MemberAuditRemovalWorkflowFixtures={run};
})();
