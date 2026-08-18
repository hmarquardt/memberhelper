'use strict';

importScripts('real-removal-session.js', 'real-removal-focus.js', 'real-removal.js');
const realSession = globalThis.MemberAudit.realRemovalSession;
const realRemoval = globalThis.MemberAudit.realRemoval;

const DB_NAME = 'facebook-group-member-audit';
const DB_VERSION = 2;
const STORES = [
  { name: 'members', keyPath: 'key' },
  { name: 'scanRuns', keyPath: 'id' },
  { name: 'classifications', keyPath: 'key' },
  { name: 'manualDecisions', keyPath: 'key' },
  { name: 'removalWorkflows', keyPath: 'key' },
  { name: 'moderationActions', keyPath: 'actionId' },
  { name: 'diagnostics', keyPath: 'id', autoIncrement: true },
  { name: 'settings', keyPath: 'key' }
];
const AUDIT_STORES = ['members', 'scanRuns', 'classifications', 'manualDecisions', 'removalWorkflows', 'moderationActions', 'diagnostics'];
let auditResetPromise = null;
let realRemovalStartInProgress = false;
let removalDiagnosticStartInProgress = false;
let realSessionStartupRecoveryPromise = null;
const CONTENT_SCRIPT_READY_TIMEOUT_MS = 15000;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForMemberHelperPageReady(tabId, groupKey, memberId, timeoutMs = CONTENT_SCRIPT_READY_TIMEOUT_MS) {
  const startedAt=Date.now(); let attempts=0; let lastError=null; let contentResponded=false;
  while(Date.now()-startedAt<timeoutMs){
    attempts+=1;
    try{
      const response=await chrome.tabs.sendMessage(tabId,{type:'MEMBERHELPER_PAGE_READY'});
      if(response?.ready)contentResponded=true;
      if(response?.ready&&String(response.route?.groupKey)===String(groupKey)&&String(response.route?.memberKey)===String(memberId))return{...response,attempts,elapsedMs:Date.now()-startedAt};
      lastError=new Error('MEMBER_ROUTE_NOT_READY');
    }catch(error){lastError=error;}
    await wait(Math.min(250,Math.max(1,timeoutMs-(Date.now()-startedAt))));
  }
  const error=new Error(contentResponded?'MEMBER_ROUTE_TIMEOUT':'CONTENT_SCRIPT_READY_TIMEOUT');error.attempts=attempts;error.causeMessage=lastError?.message||null;throw error;
}

function actionTabRouteMatches(tab, session) {
  try {
    const url=new URL(tab?.url||'');
    const match=url.pathname.match(/^\/groups\/([^/]+)\/(?:user|member)\/([^/]+)\/?/i);
    return /(^|\.)facebook\.com$/.test(url.hostname)&&Boolean(match)&&decodeURIComponent(match[1])===String(session.groupKey)&&decodeURIComponent(match[2])===String(session.memberId);
  } catch (_) { return false; }
}

async function ensureRealRemovalActionTabForeground(sessionId, senderTabId = null) {
  const session=await transact('scanRuns','readonly',(store)=>store.get(sessionId));
  if(!session||session.type!=='real_removal_session')throw new Error('REAL_REMOVAL_SESSION_NOT_FOUND');
  if(!Number.isInteger(session.actionTabId))throw new Error('ACTION_TAB_CLOSED');
  if(Number.isInteger(senderTabId)&&senderTabId!==session.actionTabId)throw new Error('REAL_REMOVAL_SESSION_OWNER_MISMATCH');
  let tab;
  try{tab=await chrome.tabs.get(session.actionTabId)}catch(_){throw new Error('ACTION_TAB_CLOSED')}
  if(!actionTabRouteMatches(tab,session))throw new Error('ACTION_TAB_ROUTE_CHANGED');
  if(Number.isInteger(session.actionWindowId)&&tab.windowId!==session.actionWindowId)throw new Error('ACTION_WINDOW_CLOSED');
  const windowBefore=await chrome.windows.get(tab.windowId).catch(()=>null);
  if(!windowBefore)throw new Error('ACTION_WINDOW_CLOSED');
  const activeBefore=tab.active===true;
  const focusedBefore=windowBefore.focused===true&&windowBefore.state!=='minimized';
  const wasRequired=!(activeBefore&&focusedBefore);
  if(wasRequired){
    try{
      if(windowBefore.state==='minimized')await chrome.windows.update(tab.windowId,{state:'normal',focused:true});
      else await chrome.windows.update(tab.windowId,{focused:true});
      await chrome.tabs.update(tab.id,{active:true});
    }
    catch(_){throw new Error('ACTION_TAB_ACTIVATION_FAILED')}
  }
  let active=false,lastTab=null,lastWindow=null;
  for(let attempt=0;attempt<20;attempt+=1){
    const [current,window]=await Promise.all([chrome.tabs.get(tab.id).catch(()=>null),chrome.windows.get(tab.windowId).catch(()=>null)]);
    if(!current)throw new Error('ACTION_TAB_CLOSED');
    if(!window)throw new Error('ACTION_WINDOW_CLOSED');
    if(!actionTabRouteMatches(current,session))throw new Error('ACTION_TAB_ROUTE_CHANGED');
    lastTab=current;lastWindow=window;
    if(current.active&&window.focused&&window.state!=='minimized'){active=true;tab=current;break}
    await wait(50);
  }
  if(!active){
    if(lastWindow?.state==='minimized')throw new Error('ACTION_WINDOW_MINIMIZED');
    if(lastTab&&lastTab.active!==true)throw new Error('ACTION_TAB_NOT_ACTIVE');
    if(lastWindow&&lastWindow.focused!==true)throw new Error('ACTION_WINDOW_NOT_FOCUSED');
    throw new Error('ACTION_TAB_ACTIVATION_FAILED');
  }
  let pageReady;
  try{pageReady=await waitForMemberHelperPageReady(tab.id,session.groupKey,session.memberId,3000)}
  catch(error){throw new Error(error.message==='MEMBER_ROUTE_TIMEOUT'?'ACTION_TAB_ROUTE_CHANGED':'ACTION_TAB_CONTENT_SCRIPT_UNAVAILABLE')}
  const at=new Date().toISOString();
  const current=await transact('scanRuns','readonly',(store)=>store.get(session.id));
  if(current&&realSession.classify(current).classification!==realSession.CLASSIFICATIONS.RELEASED)await putRealSession(realSession.heartbeat(current,current.stage,{lastActionTabForegroundAt:at,lastActionTabFocusWasRequired:wasRequired}));
  return {ok:true,wasRequired,actionTabId:tab.id,actionWindowId:tab.windowId,tabActive:true,windowFocused:true,windowState:lastWindow?.state||'normal',routeReverified:true,contentScriptReady:pageReady?.ready===true,reacquiredAt:at};
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const store of STORES) {
        if (!db.objectStoreNames.contains(store.name)) {
          db.createObjectStore(store.name, store);
        }
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transact(storeName, mode, operation) {
  if (!STORES.some((store) => store.name === storeName)) throw new Error('Unknown store');
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      let request;
      try { request = operation(store); } catch (error) { reject(error); return; }
      tx.oncomplete = () => resolve(request && request.result);
      tx.onerror = () => reject(tx.error || (request && request.error));
      tx.onabort = () => reject(tx.error || new Error('Database transaction aborted'));
    });
  } finally {
    db.close();
  }
}

async function handleDatabaseMessage(message) {
  const { action, store, value, key } = message;
  if (action === 'put') {
    const previous=['members','classifications','manualDecisions'].includes(store)
      ? await transact(store,'readonly',(s)=>s.get(value?.memberKey||value?.key)) : null;
    const result=await transact(store,'readwrite',(s)=>s.put(value));
    if(['members','classifications','manualDecisions'].includes(store)){
      const memberKey=value?.memberKey||value?.key;
      const runs=await transact('scanRuns','readonly',(s)=>s.getAll());
      const active=runs.find((run)=>run.type==='real_removal_session'&&run.memberKey===memberKey&&realSession.classify(run).classification!==realSession.CLASSIFICATIONS.RELEASED);
      const relevant=(record={})=>store==='manualDecisions'
        ? JSON.stringify([record.decision,record.decidedAt,record.evidenceSnapshot])
        : store==='members'
          ? JSON.stringify([record.eligibilityClassification,record.activityReconState,record.memberId,record.groupKey,record.activityRecon?.completedAt,record.activityInspection?.completedAt])
          : JSON.stringify([record.classification,record.inspectedAt,record.recencyAssessment?.mostRecentActivityAt,record.inactivityAssessment?.reasonCodes]);
      if(active&&relevant(previous)!==relevant(value)&&!realSession.destructiveMayHaveStarted(active))await putRealSession(realSession.release(realSession.heartbeat(active,realSession.STAGES.ABORTED,{status:'REAL_REMOVE_ABORTED',stopReason:`${store.toUpperCase()}_CHANGED`}),'CANONICAL_RECORD_CHANGED',new Date().toISOString(),'CANONICAL_DATA_CHANGE'));
    }
    return result;
  }
  if (action === 'get') return transact(store, 'readonly', (s) => s.get(key));
  if (action === 'getAll') return transact(store, 'readonly', (s) => s.getAll());
  if (action === 'delete') return transact(store, 'readwrite', (s) => s.delete(key));
  if (action === 'clear') return transact(store, 'readwrite', (s) => s.clear());
  throw new Error('Unsupported database action');
}

async function putRealSession(session) {
  await transact('scanRuns', 'readwrite', (store) => store.put(session));
  if(session.releasedAt&&Number.isInteger(session.actionTabId))chrome.tabs.sendMessage(session.actionTabId,{type:'REAL_REMOVAL_SESSION_RELEASED',payload:publicRealSession(session)}).catch(()=>{});
  return session;
}

function publicRealSession(session, now = new Date().toISOString()) {
  if (!session) return null;
  const state = realSession.classify(session, now);
  const value = state.session;
  return {
    sessionId:value.sessionId || value.id, memberKey:value.memberKey, memberId:value.memberId, groupKey:value.groupKey,
    displayName:value.displayName || null, stage:value.stage, status:value.status,
    intent:realSession.normalizeIntent(value), continuedToExecution:value.continuedToExecution === true,
    acquiredAt:value.acquiredAt, updatedAt:value.updatedAt, heartbeatAt:value.heartbeatAt,
    releasedAt:value.releasedAt, releaseAt:value.releaseAt, releaseReason:value.releaseReason,
    releaseSource:value.releaseSource, previousStage:value.previousStage,
    destructiveActionStarted:value.destructiveActionStarted, destructiveClickAttempted:value.destructiveClickAttempted,
    destructiveClickSentAt:value.destructiveClickSentAt, ownerTabId:value.ownerTabId, ownerWindowId:value.ownerWindowId,
    actionTabId:value.actionTabId, preflightId:value.preflightId || null, actionId:value.actionId || null,
    lifecycleClassification:state.classification, stale:state.stale, ageMs:state.ageMs,
    canClearStale:realSession.canClearStale(value,now)
  };
}

async function reconcileMissingRealRemovalActionTabs(now = new Date().toISOString()) {
  const runs=await transact('scanRuns','readonly',(store)=>store.getAll());
  const sessions=runs.filter((run)=>run.type==='real_removal_session'&&realSession.classify(run,now).classification!==realSession.CLASSIFICATIONS.RELEASED&&Number.isInteger(run.actionTabId));
  let repaired=0;
  for(const session of sessions){
    const tab=await chrome.tabs.get(session.actionTabId).catch(()=>null);
    if(tab)continue;
    await putRealSession(realSession.afterActionTabClosed(session,now));
    repaired+=1;
  }
  return repaired;
}

async function reconcileRealSessionsForAcquisition(now = new Date().toISOString()) {
  await reconcileMissingRealRemovalActionTabs(now);
  const runs = await transact('scanRuns','readonly',(store)=>store.getAll());
  const sessions = runs.filter((run)=>run.type==='real_removal_session');
  const reconciliation = realSession.reconcileForAcquisition(sessions,now);
  for (const repaired of reconciliation.repaired) await putRealSession(repaired);
  const released = sessions.map((session)=>reconciliation.repaired.find((item)=>item.id===session.id)||session)
    .filter((session)=>realSession.classify(session,now).classification===realSession.CLASSIFICATIONS.RELEASED)
    .sort((a,b)=>String(b.releasedAt||b.updatedAt||'').localeCompare(String(a.releasedAt||a.updatedAt||'')));
  for (const old of released.slice(50)) await transact('scanRuns','readwrite',(store)=>store.delete(old.id));
  return { ...reconciliation, runs, blockingSession:reconciliation.blockingSession ? publicRealSession(reconciliation.blockingSession.session,now) : null };
}

async function releaseRealSessionById(sessionId, reason, { requireClearable = false, requesterTabId = null, releaseSource = null } = {}) {
  const session = await transact('scanRuns','readonly',(store)=>store.get(sessionId));
  if (!session || session.type!=='real_removal_session') throw new Error('REAL_REMOVAL_SESSION_NOT_FOUND');
  if(!requireClearable&&Number.isInteger(requesterTabId)&&![session.ownerTabId,session.controlTabId,session.actionTabId].includes(requesterTabId))throw new Error('REAL_REMOVAL_SESSION_OWNER_MISMATCH');
  if (requireClearable && !realSession.canClearStale(session)) throw new Error('REAL_REMOVAL_SESSION_NOT_SAFE_TO_CLEAR');
  const released = realSession.release(session,reason,new Date().toISOString(),releaseSource|| (requireClearable?'USER_STALE_CLEAR':'EXPLICIT_REQUEST'));
  await putRealSession(released);
  return publicRealSession(released);
}

async function updateRealSessionLifecycle(sessionId, stage, updates = {}, senderTabId = null) {
  const stored = await transact('scanRuns','readonly',(store)=>store.get(sessionId));
  if (!stored || stored.type!=='real_removal_session') throw new Error('REAL_REMOVAL_SESSION_NOT_FOUND');
  if (Number.isInteger(senderTabId) && stored.actionTabId!==senderTabId) throw new Error('REAL_REMOVAL_SESSION_OWNER_MISMATCH');
  const lifecycle=realSession.classify(stored);
  if(lifecycle.classification===realSession.CLASSIFICATIONS.STALE_PRE_DESTRUCTIVE){await putRealSession(realSession.release(lifecycle.session,'PREFLIGHT_TTL_EXPIRED',new Date().toISOString(),'LIFECYCLE_UPDATE'));throw new Error('REAL_REMOVAL_SESSION_EXPIRED');}
  if(lifecycle.classification===realSession.CLASSIFICATIONS.RELEASED)throw new Error('REAL_REMOVAL_SESSION_RELEASED');
  const updated = realSession.heartbeat(stored,stage,updates);
  await putRealSession(updated);
  return publicRealSession(updated);
}

async function recoverRealSessionsAfterWorkerStart() {
  await reconcileMissingRealRemovalActionTabs();
  const runs = await transact('scanRuns','readonly',(store)=>store.getAll());
  const sessions = runs.filter((run)=>run.type==='real_removal_session' && realSession.classify(run).classification!==realSession.CLASSIFICATIONS.RELEASED);
  for (const session of sessions) {
    const [settings,member,decision]=await Promise.all([
      transact('settings','readonly',(store)=>store.get('global')),
      transact('members','readonly',(store)=>store.get(session.memberKey)),
      transact('manualDecisions','readonly',(store)=>store.get(session.memberKey))
    ]);
    const token=session.preflightAuthorization||{};
    const reconAt=member?.activityRecon?.completedAt||member?.activityInspection?.completedAt||member?.updatedAt||null;
    let invalidReason=null;
    if(!realRemoval.gateAllowsIntent(settings,realSession.normalizeIntent(session))) invalidReason='FEATURE_GATE_DISABLED';
    else if(member?.key!==session.memberKey||String(member?.memberId)!==String(session.memberId)||String(member?.groupKey)!==String(session.groupKey)) invalidReason='IDENTITY_INVALIDATED';
    else if(member?.eligibilityClassification!=='ELIGIBLE'||member?.activityReconState!=='INACTIVE_CANDIDATE') invalidReason='CLASSIFICATION_CHANGED';
    else if(decision?.decision!=='WOULD_REMOVE') invalidReason='DECISION_CHANGED';
    else if((token.decisionAt&&token.decisionAt!==decision.decidedAt)||(token.reconAt&&token.reconAt!==reconAt)) invalidReason='EVIDENCE_CHANGED';
    const localValid=!invalidReason;
    const recovered=realSession.recoverAfterRestart(session,new Date().toISOString(),{localValid});
    await putRealSession(!localValid&&!realSession.destructiveMayHaveStarted(recovered)&&realSession.classify(recovered).classification!==realSession.CLASSIFICATIONS.RELEASED
      ? realSession.release(recovered,invalidReason,new Date().toISOString(),'SERVICE_WORKER_RECOVERY') : recovered);
  }
  return sessions.length;
}

async function migrateDurableRealRemovalPreference() {
  const settings=await transact('settings','readonly',(store)=>store.get('global'));
  if(!settings)return false;
  const enabled=settings.realRemovalEnabled===true;
  if(settings.realRemovalPreferenceSchemaVersion===1&&settings.realRemovalEnabled===enabled)return enabled;
  await transact('settings','readwrite',(store)=>store.put({...settings,key:'global',realRemovalEnabled:enabled,realRemovalPreferenceSchemaVersion:1,realRemovalPreferenceMigratedAt:new Date().toISOString()}));
  return enabled;
}

async function initializeRealRemovalLifecycle() {
  await migrateDurableRealRemovalPreference();
  return recoverRealSessionsAfterWorkerStart();
}

async function expireRealSessionIfStale(sessionId) {
  const session=await transact('scanRuns','readonly',(store)=>store.get(sessionId));
  if(!session||session.type!=='real_removal_session')return false;
  const state=realSession.classify(session);
  if(state.classification!==realSession.CLASSIFICATIONS.STALE_PRE_DESTRUCTIVE)return false;
  await putRealSession(realSession.release(state.session,'PREFLIGHT_TTL_EXPIRED',new Date().toISOString(),'TTL_EXPIRY'));
  return true;
}

async function clearAllAuditData(requestingTabId = null) {
  const resetAt = new Date().toISOString();
  const [sessions, settings] = await Promise.all([
    transact('scanRuns', 'readonly', (store) => store.getAll()),
    transact('settings', 'readonly', (store) => store.get('global'))
  ]);
  const inspectionSessions = sessions.filter((item) =>
    (item.type === 'activity_recon_session' && Number.isInteger(item.inspectionTabId)) ||
    (item.type === 'real_removal_session' && Number.isInteger(item.actionTabId)) ||
    (item.type === 'removal_control_diagnostic_session' && Number.isInteger(item.diagnosticTabId))
  );
  const inspectionTabIds = [];
  for (const session of inspectionSessions) {
    try {
      const tabId = session.type === 'real_removal_session' ? session.actionTabId :
        session.type === 'removal_control_diagnostic_session' ? session.diagnosticTabId : session.inspectionTabId;
      const tab = await chrome.tabs.get(tabId);
      const actual = new URL(tab.url || '');
      const expected = new URL(session.currentProfileUrl || session.profileUrl || '');
      const actualMatch = actual.pathname.match(/^\/groups\/([^/]+)\/(?:user|member)\/([^/]+)/i);
      const expectedMatch = expected.pathname.match(/^\/groups\/([^/]+)\/(?:user|member)\/([^/]+)/i);
      if (/(^|\.)facebook\.com$/.test(actual.hostname) && actualMatch && expectedMatch && actualMatch[1] === expectedMatch[1] && actualMatch[2] === expectedMatch[2]) inspectionTabIds.push(tab.id);
    } catch (_) {}
  }

  let groupTabs = [];
  try { groupTabs = await chrome.tabs.query({ url: ['https://www.facebook.com/groups/*', 'https://facebook.com/groups/*'] }); } catch (_) {}
  if (Number.isInteger(requestingTabId) && !groupTabs.some((tab) => tab.id === requestingTabId)) groupTabs.push({ id: requestingTabId });
  await Promise.allSettled(groupTabs.filter((tab) => Number.isInteger(tab.id)).map((tab) => chrome.tabs.sendMessage(tab.id, { type: 'PREPARE_AUDIT_RESET' })));
  await Promise.allSettled(inspectionTabIds.map((tabId) => chrome.tabs.remove(tabId)));

  const db = await openDatabase();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction([...AUDIT_STORES, 'settings'], 'readwrite');
      for (const store of AUDIT_STORES) tx.objectStore(store).clear();
      tx.objectStore('settings').put(realRemoval.settingsAfterAuditReset(settings || { key:'global' },resetAt));
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error('Audit reset transaction failed'));
      tx.onabort = () => reject(tx.error || new Error('Audit reset transaction aborted'));
    });
  } finally { db.close(); }

  const remainingTabs = groupTabs.filter((tab) => Number.isInteger(tab.id) && !inspectionTabIds.includes(tab.id));
  await Promise.allSettled(remainingTabs.map((tab) => chrome.tabs.sendMessage(tab.id, { type: 'AUDIT_RESET_COMPLETE', resetAt })));
  return { resetAt, clearedStores: AUDIT_STORES, closedInspectionTabs: inspectionTabIds.length };
}

async function cancelCurrentRealRemoval(reason = 'Moderator cancelled current removal') {
  const at = new Date().toISOString();
  const [runs, workflows] = await Promise.all([
    transact('scanRuns', 'readonly', (store) => store.getAll()),
    transact('removalWorkflows', 'readonly', (store) => store.getAll())
  ]);
  const candidates = runs.filter((run) => run.type === 'real_removal_session' && realSession.classify(run,at).classification !== realSession.CLASSIFICATIONS.RELEASED);
  const cancellable = candidates.filter((run) => !realSession.destructiveMayHaveStarted(run));
  const uncertain = candidates.filter((run) => realSession.destructiveMayHaveStarted(run));
  await Promise.all(cancellable.map((run) => putRealSession(realSession.release(realSession.heartbeat(run,realSession.STAGES.ABORTED,{status:'REAL_REMOVE_ABORTED',stopReason:reason},at),'CANCEL_CURRENT_REMOVAL_PRE_DESTRUCTIVE',at,'CANCEL_CURRENT_REMOVAL'))));
  await Promise.all(uncertain.map((run) => putRealSession(realSession.markUncertain(run,reason,at))));
  const keys = new Set(cancellable.map((run) => run.memberKey));
  await Promise.all(workflows.filter((workflow) => keys.has(workflow.memberKey || workflow.key)).map((workflow) => transact('removalWorkflows', 'readwrite', (store) => store.put({ ...workflow, removalWorkflowState: 'REAL_REMOVE_ABORTED', stopReason: reason, updatedAt: at }))));
  const uncertainKeys=new Set(uncertain.map((run)=>run.memberKey));
  await Promise.all(workflows.filter((workflow)=>uncertainKeys.has(workflow.memberKey||workflow.key)).map((workflow)=>transact('removalWorkflows','readwrite',(store)=>store.put({...workflow,removalWorkflowState:'REAL_ACTION_STATE_UNCERTAIN',stopReason:reason,updatedAt:at}))));
  return { disabled: false, cancelledPreActionSessions: cancellable.length, uncertainSessionsRetained: uncertain.length };
}

async function disableRealRemoval(reason = 'Moderator disabled real removal') {
  const at = new Date().toISOString();
  const settings = await transact('settings', 'readonly', (store) => store.get('global'));
  await transact('settings', 'readwrite', (store) => store.put({ ...(settings || { key: 'global' }), key: 'global', realRemovalEnabled:false, realRemovalDisabledAt:at, updatedAt:at }));
  const cancelled = await cancelCurrentRealRemoval(reason);
  return { ...cancelled, disabled:true };
}

async function startRealRemovalSession(session, requestedUrl, senderTab) {
  if (!session || session.type !== 'real_removal_session' || session.requestedTargetCount !== 1) throw new Error('SINGLE_TARGET_REQUIRED');
  let parsed;
  try { parsed = new URL(String(requestedUrl || '')); } catch (_) { throw new Error('Invalid real-removal URL'); }
  const match = parsed.pathname.match(/^\/groups\/([^/]+)\/(?:user|member)\/([^/]+)\/?/i);
  if (!/(^|\.)facebook\.com$/.test(parsed.hostname) || !match || decodeURIComponent(match[1]) !== String(session.groupKey) || decodeURIComponent(match[2]) !== String(session.memberId)) throw new Error('Real-removal navigation identity mismatch');
  if (realSessionStartupRecoveryPromise) await realSessionStartupRecoveryPromise;
  const [settings, reconciliation] = await Promise.all([
    transact('settings', 'readonly', (store) => store.get('global')),
    reconcileRealSessionsForAcquisition()
  ]);
  const runs = reconciliation.runs;
  const intent = realSession.normalizeIntent(session);
  if (!realRemoval.gateAllowsIntent(settings, intent)) throw new Error('Real removal is disabled');
  if (!reconciliation.allowed) {
    const error = new Error('Another real-removal session is already active');
    error.activeSession = reconciliation.blockingSession;
    throw error;
  }
  if (runs.some((run) => run.type === 'activity_recon_session' && run.status === 'running')) throw new Error('Pause activity recon before starting a real removal');
  const now = new Date().toISOString();
  const stored = realSession.normalize({ ...session, sessionId:session.id, controlTabId:senderTab?.id||null,
    ownerTabId:senderTab?.id||null, ownerWindowId:senderTab?.windowId||null,
    stage:realSession.STAGES.ACQUIRED,status:'ACTIVE',activeLock:true,acquiredAt:now,createdAt:session.createdAt||now,
    updatedAt:now,heartbeatAt:now,destructiveActionStarted:false,destructiveClickAttempted:false,
    destructiveClickSentAt:null,destructiveClickDispatchStartedAt:null,destructiveClickDispatchCompletedAt:null });
  await transact('scanRuns', 'readwrite', (store) => store.put(stored));
  const reusableTabId = [...runs].reverse().find((run) => run.type === 'activity_recon_session' && Number.isInteger(run.inspectionTabId))?.inspectionTabId;
  try {
    let tab = null;
    if (Number.isInteger(reusableTabId)) {
      try { tab = await chrome.tabs.get(reusableTabId); } catch (_) {}
    }
    // Bind the tab ID before Facebook navigation so the content script can
    // identify its action session even on a very fast cached page load.
    if (!tab) tab = await chrome.tabs.create({ url: 'about:blank', active: true, openerTabId: senderTab?.id });
    const shouldReload = tab.url === parsed.href;
    const ready = realSession.heartbeat(stored,realSession.STAGES.OPENING_MEMBER,{ actionTabId:tab.id,actionWindowId:tab.windowId,status:'ACTIVE',navigationStartedAt:new Date().toISOString() });
    await transact('scanRuns', 'readwrite', (store) => store.put(ready));
    await chrome.tabs.update(tab.id, { url: parsed.href, active: true });
    if (shouldReload) await chrome.tabs.reload(tab.id);
    await chrome.windows.update(tab.windowId, { focused: true });
    const contentReady=await waitForMemberHelperPageReady(tab.id,session.groupKey,session.memberId);
    const current=await transact('scanRuns','readonly',(store)=>store.get(ready.id));
    if(current&&current.type==='real_removal_session'&&realSession.classify(current).classification!==realSession.CLASSIFICATIONS.RELEASED)await putRealSession(realSession.heartbeat(current,current.stage,{contentScriptReadyAt:contentReady.contentScriptReadyAt,contentScriptReadyAttempts:contentReady.attempts,contentScriptReadyElapsedMs:contentReady.elapsedMs,bridgeReadyAtHandshake:contentReady.bridgeReady===true}));
    setTimeout(()=>{expireRealSessionIfStale(ready.id).catch(()=>{});},realSession.PRE_DESTRUCTIVE_SESSION_TTL_MS+1000);
    return { tabId: tab.id, windowId: tab.windowId, sessionId: ready.id };
  } catch (error) {
    const current=await transact('scanRuns','readonly',(store)=>store.get(stored.id));
    if(current&&realSession.destructiveMayHaveStarted(current))await putRealSession(realSession.markUncertain(current,error.message));
    else if(current&&realSession.classify(current).classification!==realSession.CLASSIFICATIONS.RELEASED)await putRealSession(realSession.release(realSession.heartbeat(current,realSession.STAGES.ABORTED,{status:'REAL_REMOVE_ABORTED',stopReason:error.message}),['CONTENT_SCRIPT_READY_TIMEOUT','MEMBER_ROUTE_TIMEOUT'].includes(error.message)?error.message:'PRE_DESTRUCTIVE_OPEN_FAILED',new Date().toISOString(),'PAGE_READY_HANDSHAKE'));
    throw error;
  }
}

async function startRemovalControlDiagnostic(session, requestedUrl, senderTab) {
  if (!session || session.type !== 'removal_control_diagnostic_session' || session.requestedTargetCount !== 1 || session.diagnosticOnly !== true || session.destructiveClickAllowed !== false) throw new Error('INVALID_DIAGNOSTIC_SESSION');
  let parsed;
  try { parsed = new URL(String(requestedUrl || '')); } catch (_) { throw new Error('Invalid diagnostic URL'); }
  const match = parsed.pathname.match(/^\/groups\/([^/]+)\/(?:user|member)\/([^/]+)\/?/i);
  if (!/(^|\.)facebook\.com$/.test(parsed.hostname) || !match || decodeURIComponent(match[1]) !== String(session.groupKey) || decodeURIComponent(match[2]) !== String(session.memberId)) throw new Error('Diagnostic navigation identity mismatch');
  const [member, decision, runs] = await Promise.all([
    transact('members', 'readonly', (store) => store.get(session.memberKey)),
    transact('manualDecisions', 'readonly', (store) => store.get(session.memberKey)),
    transact('scanRuns', 'readonly', (store) => store.getAll())
  ]);
  if (!member || member.key !== session.memberKey || String(member.groupKey) !== String(session.groupKey) || String(member.memberId) !== String(session.memberId)) throw new Error('Diagnostic member identity mismatch');
  if (decision?.decision !== 'WOULD_REMOVE' || decision.memberKey !== member.key) throw new Error('HUMAN_WOULD_REMOVE_REQUIRED');
  const diagnosticTerminal = new Set(['DIAGNOSTIC_SAFE_REMOVE_CONTROL_FOUND', 'DIAGNOSTIC_REMOVE_CONTROL_NOT_FOUND', 'DIAGNOSTIC_REMOVE_CONTROL_AMBIGUOUS', 'DIAGNOSTIC_UNSAFE_OPTIONS_ONLY', 'DIAGNOSTIC_IDENTITY_MISMATCH', 'DIAGNOSTIC_MENU_NOT_FOUND', 'DIAGNOSTIC_MENU_TRIGGER_NOT_FOUND', 'DIAGNOSTIC_MENU_TRIGGER_AMBIGUOUS', 'DIAGNOSTIC_MENU_CONTEXT_AMBIGUOUS', 'DIAGNOSTIC_MENU_OPEN_FAILED', 'DIAGNOSTIC_FACEBOOK_WARNING', 'DIAGNOSTIC_ABORTED']);
  if (runs.some((run) => run.type === 'removal_control_diagnostic_session' && !diagnosticTerminal.has(run.status))) throw new Error('Another removal-control diagnostic is active');
  if (runs.some((run) => run.type === 'real_removal_session' && [realSession.CLASSIFICATIONS.ACTIVE_HEALTHY,realSession.CLASSIFICATIONS.DESTRUCTIVE_STATE_UNCERTAIN].includes(realSession.classify(run).classification))) throw new Error('A real-removal session is already active');
  const stored = { ...session, controlTabId: senderTab?.id || null, createdAt: session.createdAt || new Date().toISOString(), updatedAt: new Date().toISOString(), destructiveClickAttempted: false, destructiveClickSucceeded: false };
  await transact('scanRuns', 'readwrite', (store) => store.put(stored));
  const reusableTabId = [...runs].reverse().find((run) => run.type === 'activity_recon_session' && run.status !== 'running' && Number.isInteger(run.inspectionTabId))?.inspectionTabId;
  try {
    let tab = null;
    if (Number.isInteger(reusableTabId)) { try { tab = await chrome.tabs.get(reusableTabId); } catch (_) {} }
    if (!tab) tab = await chrome.tabs.create({ url: 'about:blank', active: true, openerTabId: senderTab?.id });
    const shouldReload = tab.url === parsed.href;
    const ready = { ...stored, diagnosticTabId: tab.id, diagnosticWindowId: tab.windowId, navigationStartedAt:new Date().toISOString(), updatedAt: new Date().toISOString() };
    await transact('scanRuns', 'readwrite', (store) => store.put(ready));
    await chrome.tabs.update(tab.id, { url: parsed.href, active: true });
    if (shouldReload) await chrome.tabs.reload(tab.id);
    await chrome.windows.update(tab.windowId, { focused: true });
    const contentReady=await waitForMemberHelperPageReady(tab.id,session.groupKey,session.memberId);
    const current=await transact('scanRuns','readonly',(store)=>store.get(ready.id));
    if(current)await transact('scanRuns','readwrite',(store)=>store.put({...current,contentScriptReadyAt:contentReady.contentScriptReadyAt,contentScriptReadyAttempts:contentReady.attempts,contentScriptReadyElapsedMs:contentReady.elapsedMs,bridgeReadyAtHandshake:contentReady.bridgeReady===true,updatedAt:new Date().toISOString()}));
    return { tabId: tab.id, windowId: tab.windowId, sessionId: ready.id };
  } catch (error) {
    const current=await transact('scanRuns','readonly',(store)=>store.get(stored.id));
    await transact('scanRuns', 'readwrite', (store) => store.put({ ...(current||stored), status: 'DIAGNOSTIC_ABORTED', stopReason: error.message, updatedAt: new Date().toISOString(), destructiveClickAttempted: false, destructiveClickSucceeded: false }));
    throw error;
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message && message.type === 'DB') {
    handleDatabaseMessage(message)
      .then((result) => sendResponse({ ok: true, result }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (message && message.type === 'CLEAR_AUDIT_DATA') {
    if (!auditResetPromise) auditResetPromise = clearAllAuditData(sender.tab?.id).finally(() => { auditResetPromise = null; });
    auditResetPromise.then((result) => sendResponse({ ok: true, result })).catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (message && message.type === 'CANCEL_CURRENT_REAL_REMOVAL') {
    cancelCurrentRealRemoval(message.reason).then((result) => sendResponse({ ok: true, result })).catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (message && (message.type === 'DISABLE_REAL_REMOVAL' || message.type === 'STOP_REAL_REMOVAL')) {
    disableRealRemoval(message.reason).then((result) => sendResponse({ ok: true, result })).catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (message && message.type === 'START_REAL_REMOVAL_SESSION') {
    if (realRemovalStartInProgress) { sendResponse({ ok: false, error: 'Another real-removal session is being started' }); return false; }
    realRemovalStartInProgress = true;
    startRealRemovalSession(message.session, message.url, sender.tab)
      .then((result) => sendResponse({ ok: true, result }))
      .catch((error) => sendResponse({ ok: false, error: error.message, activeSession: error.activeSession || null }))
      .finally(() => { realRemovalStartInProgress = false; });
    return true;
  }
  if(message&&message.type==='RESUME_REAL_REMOVAL_ONE_CLICK'){
    (async()=>{
      const session=await transact('scanRuns','readonly',(store)=>store.get(message.sessionId));
      if(!session||session.type!=='real_removal_session'||session.memberKey!==message.memberKey)throw new Error('REAL_REMOVAL_SESSION_NOT_FOUND');
      // A fresh explicit human REMOVE click upgrades any healthy pre-destructive
      // session (including PREFLIGHT_ONLY commissioning) to the production
      // intent. Uncertain/post-destructive sessions are never replaced.
      const resolution=realSession.resolveProductionResume(session,message.intent||realSession.INTENTS.EXPLICIT_REVIEW_REMOVE_BUTTON);
      if(!resolution.allowed)throw new Error(resolution.reason||'REAL_REMOVAL_SESSION_NOT_RESUMABLE');
      const production=resolution.intent===realSession.INTENTS.EXPLICIT_REVIEW_REMOVE_BUTTON;
      const updated=realSession.heartbeat(resolution.session,resolution.session.stage,{autoExecute:production,intent:resolution.intent,interactionMode:production?'ONE_CLICK_REVIEWED_REMOVE':'COMMISSIONING_PREFLIGHT',controlTabId:sender.tab?.id||resolution.session.controlTabId,ownerTabId:sender.tab?.id||resolution.session.ownerTabId});
      await putRealSession(updated);
      if(!Number.isInteger(updated.actionTabId))throw new Error('REAL_REMOVAL_ACTION_TAB_MISSING');
      const tab=await chrome.tabs.update(updated.actionTabId,{active:true});await chrome.windows.update(tab.windowId,{focused:true});
      const response=await chrome.tabs.sendMessage(updated.actionTabId,{type:'REAL_REMOVAL_RESUME_ONE_CLICK'}).catch(()=>null);
      if(!response?.ok||response.result===false)await chrome.tabs.reload(updated.actionTabId);
      return {sessionId:updated.id,tabId:updated.actionTabId,resumed:true,intent:resolution.intent,upgraded:resolution.upgraded===true};
    })().then((result)=>sendResponse({ok:true,result})).catch((error)=>sendResponse({ok:false,error:error.message}));
    return true;
  }
  if(message&&message.type==='REAL_REMOVAL_RECONCILE_UNCERTAIN_SESSION'){
    (async()=>{
      const session=await transact('scanRuns','readonly',(store)=>store.get(message.sessionId));
      if(!session||session.type!=='real_removal_session'||session.memberKey!==message.memberKey)throw new Error('REAL_REMOVAL_SESSION_NOT_FOUND');
      if(!realSession.destructiveMayHaveStarted(session))throw new Error('REAL_REMOVAL_SESSION_NOT_UNCERTAIN');
      const response=Number.isInteger(session.actionTabId)
        ? await chrome.tabs.sendMessage(session.actionTabId,{type:'REAL_REMOVAL_RECONCILE_UNCERTAIN_SESSION'}).catch(()=>null)
        : null;
      if(response?.ok)return {reconciled:Boolean(response.result?.reconciled),result:response.result?.result||null,reason:response.result?.reason||null,opened:false};
      // The original action tab may have been closed days ago. Rebind only
      // this already-uncertain session to a fresh exact member route. The
      // content path classifies/reconciles absence and cannot resume execution.
      const url=`https://www.facebook.com/groups/${encodeURIComponent(session.groupKey)}/user/${encodeURIComponent(session.memberId)}/`;
      const tab=await chrome.tabs.create({url:'about:blank',active:true,openerTabId:sender.tab?.id});
      const now=new Date().toISOString();
      await putRealSession({...session,actionTabId:tab.id,actionWindowId:tab.windowId,ownerTabId:null,ownerWindowId:tab.windowId,stage:realSession.STAGES.REAL_ACTION_STATE_UNCERTAIN,status:'REAL_ACTION_STATE_UNCERTAIN',updatedAt:now,heartbeatAt:now,reconciliationReboundAt:now,reconciliationMode:'READ_ONLY_RECONCILIATION_REBIND'});
      await chrome.tabs.update(tab.id,{url,active:true});
      await chrome.windows.update(tab.windowId,{focused:true});
      return {reconciled:false,result:null,reason:'READ_ONLY_RECONCILIATION_OPENED',opened:true,tabId:tab.id};
    })().then((result)=>sendResponse({ok:true,result})).catch((error)=>sendResponse({ok:false,error:error.message}));
    return true;
  }
  if(message&&message.type==='ENSURE_REAL_REMOVAL_ACTION_TAB_FOREGROUND'){
    ensureRealRemovalActionTabForeground(message.sessionId,sender.tab?.id)
      .then((result)=>sendResponse({ok:true,result}))
      .catch((error)=>sendResponse({ok:false,error:error.message}));
    return true;
  }
  if (message && message.type === 'START_REMOVAL_CONTROL_DIAGNOSTIC') {
    if (removalDiagnosticStartInProgress) { sendResponse({ ok: false, error: 'Another removal-control diagnostic is being started' }); return false; }
    removalDiagnosticStartInProgress = true;
    startRemovalControlDiagnostic(message.session, message.url, sender.tab)
      .then((result) => sendResponse({ ok: true, result }))
      .catch((error) => sendResponse({ ok: false, error: error.message }))
      .finally(() => { removalDiagnosticStartInProgress = false; });
    return true;
  }
  if (message && message.type === 'FORWARD_REAL_PREFLIGHT_UPDATE') {
    (async () => {
      const session = await transact('scanRuns', 'readonly', (store) => store.get(message.sessionId));
      if (!session || session.type !== 'real_removal_session' || session.actionTabId !== sender.tab?.id || !Number.isInteger(session.controlTabId)) throw new Error('Invalid real-preflight progress source');
      try {
        await chrome.tabs.sendMessage(session.controlTabId, { type: 'REAL_REMOVAL_PREFLIGHT_UPDATE', payload: message.payload });
      } catch (error) {
        if (!realSession.destructiveMayHaveStarted(session)) {
          await putRealSession(realSession.heartbeat(session,session.stage,{progressDeliveryState:'CONTROL_UI_DISCONNECTED',progressDeliveryError:error.message,controlUiDisconnectedAt:new Date().toISOString()}));
          return { forwarded:false, preserved:true };
        }
        await putRealSession(realSession.markUncertain(session,'MESSAGE_CHANNEL_LOST_AFTER_DESTRUCTIVE_START'));
        throw error;
      }
      return { forwarded: true };
    })().then((result) => sendResponse({ ok: true, result })).catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (message && message.type === 'FORWARD_REAL_ACTION_RESULT') {
    (async()=>{
      const session=await transact('scanRuns','readonly',(store)=>store.get(message.sessionId));
      if(!session||session.type!=='real_removal_session'||session.actionTabId!==sender.tab?.id)throw new Error('Invalid real-removal result source');
      if(Number.isInteger(session.controlTabId))await chrome.tabs.sendMessage(session.controlTabId,{type:'REAL_REMOVAL_ACTION_RESULT',payload:message.payload}).catch(()=>null);
      return {forwarded:Number.isInteger(session.controlTabId)};
    })().then((result)=>sendResponse({ok:true,result})).catch((error)=>sendResponse({ok:false,error:error.message}));
    return true;
  }
  if (message && message.type === 'UPDATE_REAL_REMOVAL_SESSION') {
    updateRealSessionLifecycle(message.sessionId,message.stage,message.updates||{},sender.tab?.id)
      .then((result)=>sendResponse({ok:true,result})).catch((error)=>sendResponse({ok:false,error:error.message}));
    return true;
  }
  if (message && message.type === 'RELEASE_REAL_REMOVAL_SESSION') {
    releaseRealSessionById(message.sessionId,message.reason||'SAFE_PRE_DESTRUCTIVE_RELEASE',{requesterTabId:sender.tab?.id,releaseSource:message.releaseSource})
      .then((result)=>sendResponse({ok:true,result})).catch((error)=>sendResponse({ok:false,error:error.message}));
    return true;
  }
  if (message && message.type === 'CLEAR_STALE_REAL_REMOVAL_SESSION') {
    releaseRealSessionById(message.sessionId,'USER_CLEARED_STALE_SESSION',{requireClearable:true,requesterTabId:sender.tab?.id})
      .then((result)=>sendResponse({ok:true,result})).catch((error)=>sendResponse({ok:false,error:error.message}));
    return true;
  }
  if (message && message.type === 'GET_REAL_REMOVAL_SESSION_STATUS') {
    (async()=>{
      if(realSessionStartupRecoveryPromise)await realSessionStartupRecoveryPromise;
      await reconcileMissingRealRemovalActionTabs();
      const runs=await transact('scanRuns','readonly',(store)=>store.getAll());
      const sessions=runs.filter((run)=>run.type==='real_removal_session').map((run)=>publicRealSession(run)).sort((a,b)=>String(b.acquiredAt||'').localeCompare(String(a.acquiredAt||'')));
      const active=sessions.find((item)=>item.lifecycleClassification!==realSession.CLASSIFICATIONS.RELEASED)||null;
      sendResponse({ok:true,result:{active,sessions:sessions.slice(0,50)}});
    })().catch((error)=>sendResponse({ok:false,error:error.message}));
    return true;
  }
  if (message && message.type === 'GET_TAB_CONTEXT') {
    sendResponse({ ok: true, tabId: sender.tab?.id || null, windowId: sender.tab?.windowId || null });
    return false;
  }
  if (message && message.type === 'NAVIGATE_INSPECTION_TAB') {
    const requestedUrl = String(message.url || '');
    let parsed;
    try { parsed = new URL(requestedUrl); } catch (_) { sendResponse({ ok: false, error: 'Invalid inspection URL' }); return false; }
    if (!/(^|\.)facebook\.com$/.test(parsed.hostname) || !/^\/groups\/[^/]+\/(?:user|member)\/[^/]+\/?/.test(parsed.pathname)) {
      sendResponse({ ok: false, error: 'Inspection navigation blocked outside a Facebook group-scoped member route' });
      return false;
    }
    (async () => {
      let tab = null;
      if (Number.isInteger(message.tabId)) {
        try {
          tab = await chrome.tabs.update(message.tabId, { url: requestedUrl, active: Boolean(message.active) });
          if (message.forceReload) await chrome.tabs.reload(tab.id);
        } catch (_) {}
      }
      if (!tab) tab = await chrome.tabs.create({ url: requestedUrl, active: Boolean(message.active), openerTabId: sender.tab?.id });
      sendResponse({ ok: true, tabId: tab.id, windowId: tab.windowId });
    })().catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (message && message.type === 'FOCUS_INSPECTION_TAB') {
    chrome.tabs.update(message.tabId, { active: true }).then((tab) => chrome.windows.update(tab.windowId, { focused: true })).then(() => sendResponse({ ok: true })).catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (message && message.type === 'FORWARD_INSPECTION_RESULT') {
    if (!Number.isInteger(message.controlTabId)) { sendResponse({ ok: false, error: 'Missing control tab' }); return false; }
    chrome.tabs.sendMessage(message.controlTabId, { type: 'ACTIVITY_INSPECTION_RESULT', payload: message.payload }).then(() => sendResponse({ ok: true })).catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  return false;
});

chrome.action.onClicked.addListener((tab) => {
  if (tab.id) chrome.tabs.sendMessage(tab.id, { type: 'TOGGLE_AUDIT_PANEL' }).catch(() => {});
});

// If Facebook redirects the dedicated inspection tab to login/checkpoint or
// outside the expected group member route, persist a pause. No bypass is tried.
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (!changeInfo.url) return;
  (async () => {
    const sessions = await transact('scanRuns', 'readonly', (store) => store.getAll());
    const diagnosticTerminal = new Set(['DIAGNOSTIC_SAFE_REMOVE_CONTROL_FOUND', 'DIAGNOSTIC_REMOVE_CONTROL_NOT_FOUND', 'DIAGNOSTIC_REMOVE_CONTROL_AMBIGUOUS', 'DIAGNOSTIC_UNSAFE_OPTIONS_ONLY', 'DIAGNOSTIC_IDENTITY_MISMATCH', 'DIAGNOSTIC_MENU_NOT_FOUND', 'DIAGNOSTIC_MENU_TRIGGER_NOT_FOUND', 'DIAGNOSTIC_MENU_TRIGGER_AMBIGUOUS', 'DIAGNOSTIC_MENU_CONTEXT_AMBIGUOUS', 'DIAGNOSTIC_MENU_OPEN_FAILED', 'DIAGNOSTIC_FACEBOOK_WARNING', 'DIAGNOSTIC_ABORTED']);
    const session = sessions.find((item) =>
      (item.type === 'activity_recon_session' && item.inspectionTabId === tabId && item.status === 'running') ||
      (item.type === 'real_removal_session' && item.actionTabId === tabId && realSession.classify(item).classification !== realSession.CLASSIFICATIONS.RELEASED) ||
      (item.type === 'removal_control_diagnostic_session' && item.diagnosticTabId === tabId && !diagnosticTerminal.has(item.status))
    );
    if (!session) return;
    let reason = null;
    try {
      const url = new URL(changeInfo.url);
      if (!/(^|\.)facebook\.com$/.test(url.hostname)) reason = 'Inspection tab left Facebook unexpectedly';
      else if (/\/(?:login|checkpoint|challenge)(?:\/|$)/i.test(url.pathname)) reason = `Facebook redirected inspection to a protected route: ${url.pathname}`;
      else if (!/^\/groups\/[^/]+\/(?:user|member)\/[^/]+\/?/i.test(url.pathname)) reason = `Inspection tab left the expected group-scoped member route: ${url.pathname}`;
      else if (session.type === 'real_removal_session' || session.type === 'removal_control_diagnostic_session') {
        const match = url.pathname.match(/^\/groups\/([^/]+)\/(?:user|member)\/([^/]+)/i);
        if (!match || decodeURIComponent(match[1]) !== String(session.groupKey) || decodeURIComponent(match[2]) !== String(session.memberId)) reason = session.type === 'real_removal_session' ? 'Real-removal action tab identity changed unexpectedly' : 'Diagnostic tab identity changed unexpectedly';
      }
    } catch (_) { reason = 'Inspection tab navigated to an invalid URL'; }
    if (!reason) return;
    const isReal = session.type === 'real_removal_session';
    const isDiagnostic = session.type === 'removal_control_diagnostic_session';
    let updated;
    if (isReal) {
      const routeChanged=/left the expected group-scoped member route|identity changed unexpectedly/i.test(reason);
      updated = realSession.destructiveMayHaveStarted(session)
        ? realSession.markUncertain(session,reason)
        : realSession.release(realSession.heartbeat(session,realSession.STAGES.ABORTED,{status:'REAL_REMOVE_ABORTED',stopReason:reason}),routeChanged?'ACTION_TAB_ROUTE_CHANGED':'TAB_NAVIGATION_INVALIDATED',new Date().toISOString(),'ACTION_TAB_NAVIGATION');
    } else updated = { ...session, status: isDiagnostic ? 'DIAGNOSTIC_ABORTED' : 'paused', stopReason: reason, updatedAt: new Date().toISOString(), ...(isDiagnostic ? { destructiveClickAttempted: false, destructiveClickSucceeded: false } : {}) };
    await transact('scanRuns', 'readwrite', (store) => store.put(updated));
    if (isReal) {
      const workflow = await transact('removalWorkflows', 'readonly', (store) => store.get(session.memberKey));
      if (workflow) await transact('removalWorkflows', 'readwrite', (store) => store.put({ ...workflow, removalWorkflowState: realSession.destructiveMayHaveStarted(session)?'REAL_ACTION_STATE_UNCERTAIN':'REAL_REMOVE_ABORTED', stopReason: reason, safetyMode: 'REAL_REMOVAL_ENABLED', updatedAt: new Date().toISOString() }));
    } else if (isDiagnostic) {
      const diagnosticResult = /login|checkpoint|challenge|blocked|warning/i.test(reason) ? 'DIAGNOSTIC_FACEBOOK_WARNING' : 'DIAGNOSTIC_IDENTITY_MISMATCH';
      await transact('diagnostics', 'readwrite', (store) => store.put({
        type: 'LIVE_REMOVAL_CONTROL_DIAGNOSTIC',
        diagnosticId: `removal-control-diagnostic:${session.memberKey}:${Date.now()}`,
        memberKey: session.memberKey, memberId: session.memberId, groupKey: session.groupKey,
        displayName: session.displayName, profileUrl: session.profileUrl,
        startedAt: session.createdAt, completedAt: new Date().toISOString(),
        realRemovalEnabledAtInspection: session.realRemovalEnabledAtInspection === true,
        expectedIdentity: { memberKey: session.memberKey, memberId: session.memberId, groupKey: session.groupKey, displayName: session.displayName, profileUrl: session.profileUrl },
        observedIdentity: null, identityVerified: false,
        diagnosticOnly: true, destructiveClickAllowed: false,
        menuOpenClickAttempted: false, menuOpened: false, menuControl: null,
        observedControls: [], selectedCandidate: null, result: diagnosticResult,
        destructiveControlObserved: false, destructiveClickAttempted: false, destructiveClickSucceeded: false,
        failureReason: reason, extensionVersion: chrome.runtime.getManifest().version
      }));
    } else if (Number.isInteger(updated.controlTabId)) {
      chrome.tabs.sendMessage(updated.controlTabId, { type: 'ACTIVITY_INSPECTION_RESULT', payload: { sessionId: updated.id, memberKey: updated.currentMemberKey, reconState: 'PAUSED', reason } }).catch(() => {});
    }
  })().catch(() => {});
});

chrome.tabs.onRemoved.addListener((tabId) => {
  (async()=>{
    const runs=await transact('scanRuns','readonly',(store)=>store.getAll());
    const session=runs.find((run)=>run.type==='real_removal_session'&&(run.actionTabId===tabId||run.ownerTabId===tabId||run.controlTabId===tabId)&&realSession.classify(run).classification!==realSession.CLASSIFICATIONS.RELEASED);
    if(!session)return;
    if(session.actionTabId!==tabId){
      await transact('scanRuns','readwrite',(store)=>store.put({...session,controlTabId:session.controlTabId===tabId?null:session.controlTabId,ownerTabId:session.ownerTabId===tabId?null:session.ownerTabId,controlUiDisconnectedAt:new Date().toISOString(),updatedAt:new Date().toISOString()}));
      return;
    }
    const updated=realSession.afterActionTabClosed(session);
    await putRealSession(updated);
  })().catch(()=>{});
});

realSessionStartupRecoveryPromise = initializeRealRemovalLifecycle().catch(()=>0);
chrome.runtime.onStartup.addListener(()=>{ realSessionStartupRecoveryPromise=initializeRealRemovalLifecycle().catch(()=>0); });
chrome.runtime.onInstalled.addListener(()=>{ realSessionStartupRecoveryPromise=initializeRealRemovalLifecycle().catch(()=>0); });
