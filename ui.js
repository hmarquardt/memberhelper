'use strict';

(() => {
  const root = globalThis.MemberAudit = globalThis.MemberAudit || {};
  let panel;
  let body;
  let statusNode;
  let reviewIndex = 0;
  let reviewItems = [];
  let reviewAllItems = [];
  let reviewFilter = 'INACTIVE_CANDIDATE';
  let reviewDetailFilter = 'ALL';
  let reviewSort = 'LONGEST_INACTIVE';
  let reviewModel = null;
  let realPreflightView = null;
  let reviewShortcutHandler = null;
  let advanceAfterDecision = true;
  let realRemovalEnabledForReview = false;
  let activeOneClickMemberKey = null;

  function element(tag, options = {}, children = []) {
    const node = document.createElement(tag);
    if (options.className) node.className = options.className;
    if (options.id) node.id = options.id;
    if (options.text !== undefined) node.textContent = options.text;
    if (options.title) node.title = options.title;
    if (options.type) node.type = options.type;
    for (const child of children) node.append(child);
    return node;
  }

  function button(label, handler, className = '') {
    const node = element('button', { className: `fbga-button ${className}`, type: 'button', text: label });
    node.addEventListener('click', () => Promise.resolve(handler()).catch((error) => {
      root.diagnostics.addError(`button: ${label}`, error);
      setStatus(error.message, true);
    }));
    return node;
  }

  function setStatus(message, isError = false) {
    if (!statusNode) return;
    statusNode.textContent = message || '';
    statusNode.classList.toggle('fbga-error', isError);
  }

  function isCurrentClassification(item, member, settings) {
    return Boolean(member && item.eligibilityRuleVersion === 3 &&
      item.minimumMembershipMonths === settings.gracePeriodMonths &&
      item.joinDateEvaluated === (member.joinDate || null) &&
      item.joinDateConfidenceEvaluated === (member.joinDateConfidence || null) &&
      item.joinDateRawEvaluated === (member.joinDateRaw || null) &&
      item.joinDatePrecisionEvaluated === (member.joinDatePrecision || null) &&
      item.membershipAgeMonthsApprox === (member.membershipAgeMonthsApprox ?? null) &&
      item.groupRoleEvaluated === (member.groupRole || null) &&
      item.activityEvidenceFingerprint === JSON.stringify(member.activity || {}) &&
      (!item.activityInspected || item.inactivityRecencyDays === settings.inactivityRecencyDays) &&
      item.eligibilityEvaluationDate === root.classifier.shiftCalendarMonths(new Date(), 0));
  }

  function update(nextState = root.scanner.state()) {
    if (!panel) return;
    const values = {
      discovered: nextState.discovered || 0,
      eligible: nextState.eligible || 0,
      grace: nextState.grace || 0,
      joinUnknown: nextState.joinDateUnknown || 0,
      eligibleInspected: nextState.eligibleInspected || 0,
      active: nextState.classifications.ACTIVE || 0,
      inactive: nextState.classifications.INACTIVE_CANDIDATE || 0,
      unknown: nextState.classifications.UNKNOWN || 0,
      exempt: nextState.exempt || 0,
      errors: nextState.classifications.ERROR || 0
    };
    for (const [key, value] of Object.entries(values)) {
      const node = panel.querySelector(`[data-count="${key}"]`);
      if (node) node.textContent = String(value);
    }
    const groupName = panel.querySelector('[data-group-name]');
    if (groupName) groupName.textContent = nextState.group?.name || 'Unknown';
    const eligibleLabel = panel.querySelector('[data-eligible-label]');
    if (eligibleLabel) eligibleLabel.textContent = `Older than ${nextState.settings?.gracePeriodMonths ?? 6} months`;
    if (nextState.pausedReason) setStatus(nextState.pausedReason);
    panel.querySelector('[data-action="start"]').disabled = nextState.running;
    panel.querySelector('[data-action="pause"]').disabled = !nextState.running;
  }

  function updateRecon(nextState = root.activityRecon.state()) {
    if (!panel) return;
    const awaiting = panel.querySelector('[data-recon-awaiting]');
    const current = panel.querySelector('[data-recon-current]');
    const stage = panel.querySelector('[data-recon-stage]');
    if (awaiting) awaiting.textContent = String(nextState.eligibleAwaiting || 0);
    if (current) current.textContent = nextState.currentMember?.displayName || 'None selected';
    if (stage) stage.textContent = nextState.stage;
    for (const [key, value] of Object.entries(nextState.reconCounts || {})) {
      const node = panel.querySelector(`[data-recon-count="${key}"]`);
      if (node) node.textContent = String(value || 0);
    }
    const pauseButton = panel.querySelector('[data-recon-action="pause"]');
    const resumeButton = panel.querySelector('[data-recon-action="resume"]');
    for (const startButton of panel.querySelectorAll('[data-recon-action="start"]')) startButton.disabled = nextState.running;
    if (pauseButton) pauseButton.disabled = !nextState.running;
    if (resumeButton) resumeButton.disabled = !nextState.paused;
  }

  function updateInspection(nextState = root.activityRecon.state()) {
    if (!panel?.classList.contains('fbga-inspection-panel')) return;
    const session = nextState.session || {};
    const route = root.facebookRules.groupScopedMemberRouteInfo(location.href);
    const values = {
      member: session.currentDisplayName || nextState.currentMember?.displayName || 'Unknown',
      memberId: route?.memberKey || 'Unknown',
      groupId: route?.groupKey || session.groupKey || 'Unknown',
      route: location.pathname,
      routeType: nextState.routeClassification || root.facebookRules.classifyPageRoute(),
      surfaces: (session.surfacesObserved || []).length,
      graphql: new Set((session.surfacesObserved || []).flatMap((item) => item.graphqlOperationsObserved || [])).size,
      bridge: nextState.pageBridgeReady ? 'Ready' : 'Not detected',
      observer: nextState.domObserverInitialized ? 'Ready' : 'Not initialized',
      status: nextState.initializationError || (!nextState.pageBridgeReady
        ? `Page bridge failed to initialize or has not responded yet. ${nextState.stage || ''}`.trim()
        : nextState.stage || 'Waiting for Facebook page…')
    };
    for (const [key, value] of Object.entries(values)) {
      const node = panel.querySelector(`[data-inspection="${key}"]`);
      if (node) node.textContent = String(value);
    }
    panel.querySelector('[data-inspection-action="continue"]').disabled = Boolean(nextState.running);
    panel.querySelector('[data-inspection-action="pause"]').disabled = !nextState.running;
    panel.classList.toggle('fbga-inspection-error', Boolean(nextState.initializationError) || /error|mismatch|not recognized|no active/i.test(values.status));
  }

  function closeModal({ explicit = false, reason = 'EXPLICIT_MODAL_CANCEL' } = {}) {
    const sessionId=realPreflightView?.sessionId||null;
    realPreflightView=null;
    document.getElementById('fbga-modal-layer')?.remove();
    reviewShortcutHandler=null;
    if(explicit&&sessionId)chrome.runtime.sendMessage({type:'RELEASE_REAL_REMOVAL_SESSION',sessionId,reason,releaseSource:'REVIEW_MODAL'}).catch(()=>null);
  }

  async function copyText(value) {
    try {
      await navigator.clipboard.writeText(value);
    } catch (_) {
      const textarea = element('textarea');
      textarea.value = value;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.append(textarea);
      textarea.select();
      const copied = document.execCommand('copy');
      textarea.remove();
      if (!copied) throw new Error('Chrome did not allow clipboard access');
    }
  }

  function modal(title) {
    closeModal();
    const layer = element('div', { id: 'fbga-modal-layer', className: 'fbga-modal-layer' });
    const dialog = element('section', { className: 'fbga-modal' });
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', title);
    const header = element('header', { className: 'fbga-modal-header' }, [
      element('h2', { text: title }),
      button('Close', () => closeModal({ explicit:true }), 'fbga-subtle')
    ]);
    const content = element('div', { className: 'fbga-modal-content' });
    dialog.append(header, content);
    layer.append(dialog);
    layer.addEventListener('click', (event) => { if (event.target === layer) closeModal({ explicit:true }); });
    layer.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && dialog.dataset.writing !== 'true') { closeModal({ explicit:true }); return; }
      const target=event.target;
      if(target?.matches?.('input,textarea,select,[contenteditable="true"]'))return;
      if(reviewShortcutHandler&&reviewShortcutHandler(event)){event.preventDefault();event.stopPropagation();}
    });
    document.documentElement.append(layer);
    return content;
  }

  async function showDiagnostics() {
    const content = modal('Sanitized diagnostics');
    const scannerState = root.scanner.state();
    const groupKey = scannerState.group?.id || scannerState.group?.urlKey;
    const [members, classifications, storedDiagnostics, settings] = await Promise.all([root.db.getAll('members'), root.db.getAll('classifications'), root.db.getAll('diagnostics'), root.db.getSettings()]);
    const relevantMembers = members.filter((item) => item.groupKey === groupKey);
    const relevantClassifications = classifications.filter((item) => item.groupKey === groupKey);
    const joinParsingSummary = {
      joinStringsFound: relevantMembers.filter((item) => item.joinDateRaw).length,
      joinStringsParsedExactly: relevantMembers.filter((item) => item.joinDatePrecision === 'exact').length,
      joinStringsParsedRelatively: relevantMembers.filter((item) => item.joinDatePrecision === 'relative').length,
      joinStringsUnresolved: relevantMembers.filter((item) => item.joinDateRaw && item.joinDatePrecision !== 'exact' && item.joinDatePrecision !== 'relative').length,
      joinStringsMissing: relevantMembers.filter((item) => !item.joinDateRaw).length
    };
    const activityReconState = root.activityRecon.state();
    const diagnosticContext = {
      scannerState,
      activityReconState,
      lastAuditResetAt: settings.lastAuditResetAt || null,
      currentInspectionNetworkObservations: activityReconState.currentInspection?.startedAt ? root.diagnostics.getNetworkEventsSince(activityReconState.currentInspection.startedAt) : [],
      recentActivityReconInspections: storedDiagnostics.filter((item) => item.severity === 'activity_recon').slice(-10).map((item) => item.inspection),
      recentStoredScopeReassessments: storedDiagnostics.filter((item) => ['unknown_reassessment', 'stored_scope_reassessment'].includes(item.severity)).slice(-10),
      joinParsingSummary,
      memberJoinParsing: relevantMembers.map((item) => ({
        displayName: item.displayName,
        memberContainerTextExcerpt: item.memberContainerTextExcerpt || null,
        joinDateRaw: item.joinDateRaw || null,
        joinParserRule: item.joinParserRule || 'not_recorded',
        joinDate: item.joinDate || null,
        joinDatePrecision: item.joinDatePrecision || null,
        membershipAgeMonthsApprox: item.membershipAgeMonthsApprox ?? null,
        eligibleForActivityReview: item.eligibleForActivityReview === true,
        eligibilityClassification: item.eligibilityClassification || null,
        eligibilityReason: item.eligibilityReason || null
      })),
      persistedMemberMetadataFields: [...new Set(relevantMembers.flatMap((item) => item.visibleMetadataFields || []))],
      classificationMethodsUsed: relevantClassifications.reduce((totals, item) => {
        totals[item.method] = (totals[item.method] || 0) + 1;
        return totals;
      }, {})
    };
    const snapshot = root.diagnostics.snapshot(diagnosticContext);
    const pre = element('pre', { className: 'fbga-report', text: JSON.stringify(snapshot, null, 2) });
    const actions = element('div', { className: 'fbga-actions' });
    actions.append(
      button('COPY DIAGNOSTIC REPORT', async () => {
        const report = root.diagnostics.report(diagnosticContext);
        await copyText(report);
        setStatus('Sanitized diagnostic report copied');
      }),
      button('LOAD MOCK TEST DATA', async () => {
        await root.scanner.loadMockData();
        setStatus('Synthetic boundary records loaded; start scan to classify them');
        closeModal();
      }, 'fbga-subtle'),
      button('SETTINGS', () => showSettings(), 'fbga-subtle'),
      button('CLEAR ALL AUDIT DATA', confirmClearAuditData, 'fbga-danger')
    );
    content.append(actions, pre);
  }

  async function showSettings() {
    const settings = await root.db.getSettings();
    const content = modal('Settings');
    content.append(element('p', { className: 'fbga-safety', text: 'Local settings. The real-removal preference stays enabled across extension updates until explicitly disabled.' }));
    const form = element('div', { className: 'fbga-settings-form' });
    const numberField = (id, labelText, value, min, max, step, help) => {
      const input = element('input', { type: 'number' });
      input.id = id; input.value = String(value); input.min = String(min); input.max = String(max); input.step = String(step); input.required = true;
      const label = element('label', { className: 'fbga-confirm-label', text: labelText });
      label.append(input, element('small', { text: help }));
      form.append(label);
      return input;
    };
    const selectField = (id, labelText, options, value, help) => {
      const select = element('select');
      select.id = id;
      for (const option of options) { const opt = element('option', { text: option.label }); opt.value = option.value; if (String(option.value) === String(value)) opt.selected = true; select.append(opt); }
      const label = element('label', { className: 'fbga-confirm-label', text: labelText });
      label.append(select, element('small', { text: help }));
      form.append(label);
      return select;
    };
    numberField('grace-period', 'Minimum membership age for inactivity review (months)', settings.gracePeriodMonths, 0, 120, 1, 'Default: 6 calendar months. Exactly six months remains protected.');
    selectField('inactivity-window', 'Inactivity window', [90, 120, 180, 270, 365].map((days) => ({ value: days, label: `${days} days` })), settings.inactivityRecencyDays, 'Default: 180 days. Activity on the inclusive cutoff date is recent.');
    numberField('operation-delay', 'Delay between local inspections (milliseconds)', settings.operationDelayMs, 500, 60000, 100, 'Default: 1500.');
    numberField('recon-delay', 'Recon navigation delay (milliseconds)', settings.reconNavigationDelayMs, 1000, 60000, 500, 'Default: 3000.');
    selectField('recon-batch', 'Recon batch size', [1, 5, 10, 25, 50, 100, 'all'].map((size) => ({ value: size, label: size === 'all' ? 'All eligible' : String(size) })), settings.reconBatchSize, 'Default: 1. Never increases concurrency.');
    selectField('inspection-tab-behavior', 'Inspection tab behavior', [{ value: 'background', label: 'Background when possible' }, { value: 'visible', label: 'Keep visible' }], settings.inspectionTabBehavior, 'Default: Background when possible.');
    numberField('failure-limit', 'Pause after consecutive inspection failures', settings.maxConsecutiveFailures, 1, 20, 1, 'Default: 3.');
    const testMode = element('input', { type: 'checkbox' });
    testMode.id = 'test-mode'; testMode.checked = Boolean(settings.testMode);
    const testLabel = element('label', { className: 'fbga-confirm-label', text: 'Enable test mode' });
    testLabel.append(testMode, element('small', { text: 'Synthetic boundary records load after the next Facebook Group page reload.' }));
    form.append(testLabel);
    const statusLine = element('p', { className: 'fbga-status', text: '' });
    const saveButton = button('SAVE SETTINGS', async () => {
      const current = await root.db.getSettings();
      await root.db.put('settings', {
        ...current, key: 'global',
        gracePeriodMonths: Number(document.getElementById('grace-period').value),
        inactivityRecencyDays: Number(document.getElementById('inactivity-window').value),
        operationDelayMs: Number(document.getElementById('operation-delay').value),
        reconNavigationDelayMs: Number(document.getElementById('recon-delay').value),
        reconBatchSize: document.getElementById('recon-batch').value === 'all' ? 'all' : Number(document.getElementById('recon-batch').value),
        inspectionTabBehavior: document.getElementById('inspection-tab-behavior').value === 'visible' ? 'visible' : 'background',
        maxConsecutiveFailures: Number(document.getElementById('failure-limit').value),
        testMode: document.getElementById('test-mode').checked,
        updatedAt: new Date().toISOString()
      });
      statusLine.textContent = 'Settings saved. Reload an open Facebook tab to apply.';
    });
    const removeMocksButton = button('REMOVE MOCK RECORDS', async () => {
      const members = (await root.db.getAll('members')).filter((item) => item.sourceMechanism === 'mock_test_data');
      const keys = new Set(members.map((item) => item.key));
      const [classifications, decisions, workflows, actions] = await Promise.all([root.db.getAll('classifications'), root.db.getAll('manualDecisions'), root.db.getAll('removalWorkflows'), root.db.getAll('moderationActions')]);
      await Promise.all([
        ...members.map((item) => root.db.delete('members', item.key)),
        ...classifications.filter((item) => keys.has(item.memberKey || item.key)).map((item) => root.db.delete('classifications', item.key)),
        ...decisions.filter((item) => keys.has(item.memberKey)).map((item) => root.db.delete('manualDecisions', item.key)),
        ...workflows.filter((item) => keys.has(item.memberKey)).map((item) => root.db.delete('removalWorkflows', item.key)),
        ...actions.filter((item) => keys.has(item.memberKey)).map((item) => root.db.delete('moderationActions', item.actionId))
      ]);
      statusLine.textContent = `Removed ${members.length} synthetic member records and their local results. Facebook was not contacted.`;
    }, 'fbga-subtle');
    const realSection = element('section', { className: 'fbga-advanced-section' });
    realSection.append(element('h3', { text: 'Real member removal' }));
    const realState = element('p', { text: settings.realRemovalEnabled === true ? 'REAL REMOVAL ENABLED — one reviewed member at a time. The preference persists across updates.' : 'Real removal is disabled. Simulation is available.' });
    const enableArea = element('div', { className: 'fbga-review-actions' });
    const enableButton = button('ENABLE REAL REMOVAL', () => { enableInput.hidden = false; confirmEnable.hidden = false; enableInput.value = ''; confirmEnable.disabled = true; enableInput.focus(); }, 'fbga-danger');
    enableButton.disabled = settings.realRemovalEnabled === true;
    const enableInput = element('input', { type: 'text' });
    enableInput.placeholder = 'Type ENABLE REAL REMOVAL'; enableInput.hidden = true; enableInput.autocomplete = 'off';
    const confirmEnable = button('CONFIRM ENABLE', async () => {
      const current = await root.db.getSettings();
      await root.db.put('settings', root.realRemoval.enableGate(current, enableInput.value, chrome.runtime.getManifest().version));
      realState.textContent = 'REAL REMOVAL ENABLED — one reviewed member at a time. The preference persists across updates.';
      enableButton.disabled = true; disableButton.disabled = false; enableInput.hidden = true; confirmEnable.hidden = true;
      statusLine.textContent = 'Real removal enabled. Every member still requires one reviewed REMOVE action and fresh live checks.';
    }, 'fbga-danger');
    confirmEnable.hidden = true; confirmEnable.disabled = true;
    enableInput.addEventListener('input', () => { confirmEnable.disabled = enableInput.value.trim() !== 'ENABLE REAL REMOVAL'; });
    const disableButton = button('DISABLE REAL REMOVAL', async () => {
      const result = await chrome.runtime.sendMessage({ type: 'DISABLE_REAL_REMOVAL', reason: 'Moderator disabled real removal in Settings' });
      if (!result?.ok) throw new Error(result?.error || 'Could not disable real removal');
      realState.textContent = 'Real removal is disabled. Simulation is available.';
      enableButton.disabled = false; disableButton.disabled = true;
      statusLine.textContent = 'Real removal disabled. Active pre-destructive work was cancelled; uncertain actions remain blocked for review.';
    }, 'fbga-subtle');
    disableButton.disabled = settings.realRemovalEnabled !== true;
    enableArea.append(enableButton, disableButton);
    realSection.append(realState, enableArea, enableInput, confirmEnable);
    content.append(form, element('div', { className: 'fbga-review-actions' }, [saveButton, removeMocksButton]), realSection, statusLine);
  }

  function confirmClearAuditData() {
    const content = modal('Clear local audit data?');
    content.append(
      element('p', { text: 'Clear all locally stored member audit data? This cannot be undone. Facebook data will not be changed.' }),
      element('p', { className: 'fbga-safety', text: 'Your extension settings will be preserved.' })
    );
    const actions = element('div', { className: 'fbga-actions' });
    const clearButton = button('CLEAR LOCAL AUDIT DATA', async () => {
      clearButton.disabled = true;
      try {
        const result = await root.db.clearAuditData();
        root.diagnostics.resetLocalState();
        root.scanner.resetLocalState(result.resetAt);
        root.activityRecon.resetLocalState();
        root.ui.resetLocalState();
      } catch (error) {
        clearButton.disabled = false;
        setStatus(`Could not clear audit data: ${error.message}`, true);
      }
    }, 'fbga-danger');
    actions.append(button('CANCEL', closeModal, 'fbga-subtle'), clearButton);
    content.append(actions);
  }

  async function copyMemberDiagnostics() {
    const reconState = root.activityRecon.state();
    const route = root.facebookRules.groupScopedMemberRouteInfo(location.href);
    const recentDiagnostics = (await root.db.getAll('diagnostics')).filter((item) =>
      item.severity === 'inspection_initialization' || item.severity === 'activity_recon' || item.severity === 'error'
    ).slice(-20);
    const report = root.diagnostics.report({
      inspectionTab: true,
      routeClassification: root.facebookRules.classifyPageRoute(),
      routeIdentity: route ? { groupId: route.groupKey, memberId: route.memberKey, subroute: route.subroute } : null,
      activityReconState: reconState,
      recentInspectionDiagnostics: recentDiagnostics
    });
    await copyText(report);
    setStatus('Sanitized member diagnostic report copied');
  }

  async function exportJson() {
    const state = root.scanner.state();
    const groupKey = state.group?.id || state.group?.urlKey;
    const [allMembers, allClassifications, allDecisions, allWorkflows, allActions, allDiagnostics, scanRuns, settings] = await Promise.all([
      root.db.getAll('members'), root.db.getAll('classifications'), root.db.getAll('manualDecisions'),
      root.db.getAll('removalWorkflows'), root.db.getAll('moderationActions'),
      root.db.getAll('diagnostics'), root.db.getAll('scanRuns'), root.db.getSettings()
    ]);
    const members = allMembers.filter((item) => item.groupKey === groupKey);
    const memberKeys = new Set(members.map((item) => item.key));
    const memberByKey = new Map(members.map((item) => [item.key, item]));
    const classifications = allClassifications.filter((item) => memberKeys.has(item.memberKey || item.key) && isCurrentClassification(item, memberByKey.get(item.memberKey || item.key), settings));
    const manualDecisions = allDecisions.filter((item) => memberKeys.has(item.memberKey));
    const removalWorkflow = allWorkflows.filter((item) => memberKeys.has(item.memberKey));
    const moderationActions = allActions.filter((item) => memberKeys.has(item.memberKey));
    const removalControlDiagnostics = allDiagnostics.filter((item) => item.type === 'LIVE_REMOVAL_CONTROL_DIAGNOSTIC' && memberKeys.has(item.memberKey));
    const realRemovalPreflights = allDiagnostics.filter((item) => item.type === 'REAL_REMOVAL_PREFLIGHT' && memberKeys.has(item.memberKey));
    const realRemovalSessions = scanRuns.filter((item)=>item.type==='real_removal_session'&&memberKeys.has(item.memberKey))
      .sort((a,b)=>String(b.acquiredAt||b.createdAt||'').localeCompare(String(a.acquiredAt||a.createdAt||''))).slice(0,50)
      .map((item)=>{const normalized=root.realRemovalSession.normalize(item);return{sessionId:normalized.sessionId,memberKey:normalized.memberKey,memberId:normalized.memberId,groupKey:normalized.groupKey,displayName:normalized.displayName||null,stage:normalized.stage,status:normalized.status,acquiredAt:normalized.acquiredAt,updatedAt:normalized.updatedAt,heartbeatAt:normalized.heartbeatAt,releasedAt:normalized.releasedAt,releaseAt:normalized.releaseAt,releaseReason:normalized.releaseReason,releaseSource:normalized.releaseSource,previousStage:normalized.previousStage,preflightStage:normalized.preflightStage||null,preflightResult:normalized.preflightResult||null,preflightFailureReason:normalized.preflightFailureReason||null,preflightAuthorization:normalized.preflightAuthorization||null,preflightReadiness:normalized.preflightReadiness||null,triggerDiscovery:normalized.triggerDiscovery||null,menuDetection:normalized.menuDetection||null,focusRecovery:normalized.focusRecovery||null,actionFocusRecovery:normalized.actionFocusRecovery||null,destructiveActionStarted:normalized.destructiveActionStarted,destructiveClickAttempted:normalized.destructiveClickAttempted,destructiveClickSentAt:normalized.destructiveClickSentAt,ownerTabId:normalized.ownerTabId,ownerWindowId:normalized.ownerWindowId,preflightId:normalized.preflightId||null,actionId:normalized.actionId||null}});
    const realRemovalDiagnosticSummaries = members.map((member)=>root.realRemovalDiagnostics.buildViewModel({member,preflights:realRemovalPreflights,sessions:realRemovalSessions,actions:moderationActions,workflows:removalWorkflow,extensionVersion:chrome.runtime.getManifest().version})).filter(Boolean).map(root.realRemovalDiagnostics.copyRecord);
    const totals = root.classifier.computeGroupTotals(allMembers, { groupKey });
    const payload = {
      extension: {
        name: chrome.runtime.getManifest().name,
        version: chrome.runtime.getManifest().version,
        safetyMode: root.realRemoval.realRemovalEnabled(settings, chrome.runtime.getManifest().version) ? root.realRemoval.SAFETY_MODES.REAL : root.realRemoval.SAFETY_MODES.DRY
      },
      group: state.group,
      exportedAt: new Date().toISOString(),
      settings,
      totals,
      members,
      classifications,
      manualDecisions,
      removalWorkflow,
      moderationActions,
      removalControlDiagnostics,
      realRemovalPreflights,
      realRemovalSessions,
      realRemovalDiagnosticSummaries,
      review: { decisions: manualDecisions, removalWorkflow, moderationActions, removalControlDiagnostics, realRemovalPreflights, realRemovalSessions, realRemovalDiagnosticSummaries },
      scanRuns: scanRuns.filter((item) => item.groupKey === groupKey),
      privacyNote: 'No credentials, cookies, tokens, authentication headers, or response payloads are collected or exported.'
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `facebook-group-audit-${String(groupKey || 'unknown').replace(/[^a-z0-9_-]/gi, '-')}-${Date.now()}.json`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus(`Exported ${members.length} member records locally`);
  }

  async function storeDecision(item, decision, note = '', { refresh = true, advance = null } = {}) {
    const { member, classification } = item;
    if (decision === 'WOULD_REMOVE' && classification?.classification !== 'INACTIVE_CANDIDATE') throw new Error('Only a current inactivity candidate can be marked WOULD_REMOVE');
    const previous = await root.db.get('manualDecisions', member.key);
    const record = root.removalWorkflow.buildDecision(member, classification, previous, decision, note || previous?.note || '');
    await root.db.put('manualDecisions', record);
    const previousWorkflow = await root.db.get('removalWorkflows', member.key);
    if (decision === 'WOULD_REMOVE' || previousWorkflow) await root.db.put('removalWorkflows', root.removalWorkflow.workflowForDecision(member, record, previousWorkflow));
    if(previous?.decision==='WOULD_REMOVE'&&decision!=='WOULD_REMOVE'){
      const sessions=await chrome.runtime.sendMessage({type:'GET_REAL_REMOVAL_SESSION_STATUS'}).catch(()=>null);
      const active=sessions?.ok?sessions.result?.active:null;
      if(active?.memberKey===member.key&&!active.destructiveActionStarted&&!active.destructiveClickAttempted)await chrome.runtime.sendMessage({type:'RELEASE_REAL_REMOVAL_SESSION',sessionId:active.sessionId,reason:'DECISION_CHANGED',releaseSource:'REVIEW_DECISION'}).catch(()=>null);
    }
    if(refresh){
      const shouldAdvance=advance===null?advanceAfterDecision===true:advance===true;
      const previousIndex=reviewIndex;
      await loadReviewItems();
      reviewIndex=shouldAdvance?Math.min(previousIndex+1,Math.max(0,reviewItems.length-1)):Math.min(previousIndex,Math.max(0,reviewItems.length-1));
      renderReviewCard();
    }
    return record;
  }

  async function removalQueueData() {
    const state = root.scanner.state();
    const groupKey = state.group?.id || state.group?.urlKey;
    const [members, decisions, workflows, classifications, actions] = await Promise.all([
      root.db.getAll('members'), root.db.getAll('manualDecisions'), root.db.getAll('removalWorkflows'),
      root.db.getAll('classifications'), root.db.getAll('moderationActions')
    ]);
    return { groupKey, actions, queue: root.removalWorkflow.buildRemovalQueue(members, decisions, workflows, classifications, groupKey, actions) };
  }

  async function cancelCurrentRealRemoval(reason = 'Moderator cancelled current removal') {
    const result = await chrome.runtime.sendMessage({ type: 'CANCEL_CURRENT_REAL_REMOVAL', reason });
    if (!result?.ok) throw new Error(result?.error || 'Could not cancel current removal');
    setStatus('Current removal cancelled. Real removal remains enabled for future reviewed actions.');
  }

  function renderRealPreflightUpdate(payload = {}) {
    if (!realPreflightView || payload.memberKey !== realPreflightView.memberKey) return;
    const messages = {
      REAL_PREFLIGHT_OPENING_MEMBER: 'Opening member page…',
      REAL_PREFLIGHT_WAITING_FOR_ROUTE: 'Opening member…',
      REAL_PREFLIGHT_WAITING_FOR_CONTENT_SCRIPT: 'Waiting for Facebook…',
      REAL_PREFLIGHT_WAITING_FOR_MEMBER_PAGE_RENDER: 'Checking member…',
      REAL_PREFLIGHT_WAITING_FOR_DOM_STABILITY: 'Waiting for Facebook…',
      ACTION_TAB_FOCUS_LOST:'Preparing Facebook…',
      REACQUIRING_ACTION_TAB:'Preparing Facebook…',
      REVERIFYING_ACTION_ROUTE:'Checking member…',
      REDISCOVERING_TRIGGER:'Finding member actions…',
      REAL_PREFLIGHT_IDENTITY_VERIFICATION: 'Verifying member identity…',
      REAL_PREFLIGHT_TRIGGER_DISCOVERY: 'Finding member actions…',
      REAL_PREFLIGHT_MENU_OPENING: 'Opening the verified member-actions menu…',
      REAL_PREFLIGHT_MENU_VERIFICATION: 'Verifying the member-actions menu…',
      REAL_PREFLIGHT_REMOVE_CONTROL_DISCOVERY: 'Inspecting Facebook removal controls…',
      REAL_PREFLIGHT_READY_FOR_CONFIRMATION: 'REAL REMOVAL PREFLIGHT PASSED',
      ACTION_REVALIDATION:'Revalidating Facebook controls…',
      REAL_ACTION_STARTED:'Removing member…',
      FACEBOOK_CONFIRMATION:'Confirming with Facebook…',
      VERIFYING_RESULT:'Verifying…'
    };
    const { container, button: startButton } = realPreflightView;
    if(!container.isConnected)return;
    container.replaceChildren(element('p', { className: payload.allowed ? 'fbga-success' : '', text: messages[payload.stage] || payload.failureReason || payload.result || 'Real-removal preflight is running…' }));
    if (payload.allowed) {
      container.append(
        labelledValue('Member identity', payload.identity?.verified ? 'Verified' : 'Not verified'),
        labelledValue('Current membership', payload.membershipPresence?.verified ? 'Verified' : 'Not verified'),
        labelledValue('Member actions menu', payload.menuDetection?.menuOpened ? 'Found' : 'Not verified'),
        labelledValue('Safe Facebook control', payload.selectedRemovalControlLabel || 'Not found'),
        element('p', { text: 'No Facebook warning detected. No destructive click occurred during preflight.' })
      );
      const observed = element('details'); observed.append(element('summary', { text: 'Observed Facebook controls' }));
      for (const item of payload.removalControlDiscovery?.observedControls || []) observed.append(element('p', { text: `${item.label} — ${item.allowed ? 'Accepted as group-member removal' : `Rejected: ${item.rejectionReason || item.semanticIntent}`}` }));
      container.append(observed);
    } else if (payload.result) {
      const loadingFailure=['MEMBER_ROUTE_TIMEOUT','MEMBER_PAGE_RENDER_TIMEOUT','DOM_STABILITY_TIMEOUT','CONTENT_SCRIPT_READY_TIMEOUT','BRIDGE_READY_TIMEOUT'].includes(payload.result);
      const focusFailure=/^ACTION_(?:TAB|WINDOW)_/.test(payload.result||payload.failureReason||'');
      const triggerFailure=payload.result==='REAL_PREFLIGHT_TRIGGER_NOT_FOUND'||payload.failureReason==='TRIGGER_NOT_FOUND_AFTER_READY';
      container.append(element('p', { className: 'fbga-conflict', text: focusFailure?'Could not regain control of the Facebook member tab. No removal action was performed.':loadingFailure?'Facebook’s member page did not finish loading in time. No removal action was performed.':triggerFailure?'The member page loaded, but MemberHelper could not find the member-actions control. No removal action was performed.':`${payload.failureReason || payload.result}. No removal action was performed.` }));
    }
    if(payload.readiness||payload.triggerDiscovery||payload.focusRecovery){const technical=element('details',{className:'fbga-technical-details'});technical.append(element('summary',{text:'Technical details'}),element('pre',{text:JSON.stringify({stage:payload.stage,result:payload.result||null,failureReason:payload.failureReason||null,intent:payload.intent||null,continuedToExecution:payload.continuedToExecution===true,readiness:payload.readiness||null,triggerDiscovery:payload.triggerDiscovery||null,focusRecovery:payload.focusRecovery||null},null,2)}));container.append(technical)}
    if (payload.result) {
      // A passing preflight with production intent continues automatically;
      // the button stays disabled until the terminal action result arrives.
      // Preflight-only and failed attempts are terminal here, so the control
      // becomes available again.
      startButton.disabled = payload.allowed === true && payload.continuedToExecution === true;
      if(!payload.allowed)realPreflightView.sessionId=null;
    }
  }

  async function beginRealRemoval(member, progressContainer = null, startButton = null, { intent = null } = {}) {
    root.realRemoval.assertSingleTarget([member]);
    const settings = await root.db.getSettings();
    if (!root.realRemoval.gateAllowsIntent(settings, intent)) throw new Error('Real removal is disabled in Settings');
    const canonicalUrl = root.facebookRules.canonicalMemberUrl(member, { id: member.groupKey });
    if (!canonicalUrl) throw new Error('Canonical Facebook member URL is unavailable');
    // The intent is fixed here, at the first persisted boundary, before any
    // tab opening, session lookup, preflight, or route discovery.
    const session = root.realRemoval.buildRealRemovalSessionRequest({ member, profileUrl: canonicalUrl, intent });
    const production = intent === root.realRemovalSession.INTENTS.EXPLICIT_REVIEW_REMOVE_BUTTON;
    if (progressContainer && startButton) {
      realPreflightView = { memberKey: member.key, container: progressContainer, button: startButton, sessionId:session.id };
      startButton.disabled = true;
      renderRealPreflightUpdate({ memberKey: member.key, stage: root.realRemoval.PREFLIGHT_STAGES.OPENING });
    }
    const started = await chrome.runtime.sendMessage({ type: 'START_REAL_REMOVAL_SESSION', session, url: canonicalUrl });
    if (!started?.ok) {
      const active=started?.activeSession;
      const activeDetail=active?` Member: ${active.displayName||active.memberId}. Stage: ${active.stage}. Started: ${formatLocalDateTime(active.acquiredAt)}. Last update: ${formatLocalDateTime(active.heartbeatAt)}.`:'';
      renderRealPreflightUpdate({ memberKey: member.key, stage: root.realRemoval.PREFLIGHT_STAGES.OPENING, result: 'REAL_PREFLIGHT_OPEN_FAILED', failureReason: `${started?.error || 'Could not open the Facebook action tab'}.${activeDetail}` });
      throw new Error(started?.error || 'Could not open the Facebook action tab');
    }
    const at = new Date().toISOString();
    const existingWorkflow = await root.db.get('removalWorkflows', member.key);
    await root.db.put('removalWorkflows', {
      ...(existingWorkflow || {}), key: member.key, memberKey: member.key, memberId: member.memberId,
      groupKey: member.groupKey, displayName: member.displayName, profileUrl: canonicalUrl,
      removalWorkflowState: root.realRemoval.STATES.READY, safetyMode: root.realRemoval.SAFETY_MODES.REAL, updatedAt: at
    });
    setStatus(production?`Checking ${member.displayName} for one reviewed removal…`:`Real-removal preflight opened for ${member.displayName}.`);
  }

  async function startOneClickRemoval(item, note, progressContainer, removeButton) {
    // The deliberate human authorization event. The production intent is fixed
    // immediately, before any session lookup, tab work, or preflight.
    const productionIntent=root.realRemovalSession.INTENTS.EXPLICIT_REVIEW_REMOVE_BUTTON;
    // Synchronous double-click guard: a rapid second REMOVE click must never
    // create a second workflow/session. Set state before any await.
    if(activeOneClickMemberKey)return;
    activeOneClickMemberKey=item.member.key;
    removeButton.disabled=true;
    removeButton.textContent='REMOVING…';
    const settings=await root.db.getSettings();
    const intent=root.realRemoval.evaluateOneClickRemovalIntent({member:item.member,decision:item.decision,settings,extensionVersion:chrome.runtime.getManifest().version,targetCount:1,explicitHumanRemove:true});
    if(intent.blockingReasons.includes('REAL_REMOVAL_DISABLED')){
      activeOneClickMemberKey=null;removeButton.disabled=false;removeButton.textContent='REMOVE';
      if(confirm('Real removal is disabled. Open Settings to enable one-at-a-time reviewed removal?'))showSettings();
      return;
    }
    if(!intent.allowed){activeOneClickMemberKey=null;removeButton.disabled=false;removeButton.textContent='REMOVE';throw new Error(`Removal blocked: ${intent.blockingReasons.join(', ')}`);}
    progressContainer.replaceChildren(element('p',{text:'Checking member…'}));
    try{
      if(intent.requiresDecisionPersist)item.decision=await storeDecision(item,'WOULD_REMOVE',note,{refresh:false,advance:false});
      const sessionStatus=await chrome.runtime.sendMessage({type:'GET_REAL_REMOVAL_SESSION_STATUS'}).catch(()=>null);
      const active=sessionStatus?.ok?sessionStatus.result?.active:null;
      if(active?.memberKey===item.member.key&&active.lifecycleClassification==='ACTIVE_HEALTHY'){
        realPreflightView={memberKey:item.member.key,container:progressContainer,button:removeButton,sessionId:active.sessionId};
        const resumed=await chrome.runtime.sendMessage({type:'RESUME_REAL_REMOVAL_ONE_CLICK',sessionId:active.sessionId,memberKey:item.member.key,intent:productionIntent});
        if(!resumed?.ok)throw new Error(resumed?.error||'Could not resume guarded removal');
        progressContainer.replaceChildren(element('p',{text:'Revalidating Facebook controls…'}));
        return;
      }
      if(active?.memberKey===item.member.key&&active.lifecycleClassification==='DESTRUCTIVE_STATE_UNCERTAIN'){
        progressContainer.replaceChildren(element('p',{text:'A previous removal attempt may have been sent. Checking this member’s current Facebook membership…'}));
        const reconciled=await chrome.runtime.sendMessage({type:'REAL_REMOVAL_RECONCILE_UNCERTAIN_SESSION',sessionId:active.sessionId,memberKey:item.member.key}).catch(()=>null);
        if(reconciled?.ok&&reconciled.result?.reconciled){
          progressContainer.replaceChildren(element('p',{className:'fbga-success',text:`Reconciled: ${item.member.displayName} is no longer in the group. Local audit state updated.`}));
          activeOneClickMemberKey=null;removeButton.disabled=true;removeButton.title='Member already removed';removeButton.textContent='REMOVED';
          await loadReviewItems();renderReviewCard();
          return;
        }
        activeOneClickMemberKey=null;removeButton.disabled=true;removeButton.title='Previous removal outcome must be verified';
        progressContainer.replaceChildren(element('p',{className:'fbga-conflict',text:reconciled?.ok?'This member’s removal state is uncertain and could not be reconciled automatically. Verify the member’s Facebook membership manually.':reconciled?.error||'Open the member’s Facebook action tab to reconcile this session.'}));
        return;
      }
      await beginRealRemoval(item.member,progressContainer,removeButton,{intent:productionIntent});
    }
    catch(error){activeOneClickMemberKey=null;removeButton.disabled=false;removeButton.textContent='REMOVE';throw error;}
  }

  async function handleRealRemovalActionResult(payload={}) {
    const terminalSuccess=['REAL_REMOVE_CONFIRMED','MEMBER_ALREADY_ABSENT'].includes(payload.result);
    const terminalAdvance=root.removalWorkflow.shouldAdvanceAfterAction(payload.result,advanceAfterDecision);
    const unverified=['REAL_REMOVE_UNVERIFIED','REAL_ACTION_STATE_UNCERTAIN'].includes(payload.result);
    if(terminalSuccess)setStatus(payload.result==='MEMBER_ALREADY_ABSENT'?`${payload.displayName||'Member'} was already absent.`:`Removed ${payload.displayName||'member'}`);
    else if(unverified)setStatus('Removal may have occurred, but MemberHelper could not verify it. Check this member before continuing.',true);
    else setStatus(payload.userMessage||`Could not remove ${payload.displayName||'member'}: ${payload.failureReason||payload.result||'unknown failure'}.`,true);
    if(realPreflightView?.memberKey===payload.memberKey){
      realPreflightView.container.replaceChildren(element('p',{className:terminalSuccess?'fbga-success':'fbga-conflict',text:terminalSuccess?(payload.result==='MEMBER_ALREADY_ABSENT'?'Member already absent.':`Removed ${payload.displayName||'member'}`):(unverified?'Removal could not be verified. No automatic retry will be attempted.':payload.userMessage||`Could not remove member. ${payload.failureReason||payload.result||''}`)}));
      realPreflightView.button.disabled=terminalSuccess||unverified;
      if(realPreflightView.button.textContent==='REMOVING…')realPreflightView.button.textContent=terminalSuccess?'REMOVED':'REMOVE';
    }
    if(terminalAdvance){
      const previousIndex=reviewIndex;
      await loadReviewItems();
      reviewIndex=Math.min(previousIndex+1,Math.max(0,reviewItems.length-1));
      renderReviewCard();
    } else {
      // Confirmed/absent members must leave the executable queues immediately;
      // failures must refresh diagnostics. No browser restart or rescan needed.
      const currentKey=payload.memberKey;
      await loadReviewItems();
      const refreshedIndex=reviewItems.findIndex((item)=>item.member.key===currentKey);
      if(refreshedIndex>=0)reviewIndex=refreshedIndex;
      renderReviewCard();
    }
    activeOneClickMemberKey=null;
  }

  async function beginRemovalControlDiagnostic(member, decision) {
    root.realRemoval.assertSingleTarget([member]);
    const canonicalUrl = root.facebookRules.canonicalMemberUrl(member, { id: member.groupKey });
    if (!canonicalUrl) throw new Error('Canonical Facebook member URL is unavailable');
    const diagnosticMember = { ...member, profileUrl: canonicalUrl };
    const preflight = root.removalControlDiagnostic.buildPreflight({ member: diagnosticMember, decision });
    if (!preflight.allowed) throw new Error(`Control inspection blocked: ${preflight.blockingReasons.join(', ')}`);
    const settings = await root.db.getSettings();
    const at = new Date().toISOString();
    const session = {
      id: `removal-control-diagnostic:${member.key}:${Date.now()}`,
      type: 'removal_control_diagnostic_session', status: 'DIAGNOSTIC_READY',
      mode: root.removalControlDiagnostic.MODE, diagnosticOnly: true, destructiveClickAllowed: false,
      memberKey: member.key, memberId: member.memberId, groupKey: member.groupKey,
      displayName: member.displayName, profileUrl: canonicalUrl, requestedTargetCount: 1,
      realRemovalEnabledAtInspection: root.realRemoval.realRemovalEnabled(settings, chrome.runtime.getManifest().version),
      destructiveClickAttempted: false, destructiveClickSucceeded: false, createdAt: at, updatedAt: at
    };
    const started = await chrome.runtime.sendMessage({ type: 'START_REMOVAL_CONTROL_DIAGNOSTIC', session, url: canonicalUrl });
    if (!started?.ok) throw new Error(started?.error || 'Could not open the diagnostic Facebook tab');
    closeModal();
    setStatus(`Removal-control inspection opened for ${member.displayName}. Only the neutral member menu may be opened; no menu item will be clicked.`);
  }

  async function showRemovalHistory() {
    const content = modal('Removal History');
    const { groupKey } = await removalQueueData();
    const actions = (await root.db.getAll('moderationActions')).filter((item) => item.groupKey === groupKey)
      .sort((a, b) => String(b.completedAt || b.startedAt || '').localeCompare(String(a.completedAt || a.startedAt || '')));
    if (!actions.length) { content.append(element('p', { text: 'No simulated or real removal actions have been recorded.' })); return; }
    for (const action of actions) {
      const card = element('article', { className: 'fbga-removal-row' });
      card.append(element('h3', { text: action.displayName || action.memberId || action.memberKey }),
        labelledValue('Action', action.actionType === 'REMOVE_GROUP_MEMBER' ? 'REAL' : 'SIMULATED'),
        labelledValue('Result', action.result), labelledValue('Completed', formatLocalDateTime(action.completedAt || action.startedAt)),
        labelledValue('Verification', action.verification ? (action.verification.memberAbsent || action.verification.explicitSuccess ? 'Verified signal recorded' : 'Unverified') : 'Not applicable'));
      content.append(card);
    }
  }

  async function showRemovalConfirmation(queueItem) {
    const { member, decision, classification = {}, workflow = {} } = queueItem;
    const activeWorkflow = workflow?.key ? workflow : ((member && await root.db.get('removalWorkflows', member.key)) || (member ? root.removalWorkflow.workflowForDecision(member, decision, null) : {}));
    const actions = (await root.db.getAll('moderationActions')).filter((item) => item.memberKey === decision.memberKey);
    const [storedDiagnostics, storedSessions, storedWorkflows] = await Promise.all([root.db.getAll('diagnostics'), root.db.getAll('scanRuns'), root.db.getAll('removalWorkflows')]);
    const preflight = root.removalWorkflow.buildRemovalPreflight(member, decision, activeWorkflow, actions, classification);
    const settings = await root.db.getSettings();
    const realEnabled = root.realRemoval.realRemovalEnabled(settings, chrome.runtime.getManifest().version);
    const realStartPreflight = root.realRemoval.buildRealRemovalPreflight({
      member, decision, workflow: activeWorkflow, classification, actions, settings,
      extensionVersion: chrome.runtime.getManifest().version,
      observedIdentity: { groupKey: member?.groupKey, memberId: member?.memberId, displayName: member?.displayName },
      facebookMemberPresent: true, targetCount: 1, intent: root.realRemovalSession.INTENTS.PREFLIGHT_ONLY
    });
    const content = modal('Advanced removal tools');
    if (!member) {
      content.append(element('p', { className: 'fbga-conflict', text: 'Member record not found. Simulation is blocked.' }));
      return;
    }
    const openedState = preflight.allowedForSimulation ? root.removalWorkflow.STATES.OPEN :
      (activeWorkflow.removalWorkflowState === root.removalWorkflow.STATES.COMPLETE ? root.removalWorkflow.STATES.COMPLETE :
        (preflight.blockingReasons.includes('IDENTITY_MISMATCH') ? root.removalWorkflow.STATES.IDENTITY_MISMATCH : root.removalWorkflow.STATES.CLASSIFICATION_CHANGED));
    const opened = { ...activeWorkflow, key: member.key, memberKey: member.key, removalWorkflowState: openedState, updatedAt: new Date().toISOString(), safetyMode: root.removalWorkflow.SAFETY_MODE };
    await root.db.put('removalWorkflows', opened);
    content.append(
      element('p', { className: 'fbga-safety', text: 'Real removals are initiated from the Review Queue REMOVE button. These controls are diagnostic/commissioning tools.' }),
      labelledValue('Member', member.displayName),
      labelledValue('Joined', member.joinedText || member.joinDateRaw || member.joinDate),
      labelledValue('Profile', member.profileUrl),
      labelledValue('Current classification', humanClassification(preflight.currentClassification)),
      labelledValue('Decision made', formatLocalDateTime(decision.decidedAt)),
      labelledValue('Decision note', decision.note || 'None'),
      labelledValue('Identity', preflight.identity.identityVerified ? 'Verified by group and member ID' : 'Could not be verified'),
      labelledValue('Evidence changed', preflight.evidenceChanged ? 'Yes — review required' : 'No material change detected')
    );
    if (preflight.blockingReasons.length) {
      content.append(element('p', { className: 'fbga-conflict', text: `Blocked: ${preflight.blockingReasons.join(', ')}` }));
    }
    const sessionResponse=await chrome.runtime.sendMessage({type:'GET_REAL_REMOVAL_SESSION_STATUS'}).catch(()=>null);
    const activeSession=sessionResponse?.ok?sessionResponse.result?.active:null;
    const sessionSection=element('section',{className:'fbga-real-session-status'});
    sessionSection.append(element('h3',{text:'Session'}));
    if(!activeSession){
      sessionSection.append(element('p',{text:'No active session'}));
      const latestReleased=sessionResponse?.result?.sessions?.find((item)=>item.lifecycleClassification==='RELEASED');
      if(latestReleased?.releaseReason)sessionSection.append(element('p',{text:`Last release: ${latestReleased.releaseReason}${latestReleased.previousStage?` (from ${latestReleased.previousStage})`:''}.`}));
    }
    else {
      sessionSection.append(
        labelledValue('Active member',activeSession.displayName||activeSession.memberId||'Unknown'),
        labelledValue('Intent',activeSession.intent||'Not recorded'),
        labelledValue('Stage',activeSession.stage||'Unknown'),
        labelledValue('Started',formatLocalDateTime(activeSession.acquiredAt)),
        labelledValue('Last update',formatRelativeUpdate(activeSession.heartbeatAt))
      );
      if(activeSession.lifecycleClassification==='DESTRUCTIVE_STATE_UNCERTAIN'){
        sessionSection.append(element('p',{className:'fbga-conflict',text:'A previous real-removal session may have sent a Facebook action. Verify this member’s current group membership before continuing. This session cannot be cleared automatically.'}));
        sessionSection.append(button('OPEN UNCERTAIN MEMBER — READ-ONLY RECONCILIATION',async()=>{
          const response=await chrome.runtime.sendMessage({type:'REAL_REMOVAL_RECONCILE_UNCERTAIN_SESSION',sessionId:activeSession.sessionId,memberKey:activeSession.memberKey});
          if(!response?.ok)throw new Error(response?.error||'Could not open read-only reconciliation');
          setStatus(response.result?.reconciled?'Uncertain removal reconciled from explicit Facebook absence evidence.':'Opened the exact member route for read-only reconciliation. No Facebook action will be sent.');
        },'fbga-subtle'));
      }
      else if(activeSession.canClearStale){
        sessionSection.append(element('p',{text:'This session can be safely cleared because no destructive Facebook action was started.'}));
        sessionSection.append(button('CLEAR STALE REAL-REMOVAL SESSION',async()=>{if(!confirm('Clear this stale session?\n\nNo destructive Facebook action was started in this session.'))return;const cleared=await chrome.runtime.sendMessage({type:'CLEAR_STALE_REAL_REMOVAL_SESSION',sessionId:activeSession.sessionId});if(!cleared?.ok)throw new Error(cleared?.error||'Could not clear stale session');await showRemovalConfirmation(queueItem)},'fbga-subtle'));
      } else sessionSection.append(element('p',{text:'This session is still active.'}));
      if(realEnabled&&activeSession.memberKey===member.key)sessionSection.append(button('CANCEL CURRENT REMOVAL',async()=>{await cancelCurrentRealRemoval();await showRemovalConfirmation(queueItem)},'fbga-danger'));
      const technical=element('details');technical.append(element('summary',{text:'Real-removal session details'}),element('pre',{text:JSON.stringify(activeSession,null,2)}));sessionSection.append(technical);
    }
    const diagnosticsSection=element('section',{className:'fbga-advanced-section'});
    diagnosticsSection.append(element('h3',{text:'Diagnostics'}));
    const diagnosticButton = button('INSPECT REMOVAL CONTROLS', () => beginRemovalControlDiagnostic(member, decision), 'fbga-subtle');
    const diagnosticPreflight = root.removalControlDiagnostic.buildPreflight({ member: { ...member, profileUrl: root.facebookRules.canonicalMemberUrl(member, { id: member.groupKey }) }, decision });
    diagnosticButton.disabled = !diagnosticPreflight.allowed;
    diagnosticsSection.append(diagnosticButton);
    const diagnosticModel=root.realRemovalDiagnostics.buildViewModel({member,preflights:storedDiagnostics.filter((item)=>item.type==='REAL_REMOVAL_PREFLIGHT'),sessions:storedSessions.filter((item)=>item.type==='real_removal_session'),actions,workflows:storedWorkflows,extensionVersion:chrome.runtime.getManifest().version});
    if(diagnosticModel){const copyFeedback=element('span',{className:'fbga-copy-feedback'});diagnosticsSection.append(button('COPY LATEST REAL-REMOVAL DIAGNOSTICS',()=>copyRealRemovalDiagnostics(diagnosticModel,copyFeedback),'fbga-subtle'),copyFeedback);}
    const commissioningSection=element('section',{className:'fbga-advanced-section'});
    commissioningSection.append(element('h3',{text:'Commissioning'}));
    const preflightProgress = element('section', { className: 'fbga-real-preflight-progress' });
    preflightProgress.setAttribute('aria-live', 'polite');
    preflightProgress.append(element('p', { text: 'Real preflight has not started.' }));
    let realButton;
    realButton = button('RUN REAL PREFLIGHT ONLY\nNO REMOVAL ACTION', () => beginRealRemoval(member, preflightProgress, realButton, { intent: root.realRemovalSession.INTENTS.PREFLIGHT_ONLY }), 'fbga-danger');
    realButton.disabled = !realStartPreflight.allowed;
    commissioningSection.append(realButton, preflightProgress);
    const simulationSection=element('section',{className:'fbga-advanced-section'});
    simulationSection.append(element('h3',{text:'Simulation — no Facebook action'}));
    const label = element('label', { className: 'fbga-confirm-label', text: `Type “${member.displayName}” to confirm simulated removal` });
    const input = element('input', { type: 'text' });
    input.setAttribute('aria-label', `Type ${member.displayName} to confirm simulated removal`);
    input.autocomplete = 'off';
    const simulate = button('SIMULATE REMOVE MEMBER\nDRY RUN — NO FACEBOOK ACTION', async () => {
      simulate.disabled = true;
      const dialog = content.closest('.fbga-modal');
      if (dialog) dialog.dataset.writing = 'true';
      try {
        const latestMember = await root.db.get('members', member.key);
        const latestDecision = await root.db.get('manualDecisions', member.key);
        const latestWorkflow = await root.db.get('removalWorkflows', member.key);
        const latestClassification = await root.db.get('classifications', member.key) || classification;
        const latestActions = (await root.db.getAll('moderationActions')).filter((item) => item.memberKey === member.key);
        const latestPreflight = root.removalWorkflow.buildRemovalPreflight(latestMember, latestDecision, latestWorkflow, latestActions, latestClassification);
        const result = root.removalWorkflow.simulateRemoveMember(latestPreflight, input.value, latestMember, latestDecision, latestWorkflow, new Date().toISOString(), chrome.runtime.getManifest().version);
        await root.db.put('moderationActions', result.action);
        await root.db.put('removalWorkflows', result.workflow);
        content.replaceChildren(element('p', { className: 'fbga-success', text: 'SIMULATED COMPLETE — no Facebook action was taken.' }), labelledValue('Member', member.displayName), labelledValue('Action ID', result.action.actionId), button('Back to Removal Queue', showRemovalQueue, 'fbga-subtle'));
      } catch (error) {
        simulate.disabled = false;
        content.append(element('p', { className: 'fbga-conflict', text: error.message }));
      } finally {
        if (dialog) dialog.dataset.writing = 'false';
      }
    }, 'fbga-simulate');
    simulate.disabled = true;
    input.disabled = !preflight.allowedForSimulation;
    input.addEventListener('input', () => { simulate.disabled = !preflight.allowedForSimulation || !root.removalWorkflow.confirmationMatches(input.value, member.displayName); });
    label.append(input);
    simulationSection.append(label, simulate);
    content.append(diagnosticsSection, commissioningSection, simulationSection, sessionSection);
    realPreflightView = { memberKey: member.key, container: preflightProgress, button: realButton,
      sessionId:activeSession?.memberKey===member.key&&activeSession.lifecycleClassification!=='DESTRUCTIVE_STATE_UNCERTAIN'?activeSession.sessionId:null };
    const latestStoredPreflight = storedDiagnostics.filter((item) => item.type === 'REAL_REMOVAL_PREFLIGHT' && item.memberKey === member.key)
      .sort((a, b) => String(b.completedAt || '').localeCompare(String(a.completedAt || '')))[0];
    const activeStoredSession = storedSessions.filter((item) => item.type === 'real_removal_session' && item.memberKey === member.key && item.preflightStage)
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))[0];
    if (latestStoredPreflight && (!activeStoredSession || String(latestStoredPreflight.completedAt || '') >= String(activeStoredSession.updatedAt || ''))) {
      const freshness = root.realRemoval.preflightStillCurrent(latestStoredPreflight, { member, decision, settings, extensionVersion: chrome.runtime.getManifest().version });
      renderRealPreflightUpdate(freshness.current ? latestStoredPreflight : { memberKey: member.key, stage: latestStoredPreflight.stage, result: 'REAL_PREFLIGHT_INVALIDATED', failureReason: `Preflight invalidated: ${freshness.reasons.join(', ')}` });
      if(!freshness.current&&activeSession?.memberKey===member.key&&!activeSession.destructiveActionStarted&&!activeSession.destructiveClickAttempted)await chrome.runtime.sendMessage({type:'RELEASE_REAL_REMOVAL_SESSION',sessionId:activeSession.sessionId,reason:freshness.reasons[0]||'PREFLIGHT_INVALIDATED',releaseSource:'ADVANCED_PREFLIGHT_VIEW'}).catch(()=>null);
    }
    else if (activeStoredSession) renderRealPreflightUpdate({ memberKey: member.key, stage: activeStoredSession.preflightStage, result: activeStoredSession.preflightResult, failureReason: activeStoredSession.preflightFailureReason });
    if (!realEnabled) content.append(element('p', { text: 'Real removal is disabled. You can inspect Facebook’s member-management controls and run preflight-only commissioning without taking any destructive action. Production removal remains blocked.' }));
    else if (!realStartPreflight.allowed) content.append(element('p', { className: 'fbga-conflict', text: `Real preflight blocked: ${realStartPreflight.blockingReasons.join(', ')}` }));
  }

  async function showRemovalQueue() {
    const content = modal('Removal Queue');
    const { queue, actions } = await removalQueueData();
    const settings = await root.db.getSettings();
    const realEnabled = root.realRemoval.realRemovalEnabled(settings, chrome.runtime.getManifest().version);
    const gateActions = element('div', { className: 'fbga-review-actions' });
    gateActions.append(button('Removal History', showRemovalHistory, 'fbga-subtle'));
    if (realEnabled) gateActions.append(button('CANCEL CURRENT REMOVAL', async () => { await cancelCurrentRealRemoval(); await showRemovalQueue(); }, 'fbga-danger'));
    content.append(
      element('p', { className: 'fbga-safety', text: realEnabled ? 'REAL REMOVAL ENABLED — actions can remove one explicitly confirmed member from Facebook.' : 'Real removal is disabled. Simulation is available.' }),
      element('p', { text: 'This queue contains only human WOULD REMOVE decisions. A classifier result alone never enters it.' }),
      gateActions
    );
    if (!queue.length) { content.append(element('p', { text: 'No members are marked for removal review.' })); return; }
    const entries = queue.map((item) => {
      const memberActions = actions.filter((action) => action.memberKey === item.decision.memberKey)
        .sort((a, b) => String(b.completedAt || '').localeCompare(String(a.completedAt || '')));
      return { item, memberActions, latestAction: memberActions[0] || null, preflight: root.removalWorkflow.buildRemovalPreflight(item.member, item.decision, item.workflow || {}, actions, item.classification || {}) };
    });
    const conflicts = entries.filter((entry) => entry.preflight.blockingReasons.length);
    const controls = element('div', { className: 'fbga-review-filters' });
    const list = element('div', { className: 'fbga-removal-list' });
    const renderList = (onlyConflicts = false) => {
      list.replaceChildren();
      for (const { item, preflight, latestAction } of (onlyConflicts ? conflicts : entries)) {
        const card = element('article', { className: 'fbga-removal-row' });
        card.append(
          element('h3', { text: item.member?.displayName || item.decision.memberKey }),
          labelledValue('Current classification', humanClassification(preflight.currentClassification)),
          labelledValue('Decision', formatLocalDateTime(item.decision.decidedAt)),
          labelledValue('Note', item.decision.note || 'None'),
          labelledValue('Identity', preflight.identity.identityVerified ? 'Verified' : 'Review required'),
          labelledValue('Workflow', latestAction?.result || item.workflow?.removalWorkflowState || root.removalWorkflow.STATES.READY)
        );
        if (preflight.blockingReasons.length) card.append(element('p', { className: 'fbga-conflict', text: `Conflict: ${preflight.blockingReasons.join(', ')}` }));
        const rowActions = element('div', { className: 'fbga-review-actions' });
        const rowProgress = element('div', { className: 'fbga-one-click-progress' }); rowProgress.setAttribute('aria-live', 'polite');
        const rowRemoveButton = button('REMOVE', () => startOneClickRemoval(item, item.decision.note, rowProgress, rowRemoveButton), 'fbga-danger');
        const removeBlockedReason = !realEnabled ? 'Removal disabled in Settings'
          : ['REAL_REMOVE_CONFIRMED', 'MEMBER_ALREADY_ABSENT'].includes(latestAction?.result) ? 'Member already removed'
          : latestAction?.result === 'REAL_REMOVE_UNVERIFIED' ? 'Previous removal outcome must be verified'
          : preflight.currentClassification !== 'INACTIVE_CANDIDATE' ? 'Member is not a current inactivity candidate'
          : preflight.blockingReasons.length ? `Blocked: ${preflight.blockingReasons.join(', ')}` : null;
        rowRemoveButton.disabled = Boolean(removeBlockedReason) || activeOneClickMemberKey === item.member?.key;
        if (removeBlockedReason) rowRemoveButton.title = removeBlockedReason;
        rowActions.append(rowRemoveButton);
        const reviewButton = button('Advanced removal tools', () => showRemovalConfirmation(item), 'fbga-subtle');
        reviewButton.disabled = ['REAL_REMOVE_CONFIRMED', 'REAL_REMOVE_UNVERIFIED', 'MEMBER_ALREADY_ABSENT'].includes(latestAction?.result);
        rowActions.append(reviewButton);
        if (item.member) rowActions.append(button('Cancel / Skip', () => storeDecision({ member: item.member, classification: { ...(item.classification || {}), classification: preflight.currentClassification } }, 'SKIP', item.decision.note), 'fbga-subtle'));
        if (item.member?.profileUrl) rowActions.append(button('Open Profile', () => window.open(item.member.profileUrl, '_blank', 'noopener'), 'fbga-subtle'));
        card.append(rowActions, rowProgress); list.append(card);
      }
      if (!list.children.length) list.append(element('p', { text: 'No conflicts require review.' }));
    };
    controls.append(button(`All (${entries.length})`, () => renderList(false), 'fbga-subtle'), button(`Conflicts (${conflicts.length})`, () => renderList(true), 'fbga-subtle'));
    content.append(controls, list);
    renderList(false);
  }

  function labelledValue(label, value) {
    return element('div', { className: 'fbga-review-row' }, [
      element('span', { className: 'fbga-review-label', text: label }),
      element('span', { text: value ?? 'Not available' })
    ]);
  }

  function formatActivityDate(value) {
    const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!match) return value || null;
    const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12));
    return new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(date);
  }

  function formatLocalDateTime(value) {
    if (!value) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
  }

  function formatRelativeUpdate(value) {
    const age=Math.max(0,Date.now()-new Date(value||0).getTime());
    if(!Number.isFinite(age))return formatLocalDateTime(value);
    if(age<60000)return `${Math.max(0,Math.round(age/1000))} seconds ago`;
    if(age<3600000)return `${Math.round(age/60000)} minutes ago`;
    return formatLocalDateTime(value);
  }

  const recorded = (value) => value === null || value === undefined || value === '' ? 'not recorded' : typeof value === 'boolean' ? (value ? 'true' : 'false') : String(value);

  async function copyRealRemovalDiagnostics(model, feedbackNode = null) {
    const payload = root.realRemovalDiagnostics.copyRecord(model);
    if (!payload) throw new Error('No real-removal diagnostics are available for this member');
    await copyText(JSON.stringify(payload, null, 2));
    if (feedbackNode) {
      feedbackNode.textContent = 'COPIED';
      setTimeout(() => { if (feedbackNode.isConnected) feedbackNode.textContent = ''; }, 1600);
    }
  }

  function renderRealRemovalFailureDiagnostics(model) {
    if (!model?.isFailure) return null;
    const section = element('section', { className: 'fbga-real-removal-failure' });
    const uncertain=['REAL_REMOVE_UNVERIFIED','REAL_ACTION_STATE_UNCERTAIN'].includes(model.result);
    const preflightFailure=String(model.result||'').startsWith('REAL_PREFLIGHT_')||['MEMBER_ROUTE_TIMEOUT','CONTENT_SCRIPT_READY_TIMEOUT','BRIDGE_READY_TIMEOUT','MEMBER_PAGE_RENDER_TIMEOUT','DOM_STABILITY_TIMEOUT'].includes(model.result);
    section.append(
      element('p', { className: 'fbga-conflict', text: uncertain
        ? 'Removal may have occurred, but MemberHelper could not verify it. Check this member before continuing.'
        : preflightFailure
          ? 'Could not prepare Facebook removal. No removal action was performed.'
          : 'Could not complete Facebook removal. Review the technical details before continuing.' }),
      element('p', { text: `Stage: ${recorded(model.stage)} · Reason: ${recorded(model.failureReason)}` })
    );
    const technical = element('details', { className: 'fbga-technical-details' });
    technical.append(element('summary', { text: 'Technical details' }));
    const basics = element('div', { className: 'fbga-diagnostic-grid' });
    for (const [label, value] of [
      ['Result', model.result], ['Failure reason', model.failureReason], ['Stage', model.stage],
      ['Previous stage', model.previousStage], ['Release reason', model.release?.reason],
      ['Release source', model.release?.source], ['Attempt', model.attemptAt]
    ]) basics.append(labelledValue(label, recorded(value)));
    basics.append(
      labelledValue('Destructive action started', recorded(model.actionSafety?.destructiveActionStarted)),
      labelledValue('Destructive click attempted', recorded(model.actionSafety?.destructiveClickAttempted))
    );
    technical.append(basics, element('h4', { text: 'Readiness' }));
    if (!model.readiness) technical.append(element('p', { text: 'Readiness: not recorded' }));
    else {
      const readiness = element('div', { className: 'fbga-diagnostic-grid' });
      for (const key of ['ready','result','failureReason','attempts','elapsedMs','routeVerified','contentScriptReady','bridgeReady','memberPageRendered','domStable']) readiness.append(labelledValue(key, recorded(model.readiness[key])));
      const signals = element('ul');
      const values = model.readiness.observedSignals || [];
      if (!values.length) signals.append(element('li', { text: 'None observed' }));
      else for (const signal of values) signals.append(element('li', { text: signal }));
      readiness.append(element('strong', { text: 'Observed member-page signals' }), signals);
      technical.append(readiness);
    }
    technical.append(element('h4', { text: 'Timings' }));
    const timings = element('div', { className: 'fbga-diagnostic-grid' });
    for (const key of ['navigationStartedAt','routeVerifiedAt','contentScriptReadyAt','bridgeReadyAt','memberPageRenderedAt','domStableAt','triggerDiscoveryStartedAt','triggerDiscoveryCompletedAt','releasedAt']) timings.append(labelledValue(key, recorded(model.timings?.[key])));
    technical.append(timings, element('h4', { text: 'Trigger inventory' }));
    if (!model.triggerInventory) technical.append(element('p', { text: 'Trigger inventory: not recorded' }));
    else {
      technical.append(
        labelledValue('Trigger candidates observed', recorded(model.triggerInventory.candidateCount)),
        labelledValue('Plausible candidates', recorded(model.triggerInventory.plausibleCount)),
        labelledValue('Selected candidate', recorded(model.triggerInventory.selectedCandidate?.label))
      );
      for (const candidate of model.triggerInventory.topCandidates || []) technical.append(element('pre', { text: JSON.stringify(candidate, null, 2) }));
    }
    technical.append(element('h4',{text:'Action-tab focus recovery'}),element('pre',{text:model.focusRecovery?JSON.stringify(model.focusRecovery,null,2):'not recorded'}));
    const ids = element('details');
    ids.append(element('summary', { text: 'Record identifiers' }), element('pre', { text: JSON.stringify(model.ids, null, 2) }));
    technical.append(ids);
    const copyFeedback = element('span', { className: 'fbga-copy-feedback' });
    section.append(technical, button('COPY DIAGNOSTICS', () => copyRealRemovalDiagnostics(model, copyFeedback), 'fbga-subtle'), copyFeedback);
    return section;
  }

  function humanClassification(value) {
    return ({ INACTIVE_CANDIDATE: 'Candidate for review', UNKNOWN: 'Needs more information', ACTIVE: 'Recent activity found', ERROR: 'Inspection problem', AWAITING: 'Awaiting inspection' })[value] || value || 'Not classified';
  }

  function renderReviewCard() {
    const content = document.querySelector('#fbga-modal-layer .fbga-modal-content');
    if (!content) return;
    content.replaceChildren();
    const filterLabels = {
      INACTIVE_CANDIDATE: 'Inactive Candidates', UNKNOWN: 'Unknown', ACTIVE: 'Active', ERROR: 'Errors',
      KEEP: 'Kept', WOULD_REMOVE: 'Would Remove', SKIP: 'Skipped', REMOVED: 'Removed'
    };
    const filters = element('div', { className: 'fbga-review-filters' });
    for (const [key, label] of Object.entries(filterLabels)) {
      const count = reviewAllItems.filter((candidate) => key === 'REMOVED' ? Boolean(candidate.removedOutcome)
        : key === 'KEEP' || key === 'WOULD_REMOVE' || key === 'SKIP'
        ? candidate.decision?.decision === key && !candidate.removedOutcome
        : candidate.classification.classification === key && !candidate.removedOutcome).length;
      const filterButton = button(`${label} (${count})`, () => { reviewFilter = key; reviewIndex = 0; applyReviewFilter(); renderReviewCard(); }, key === reviewFilter ? 'fbga-filter-active' : 'fbga-subtle');
      filterButton.setAttribute('aria-pressed', String(key === reviewFilter));
      filters.append(filterButton);
    }
    const selectControls = element('div', { className: 'fbga-review-filters' });
    const detailSelect = element('select', { title: 'Review detail filter' });
    for (const [value, label] of [
      ['ALL', 'All matching records'], ['INACTIVE_GT_180', 'Inactive >180 days'], ['INACTIVE_GT_270', 'Inactive >270 days'],
      ['INACTIVE_GT_365', 'Inactive >365 days'], ['NO_ACTIVITY_EVER_OBSERVED', 'No activity ever observed'],
      ['STALE_ACTIVITY', 'Stale activity observed'], ['NO_ACTIVITY_OBSERVED', 'No activity observed'],
      ['CONFIDENCE_HIGH', 'Confidence: High'], ['CONFIDENCE_MEDIUM', 'Confidence: Medium'], ['CONFIDENCE_LOW', 'Confidence: Low'],
      ['MEMBERSHIP_GT_12', 'Membership >12 months'], ['MEMBERSHIP_GT_24', 'Membership >24 months']
    ]) {
      const option = element('option', { text: label }); option.value = value; option.selected = reviewDetailFilter === value; detailSelect.append(option);
    }
    detailSelect.addEventListener('change', () => { reviewDetailFilter = detailSelect.value; reviewIndex = 0; applyReviewFilter(); renderReviewCard(); });
    const sortSelect = element('select', { title: 'Review sort order' });
    for (const [value, label] of [
      ['LONGEST_INACTIVE', 'Longest inactive first'], ['SHORTEST_INACTIVE', 'Shortest inactive first'],
      ['OLDEST_MEMBER', 'Oldest member first'], ['HIGHEST_CONFIDENCE', 'Highest confidence'], ['ALPHABETICAL', 'Alphabetical']
    ]) {
      const option = element('option', { text: label }); option.value = value; option.selected = reviewSort === value; sortSelect.append(option);
    }
    sortSelect.addEventListener('change', () => { reviewSort = sortSelect.value; reviewIndex = 0; applyReviewFilter(); renderReviewCard(); });
    selectControls.append(detailSelect, sortSelect);
    content.append(filters, selectControls);
    if (reviewModel?.counts?.AWAITING) content.append(element('p', { className: 'fbga-awaiting-summary', text: `${reviewModel.counts.AWAITING} eligible members have not been inspected yet.` }));
    if (reviewModel) content.append(element('p', { className: 'fbga-progress', text: `Unreviewed: ${reviewModel.counts.unreviewed} · Keep: ${reviewModel.counts.kept} · Would Remove: ${reviewModel.counts.wouldRemove} · Skipped: ${reviewModel.counts.skipped} · Removed: ${reviewModel.counts.removed || 0} · Removal ready: ${reviewModel.counts.removalReady} · Conflicts: ${reviewModel.counts.conflicts} · Simulated complete: ${reviewModel.counts.simulatedComplete}` }));
    const advanceLabel=element('label',{className:'fbga-review-inline-setting'});const advanceToggle=element('input',{type:'checkbox'});advanceToggle.checked=advanceAfterDecision;advanceToggle.addEventListener('change',async()=>{advanceAfterDecision=advanceToggle.checked;const settings=await root.db.getSettings();await root.db.put('settings',{...settings,key:'global',advanceAfterDecision,updatedAt:new Date().toISOString()})});advanceLabel.append(advanceToggle,document.createTextNode(' Advance after decision / confirmed removal'));content.append(advanceLabel);
    const renderedCandidateCount = reviewAllItems.filter((candidate) => candidate.classification.classification === 'INACTIVE_CANDIDATE').length;
    if (reviewModel?.counts?.canonicalCandidateCount !== renderedCandidateCount) {
      content.append(element('p', { className: 'fbga-error', text: `${reviewModel?.counts?.canonicalCandidateCount || 0} canonical candidates, ${renderedCandidateCount} rendered. Review data may be incomplete; see Diagnostics.` }));
    }
    const item = reviewItems[reviewIndex];
    if (!item) {
      if (reviewFilter === 'INACTIVE_CANDIDATE' && reviewModel?.counts?.canonicalCandidateCount > 0 && renderedCandidateCount === 0) {
        content.append(element('p', { className: 'fbga-error', text: `${reviewModel.counts.canonicalCandidateCount} candidates exist in audit data, but the review list could not render them.` }));
      } else content.append(element('p', { text: `No records in ${filterLabels[reviewFilter] || reviewFilter}.` }));
      return;
    }
    const { member, classification, decision } = item;
    const activity = member.activity || {};
    const assessment = classification.inactivityAssessment || member.activityRecon?.inactivityAssessment || {};
    const recency = classification.recencyAssessment || assessment.recencyAssessment || {};
    const recentSourceWindow = (recency.recentActivityEvidence || recency.activityItemsConsidered || []).find((item) => item.recency === 'RECENT' && item.recencyEvidenceBasis === 'SOURCE_WINDOW');
    const recentDatedItem = (recency.recentActivityEvidence || []).find((item) => item.recencyEvidenceBasis === 'ITEM_DATE');
    const activityTypeLabel = String(recentDatedItem?.activityType || recency.mostRecentActivityType || 'activity').toLowerCase();
    const recencySummary = recentDatedItem
      ? `Recent ${activityTypeLabel}: ${formatActivityDate(recentDatedItem.activityAt)}`
      : assessment.unresolvedAuthorshipEvidenceFound
        ? 'Possible member activity was found, but its date could not be verified.'
      : recency.staleActivityFound && recency.mostRecentActivityAt
        ? `Last observed authored activity: ${formatActivityDate(recency.mostRecentActivityAt)}`
        : recency.undatedPositiveActivityFound
          ? 'Authored activity found, date could not be resolved'
          : recentSourceWindow
            ? `Confirmed within ${recentSourceWindow.sourceWindowLabel || `Last ${recentSourceWindow.sourceWindowDays} days`}`
            : 'No dated activity observed';
    const coverage = assessment.coverage || {};
    const surfaces = coverage.surfacesSuccessfullyLoaded || member.activityRecon?.surfacesObserved?.map((surface) => surface.route) || [];
    const windowDays = coverage.memberSummary?.explicitWindowDays;
    const conflict = decision?.conflict || root.classifier.manualDecisionConflict(classification.classification, decision);
    const card = element('article', { className: 'fbga-review-card' });
    const coverageBadges = element('div', { className: 'fbga-coverage-badges' });
    for (const [label, observed] of [
      ['30d summary', coverage.memberSummary?.observed === true && windowDays === 30],
      ['Posts', coverage.groupPostsSurface?.observed === true],
      ['Comments', coverage.commentsSurface?.observed === true],
      ['Contributions', coverage.contributionsSurface?.observed === true]
    ]) coverageBadges.append(element('span', { className: observed ? 'fbga-coverage-ok' : 'fbga-coverage-missing', text: observed ? `${label} inspected` : `${label} not inspected` }));
    const policyDays = recency.recencyPolicyDays || classification.inactivityRecencyDays || 180;
    const plainReason = classification.classification === 'INACTIVE_CANDIDATE'
      ? `No verified participation found within the ${policyDays}-day review window.`
      : classification.classification === 'UNKNOWN' && assessment.unresolvedAuthorshipEvidenceFound
        ? 'Possible member activity was found, but its date could not be verified.'
        : classification.reason || 'No additional explanation was recorded.';
    const technical = element('details', { className: 'fbga-technical-details' });
    technical.append(element('summary', { text: 'Technical details' }));
    const technicalPre = element('pre', { text: JSON.stringify({
      classification: classification.classification,
      activityReconState: member.activityReconState,
      inactivityScore: classification.inactivityScore,
      reasonCodes: classification.reasonCodes || assessment.reasonCodes || [],
      surfacesInspected: surfaces,
      inspectedAtISO: classification.inspectedAt || member.activityRecon?.completedAt || null,
      recencyPolicyDays: policyDays,
      cutoffDate: recency.cutoffDate || null,
      assessmentSchemaVersion: assessment.schemaVersion || null,
      reassessment: member.activityRecon?.reassessment || classification.reassessment || null
    }, null, 2) });
    technical.append(technicalPre);
    card.append(
      element('h3', { text: member.displayName }),
      coverageBadges,
      labelledValue('Joined', member.joinDate || member.joinDateRaw || member.joinedText),
      labelledValue('Membership age', Number.isFinite(classification.membershipAgeMonths) ? `${classification.membershipAgeMonths} months` : Number.isFinite(classification.membershipAgeMonthsApprox) ? `Approximately ${classification.membershipAgeMonthsApprox} months` : null),
      labelledValue('Minimum required age', `${classification.minimumMembershipMonths} months`),
      labelledValue('Classification', humanClassification(classification.classification)),
      labelledValue('Posts', activity.posts),
      labelledValue('Comments', activity.comments),
      labelledValue('Reactions', activity.reactions),
      labelledValue('Participation summary', Number.isFinite(windowDays) ? `Facebook — Last ${windowDays} days` : 'Facebook activity summary'),
      labelledValue('Recent activity', recencySummary),
      labelledValue('Older activity', recency.staleActivityFound ? `${recency.staleActivityCount} older participation item(s) detected` : 'No older activity was detected'),
      labelledValue('Confidence', classification.inactivityConfidence || assessment.confidence),
      labelledValue('Inspected', formatLocalDateTime(classification.inspectedAt || member.activityRecon?.completedAt)),
      labelledValue('Manual decision', decision?.decision || 'UNDECIDED'),
      element('p', { className: 'fbga-review-plain-note', text: `${plainReason} This assessment applies to the configured review window, not lifetime activity.` }),
      element('h4', { text: 'Evidence' })
    );
    if (conflict) card.append(element('p', { className: 'fbga-conflict', text: conflict.warning }));
    const list = element('ul');
    for (const itemEvidence of classification.evidence || []) list.append(element('li', { text: `${itemEvidence.description} (${itemEvidence.source})` }));
    if (!list.children.length) list.append(element('li', { text: plainReason }));
    const failureDiagnostics = renderRealRemovalFailureDiagnostics(item.latestRealRemovalDiagnostic);
    if (failureDiagnostics) card.append(failureDiagnostics);
    card.append(technical);
    const noteLabel = element('label', { className: 'fbga-confirm-label', text: 'Optional review note' });
    const noteInput = element('textarea');
    noteInput.value = decision?.note || '';
    noteInput.rows = 2;
    noteInput.setAttribute('aria-label', `Review note for ${member.displayName}`);
    noteLabel.append(noteInput);
    const actions = element('div', { className: 'fbga-review-actions' });
    const keepButton=button('KEEP', () => storeDecision(item, 'KEEP', noteInput.value));
    const removeProgress=element('div',{className:'fbga-one-click-progress'});removeProgress.setAttribute('aria-live','polite');
    const removeButton=button('REMOVE',()=>startOneClickRemoval(item,noteInput.value,removeProgress,removeButton),'fbga-danger');
    const removeDisabledReason=item.removedOutcome?(item.removedOutcome.state==='REAL_REMOVE_CONFIRMED'?'Member already removed':'Member already absent from the group')
      :classification.classification!=='INACTIVE_CANDIDATE'?'Member is not a current inactivity candidate'
      :activeOneClickMemberKey===member.key?'Removal already in progress'
      :['REAL_REMOVE_CONFIRMED','MEMBER_ALREADY_ABSENT'].includes(item.latestAction?.result)?'Member already removed'
      :item.latestAction?.result==='REAL_REMOVE_UNVERIFIED'?'Previous removal outcome must be verified':null;
    removeButton.disabled=Boolean(removeDisabledReason);
    if(removeDisabledReason)removeButton.title=removeDisabledReason;
    const skipButton=button('SKIP', () => storeDecision(item, 'SKIP', noteInput.value), 'fbga-subtle');
    const nextButton=button('NEXT', () => { reviewIndex = Math.min(reviewIndex + 1,Math.max(0,reviewItems.length-1)); renderReviewCard(); }, 'fbga-subtle');
    const openButton=button('OPEN PROFILE', () => window.open(member.profileUrl, '_blank', 'noopener'), 'fbga-subtle');
    actions.append(keepButton,removeButton,skipButton,nextButton,openButton);
    const advanced=element('details',{className:'fbga-technical-details'});advanced.append(element('summary',{text:'Advanced removal tools'}));
    if(classification.classification==='INACTIVE_CANDIDATE')advanced.append(button('Advanced removal tools',async()=>{
      const currentDecision=item.decision?.decision==='WOULD_REMOVE'?item.decision:await storeDecision(item,'WOULD_REMOVE',noteInput.value,{refresh:false,advance:false});
      await showRemovalConfirmation({member,decision:currentDecision,classification,workflow:null});
    },'fbga-subtle'));
    if(item.latestRealRemovalDiagnostic){const advancedFeedback=element('span',{className:'fbga-copy-feedback'});advanced.append(button('COPY LATEST REAL-REMOVAL DIAGNOSTICS',()=>copyRealRemovalDiagnostics(item.latestRealRemovalDiagnostic,advancedFeedback),'fbga-subtle'),advancedFeedback)}
    reviewShortcutHandler=(event)=>{const action=root.removalWorkflow.reviewShortcutAction({key:event.key,tagName:event.target?.tagName,contentEditable:event.target?.isContentEditable});const target=({KEEP:keepButton,REMOVE:removeButton,SKIP:skipButton,NEXT:nextButton,OPEN_PROFILE:openButton})[action];if(!target||target.disabled)return false;target.click();return true;};
    card.append(list, noteLabel, element('p', { className: 'fbga-dry-note', text: realRemovalEnabledForReview ? 'REAL REMOVAL ENABLED — REMOVE performs guarded checks for this one reviewed member.' : 'Removal disabled — REMOVE will offer to open Settings.' }), actions, removeProgress,element('p',{className:'fbga-shortcuts',text:'Shortcuts: K Keep · R Remove · S Skip · N Next · O Open profile'}),advanced);
    content.append(element('p', { className: 'fbga-progress', text: `${filterLabels[reviewFilter]} — record ${reviewIndex + 1} of ${reviewItems.length}` }), card);
  }

  function applyReviewFilter() {
    reviewItems = reviewAllItems.filter((item) => {
      if (reviewFilter === 'REMOVED') return Boolean(item.removedOutcome);
      if (item.removedOutcome) return false;
      return reviewFilter === 'KEEP' || reviewFilter === 'WOULD_REMOVE' || reviewFilter === 'SKIP'
        ? item.decision?.decision === reviewFilter : item.classification.classification === reviewFilter;
    });
    reviewItems = reviewItems.filter((item) => {
      const assessment = item.classification.inactivityAssessment || item.member.activityRecon?.inactivityAssessment || {};
      const recency = item.classification.recencyAssessment || assessment.recencyAssessment || {};
      const age = Number(item.classification.membershipAgeMonths ?? item.classification.membershipAgeMonthsApprox);
      const inactiveDays = Number.isFinite(recency.daysSinceMostRecentActivity) ? recency.daysSinceMostRecentActivity : Infinity;
      if (reviewDetailFilter === 'INACTIVE_GT_180') return inactiveDays > 180;
      if (reviewDetailFilter === 'INACTIVE_GT_270') return inactiveDays > 270;
      if (reviewDetailFilter === 'INACTIVE_GT_365') return inactiveDays > 365;
      if (reviewDetailFilter === 'STALE_ACTIVITY') return recency.staleActivityFound === true;
      if (reviewDetailFilter === 'NO_ACTIVITY_EVER_OBSERVED') return assessment.positiveEvidenceFound !== true;
      if (reviewDetailFilter === 'NO_ACTIVITY_OBSERVED') return !recency.recentActivityFound && !recency.staleActivityFound && !recency.undatedPositiveActivityFound;
      if (reviewDetailFilter.startsWith('CONFIDENCE_')) return String(item.classification.inactivityConfidence || assessment.confidence).toUpperCase() === reviewDetailFilter.replace('CONFIDENCE_', '');
      if (reviewDetailFilter === 'MEMBERSHIP_GT_12') return age > 12;
      if (reviewDetailFilter === 'MEMBERSHIP_GT_24') return age > 24;
      return true;
    });
    const confidenceRank = { HIGH: 3, MEDIUM: 2, LOW: 1 };
    const recencyFor = (item) => item.classification.recencyAssessment || item.classification.inactivityAssessment?.recencyAssessment || item.member.activityRecon?.inactivityAssessment?.recencyAssessment || {};
    reviewItems.sort((a, b) => {
      const aRecency = recencyFor(a); const bRecency = recencyFor(b);
      const aDays = Number.isFinite(aRecency.daysSinceMostRecentActivity) ? aRecency.daysSinceMostRecentActivity : Infinity;
      const bDays = Number.isFinite(bRecency.daysSinceMostRecentActivity) ? bRecency.daysSinceMostRecentActivity : Infinity;
      if (reviewSort === 'LONGEST_INACTIVE') return (aDays === bDays ? 0 : bDays > aDays ? 1 : -1) || a.member.displayName.localeCompare(b.member.displayName);
      if (reviewSort === 'SHORTEST_INACTIVE') return (aDays === bDays ? 0 : aDays > bDays ? 1 : -1) || a.member.displayName.localeCompare(b.member.displayName);
      if (reviewSort === 'OLDEST_MEMBER') return Number(b.classification.membershipAgeMonths || b.classification.membershipAgeMonthsApprox || 0) - Number(a.classification.membershipAgeMonths || a.classification.membershipAgeMonthsApprox || 0);
      if (reviewSort === 'HIGHEST_CONFIDENCE') return (confidenceRank[b.classification.inactivityConfidence || b.classification.inactivityAssessment?.confidence] || 0) - (confidenceRank[a.classification.inactivityConfidence || a.classification.inactivityAssessment?.confidence] || 0);
      return a.member.displayName.localeCompare(b.member.displayName);
    });
  }

  async function loadReviewItems() {
    const state = root.scanner.state();
    const groupKey = state.group?.id || state.group?.urlKey;
    const [members, classifications, decisions, workflows, actions, diagnostics, scanRuns, settings] = await Promise.all([root.db.getAll('members'), root.db.getAll('classifications'), root.db.getAll('manualDecisions'), root.db.getAll('removalWorkflows'), root.db.getAll('moderationActions'),root.db.getAll('diagnostics'),root.db.getAll('scanRuns'),root.db.getSettings()]);
    advanceAfterDecision=settings.advanceAfterDecision!==false;
    realRemovalEnabledForReview=root.realRemoval.realRemovalEnabled(settings,chrome.runtime.getManifest().version);
    reviewModel = root.reviewQueue.buildReviewModel(members, classifications, decisions, groupKey, workflows, actions);
    const classificationByKey = new Map(classifications.map((item) => [item.memberKey || item.key, item]));
    reviewAllItems = reviewModel.models.map((review) => {
      const member = members.find((item) => item.key === review.memberKey);
      const stored = classificationByKey.get(review.memberKey) || {};
      const classification = {
        ...stored,
        classification: review.normalizedClassification,
        inactivityAssessment: review.assessment,
        recencyAssessment: review.recency,
        inactivityScore: review.inactivityScore,
        inactivityConfidence: review.confidence,
        reason: review.reason,
        reasonCodes: review.reasonCodes,
        membershipAgeMonths: review.membershipAgeMonths,
        membershipAgeMonthsApprox: member.membershipAgeMonthsApprox,
        minimumMembershipMonths: member.minimumMembershipMonths,
        inspectedAt: stored.inspectedAt || member.activityRecon?.completedAt
      };
      const latestAction=actions.filter((action)=>action.memberKey===review.memberKey).sort((a,b)=>String(b.completedAt||b.startedAt||'').localeCompare(String(a.completedAt||a.startedAt||'')))[0]||null;
      const latestRealRemovalDiagnostic=root.realRemovalDiagnostics.buildViewModel({
        member, preflights:diagnostics.filter((entry)=>entry.type==='REAL_REMOVAL_PREFLIGHT'),
        sessions:scanRuns.filter((entry)=>entry.type==='real_removal_session'), actions, workflows,
        extensionVersion:chrome.runtime.getManifest().version
      });
      return { classification, member, decision: review.manualDecisionRecord, review, latestAction, latestRealRemovalDiagnostic, removedOutcome: review.removedOutcome || null };
    });
    const renderedCounts = reviewAllItems.reduce((counts, item) => { if (item.removedOutcome) return counts; counts[item.classification.classification] = (counts[item.classification.classification] || 0) + 1; return counts; }, {});
    const countInvariants = {
      candidates: renderedCounts.INACTIVE_CANDIDATE === reviewModel.counts.canonicalCandidateCount,
      unknown: renderedCounts.UNKNOWN === reviewModel.counts.canonicalUnknownCount,
      active: renderedCounts.ACTIVE === reviewModel.counts.canonicalActiveCount,
      errors: renderedCounts.ERROR === (reviewModel.counts.ERROR || 0),
      awaiting: renderedCounts.AWAITING === (reviewModel.counts.AWAITING || 0)
    };
    await root.db.put('diagnostics', { at: reviewModel.builtAt, severity: 'review_queue', groupKey, persistedMembersRead: reviewModel.counts.persistedMembersRead, canonicalCandidateCount: reviewModel.counts.canonicalCandidateCount, canonicalUnknownCount: reviewModel.counts.canonicalUnknownCount, canonicalActiveCount: reviewModel.counts.canonicalActiveCount, canonicalAwaitingCount: reviewModel.counts.AWAITING || 0, canonicalErrorCount: reviewModel.counts.ERROR || 0, manualDecisionCount: reviewModel.counts.manualDecisionCount, renderedCounts, countInvariants, renderedCandidateCount: renderedCounts.INACTIVE_CANDIDATE || 0, reviewModelBuiltAt: reviewModel.builtAt });
    applyReviewFilter();
  }

  async function showReview() {
    reviewFilter = 'INACTIVE_CANDIDATE';
    reviewDetailFilter = 'ALL';
    reviewSort = 'LONGEST_INACTIVE';
    reviewIndex = 0;
    modal('Activity assessment review');
    await loadReviewItems();
    renderReviewCard();
  }

  function mount() {
    if (panel || !root.facebookRules.isAppropriatePage()) return;
    panel = element('aside', { id: 'fbga-panel', className: 'fbga-panel' });
    const header = element('header', { className: 'fbga-header' }, [
      element('div', {}, [element('strong', { text: 'GROUP MEMBER AUDIT' }), element('small', { text: 'REVIEW FIRST · REAL ACTION GATED' })]),
      button('−', () => body.hidden = !body.hidden, 'fbga-collapse')
    ]);
    body = element('div', { className: 'fbga-body' });
    body.append(
      element('div', { className: 'fbga-group-line' }, [element('span', { text: 'Group: ' }), element('strong', { text: 'Detecting…' })]),
      element('div', { className: 'fbga-counts' }),
      element('section', { className: 'fbga-recon-section' }),
      element('div', { className: 'fbga-actions' }),
      element('p', { className: 'fbga-help', text: 'Discover scans currently loaded records. Scroll the Facebook member list normally to load more; lazy-loaded records are observed.' }),
      element('p', { className: 'fbga-status', text: 'Ready' }),
      element('p', { className: 'fbga-safety', text: 'Real removal is disabled by default and is only available through a reviewed, one-member confirmation workflow.' })
    );
    body.querySelector('.fbga-group-line strong').setAttribute('data-group-name', '');
    const countContainer = body.querySelector('.fbga-counts');
    for (const [key, label] of Object.entries({ discovered: 'Members discovered', eligible: 'Older than 6 months', grace: 'Grace period', joinUnknown: 'Join date unknown', exempt: 'Exempt roles', eligibleInspected: 'Eligible inspected', active: 'Active', inactive: 'Inactive candidates', unknown: 'Unknown activity', errors: 'Errors' })) {
      const row = element('div');
      const value = element('strong', { text: '0' }); value.setAttribute('data-count', key);
      const labelNode = element('span', { text: label });
      if (key === 'eligible') labelNode.setAttribute('data-eligible-label', '');
      row.append(labelNode, value); countContainer.append(row);
    }
    const reconSection = body.querySelector('.fbga-recon-section');
    const reconCurrent = element('strong', { text: 'None selected' }); reconCurrent.setAttribute('data-recon-current', '');
    const reconStage = element('p', { className: 'fbga-recon-stage', text: 'Ready for one-member activity reconnaissance' }); reconStage.setAttribute('data-recon-stage', '');
    const reconCountRows = element('div', { className: 'fbga-counts fbga-recon-counts' });
    for (const [key, label] of Object.entries({ awaiting: 'Awaiting inspection', inspecting: 'Currently inspecting', active: 'Active found', inactive: 'Inactive candidates', unknown: 'Unknown', errors: 'Errors' })) {
      const value = element('strong', { text: '0' }); value.setAttribute('data-recon-count', key);
      reconCountRows.append(element('div', {}, [element('span', { text: label }), value]));
    }
    const reconActions = element('div', { className: 'fbga-actions' });
    const inspectButton = button('Inspect Next Eligible', () => root.activityRecon.inspectNext()); inspectButton.setAttribute('data-recon-action', 'start');
    const queueButton = button('Start Recon Queue', () => root.activityRecon.startQueue()); queueButton.setAttribute('data-recon-action', 'start');
    const reconPauseButton = button('Pause', () => root.activityRecon.pause(), 'fbga-subtle'); reconPauseButton.setAttribute('data-recon-action', 'pause');
    const resumeButton = button('Resume', () => root.activityRecon.resume(), 'fbga-subtle'); resumeButton.setAttribute('data-recon-action', 'resume');
    const openButton = button('Open Current Member', () => root.activityRecon.openCurrent(), 'fbga-subtle');
    const skipButton = button('Skip Current', () => root.activityRecon.skipCurrent(), 'fbga-subtle');
    const reassessButton = button('Reassess Stored Results', async () => {
      const result = await root.activityRecon.reassessExistingUnknowns();
      setStatus(`Reassessed ${result.examined}: ${result.active} active, ${result.inactiveCandidates} candidates; repaired ${result.repairedLegacyScopes || 0} legacy scope record(s); ${result.queuedForFacebookRevisit} queued for live revisit.`);
    }, 'fbga-subtle');
    reconActions.append(inspectButton, queueButton, reconPauseButton, resumeButton, openButton, skipButton, reassessButton, button('Diagnostics', showDiagnostics, 'fbga-subtle'));
    reconSection.append(
      element('h3', { text: 'SECONDARY-TAB ACTIVITY RECON' }),
      element('div', { className: 'fbga-recon-current' }, [element('span', { text: 'Current member: ' }), reconCurrent]),
      reconCountRows,
      reconStage,
      reconActions
    );
    const actions = body.querySelector('.fbga-actions');
    const discoverButton = button('Discover Members', async () => {
      const added = await root.scanner.discover();
      await root.activityRecon.eligibleQueue();
      setStatus(`Discovery complete: ${added} new records. Scroll normally and repeat as needed.`);
    });
    const startButton = button('Start / Resume Scan', async () => { await root.scanner.start(); await root.activityRecon.eligibleQueue(); }); startButton.setAttribute('data-action', 'start');
    const pauseButton = button('Pause', () => root.scanner.pause()); pauseButton.setAttribute('data-action', 'pause');
    actions.append(discoverButton, startButton, pauseButton, button('Review Candidates', showReview), button('Removal Queue', showRemovalQueue), button('Settings', showSettings, 'fbga-subtle'), button('Export JSON', exportJson), button('Diagnostics', showDiagnostics));
    statusNode = body.querySelector('.fbga-status');
    panel.append(header, body);
    document.documentElement.append(panel);
    root.scanner.events.addEventListener('state', (event) => update(event.detail));
    root.activityRecon.events.addEventListener('state', (event) => updateRecon(event.detail));
    update();
    updateRecon();
    root.activityRecon.eligibleQueue().catch((error) => root.diagnostics.addError('activity recon queue', error));
  }

  function mountInspection() {
    if (panel) return;
    panel = element('aside', { id: 'fbga-panel', className: 'fbga-panel fbga-inspection-panel' });
    const header = element('header', { className: 'fbga-header' }, [
      element('div', {}, [element('strong', { text: 'MEMBER ACTIVITY RECON' }), element('small', { text: 'READ ONLY · DRY RUN' })]),
      button('−', () => body.hidden = !body.hidden, 'fbga-collapse')
    ]);
    body = element('div', { className: 'fbga-body' });
    const detail = (label, key) => {
      const value = element('strong', { text: 'Unknown' }); value.setAttribute('data-inspection', key);
      return element('div', { className: 'fbga-inspection-row' }, [element('span', { text: label }), value]);
    };
    const status = element('p', { className: 'fbga-status', text: 'Content script loaded; binding inspection session…' });
    status.setAttribute('data-inspection', 'status');
    statusNode = status;
    const routeValue = element('code', { className: 'fbga-inspection-route', text: location.pathname }); routeValue.setAttribute('data-inspection', 'route');
    const actions = element('div', { className: 'fbga-actions' });
    const continueButton = button('Continue Recon', () => root.activityRecon.continueInspectionPage()); continueButton.setAttribute('data-inspection-action', 'continue');
    const pauseButton = button('Pause', () => root.activityRecon.pause(), 'fbga-subtle'); pauseButton.setAttribute('data-inspection-action', 'pause');
    actions.append(continueButton, pauseButton, button('Copy Member Diagnostics', copyMemberDiagnostics, 'fbga-subtle'), button('Return to Control Tab', () => root.activityRecon.returnToControlTab(), 'fbga-subtle'));
    const routeType = element('strong', { text: 'Detecting…' }); routeType.setAttribute('data-inspection', 'routeType');
    body.append(
      detail('Member', 'member'), detail('Member ID', 'memberId'), detail('Group', 'groupId'),
      element('div', { className: 'fbga-inspection-block' }, [element('span', { text: 'Status' }), status]),
      element('div', { className: 'fbga-inspection-block' }, [element('span', { text: 'Current route' }), routeValue]),
      element('div', { className: 'fbga-inspection-row' }, [element('span', { text: 'Route type' }), routeType]),
      detail('Surfaces found', 'surfaces'), detail('GraphQL operations observed', 'graphql'),
      detail('Page bridge', 'bridge'), detail('SPA/DOM observer', 'observer'),
      actions,
      element('p', { className: 'fbga-safety', text: 'Read-only reconnaissance. No Facebook member or group action is implemented.' })
    );
    panel.append(header, body);
    document.documentElement.append(panel);
    root.activityRecon.events.addEventListener('state', (event) => updateInspection(event.detail));
    updateInspection();
  }

  function toggle() {
    if (!panel) {
      const routeType = root.facebookRules.classifyPageRoute();
      if (routeType === 'MEMBER_INSPECTION_PAGE' || routeType === 'SAME_MEMBER_SUBROUTE') mountInspection();
      else mount();
    } else panel.hidden = !panel.hidden;
  }
  function resetLocalState() {
    closeModal();
    reviewIndex = 0;
    reviewItems = [];
    reviewAllItems = [];
    reviewFilter = 'INACTIVE_CANDIDATE';
    reviewDetailFilter = 'ALL';
    reviewSort = 'LONGEST_INACTIVE';
    realPreflightView = null;
    reviewShortcutHandler = null;
    realRemovalEnabledForReview = false;
    activeOneClickMemberKey = null;
    setStatus('Audit data cleared. Ready for a fresh discovery run.');
  }
  root.ui = { mount, mountInspection, toggle, update, updateInspection, setStatus, showRemovalQueue, renderRealPreflightUpdate, renderRealRemovalFailureDiagnostics, handleRealRemovalActionResult, resetLocalState };
})();
