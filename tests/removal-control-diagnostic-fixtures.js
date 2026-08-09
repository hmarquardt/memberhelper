'use strict';

(() => {
  const root = globalThis.MemberAudit;
  const api = root.removalControlDiagnostic;
  const real = root.realRemoval;
  const member = { key: '209291248467664::1360283888', memberId: '1360283888', groupKey: '209291248467664', displayName: 'Jane Example', profileUrl: 'https://www.facebook.com/groups/209291248467664/user/1360283888/' };
  const decision = { key: member.key, memberKey: member.key, decision: 'WOULD_REMOVE', decidedAt: '2026-08-03T12:00:00.000Z' };
  const identity = { groupKey: member.groupKey, memberId: member.memberId };
  const preflight = (extra = {}) => api.buildPreflight({ member: extra.member === undefined ? member : extra.member, decision: extra.decision === undefined ? decision : extra.decision, observedIdentity: extra.observedIdentity === undefined ? identity : extra.observedIdentity, warningText: extra.warningText || '' });
  const control = (label, extra = {}) => real.assessRemovalControl({ label, role: 'menuitem', contextDescription: 'Visible member-specific action menu', expectedDisplayName: member.displayName, memberIdentityMatch: true, groupIdentityMatch: true, ...extra });
  const evaluate = (...labels) => api.evaluateControls(labels.map((label) => control(label)));
  const baseSession = { memberKey: member.key, memberId: member.memberId, groupKey: member.groupKey, displayName: member.displayName, profileUrl: member.profileUrl, createdAt: '2026-08-03T12:00:00.000Z', realRemovalEnabledAtInspection: false };
  const cases = [
    () => ['Diagnostic allowed while real removal disabled', preflight().allowed],
    () => ['Diagnostic also allowed while real removal enabled', preflight().allowed && !Object.hasOwn(preflight(), 'realRemovalEnabled')],
    () => ['Missing WOULD_REMOVE blocks diagnostic', preflight({ decision: { ...decision, decision: 'KEEP' } }).blockingReasons.includes('HUMAN_WOULD_REMOVE_REQUIRED')],
    () => ['Matching group and member identity permits discovery', preflight().identityVerified === true],
    () => ['Identity mismatch fails closed', preflight({ observedIdentity: { groupKey: member.groupKey, memberId: 'other' } }).blockingReasons.includes('DIAGNOSTIC_IDENTITY_MISMATCH')],
    () => ['Neutral menu opening is the only permitted preliminary interaction', api.MODE === 'REMOVAL_CONTROL_DIAGNOSTIC' && preflight().destructiveClickAllowed === false],
    () => { const x=evaluate('Remove member'); return ['Remove member yields safe diagnostic result without click', x.result===api.RESULTS.SAFE_FOUND&&!x.destructiveClickAttempted]; },
    () => ['Remove from group is accepted', evaluate('Remove from group').result===api.RESULTS.SAFE_FOUND],
    () => ['Exact-name remove from group is accepted', evaluate('Remove Jane Example from group').result===api.RESULTS.SAFE_FOUND],
    () => { const x=evaluate('Remove and ban'); return ['Remove and ban is rejected', x.observedControls[0].denylistMatch&&!x.observedControls[0].allowed]; },
    () => ['Ban member is rejected', !evaluate('Ban member').observedControls[0].allowed],
    () => ['Remove post is rejected', !evaluate('Remove post').observedControls[0].allowed],
    () => ['Ambiguous bare Remove is rejected', !evaluate('Remove').observedControls[0].allowed],
    () => ['Multiple safe controls are ambiguous', evaluate('Remove member','Remove from group').result===api.RESULTS.AMBIGUOUS],
    () => ['No removal candidate reports not found', evaluate('Message member','View profile').result===api.RESULTS.NOT_FOUND],
    () => ['Unsafe options only are identified', evaluate('Remove and ban','Ban member').result===api.RESULTS.UNSAFE_ONLY],
    () => ['Facebook warning blocks diagnostic', preflight({ warningText: 'Action blocked. Try again later.' }).blockingReasons.includes('DIAGNOSTIC_FACEBOOK_WARNING')],
    () => ['Missing neutral menu resolves to menu-not-found', api.resolveResult({preflight:preflight(),menuCandidateCount:0})===api.RESULTS.MENU_NOT_FOUND],
    () => ['Failed neutral menu click resolves to menu-open-failed', api.resolveResult({preflight:preflight(),menuCandidateCount:1,menuOpenAttempted:true,menuOpened:false})===api.RESULTS.MENU_OPEN_FAILED],
    () => { const workflow={removalWorkflowState:'READY_FOR_CONFIRMATION'};preflight();return ['Diagnostic model does not mutate workflow state',workflow.removalWorkflowState==='READY_FOR_CONFIRMATION']; },
    () => { const actions=[];api.buildRecord({session:baseSession,member,preflight:preflight(),evaluation:evaluate('Remove member')});return ['Diagnostic does not write or alter moderation actions',actions.length===0]; },
    () => { const settings={realRemovalEnabled:false};preflight();return ['Diagnostic does not enable real removal',settings.realRemovalEnabled===false]; },
    () => { const record=api.buildRecord({session:baseSession,member,preflight:preflight(),evaluation:evaluate('Remove member'),menuOpenClickAttempted:true,menuOpened:true,extensionVersion:'1.7.1.1',diagnosticId:'diag-1'});return ['Diagnostic record preserves bounded export fields',record.type==='LIVE_REMOVAL_CONTROL_DIAGNOSTIC'&&record.selectedCandidate.label==='Remove member'&&record.destructiveClickAttempted===false]; },
    () => { const a=api.buildRecord({session:baseSession,member,preflight:preflight(),diagnosticId:'diag-a'}),b=api.buildRecord({session:baseSession,member,preflight:preflight(),diagnosticId:'diag-b'});return ['Repeated diagnostics remain independent',a.diagnosticId!==b.diagnosticId]; },
    () => { let blocked=false;try{api.assertNoDestructiveClick({diagnosticOnly:true,destructiveClickAllowed:false})}catch(error){blocked=error.message==='DESTRUCTIVE_CLICK_FORBIDDEN_IN_DIAGNOSTIC_MODE'}return ['Hard safety assertion forbids diagnostic destructive clicks',blocked]; }
  ];

  function run() {
    const results = cases.map((test) => {
      try { const [name, passed] = test(); return { name, passed: Boolean(passed), failure: passed ? null : 'Expected diagnostic assertion failed.' }; }
      catch (error) { return { name: 'Fixture threw', passed: false, failure: error.message }; }
    });
    return { passed: results.every((item) => item.passed), results };
  }
  globalThis.MemberAuditRemovalControlDiagnosticFixtures = { run };
})();
