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

  function closeModal() { document.getElementById('fbga-modal-layer')?.remove(); }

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
      button('Close', closeModal, 'fbga-subtle')
    ]);
    const content = element('div', { className: 'fbga-modal-content' });
    dialog.append(header, content);
    layer.append(dialog);
    layer.addEventListener('click', (event) => { if (event.target === layer) closeModal(); });
    layer.addEventListener('keydown', (event) => { if (event.key === 'Escape' && dialog.dataset.writing !== 'true') closeModal(); });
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
      button('SETTINGS', () => chrome.runtime.sendMessage({ type: 'OPEN_OPTIONS' }), 'fbga-subtle'),
      button('CLEAR ALL AUDIT DATA', confirmClearAuditData, 'fbga-danger')
    );
    content.append(actions, pre);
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
    const [allMembers, allClassifications, allDecisions, allWorkflows, allActions, scanRuns, settings] = await Promise.all([
      root.db.getAll('members'), root.db.getAll('classifications'), root.db.getAll('manualDecisions'),
      root.db.getAll('removalWorkflows'), root.db.getAll('moderationActions'),
      root.db.getAll('scanRuns'), root.db.getSettings()
    ]);
    const members = allMembers.filter((item) => item.groupKey === groupKey);
    const memberKeys = new Set(members.map((item) => item.key));
    const memberByKey = new Map(members.map((item) => [item.key, item]));
    const classifications = allClassifications.filter((item) => memberKeys.has(item.memberKey || item.key) && isCurrentClassification(item, memberByKey.get(item.memberKey || item.key), settings));
    const manualDecisions = allDecisions.filter((item) => memberKeys.has(item.memberKey));
    const removalWorkflow = allWorkflows.filter((item) => memberKeys.has(item.memberKey));
    const moderationActions = allActions.filter((item) => memberKeys.has(item.memberKey));
    const totals = root.classifier.computeGroupTotals(allMembers, { groupKey });
    const payload = {
      extension: { name: chrome.runtime.getManifest().name, version: chrome.runtime.getManifest().version, safetyMode: 'DRY_RUN_ONLY' },
      group: state.group,
      exportedAt: new Date().toISOString(),
      settings,
      totals,
      members,
      classifications,
      manualDecisions,
      removalWorkflow,
      moderationActions,
      review: { decisions: manualDecisions, removalWorkflow, moderationActions },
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

  async function storeDecision(item, decision, note = '') {
    const { member, classification } = item;
    if (decision === 'WOULD_REMOVE' && classification?.classification !== 'INACTIVE_CANDIDATE') throw new Error('Only a current inactivity candidate can be marked WOULD_REMOVE');
    const previous = await root.db.get('manualDecisions', member.key);
    const record = root.removalWorkflow.buildDecision(member, classification, previous, decision, note || previous?.note || '');
    await root.db.put('manualDecisions', record);
    const previousWorkflow = await root.db.get('removalWorkflows', member.key);
    if (decision === 'WOULD_REMOVE' || previousWorkflow) await root.db.put('removalWorkflows', root.removalWorkflow.workflowForDecision(member, record, previousWorkflow));
    await loadReviewItems();
    if (reviewIndex >= reviewItems.length) reviewIndex = Math.max(0, reviewItems.length - 1);
    renderReviewCard();
  }

  async function removalQueueData() {
    const state = root.scanner.state();
    const groupKey = state.group?.id || state.group?.urlKey;
    const [members, decisions, workflows, classifications, actions] = await Promise.all([
      root.db.getAll('members'), root.db.getAll('manualDecisions'), root.db.getAll('removalWorkflows'),
      root.db.getAll('classifications'), root.db.getAll('moderationActions')
    ]);
    return { groupKey, actions, queue: root.removalWorkflow.buildRemovalQueue(members, decisions, workflows, classifications, groupKey) };
  }

  async function showRemovalConfirmation(queueItem) {
    const { member, decision, classification = {}, workflow = {} } = queueItem;
    const activeWorkflow = workflow?.key ? workflow : ((member && await root.db.get('removalWorkflows', member.key)) || (member ? root.removalWorkflow.workflowForDecision(member, decision, null) : {}));
    const actions = (await root.db.getAll('moderationActions')).filter((item) => item.memberKey === decision.memberKey);
    const preflight = root.removalWorkflow.buildRemovalPreflight(member, decision, activeWorkflow, actions, classification);
    const content = modal('Simulated removal confirmation — DRY RUN');
    if (!member) {
      content.append(element('p', { className: 'fbga-conflict', text: 'Member record not found. Simulation is blocked.' }));
      return;
    }
    const opened = { ...activeWorkflow, key: member.key, memberKey: member.key, removalWorkflowState: preflight.allowedForSimulation ? root.removalWorkflow.STATES.OPEN : (preflight.blockingReasons.includes('IDENTITY_MISMATCH') ? root.removalWorkflow.STATES.IDENTITY_MISMATCH : root.removalWorkflow.STATES.CLASSIFICATION_CHANGED), updatedAt: new Date().toISOString(), safetyMode: root.removalWorkflow.SAFETY_MODE };
    await root.db.put('removalWorkflows', opened);
    content.append(
      element('p', { className: 'fbga-safety', text: 'DRY RUN — NO FACEBOOK ACTION WILL OCCUR' }),
      element('p', { text: 'You are reviewing a simulated removal. This version cannot remove anyone from Facebook.' }),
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
      content.append(element('p', { className: 'fbga-conflict', text: `Simulation blocked: ${preflight.blockingReasons.join(', ')}` }));
      return;
    }
    const label = element('label', { className: 'fbga-confirm-label', text: `Type “${member.displayName}” to confirm` });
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
    input.addEventListener('input', () => { simulate.disabled = !root.removalWorkflow.confirmationMatches(input.value, member.displayName); });
    label.append(input);
    content.append(label, simulate);
    input.focus();
  }

  async function showRemovalQueue() {
    const content = modal('Removal Queue — DRY RUN');
    const { queue, actions } = await removalQueueData();
    content.append(element('p', { className: 'fbga-safety', text: 'This queue contains only human WOULD REMOVE decisions. No Facebook action has been taken.' }));
    if (!queue.length) { content.append(element('p', { text: 'No members are marked for removal review.' })); return; }
    const entries = queue.map((item) => ({ item, preflight: root.removalWorkflow.buildRemovalPreflight(item.member, item.decision, item.workflow || {}, actions, item.classification || {}) }));
    const conflicts = entries.filter((entry) => entry.preflight.blockingReasons.length);
    const controls = element('div', { className: 'fbga-review-filters' });
    const list = element('div', { className: 'fbga-removal-list' });
    const renderList = (onlyConflicts = false) => {
      list.replaceChildren();
      for (const { item, preflight } of (onlyConflicts ? conflicts : entries)) {
        const card = element('article', { className: 'fbga-removal-row' });
        card.append(
          element('h3', { text: item.member?.displayName || item.decision.memberKey }),
          labelledValue('Current classification', humanClassification(preflight.currentClassification)),
          labelledValue('Decision', formatLocalDateTime(item.decision.decidedAt)),
          labelledValue('Note', item.decision.note || 'None'),
          labelledValue('Identity', preflight.identity.identityVerified ? 'Verified' : 'Review required'),
          labelledValue('Workflow', item.workflow?.removalWorkflowState || root.removalWorkflow.STATES.READY)
        );
        if (preflight.blockingReasons.length) card.append(element('p', { className: 'fbga-conflict', text: `Conflict: ${preflight.blockingReasons.join(', ')}` }));
        const rowActions = element('div', { className: 'fbga-review-actions' });
        rowActions.append(button('Review Removal', () => showRemovalConfirmation(item)));
        if (item.member) rowActions.append(button('Cancel / Skip', () => storeDecision({ member: item.member, classification: { ...(item.classification || {}), classification: preflight.currentClassification } }, 'SKIP', item.decision.note), 'fbga-subtle'));
        if (item.member?.profileUrl) rowActions.append(button('Open Profile', () => window.open(item.member.profileUrl, '_blank', 'noopener'), 'fbga-subtle'));
        card.append(rowActions); list.append(card);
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

  function humanClassification(value) {
    return ({ INACTIVE_CANDIDATE: 'Candidate for review', UNKNOWN: 'Needs more information', ACTIVE: 'Recent activity found', ERROR: 'Inspection problem', AWAITING: 'Awaiting inspection' })[value] || value || 'Not classified';
  }

  function renderReviewCard() {
    const content = document.querySelector('#fbga-modal-layer .fbga-modal-content');
    if (!content) return;
    content.replaceChildren();
    const filterLabels = {
      INACTIVE_CANDIDATE: 'Inactive Candidates', UNKNOWN: 'Unknown', ACTIVE: 'Active', ERROR: 'Errors',
      KEEP: 'Kept', WOULD_REMOVE: 'Would Remove', SKIP: 'Skipped'
    };
    const filters = element('div', { className: 'fbga-review-filters' });
    for (const [key, label] of Object.entries(filterLabels)) {
      const count = reviewAllItems.filter((candidate) => key === 'KEEP' || key === 'WOULD_REMOVE' || key === 'SKIP'
        ? candidate.decision?.decision === key : candidate.classification.classification === key).length;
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
    if (reviewModel) content.append(element('p', { className: 'fbga-progress', text: `Unreviewed: ${reviewModel.counts.unreviewed} · Keep: ${reviewModel.counts.kept} · Would Remove: ${reviewModel.counts.wouldRemove} · Skipped: ${reviewModel.counts.skipped} · Removal ready: ${reviewModel.counts.removalReady} · Conflicts: ${reviewModel.counts.conflicts} · Simulated complete: ${reviewModel.counts.simulatedComplete}` }));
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
    card.append(technical);
    const noteLabel = element('label', { className: 'fbga-confirm-label', text: 'Optional review note' });
    const noteInput = element('textarea');
    noteInput.value = decision?.note || '';
    noteInput.rows = 2;
    noteInput.setAttribute('aria-label', `Review note for ${member.displayName}`);
    noteLabel.append(noteInput);
    const actions = element('div', { className: 'fbga-review-actions' });
    actions.append(button('KEEP', () => storeDecision(item, 'KEEP', noteInput.value)));
    if (classification.classification === 'INACTIVE_CANDIDATE') {
      const simulate = button('WOULD REMOVE\nQUEUE FOR REVIEW ONLY', () => storeDecision(item, 'WOULD_REMOVE', noteInput.value), 'fbga-simulate');
      simulate.setAttribute('aria-label', 'Would remove. Dry run only. No Facebook action.');
      actions.append(simulate);
    }
    actions.append(
      button('SKIP', () => storeDecision(item, 'SKIP', noteInput.value), 'fbga-subtle'),
      button('NEXT', () => { reviewIndex += 1; renderReviewCard(); }, 'fbga-subtle'),
      button('OPEN FACEBOOK PROFILE', () => window.open(member.profileUrl, '_blank', 'noopener'), 'fbga-subtle')
    );
    if (decision?.decision === 'WOULD_REMOVE') actions.append(button('REVIEW REMOVAL', () => showRemovalConfirmation({ member, decision, classification, workflow: null }), 'fbga-subtle'));
    card.append(list, noteLabel, element('p', { className: 'fbga-dry-note', text: 'DRY RUN ONLY — review decisions remain local and never modify Facebook.' }), actions);
    content.append(element('p', { className: 'fbga-progress', text: `${filterLabels[reviewFilter]} — record ${reviewIndex + 1} of ${reviewItems.length}` }), card);
  }

  function applyReviewFilter() {
    reviewItems = reviewAllItems.filter((item) => reviewFilter === 'KEEP' || reviewFilter === 'WOULD_REMOVE' || reviewFilter === 'SKIP'
      ? item.decision?.decision === reviewFilter : item.classification.classification === reviewFilter);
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
    const [members, classifications, decisions, workflows, actions] = await Promise.all([root.db.getAll('members'), root.db.getAll('classifications'), root.db.getAll('manualDecisions'), root.db.getAll('removalWorkflows'), root.db.getAll('moderationActions')]);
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
      return { classification, member, decision: review.manualDecisionRecord, review };
    });
    const renderedCounts = reviewAllItems.reduce((counts, item) => { counts[item.classification.classification] = (counts[item.classification.classification] || 0) + 1; return counts; }, {});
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
    modal('Activity assessment review — DRY RUN');
    await loadReviewItems();
    renderReviewCard();
  }

  function mount() {
    if (panel || !root.facebookRules.isAppropriatePage()) return;
    panel = element('aside', { id: 'fbga-panel', className: 'fbga-panel' });
    const header = element('header', { className: 'fbga-header' }, [
      element('div', {}, [element('strong', { text: 'GROUP MEMBER AUDIT' }), element('small', { text: 'DRY RUN ONLY' })]),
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
      element('p', { className: 'fbga-safety', text: 'No Facebook member or group state can be changed by this extension.' })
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
    actions.append(discoverButton, startButton, pauseButton, button('Review Candidates', showReview), button('Removal Queue', showRemovalQueue), button('Export JSON', exportJson), button('Diagnostics', showDiagnostics));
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
    setStatus('Audit data cleared. Ready for a fresh discovery run.');
  }
  root.ui = { mount, mountInspection, toggle, update, updateInspection, setStatus, showRemovalQueue, resetLocalState };
})();
