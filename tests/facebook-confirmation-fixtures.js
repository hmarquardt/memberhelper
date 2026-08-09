'use strict';

// v1.7.2.7 Facebook confirmation modal fixtures. Pure semantic model only —
// no DOM, no Facebook, no destructive click. Hard invariant: no path confirms
// while an unsafe optional extra (ban / content deletion) is selected or its
// state is unknown.
(() => {
  const api=globalThis.MemberAudit.realRemoval;
  const V=api.CONFIRMATION_VERDICTS;
  const S=api.CONFIRMATION_SOURCES;
  const memberName='Aleisha Cornacchione';
  const dialogText=`Remove ${memberName} from this group? They will no longer be able to see or post in the group.`;
  const option=(label,extra={})=>({label,ariaLabel:label,type:'checkbox',role:'checkbox',checked:false,ariaChecked:'false',disabled:false,...extra});
  const button=(label)=>({label,ariaLabel:label,role:'button'});
  const surface=(options,buttons,text=dialogText)=>api.evaluateFacebookConfirmationSurface({text,memberName,options,buttons});
  const cases=[
    ()=>{const x=surface([option('Ban member'),option('Also delete their posts')],[button('Cancel'),button('Remove')]);return['Modal with ban and content options both OFF is safe to confirm',x.verdict===V.SAFE_TO_CONFIRM&&x.allUnsafeOptionsOff===true&&x.safeConfirmationControl?.label==='Remove'&&x.memberContextVerified===true];},
    ()=>{const x=surface([option('Ban member',{checked:true,ariaChecked:'true'})],[button('Remove')]);return['Ban option ON blocks confirmation',x.verdict===V.UNSAFE_OPTION_SELECTED&&x.unsafeOptions.some((item)=>item.semantic==='BAN_MEMBER'&&item.selected===true)];},
    ()=>{const x=surface([option('Ban member',{checked:true,ariaChecked:'true'})],[button('Remove')]);return['Selected ban checkbox with known state is safely deselectable',x.deselectableOptions.length===1&&x.deselectableOptions[0].semantic==='BAN_MEMBER'];},
    ()=>{const x=surface([option('Delete their recent posts',{checked:true,ariaChecked:'true'})],[button('Remove')]);return['Content-deletion option ON blocks confirmation',x.verdict===V.UNSAFE_OPTION_SELECTED&&x.unsafeOptions.some((item)=>item.semantic==='DELETE_MEMBER_CONTENT'&&item.selected===true)];},
    ()=>{const x=surface([option('Ban member',{checked:null,ariaChecked:null})],[button('Remove')]);return['Unknown ban option state blocks confirmation',x.verdict===V.UNSAFE_OPTION_STATE_UNKNOWN&&x.safeConfirmationControl===null];},
    ()=>{const x=surface([option('Ban member',{checked:null,ariaChecked:'mixed'})],[button('Remove')]);return['Mixed/indeterminate option state is treated as unknown',x.unsafeOptions[0].stateKnown===false&&x.verdict===V.UNSAFE_OPTION_STATE_UNKNOWN];},
    ()=>{const x=surface([],[button('Remove'),button('Remove member')]);return['Multiple plausible confirmation controls are ambiguous',x.verdict===V.AMBIGUOUS_CONFIRMATION&&x.safeConfirmationControl===null];},
    ()=>{const x=surface([],[button('Cancel')]);return['No safe confirmation control is reported explicitly',x.verdict===V.NO_SAFE_CONFIRMATION];},
    ()=>{const x=surface([option('Ban member')],[button('Confirm')]);return['Plain Confirm accepted only with removal-scoped dialog and unsafe options OFF',x.verdict===V.SAFE_TO_CONFIRM&&x.safeConfirmationControl?.label==='Confirm'];},
    ()=>{const x=api.evaluateFacebookConfirmationSurface({text:'Are you sure?',memberName,options:[],buttons:[button('Confirm')]});return['Bare Confirm rejected without removal-scoped dialog context',x.verdict===V.NO_SAFE_CONFIRMATION];},
    ()=>{const x=api.evaluateFacebookConfirmationSurface({text:'Remove this post?',memberName:null,options:[],buttons:[button('Remove')]});return['Confirmation context must scope member/group removal',x.memberContextVerified===false];},
    ()=>{const x=api.evaluateFacebookConfirmationSurface({text:`Remove ${memberName} from this group and ban them?`,memberName,options:[],buttons:[button('Remove')]});return['Ban wording in dialog text blocks confirmation',x.verdict!==V.SAFE_TO_CONFIRM&&x.unsafeText===true];},
    ()=>{const x=surface([option('Ban member',{checked:true,ariaChecked:'true',disabled:true})],[button('Remove')]);return['Disabled selected unsafe option is not deselectable',x.deselectableOptions.length===0&&x.verdict===V.UNSAFE_OPTION_SELECTED];},
    ()=>{const ban=api.assessConfirmationOption({label:'Ban member',type:'checkbox',checked:true,ariaChecked:'true'});const content=api.assessConfirmationOption({label:'Also delete their posts',type:'checkbox',checked:false,ariaChecked:'false'});return['Option semantics classify ban and content deletion separately',ban.semantic==='BAN_MEMBER'&&content.semantic==='DELETE_MEMBER_CONTENT'];},
    ()=>['MemberHelper never enables an unsafe option (deselection requires selected=true)',api.assessConfirmationOption({label:'Ban member',type:'checkbox',checked:false,ariaChecked:'false'}).safelyDeselectable===false&&api.assessConfirmationOption({label:'Delete their posts',type:'checkbox',checked:null,ariaChecked:null}).safelyDeselectable===false],
    ()=>{const x=surface([option('Ban member'),option('Also delete their posts')],[button(`Remove ${memberName} from group`)]);return['Named removal confirmation label is accepted in context',x.verdict===V.SAFE_TO_CONFIRM&&x.safeConfirmationControl?.semantic==='CONFIRM_REMOVE_MEMBER'];},
    ()=>{let confirmedWhileUnsafe=false;for(const checked of [true,false,null]){const x=surface([option('Ban member',{checked,ariaChecked:checked===null?null:String(checked)})],[button('Remove')]);if(x.verdict===V.SAFE_TO_CONFIRM&&checked!==false)confirmedWhileUnsafe=true;}return['Hard regression: no confirmation while ban state is selected or unknown',confirmedWhileUnsafe===false];},
    ()=>{const synthetic={removeMemberClicks:0,confirmationClicks:0,result:null,confirmationSource:null};synthetic.removeMemberClicks+=1;const x=surface([option('Ban member'),option('Also delete their posts')],[button('Remove')]);if(x.verdict===V.SAFE_TO_CONFIRM){synthetic.confirmationClicks+=1;synthetic.confirmationSource=S.MEMBERHELPER;synthetic.result='REAL_REMOVE_CONFIRMED';}return['Plain safe modal completes with one remove click and one confirmation click',synthetic.removeMemberClicks===1&&synthetic.confirmationClicks===1&&synthetic.result==='REAL_REMOVE_CONFIRMED'&&synthetic.confirmationSource==='MEMBERHELPER'];},
    ()=>{const synthetic={removeMemberClicks:1,extensionConfirmationClickSent:false,dialogDisappeared:true,memberAbsentAfter:true};const outcome=synthetic.memberAbsentAfter?'REAL_REMOVE_CONFIRMED':'REAL_REMOVE_UNVERIFIED';const confirmationSource=synthetic.extensionConfirmationClickSent?S.MEMBERHELPER:S.MANUAL_FACEBOOK_CONFIRMATION_OBSERVED;return['Manual Facebook confirmation reconciles without an extension confirmation click',outcome==='REAL_REMOVE_CONFIRMED'&&confirmationSource==='MANUAL_FACEBOOK_CONFIRMATION_OBSERVED'&&synthetic.extensionConfirmationClickSent===false];},
    ()=>['Confirmation sources distinguish MemberHelper vs manual Facebook completion',S.MEMBERHELPER==='MEMBERHELPER'&&S.MANUAL_FACEBOOK_CONFIRMATION_OBSERVED==='MANUAL_FACEBOOK_CONFIRMATION_OBSERVED'&&S.FACEBOOK_ABSENCE_OBSERVED==='FACEBOOK_ABSENCE_OBSERVED']
  ];
  function run(){const results=cases.map((test)=>{try{const [name,passed]=test();return{name,passed:Boolean(passed),failure:passed?null:'Expected Facebook confirmation assertion failed.'}}catch(error){return{name:'Fixture threw',passed:false,failure:error.message}}});return{passed:results.every((item)=>item.passed),results};}
  globalThis.MemberAuditFacebookConfirmationFixtures={run};
})();
