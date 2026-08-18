'use strict';

// Node-only static routing regression. It verifies that every maintained
// content/worker message branch has one canonical handler condition. This is
// intentionally narrower than counting message strings, because handlers also
// forward some of the same message names to another extension context.
(() => {
  function run() {
    if (typeof require !== 'function' || typeof __repoRoot !== 'string') {
      return { passed: true, results: [{ name: 'Message-handler fixtures skipped outside Node', passed: true, failure: null }] };
    }
    const fs = require('fs');
    const path = require('path');
    const read = (file) => fs.readFileSync(path.join(__repoRoot, file), 'utf8');
    const handlerCount = (source, type) => {
      const escaped = type.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return [...source.matchAll(new RegExp(`message(?:\\?\\.|\\.)type\\s*===\\s*['"]${escaped}['"]`, 'g'))].length;
    };
    const contentTypes = [
      'MEMBERHELPER_PAGE_READY', 'TOGGLE_AUDIT_PANEL', 'ACTIVITY_INSPECTION_RESULT',
      'REAL_REMOVAL_PREFLIGHT_UPDATE', 'REAL_REMOVAL_ACTION_RESULT',
      'REAL_REMOVAL_RESUME_ONE_CLICK', 'REAL_REMOVAL_RECONCILE_UNCERTAIN_SESSION',
      'REAL_REMOVAL_SESSION_RELEASED', 'PREPARE_AUDIT_RESET', 'AUDIT_RESET_COMPLETE'
    ];
    const workerTypes = [
      'DB', 'CLEAR_AUDIT_DATA', 'CANCEL_CURRENT_REAL_REMOVAL', 'DISABLE_REAL_REMOVAL',
      'STOP_REAL_REMOVAL', 'START_REAL_REMOVAL_SESSION', 'RESUME_REAL_REMOVAL_ONE_CLICK',
      'REAL_REMOVAL_RECONCILE_UNCERTAIN_SESSION', 'ENSURE_REAL_REMOVAL_ACTION_TAB_FOREGROUND',
      'START_REMOVAL_CONTROL_DIAGNOSTIC', 'FORWARD_REAL_PREFLIGHT_UPDATE',
      'FORWARD_REAL_ACTION_RESULT', 'UPDATE_REAL_REMOVAL_SESSION',
      'RELEASE_REAL_REMOVAL_SESSION', 'CLEAR_STALE_REAL_REMOVAL_SESSION',
      'GET_REAL_REMOVAL_SESSION_STATUS', 'GET_TAB_CONTEXT', 'NAVIGATE_INSPECTION_TAB',
      'FOCUS_INSPECTION_TAB', 'FORWARD_INSPECTION_RESULT'
    ];
    const cases = [];
    for (const [file, types] of [['content.js', contentTypes], ['service-worker.js', workerTypes]]) {
      const source = read(file);
      cases.push(() => [`${file} registers one runtime message listener`, (source.match(/chrome\.runtime\.onMessage\.addListener/g) || []).length === 1]);
      for (const type of types) cases.push(() => [`${file} handles ${type} exactly once`, handlerCount(source, type) === 1]);
    }
    cases.push(() => ['Missing uncertain action tab rebind is explicitly read-only',read('service-worker.js').includes("reconciliationMode:'READ_ONLY_RECONCILIATION_REBIND'")&&read('service-worker.js').includes("stage:realSession.STAGES.REAL_ACTION_STATE_UNCERTAIN")]);
    cases.push(() => { const source=read('real-removal-dom.js');return ['Uncertain reconciliation waits boundedly for late Facebook rendering',source.includes('Date.now()-startedAt>=8000')&&source.includes('await wait(250)')]; });
    cases.push(() => { const source=read('real-removal-dom.js');const uncertain=source.indexOf("classification===root.realRemovalSession.CLASSIFICATIONS.DESTRUCTIVE_STATE_UNCERTAIN");const append=source.indexOf('actionsNode.append(panic)',uncertain);return ['Uncertain page does not expose misleading cancel control',uncertain>=0&&append>uncertain&&source.slice(uncertain,append).includes('return;')]; });
    cases.push(() => { const source=read('service-worker.js');return ['Worker recovery, status reads, and acquisition audit persisted action-tab existence',source.includes('async function reconcileMissingRealRemovalActionTabs')&&(source.match(/reconcileMissingRealRemovalActionTabs/g)||[]).length>=4]; });
    const results = cases.map((test) => {
      try {
        const [name, passed] = test();
        return { name, passed: Boolean(passed), failure: passed ? null : 'Expected exactly one canonical message handler.' };
      } catch (error) {
        return { name: 'Fixture threw', passed: false, failure: error.message };
      }
    });
    return { passed: results.every((item) => item.passed), results };
  }

  globalThis.MemberAuditMessageHandlerFixtures = { run };
})();
