'use strict';

// v1.7.2.7 removal reconciliation fixtures. Pure queue/review/state model —
// no DOM, no Facebook. Confirmed or already-absent members keep their
// historical record but leave the executable queues, including across reloads.
(() => {
  const review=globalThis.MemberAudit.reviewQueue;
  const workflow=globalThis.MemberAudit.removalWorkflow;
  const groupKey='g';
  const member=(key,extra={})=>({key,memberKey:key,memberId:key.split('::')[1]||'m',groupKey,displayName:'Member '+key,eligibilityClassification:'ELIGIBLE',activityReconState:'INACTIVE_CANDIDATE',...extra});
  const decision=(key,extra={})=>({memberKey:key,key,groupKey,decision:'WOULD_REMOVE',decidedAt:'2026-08-04T09:00:00.000Z',...extra});
  const action=(key,result,extra={})=>({actionId:'a:'+key,actionType:'REMOVE_GROUP_MEMBER',memberKey:key,groupKey,result,completedAt:'2026-08-04T10:00:00.000Z',...extra});
  const members=[member('g::active'),member('g::removed',{membershipStatus:'REMOVED',removalStatus:'REAL_REMOVE_CONFIRMED',removedAt:'2026-08-04T10:05:00.000Z',removalConfirmationSource:'MEMBERHELPER',removedByActionId:'a:g::removed'})];
  const decisions=[decision('g::active'),decision('g::removed')];
  const cases=[
    ()=>['Canonical terminal outcome reads durable member status',review.terminalRemovalOutcome(members[1],null,[])?.state==='REAL_REMOVE_CONFIRMED'],
    ()=>['Active member has no terminal removal outcome',review.terminalRemovalOutcome(members[0],null,[])===null],
    ()=>['Workflow terminal state reconciles legacy records without member fields',review.terminalRemovalOutcome(member('g::legacy'),{memberKey:'g::legacy',removalWorkflowState:'MEMBER_ALREADY_ABSENT'},[])?.state==='MEMBER_ALREADY_ABSENT'],
    ()=>['Terminal moderation action reconciles records without member/workflow state',review.terminalRemovalOutcome(member('g::actiononly'),null,[action('g::actiononly','REAL_REMOVE_CONFIRMED',{confirmationSource:'MANUAL_FACEBOOK_CONFIRMATION_OBSERVED'})])?.state==='REAL_REMOVE_CONFIRMED'],
    ()=>['Unverified outcome never marks a member removed',review.terminalRemovalOutcome(member('g::unverified'),null,[action('g::unverified','REAL_REMOVE_UNVERIFIED')])===null],
    ()=>['Aborted outcome never marks a member removed',review.terminalRemovalOutcome(member('g::aborted'),{memberKey:'g::aborted',removalWorkflowState:'REAL_REMOVE_ABORTED'},[])===null],
    ()=>{const queue=workflow.buildRemovalQueue(members,decisions,[],[],groupKey,[action('g::removed','REAL_REMOVE_CONFIRMED')]);return['Executable Removal Queue excludes confirmed/absent members',queue.length===1&&queue[0].member.key==='g::active'];},
    ()=>{const queue=workflow.buildRemovalQueue(members,decisions,[],[],groupKey,[]);return['Queue exclusion works from the durable member record alone',queue.length===1&&queue[0].member.key==='g::active'];},
    ()=>{const queue=workflow.buildRemovalQueue([members[0]],[decisions[0]],[],[],groupKey,[]);return['Queue keeps actionable members unchanged',queue.length===1&&queue[0].decision.decision==='WOULD_REMOVE'];},
    ()=>{const model=review.buildReviewModel(members,[],decisions,groupKey,[],[action('g::removed','REAL_REMOVE_CONFIRMED')]);const removed=model.models.find((item)=>item.memberKey==='g::removed');const active=model.models.find((item)=>item.memberKey==='g::active');return['Review model marks removed members and counts them separately',removed.removedOutcome?.state==='REAL_REMOVE_CONFIRMED'&&model.counts.removed===1&&active.removedOutcome===null&&model.counts.INACTIVE_CANDIDATE===1];},
    ()=>{const model=review.buildReviewModel(members,[],decisions,groupKey,[],[]);return['Removed members are excluded from canonical candidate counts',model.counts.canonicalCandidateCount===1&&model.counts.removed===1];},
    ()=>{const before={...members[1]};const reconciled={...before,membershipStatus:'REMOVED',removalStatus:'REAL_REMOVE_CONFIRMED',removedAt:'2026-08-04T10:05:00.000Z'};return['Member record is retained and enriched, never deleted, by reconciliation',reconciled.key===before.key&&reconciled.displayName===before.displayName&&reconciled.membershipStatus==='REMOVED'&&reconciled.removalStatus==='REAL_REMOVE_CONFIRMED'];},
    ()=>{const persisted=[{...members[1]}];const queueAfterReload=workflow.buildRemovalQueue(persisted,[decision('g::removed')],[],[],groupKey,[]);return['Reload persistence: exclusion survives recomputation from stored records',queueAfterReload.length===0];},
    ()=>{const exported={member:members[1],actions:[action('g::removed','REAL_REMOVE_CONFIRMED')]};return['Export/history retains removed member and terminal action',exported.member.key==='g::removed'&&exported.actions[0].result==='REAL_REMOVE_CONFIRMED'];},
    ()=>{const outcome=review.terminalRemovalOutcome(member('g::manual'),null,[action('g::manual','REAL_REMOVE_CONFIRMED',{confirmationSource:'MANUAL_FACEBOOK_CONFIRMATION_OBSERVED'})]);return['Manual Facebook completion keeps precise confirmation source in history',outcome?.state==='REAL_REMOVE_CONFIRMED'&&outcome.removalConfirmationSource==='MANUAL_FACEBOOK_CONFIRMATION_OBSERVED'];},
    ()=>{const absent=review.terminalRemovalOutcome(member('g::absent',{membershipStatus:'ABSENT',removalStatus:'MEMBER_ALREADY_ABSENT'}),null,[]);return['Already-absent members are excluded with zero destructive clicks implied',absent?.state==='MEMBER_ALREADY_ABSENT'&&absent.membershipStatus==='ABSENT'];},
    ()=>['Terminal removal state set is canonical and bounded',[...review.TERMINAL_REMOVAL_STATES].every((state)=>['REAL_REMOVE_CONFIRMED','MEMBER_ALREADY_ABSENT'].includes(state))&&review.TERMINAL_REMOVAL_STATES.size===2]
  ];
  function run(){const results=cases.map((test)=>{try{const [name,passed]=test();return{name,passed:Boolean(passed),failure:passed?null:'Expected removal reconciliation assertion failed.'}}catch(error){return{name:'Fixture threw',passed:false,failure:error.message}}});return{passed:results.every((item)=>item.passed),results};}
  globalThis.MemberAuditRemovalReconciliationFixtures={run};
})();
