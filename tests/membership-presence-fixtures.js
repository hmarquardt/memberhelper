'use strict';

(() => {
  const api = globalThis.MemberAudit.realRemoval;
  const identity = (extra = {}) => ({
    expectedGroupKey: 'g', expectedMemberId: 'm', observedGroupKey: 'g', observedMemberId: 'm',
    facebookIdentityVerified: true, ...extra
  });
  const safeControl = (extra = {}) => ({
    label: 'Remove member', allowed: true, semanticIntent: 'REMOVE_MEMBER_FROM_GROUP', denylistMatch: false,
    ...extra
  });
  const presence = (extra = {}) => api.evaluateLiveMembershipPresence({
    identity: identity(), menuContext: { verified: true }, selectedRemovalControl: safeControl(), ...extra
  });
  const localPreflight = (membershipPresence, deferMembershipPresence = false) => {
    const member={key:'g::m',memberId:'m',groupKey:'g',displayName:'Jane Example',eligibilityClassification:'ELIGIBLE',activityReconState:'INACTIVE_CANDIDATE'};
    const classification={memberKey:'g::m',classification:'INACTIVE_CANDIDATE'};
    const decision=globalThis.MemberAudit.removalWorkflow.buildDecision(member,classification,null,'WOULD_REMOVE','', '2026-08-03T10:00:00.000Z');
    const workflow=globalThis.MemberAudit.removalWorkflow.workflowForDecision(member,decision,null,'2026-08-03T10:00:00.000Z');
    return api.buildRealRemovalPreflight({
      member,decision,workflow,classification,actions:[],
      settings:{realRemovalEnabled:true,realRemovalAcknowledgedVersion:'1.7.2'},extensionVersion:'1.7.2',
      observedIdentity:{groupKey:'g',memberId:'m',displayName:'Jane Example'},membershipPresence,deferMembershipPresence,targetCount:1
    });
  };
  const cases = [
    () => { const x=presence(); return ['Safe member-menu removal control verifies current membership',x.verified&&x.status==='CURRENT_MEMBER_VERIFIED']; },
    () => { const x=presence(); return ['Removal control is recorded as strongest presence evidence',x.strongestEvidence==='LIVE_MEMBER_REMOVAL_CONTROL'&&x.evidence[0]?.label==='Remove member']; },
    () => { const x=api.evaluateLiveMembershipPresence({identity:identity()}); return ['Exact group/member route alone remains insufficient',!x.verified&&x.status==='MEMBER_PRESENCE_UNVERIFIED']; },
    () => { const x=presence({selectedRemovalControl:safeControl({label:'Remove and ban',allowed:false,semanticIntent:'UNSAFE_OR_AMBIGUOUS',denylistMatch:true})}); return ['Unsafe combined option cannot authorize membership removal',!x.verified]; },
    () => { const x=presence({selectedRemovalControl:safeControl({label:'Options',allowed:false,semanticIntent:'UNSAFE_OR_AMBIGUOUS'})}); return ['Generic Options does not prove membership',!x.verified]; },
    () => { const x=api.evaluateLiveMembershipPresence({identity:identity(),memberPage:{text:'Joined about 7 months ago'}}); return ['Join text alone is insufficient',!x.verified]; },
    () => { const x=api.evaluateLiveMembershipPresence({identity:identity(),memberPage:{explicitlyAbsent:true,absenceText:'Former member'}}); return ['Explicit former-member state resolves already absent',x.alreadyAbsent&&x.status==='MEMBER_ALREADY_ABSENT']; },
    () => { const x=presence({identity:identity({observedMemberId:'other',facebookIdentityVerified:false})}); return ['Safe label cannot overcome member identity mismatch',!x.verified]; },
    () => { const x=presence({menuContext:{verified:false,menuOpened:false}}); return ['Safe label outside verified menu context is insufficient',!x.verified]; },
    () => { const x=api.evaluateLiveMembershipPresence({identity:identity(),memberSummary:{currentMemberVerified:true,label:'Member summary'}}); return ['Exact-page current Member Summary can verify presence',x.verified&&x.strongestEvidence==='LIVE_MEMBER_SUMMARY']; },
    () => { const x=api.evaluateLiveMembershipPresence({identity:identity(),memberPage:{explicitCurrentMemberWording:true,currentMemberText:'Current member'}}); return ['Explicit current-membership wording can verify presence',x.verified&&x.strongestEvidence==='LIVE_CURRENT_MEMBERSHIP_WORDING']; },
    () => { const x=localPreflight(api.evaluateLiveMembershipPresence({identity:identity()}),true); return ['Presence may be deferred until live member-menu discovery',x.allowed&&x.membershipPresenceDeferred]; },
    () => { const x=localPreflight(api.evaluateLiveMembershipPresence({identity:identity()})); return ['Unverified presence blocks finalized real preflight',!x.allowed&&x.blockingReasons.includes('MEMBER_PRESENCE_UNVERIFIED')]; },
    () => { const x=localPreflight(presence()); return ['Verified live removal control completes local real preflight',x.allowed&&x.facebookMemberPresent===true]; },
    () => { const local=localPreflight(presence());const discovery={result:'DIAGNOSTIC_SAFE_REMOVE_CONTROL_FOUND',selectedCandidate:safeControl(),observedControls:[safeControl()],triggerDiscovery:{},menuDetection:{menuOpened:true},neutralMenuClickCount:1,destructiveClickCount:0,destructiveClickAttempted:false};const x=api.buildLivePreflightResult({localPreflight:local,discovery,preflightId:'presence-p',member:{key:'g::m',memberId:'m',groupKey:'g'}});return ['Successful live preflight persists membership-presence evidence',x.allowed&&x.membershipPresence?.strongestEvidence==='LIVE_MEMBER_REMOVAL_CONTROL'&&x.destructiveClickCount===0]; },
    () => { const local=localPreflight(api.evaluateLiveMembershipPresence({identity:identity()}));const x=api.buildLivePreflightResult({localPreflight:local,preflightId:'presence-fail',member:{key:'g::m'}});return ['Presence failure uses explicit preflight result',x.result==='MEMBER_PRESENCE_UNVERIFIED']; }
  ];
  function run(){const results=cases.map((test)=>{try{const [name,passed]=test();return{name,passed:Boolean(passed),failure:passed?null:'Expected membership-presence assertion failed.'}}catch(error){return{name:'Fixture threw',passed:false,failure:error.message}}});return{passed:results.every((item)=>item.passed),results};}
  globalThis.MemberAuditMembershipPresenceFixtures={run};
})();
