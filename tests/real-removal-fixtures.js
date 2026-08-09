'use strict';

(() => {
  const api = globalThis.MemberAudit.realRemoval;
  const workflowApi = globalThis.MemberAudit.removalWorkflow;
  const now = '2026-08-02T12:00:00.000Z';
  const version = '1.7.1';
  const groupKey = 'safe-group';
  const member = (extra = {}) => ({
    key: `${groupKey}::member-1`, memberId: 'member-1', groupKey,
    displayName: 'Jane Example', profileUrl: `https://www.facebook.com/groups/${groupKey}/user/member-1/`,
    eligibilityClassification: 'ELIGIBLE', eligibleForActivityReview: true,
    activityReconState: 'INACTIVE_CANDIDATE', ...extra
  });
  const classification = (extra = {}) => ({
    key: `${groupKey}::member-1`, memberKey: `${groupKey}::member-1`, groupKey,
    classification: 'INACTIVE_CANDIDATE', inspectedAt: '2026-08-01T12:00:00.000Z',
    inactivityAssessment: { confidence: 'MEDIUM' }, recencyAssessment: { recentActivityFound: false }, ...extra
  });
  const setup = (memberExtra = {}, classificationExtra = {}) => {
    const m = member(memberExtra);
    const c = classification(classificationExtra);
    const d = workflowApi.buildDecision(m, c, null, 'WOULD_REMOVE', '', '2026-08-02T10:00:00.000Z');
    const w = workflowApi.workflowForDecision(m, d, null, '2026-08-02T10:00:00.000Z');
    return { m, c, d, w };
  };
  const enabled = () => api.enableGate({ key: 'global' }, 'ENABLE REAL REMOVAL', version, now);
  const preflight = (overrides = {}) => {
    const x = setup(overrides.memberExtra, overrides.classificationExtra);
    return api.buildRealRemovalPreflight({
      member: overrides.member === undefined ? x.m : overrides.member,
      decision: overrides.decision === undefined ? x.d : overrides.decision,
      workflow: overrides.workflow === undefined ? x.w : overrides.workflow,
      classification: overrides.classification === undefined ? x.c : overrides.classification,
      actions: overrides.actions || [], settings: overrides.settings === undefined ? enabled() : overrides.settings,
      extensionVersion: version,
      observedIdentity: overrides.observedIdentity || { groupKey, memberId: 'member-1', displayName: 'Jane Example' },
      facebookMemberPresent: overrides.facebookMemberPresent === undefined ? true : overrides.facebookMemberPresent,
      warningText: overrides.warningText || '', targetCount: overrides.targetCount === undefined ? 1 : overrides.targetCount
    });
  };
  const control = (label, extra = {}) => api.assessRemovalControl({
    label, role: 'menuitem', contextDescription: 'Member action menu',
    expectedDisplayName: 'Jane Example', memberIdentityMatch: true, groupIdentityMatch: true, ...extra
  });
  const cases = [
    () => ['Absent gate defaults disabled', !api.realRemovalEnabled({}, version)],
    () => ['Explicit false gate is disabled', !api.realRemovalEnabled({realRemovalEnabled:false,realRemovalAcknowledgedVersion:version}, version)],
    () => ['Explicit enable acknowledgement enables gate', api.realRemovalEnabled(enabled(), version)],
    () => ['Malformed gate is disabled', !api.realRemovalEnabled({realRemovalEnabled:'true',realRemovalAcknowledgedVersion:version}, version)],
    () => ['Explicit disable turns durable gate off', !api.realRemovalEnabled(api.disableGate(enabled(), now), version)],
    () => ['Upgrade preserves explicitly enabled gate', api.realRemovalEnabled(enabled(), '1.7.2')],
    () => ['Candidate and WOULD_REMOVE pass preflight', preflight().allowed],
    () => { const x=setup(); return ['Candidate without WOULD_REMOVE is blocked', preflight({decision:{...x.d,decision:'KEEP'}}).blockingReasons.includes('HUMAN_WOULD_REMOVE_REQUIRED')]; },
    () => { const x=setup({activityReconState:'ACTIVE_EVIDENCE_FOUND'}); return ['ACTIVE blocks real preflight', preflight({member:x.m,decision:x.d,workflow:x.w,classification:{...x.c,classification:'ACTIVE'}}).blockingReasons.includes('ACTIVE_AFTER_WOULD_REMOVE')]; },
    () => { const x=setup({activityReconState:'UNKNOWN_ACTIVITY'}); return ['UNKNOWN blocks real preflight', preflight({member:x.m,decision:x.d,workflow:x.w,classification:{...x.c,classification:'UNKNOWN'}}).blockingReasons.includes('UNKNOWN_AFTER_WOULD_REMOVE')]; },
    () => { const x=setup({activityReconState:'INSPECTION_ERROR'}); return ['ERROR blocks real preflight', preflight({member:x.m,decision:x.d,workflow:x.w,classification:{...x.c,classification:'ERROR'}}).blockingReasons.includes('ERROR_AFTER_WOULD_REMOVE')]; },
    () => { const x=setup({eligibilityClassification:'GRACE_PERIOD',eligibleForActivityReview:false}); return ['Noneligible member blocks preflight', preflight({member:x.m,decision:x.d,workflow:x.w,classification:x.c}).blockingReasons.includes('ELIGIBILITY_CHANGED')]; },
    () => ['Matching group and member IDs verify identity', preflight().facebookIdentityVerified],
    () => ['Same name with different member ID fails identity', preflight({observedIdentity:{groupKey,memberId:'member-2',displayName:'Jane Example'}}).blockingReasons.includes('IDENTITY_MISMATCH')],
    () => ['Matching member with wrong group fails identity', preflight({observedIdentity:{groupKey:'other',memberId:'member-1',displayName:'Jane Example'}}).blockingReasons.includes('IDENTITY_MISMATCH')],
    () => ['Missing observed member ID fails closed', preflight({observedIdentity:{groupKey,memberId:null,displayName:'Jane Example'}}).blockingReasons.includes('IDENTITY_MISMATCH')],
    () => ['Remove member is allowed', control('Remove member').allowed],
    () => ['Remove from group is allowed', control('Remove from group').allowed],
    () => ['Named remove from group is allowed', control('Remove Jane Example from group').allowed],
    () => ['Remove and ban is rejected', !control('Remove and ban').allowed && control('Remove and ban').denylistMatch],
    () => ['Ban member is rejected', !control('Ban member').allowed],
    () => ['Remove post is rejected', !control('Remove post').allowed],
    () => ['Ambiguous Remove is rejected', !control('Remove').allowed],
    () => ['Wrong typed name is rejected', !workflowApi.confirmationMatches('Jane', 'Jane Example')],
    () => ['Case and whitespace normalized typed name is accepted', workflowApi.confirmationMatches('  jAnE   example ', 'Jane Example')],
    () => ['Partial typed name is rejected', !workflowApi.confirmationMatches('Example', 'Jane Example')],
    () => ['Plain scoped Facebook confirmation is allowed', api.assessConfirmationDialog({text:'Remove Jane Example from this group?',control:{label:'Remove',memberIdentityMatch:true,groupIdentityMatch:true}}).allowed],
    () => ['Facebook confirmation containing ban aborts', !api.assessConfirmationDialog({text:'Remove and ban Jane Example?',control:{label:'Remove',memberIdentityMatch:true,groupIdentityMatch:true}}).allowed],
    () => ['Selected destructive extras abort confirmation', !api.assessConfirmationDialog({text:'Remove Jane Example from this group?',destructiveExtrasSelected:true,control:{label:'Remove',memberIdentityMatch:true,groupIdentityMatch:true}}).allowed],
    () => ['CAPTCHA triggers safety stop', preflight({warningText:'Complete this CAPTCHA'}).blockingReasons.includes('FACEBOOK_SAFETY_STOP')],
    () => ['Action blocked warning triggers safety stop', preflight({warningText:'Action blocked. Try again later.'}).blockingReasons.includes('FACEBOOK_SAFETY_STOP')],
    () => ['Unexpected confirmation semantics abort', !api.assessConfirmationDialog({text:'Continue?',control:{label:'OK',memberIdentityMatch:true,groupIdentityMatch:true}}).allowed],
    () => ['Success plus member absent confirms removal', api.verificationOutcome({successText:'Member removed from the group',memberPresent:false,removalControlPresent:false,clickSent:true})===api.STATES.CONFIRMED],
    () => ['Click without reliable confirmation is unverified', api.verificationOutcome({clickSent:true,memberPresent:null,removalControlPresent:null})===api.STATES.UNVERIFIED],
    () => ['Already absent resolves without click', api.verificationOutcome({clickSent:false,memberPresent:false})===api.STATES.ABSENT],
    () => ['No click and no absence is failed', api.verificationOutcome({clickSent:false,memberPresent:true})===api.STATES.FAILED],
    () => ['Confirmed real action blocks duplicate', preflight({actions:[{memberKey:`${groupKey}::member-1`,result:'REAL_REMOVE_CONFIRMED'}]}).blockingReasons.includes('REAL_ACTION_ALREADY_ATTEMPTED')],
    () => ['Unverified real action blocks retry', preflight({actions:[{memberKey:`${groupKey}::member-1`,result:'REAL_REMOVE_UNVERIFIED'}]}).blockingReasons.includes('REAL_ACTION_ALREADY_ATTEMPTED')],
    () => ['Simulation alone does not block later real action', preflight({actions:[{memberKey:`${groupKey}::member-1`,result:'SIMULATED_SUCCESS'}]}).allowed],
    () => { let blocked=false;try{api.assertSingleTarget([member(),member({memberId:'member-2'})])}catch(error){blocked=error.message==='SINGLE_TARGET_REQUIRED'}return ['Two targets hard fail',blocked]; },
    () => ['Exactly one target is allowed', api.assertSingleTarget([member()]).memberId==='member-1'],
    () => ['Execution does not select a next member', !Object.hasOwn(api, 'executeQueue') && !Object.hasOwn(api, 'removeAll')]
  ];

  function run() {
    const results = cases.map((test) => {
      try { const [name, passed] = test(); return { name, passed: Boolean(passed), failure: passed ? null : 'Expected guarded real-removal assertion failed.' }; }
      catch (error) { return { name: 'Fixture threw', passed: false, failure: error.message }; }
    });
    return { passed: results.every((item) => item.passed), results };
  }

  globalThis.MemberAuditRealRemovalFixtures = { run };
})();
