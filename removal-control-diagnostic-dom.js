'use strict';

// Foreground, diagnostic-only live menu inspection. This module may open one
// neutral member-actions menu. It never dispatches a destructive menu item.
(() => {
  const root = globalThis.MemberAudit;
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const terminal = new Set(Object.values(root.removalControlDiagnostic.RESULTS));
  const visible = (node) => Boolean(node && !node.hidden && node.getAttribute?.('aria-hidden') !== 'true' && getComputedStyle(node).display !== 'none' && getComputedStyle(node).visibility !== 'hidden' && node.getClientRects().length);
  const boundedLabel = (node) => root.realRemoval.clean(node?.getAttribute?.('aria-label') || node?.getAttribute?.('title') || node?.innerText || node?.textContent).slice(0, 240);
  const interactiveSelector = 'button, [role="button"], [role="menuitem"], a[href], [aria-haspopup], [aria-label], [title], [tabindex]:not([tabindex="-1"])';

  async function activeSession() {
    const tab = await chrome.runtime.sendMessage({ type: 'GET_TAB_CONTEXT' });
    const sessions = await root.db.getAll('scanRuns');
    return sessions.find((item) => item.type === 'removal_control_diagnostic_session' && item.diagnosticTabId === tab.tabId && !terminal.has(item.status)) || null;
  }

  async function saveSession(session, updates) {
    Object.assign(session, updates, { updatedAt: new Date().toISOString() });
    await root.db.put('scanRuns', session);
  }

  function warningText() {
    const existing = root.facebookRules.detectInspectionSafetyStop?.();
    if (existing) return existing;
    return root.realRemoval.clean(document.body?.innerText).slice(0, 30000).match(root.realRemoval.WARNING)?.[0] || '';
  }

  function observedIdentity() {
    const route = root.facebookRules.groupScopedMemberRouteInfo(location.href);
    return { groupKey: route?.groupKey || null, memberId: route?.memberKey || null };
  }

  function menuControlDiagnostic(item) {
    return {
      label: root.realRemoval.clean(item?.label).slice(0, 240),
      role: item?.node?.getAttribute?.('role') || item?.node?.tagName?.toLowerCase?.() || null,
      ariaLabel: root.realRemoval.clean(item?.node?.getAttribute?.('aria-label')).slice(0, 240) || null
    };
  }

  function domDistance(a, b, maxDepth = 8) {
    if (!a || !b) return Infinity;
    const fromA = new Map(); let current = a;
    for (let depth = 0; current && depth <= maxDepth; depth += 1, current = current.parentElement) fromA.set(current, depth);
    current = b;
    for (let depth = 0; current && depth <= maxDepth; depth += 1, current = current.parentElement) if (fromA.has(current)) return depth + fromA.get(current);
    return Infinity;
  }

  function boundingRegion(node) {
    if (node.closest?.('[role="banner"], [role="navigation"], nav')) return node.closest('[role="banner"]') ? 'GLOBAL_HEADER' : 'NAVIGATION';
    if (node.closest?.('[role="complementary"][aria-label*="chat" i], [aria-label*="messenger" i]')) return 'CHAT';
    if (node.closest?.('[role="feed"] article, article')) return 'POST';
    if (node.closest?.('[aria-label*="create post" i], [aria-label*="composer" i]')) return 'COMPOSER';
    return 'MEMBER_PAGE';
  }

  function findMemberAnchor(member) {
    const expectedName = root.realRemoval.clean(member?.displayName).toLocaleLowerCase();
    const anchors = [];
    for (const node of document.querySelectorAll('a[href], h1, h2, [role="heading"]')) {
      if (!visible(node)) continue;
      let score = 0; const reasons = [];
      if (node.matches('a[href]')) {
        const route = root.facebookRules.groupScopedMemberRouteInfo(node.href);
        if (route?.groupKey === String(member.groupKey) && route?.memberKey === String(member.memberId)) { score += 8; reasons.push('EXACT_GROUP_MEMBER_ROUTE'); }
      }
      if (expectedName && root.realRemoval.clean(node.innerText || node.textContent).toLocaleLowerCase() === expectedName) { score += 6; reasons.push('EXACT_DISPLAY_NAME'); }
      if (node.matches('h1, h2, [role="heading"]')) { score += 1; reasons.push('HEADING_SEMANTIC'); }
      if (node.closest('[role="navigation"], nav, article, [role="feed"]')) { score -= 5; reasons.push('UNRELATED_REGION_PENALTY'); }
      if (score) anchors.push({ node, score, reasons });
    }
    anchors.sort((a, b) => b.score - a.score);
    const selected = anchors[0] || null;
    if (!selected) return { memberAnchorElement: null, memberAnchorConfidence: 'NONE', memberAnchorReasons: [], candidateCount: 0, memberRegion: null };
    let region = selected.node.parentElement;
    for (let current = selected.node.parentElement, depth = 0; current && depth < 7 && !['BODY', 'HTML'].includes(current.tagName); current = current.parentElement, depth += 1) {
      const controlCount = current.querySelectorAll(interactiveSelector).length;
      const hasIdentity = current.contains(selected.node);
      if (hasIdentity && controlCount > 0 && controlCount <= 40) { region = current; if (controlCount >= 2) break; }
    }
    return { memberAnchorElement: selected.node, memberAnchorConfidence: selected.score >= 8 ? 'HIGH' : 'MEDIUM', memberAnchorReasons: selected.reasons, candidateCount: anchors.length, memberRegion: region };
  }

  function inventoryMemberActionTriggers(member) {
    const anchor = findMemberAnchor(member);
    const memberNodes = anchor.memberRegion ? [...anchor.memberRegion.querySelectorAll(interactiveSelector)] : [];
    const nodes = [...new Set([...memberNodes, ...document.querySelectorAll(interactiveSelector)])].slice(0, 400);
    const raw = nodes.map((node) => {
      const memberContextMatch = Boolean(anchor.memberRegion?.contains(node));
      const region = memberContextMatch ? 'MEMBER_PAGE' : boundingRegion(node);
      const distance = domDistance(node, anchor.memberAnchorElement);
      const nearMemberAnchor = distance <= 7;
      const nearby = root.realRemoval.clean(node.parentElement?.innerText || node.parentElement?.textContent).slice(0, 240);
      return {
        node, tagName: node.tagName, role: node.getAttribute('role'), text: root.realRemoval.clean(node.innerText || node.textContent).slice(0, 240),
        ariaLabel: root.realRemoval.clean(node.getAttribute('aria-label')).slice(0, 240), title: root.realRemoval.clean(node.getAttribute('title')).slice(0, 240),
        href: node.href || null, hasPopup: node.getAttribute('aria-haspopup'), expanded: node.getAttribute('aria-expanded'), nearbyText: nearby,
        memberContextMatch, groupContextMatch: true,
        nearMemberAnchor, boundingRegion: region, visible: visible(node), enabled: !node.disabled && node.getAttribute('aria-disabled') !== 'true',
        contextDescription: memberContextMatch ? 'Inside bounded current-member region' : nearMemberAnchor ? 'Near current-member identity anchor' : `Page-level ${region.toLocaleLowerCase()} control`
      };
    });
    const ranked = root.removalControlDiagnostic.rankTriggerCandidates(raw, {
      limit: 20,
      memberAnchorConfidence: anchor.memberAnchorConfidence,
      memberAnchorReasons: anchor.memberAnchorReasons,
      routeIdentityVerified: true
    });
    return { anchor, raw, ranked };
  }

  function visibleMenuSnapshot() {
    const surfaceNodes = [...new Set(document.querySelectorAll('[role="menu"], [role="dialog"], [role="listbox"], [popover], [aria-modal="true"]'))].filter(visible);
    const menuItems = [...document.querySelectorAll('[role="menuitem"]')].filter(visible);
    return { surfaceNodes, menuItems, capturedAt: new Date().toISOString() };
  }

  function detectOpenedMenuSurface(trigger, before, after) {
    const newlyVisibleItems = after.menuItems.filter((node) => !before.menuItems.includes(node));
    const candidates = after.surfaceNodes.filter((node) => !before.surfaceNodes.includes(node));
    for (const item of newlyVisibleItems) {
      const rootNode = item.closest('[role="menu"], [role="dialog"], [role="listbox"], [popover], [aria-modal="true"]') || item.parentElement;
      if (rootNode && !before.surfaceNodes.includes(rootNode) && !candidates.includes(rootNode)) candidates.push(rootNode);
    }
    const controlsId = trigger.node.getAttribute('aria-controls');
    const expandedBefore = trigger.expanded;
    const expandedAfter = trigger.node.getAttribute('aria-expanded');
    const descriptors = candidates.map((node, index) => ({
      index, node, visible: visible(node), appearedAfterClick: true,
      role: node.getAttribute('role') || node.tagName.toLowerCase(),
      menuItemCount: [...node.querySelectorAll('[role="menuitem"], button, [role="button"]')].filter(visible).length,
      ariaControlsMatch: Boolean(controlsId && node.id === controlsId), focusContained: node.contains(document.activeElement)
    }));
    const verification = root.removalControlDiagnostic.verifyOpenedMenu({
      beforeSurfaceCount: before.surfaceNodes.length,
      newSurfaces: descriptors,
      expandedChanged: expandedBefore !== 'true' && expandedAfter === 'true',
      ariaControlsMatch: descriptors.some((item) => item.ariaControlsMatch),
      focusContained: descriptors.some((item) => item.focusContained)
    });
    return { verification, selectedSurface: verification.menuOpened ? descriptors.find((item) => item.index === verification.selectedSurfaceIndex)?.node || null : null, descriptors: descriptors.map(({ node: _node, ...item }) => item), expandedBefore, expandedAfter, ariaControls: controlsId || null };
  }

  const MEMBER_SURFACE_READY_TIMEOUT_MS = 15000;
  const MAX_TRIGGER_READINESS_ATTEMPTS = 3;

  function memberPageReadinessSignals(member) {
    const signals = [];
    const expectedName = root.realRemoval.clean(member?.displayName).toLocaleLowerCase();
    const anchor = findMemberAnchor(member);
    if (anchor.memberAnchorElement) signals.push('MEMBER_IDENTITY_ANCHOR');
    if (anchor.memberAnchorReasons.includes('EXACT_GROUP_MEMBER_ROUTE')) signals.push('EXACT_MEMBER_ROUTE_ANCHOR');
    for (const node of document.querySelectorAll('h1, h2, [role="heading"], [role="tab"], a[href], [aria-label]')) {
      if (!visible(node)) continue;
      const label = root.realRemoval.clean(node.getAttribute?.('aria-label') || node.innerText || node.textContent);
      const normalized = label.toLocaleLowerCase();
      if (expectedName && normalized === expectedName) signals.push('EXACT_DISPLAY_NAME');
      if (/^group posts$/i.test(label)) signals.push('GROUP_POSTS_TAB');
      if (/\bcontributions\b/i.test(label)) signals.push('CONTRIBUTIONS_TAB');
      if (/\bmember summary\b/i.test(label)) signals.push('MEMBER_SUMMARY');
      if (root.removalControlDiagnostic.neutralSemantic(label) === 'PROFILE_SETTINGS_MORE_OPTIONS') signals.push('PROFILE_SETTINGS_MENU_TRIGGER');
    }
    return [...new Set(signals)];
  }

  async function waitForMemberRemovalSurfaceReady({
    member, onStage = null, navigationStartedAt = null,
    timeoutMs = MEMBER_SURFACE_READY_TIMEOUT_MS, maxAttempts = MAX_TRIGGER_READINESS_ATTEMPTS,
    quietMs = 600, sleep = wait,
    routeReader = () => root.facebookRules.groupScopedMemberRouteInfo(location.href),
    signalReader = () => memberPageReadinessSignals(member),
    stabilityWait = (options) => root.facebookRules.waitForDomStability(options),
    bridgeReader = () => root.diagnostics?.pageBridgeInitialized?.() === true
  } = {}) {
    const startedMs = Date.now();
    const nowIso = () => new Date().toISOString();
    const readiness = {
      ready: false, routeVerified: false, contentScriptReady: true, bridgeReady: false,
      bridgeRequired: false, memberPageRendered: false, domStable: false,
      attempts: 0, elapsedMs: 0, observedSignals: [],
      navigationStartedAt: navigationStartedAt || nowIso(), routeVerifiedAt: null,
      contentScriptReadyAt: nowIso(), bridgeReadyAt: null, memberPageRenderedAt: null,
      domStableAt: null, triggerDiscoveryStartedAt: null, triggerDiscoveryCompletedAt: null,
      result: 'WAITING', failureReason: null, stage: root.realRemoval.PREFLIGHT_STAGES.WAIT_ROUTE
    };
    const stage = async (value, detail = {}) => {
      readiness.stage = value;
      if (typeof onStage === 'function') await onStage(value, { ...detail, readiness: { ...readiness } });
    };
    const remaining = () => Math.max(0, timeoutMs - (Date.now() - startedMs));
    await stage(root.realRemoval.PREFLIGHT_STAGES.WAIT_ROUTE);
    while (remaining() > 0) {
      const route = routeReader();
      if (route?.groupKey === String(member?.groupKey) && route?.memberKey === String(member?.memberId)) {
        readiness.routeVerified = true; readiness.routeVerifiedAt = nowIso(); break;
      }
      await sleep(Math.min(150, remaining()));
    }
    if (!readiness.routeVerified) {
      return { ...readiness, elapsedMs:Date.now()-startedMs, result:'MEMBER_ROUTE_TIMEOUT', failureReason:'MEMBER_ROUTE_TIMEOUT' };
    }
    await stage(root.realRemoval.PREFLIGHT_STAGES.WAIT_CONTENT);
    // This helper executes inside the content script, so reaching it is the
    // content-script handshake. The MAIN-world bridge is observed briefly for
    // diagnostics, but is not required by this DOM-only removal locator.
    const bridgeDeadline = Date.now() + Math.min(750, remaining());
    while (Date.now() <= bridgeDeadline && !bridgeReader()) await sleep(75);
    readiness.bridgeReady = bridgeReader();
    readiness.bridgeReadyAt = readiness.bridgeReady ? nowIso() : null;
    let sawRenderedContent = false;
    let sawStabilityTimeout = false;
    for (let attempt = 1; attempt <= maxAttempts && remaining() > 0; attempt += 1) {
      readiness.attempts = attempt;
      await stage(root.realRemoval.PREFLIGHT_STAGES.WAIT_RENDER, { attempt });
      const signals = signalReader() || [];
      readiness.observedSignals = [...new Set([...readiness.observedSignals, ...signals])].slice(0, 20);
      if (!signals.length) { await sleep(Math.min(250, remaining())); continue; }
      sawRenderedContent = true;
      readiness.memberPageRendered = true;
      readiness.memberPageRenderedAt ||= nowIso();
      await stage(root.realRemoval.PREFLIGHT_STAGES.WAIT_DOM, { attempt });
      const stability = await stabilityWait({ quietMs, timeoutMs:Math.max(1,Math.min(3000,remaining())) });
      if (stability?.reason !== 'dom_quiet') { sawStabilityTimeout = true; continue; }
      const stableSignals = signalReader() || [];
      readiness.observedSignals = [...new Set([...readiness.observedSignals, ...stableSignals])].slice(0, 20);
      if (!stableSignals.length) continue;
      readiness.domStable = true;
      readiness.domStableAt = stability.at || nowIso();
      readiness.ready = true;
      readiness.result = 'MEMBER_REMOVAL_SURFACE_READY';
      readiness.elapsedMs = Date.now() - startedMs;
      return readiness;
    }
    const failureReason = !sawRenderedContent ? 'MEMBER_PAGE_RENDER_TIMEOUT' : sawStabilityTimeout ? 'DOM_STABILITY_TIMEOUT' : 'MEMBER_PAGE_RENDER_TIMEOUT';
    return { ...readiness, elapsedMs:Date.now()-startedMs, result:failureReason, failureReason };
  }

  // Canonical live member-action discovery used by both diagnostics and the
  // guarded real-removal preflight. This layer can open one neutral menu, but
  // it never dispatches a destructive control.
  async function discoverMemberRemovalSurface({ member, neutralMenuClickCount = 0, onStage = null, navigationStartedAt = null, readinessOptions = {} } = {}) {
    const stage = async (value, detail = {}) => {
      if (typeof onStage === 'function') await onStage(value, detail);
    };
    const base = {
      neutralMenuClickCount: Number(neutralMenuClickCount || 0), destructiveClickCount: 0,
      destructiveClickAttempted: false, destructiveClickSucceeded: false,
      actionTabState: root.realRemovalFocus.evaluateActionTabState({ visibilityState: document.visibilityState, documentHasFocus: document.hasFocus() })
    };
    const readiness = await waitForMemberRemovalSurfaceReady({ member, onStage, navigationStartedAt, ...readinessOptions });
    if (!readiness.ready) return { ...base, result:root.removalControlDiagnostic.RESULTS.ABORTED, readiness, menuOpened:false, failureReason:readiness.failureReason };
    readiness.triggerDiscoveryStartedAt = new Date().toISOString();
    await stage('TRIGGER_DISCOVERY', { readiness });
    const inventory = inventoryMemberActionTriggers(member);
    const triggerDiscovery = {
      ...root.removalControlDiagnostic.boundedTriggerDiscovery(inventory.ranked),
      memberAnchor: {
        confidence: inventory.anchor.memberAnchorConfidence,
        reasons: inventory.anchor.memberAnchorReasons,
        candidatesObserved: inventory.anchor.candidateCount,
        found: Boolean(inventory.anchor.memberAnchorElement)
      }
    };
    readiness.triggerDiscoveryCompletedAt = new Date().toISOString();
    if (inventory.ranked.result !== root.removalControlDiagnostic.RESULTS.TRIGGER_FOUND) {
      return { ...base, result: inventory.ranked.result, readiness, triggerDiscovery, menuOpened: false,
        failureReason: inventory.ranked.result === root.removalControlDiagnostic.RESULTS.TRIGGER_AMBIGUOUS
          ? 'Multiple equally plausible member-action triggers were found'
          : 'TRIGGER_NOT_FOUND_AFTER_READY' };
    }
    const trigger = inventory.ranked.selectedCandidate;
    const menuControl = menuControlDiagnostic(trigger);
    await stage('MENU_OPENING', { selectedTrigger: triggerDiscovery.selectedCandidate });
    // Page visibility is the authoritative in-page gate. document.hasFocus()
    // is telemetry only: the extension Review UI may own keyboard focus while
    // this tab is active, visible, and in the focused browser window.
    const actionTabState = root.realRemovalFocus.evaluateActionTabState({ visibilityState: document.visibilityState, documentHasFocus: document.hasFocus() });
    base.actionTabState = actionTabState;
    if (!actionTabState.pageVisible) {
      return { ...base, result: root.removalControlDiagnostic.RESULTS.ABORTED, readiness, triggerDiscovery, menuControl,
        menuOpened: false, failureReason: actionTabState.failureReason || root.realRemovalFocus.PAGE_NOT_VISIBLE_REASON };
    }
    const before = visibleMenuSnapshot();
    if (base.neutralMenuClickCount >= 1) {
      return { ...base, result: root.removalControlDiagnostic.RESULTS.MENU_OPEN_FAILED, readiness, triggerDiscovery, menuControl,
        menuOpened: false, failureReason: 'Neutral menu click budget exceeded' };
    }
    try {
      trigger.node.click();
      base.neutralMenuClickCount += 1;
      await wait(250);
      await root.facebookRules.waitForDomStability({ quietMs: 500, timeoutMs: 3000 });
    } catch (error) {
      return { ...base, result: root.removalControlDiagnostic.RESULTS.MENU_OPEN_FAILED, readiness, triggerDiscovery, menuControl,
        menuOpenClickAttempted: true, menuOpened: false, failureReason: error.message };
    }
    await stage('MENU_VERIFICATION');
    const opened = detectOpenedMenuSurface(trigger, before, visibleMenuSnapshot());
    const menuDetection = { ...opened.verification, candidates: opened.descriptors, expandedBefore: opened.expandedBefore, expandedAfter: opened.expandedAfter, ariaControls: opened.ariaControls };
    if (!opened.verification.menuOpened || !opened.selectedSurface) {
      return { ...base, result: opened.verification.result, readiness, triggerDiscovery, menuDetection, menuControl,
        menuOpenClickAttempted: true, menuOpened: false,
        failureReason: opened.verification.result === root.removalControlDiagnostic.RESULTS.MENU_CONTEXT_AMBIGUOUS
          ? 'New menu surface could not be tied uniquely to the selected member trigger'
          : 'Selected trigger did not open a new verifiable member-actions menu' };
    }
    await stage('REMOVE_CONTROL_DISCOVERY');
    const route = root.facebookRules.groupScopedMemberRouteInfo(location.href);
    const evaluated = root.removalControlDiagnostic.evaluateControls(root.realRemovalDom.discoverRemovalMenuControls(member, route, opened.selectedSurface));
    return {
      ...base, ...evaluated, neutralMenuClickCount: base.neutralMenuClickCount, destructiveClickCount: 0,
      destructiveClickAttempted: false, destructiveClickSucceeded: false,
      readiness, triggerDiscovery, menuDetection, menuControl, menuOpenClickAttempted: true, menuOpened: true,
      runtime: { menuRoot: opened.selectedSurface }
    };
  }

  async function persistRecord(session, member, preflight, updates) {
    const completedAt = new Date().toISOString();
    const record = root.removalControlDiagnostic.buildRecord({
      session, member, preflight, evaluation: updates, readiness: updates.readiness || null, menuControl: updates.menuControl || null,
      triggerDiscovery: updates.triggerDiscovery || null, menuDetection: updates.menuDetection || null,
      menuOpenClickAttempted: updates.menuOpenClickAttempted, menuOpened: updates.menuOpened,
      result: updates.result, failureReason: updates.failureReason || null,
      extensionVersion: chrome.runtime.getManifest().version, now: completedAt
    });
    await root.db.put('diagnostics', record);
    await saveSession(session, { status: record.result, diagnosticId: record.diagnosticId, completedAt, readiness:record.readiness, destructiveClickAttempted: false, destructiveClickSucceeded: false });
    return record;
  }

  function mountPanel(session) {
    document.getElementById('fbga-panel')?.remove();
    const panel = document.createElement('aside');
    panel.id = 'fbga-panel'; panel.className = 'fbga-panel fbga-inspection-panel';
    panel.innerHTML = '<header class="fbga-header"><div><strong>REMOVAL CONTROL INSPECTION</strong><small>DIAGNOSTIC ONLY · NO DESTRUCTIVE CLICK</small></div></header><div class="fbga-body"><p class="fbga-status" data-diag-status>Opening the member page…</p><div data-diag-result></div><div class="fbga-actions"><button type="button" class="fbga-button fbga-subtle" data-diag-close>Close diagnostic panel</button></div><p class="fbga-safety">This inspection may open the neutral member-actions menu. It cannot click Remove, Ban, or any other menu item.</p></div>';
    document.documentElement.append(panel);
    panel.querySelector('[data-diag-close]').addEventListener('click', () => panel.remove());
    return { panel, status: panel.querySelector('[data-diag-status]'), result: panel.querySelector('[data-diag-result]') };
  }

  function renderRecord(nodes, record) {
    const selected = record.selectedCandidate?.label || null;
    nodes.status.textContent = record.result === root.removalControlDiagnostic.RESULTS.SAFE_FOUND
      ? 'Removal control inspection complete — safe control found.'
      : 'Removal control inspection complete — no uniquely safe control was identified.';
    const identity = document.createElement('p'); identity.textContent = `Facebook member identity: ${record.identityVerified ? 'verified' : 'not verified'}`;
    const outcome = document.createElement('p');
    if (selected) outcome.textContent = `Observed safe removal control: ${selected}`;
    else if (record.result === root.removalControlDiagnostic.RESULTS.TRIGGER_NOT_FOUND) outcome.textContent = `Member identity was verified, but no unique member-actions trigger was found. ${record.triggerDiscovery?.plausibleCandidates || 0} plausible controls were observed.`;
    else if (record.result === root.removalControlDiagnostic.RESULTS.TRIGGER_AMBIGUOUS) outcome.textContent = `${record.triggerDiscovery?.plausibleCandidates || 0} plausible member-actions controls were observed, but no unique trigger could be selected.`;
    else if (record.result === root.removalControlDiagnostic.RESULTS.MENU_OPEN_FAILED) outcome.textContent = 'A likely member-actions control was identified, but opening it did not produce a verifiable menu.';
    else outcome.textContent = `Result: ${record.result}`;
    const safety = document.createElement('p'); safety.className = 'fbga-safety'; safety.textContent = 'No removal action was performed.';
    const selectedTrigger = record.triggerDiscovery?.selectedCandidate;
    const triggerLine = document.createElement('p'); triggerLine.textContent = `Menu trigger: ${selectedTrigger?.label || 'Not selected'}`;
    const contextLine = document.createElement('p'); contextLine.textContent = `Context: ${selectedTrigger?.memberContextSatisfied ? 'Verified current member profile route' : 'Member context not established'}`;
    const openedLine = document.createElement('p'); openedLine.textContent = `Menu opened: ${record.menuOpened ? 'Yes' : 'No'}`;
    const observed = document.createElement('details');
    const observedSummary = document.createElement('summary'); observedSummary.textContent = 'Observed controls'; observed.append(observedSummary);
    if (!record.observedControls.length) observed.append(document.createTextNode('No meaningful controls were observed.'));
    for (const control of record.observedControls) {
      const row = document.createElement('p');
      row.textContent = `${control.label} — ${control.allowed ? `Accepted as ${control.semanticIntent}` : `Rejected: ${control.rejectionReason || control.semanticIntent}`}`;
      observed.append(row);
    }
    const triggers = document.createElement('details');
    const triggerSummary = document.createElement('summary'); triggerSummary.textContent = 'Menu trigger candidates'; triggers.append(triggerSummary);
    const triggerCandidates = record.triggerDiscovery?.candidates || [];
    if (!triggerCandidates.length) triggers.append(document.createTextNode('No plausible menu-like controls were rendered in the bounded inventory.'));
    for (const candidate of triggerCandidates) {
      const row = document.createElement('p');
      const popup = candidate.hasPopup ? ` · ARIA popup: ${candidate.hasPopup}` : '';
      const context = candidate.memberContextMatch ? ' · Near member header' : ` · ${candidate.boundingRegion || 'Context unknown'}`;
      row.textContent = `${candidate.label || candidate.ariaLabel || '(icon-only/unlabelled control)'}${popup}${context} — ${candidate.accepted ? 'Accepted as neutral menu trigger' : `Rejected: ${candidate.rejectionReason}`}`;
      triggers.append(row);
    }
    const technical = document.createElement('details');
    const technicalSummary = document.createElement('summary'); technicalSummary.textContent = 'Technical details'; technical.append(technicalSummary);
    const pre = document.createElement('pre'); pre.textContent = JSON.stringify({ diagnosticId: record.diagnosticId, memberId: record.memberId, groupKey: record.groupKey, result: record.result, readiness:record.readiness, triggerDiscovery: record.triggerDiscovery, menuControl: record.menuControl, menuDetection: record.menuDetection, neutralMenuClickCount: record.neutralMenuClickCount, destructiveClickAttempted: record.destructiveClickAttempted, startedAt: record.startedAt, completedAt: record.completedAt }, null, 2); technical.append(pre);
    nodes.result.replaceChildren(identity, triggerLine, contextLine, openedLine, outcome, safety, triggers, observed, technical);
  }

  async function run(session, nodes) {
    const [member, decision, settings] = await Promise.all([
      root.db.get('members', session.memberKey), root.db.get('manualDecisions', session.memberKey), root.db.getSettings()
    ]);
    session.startedAt = session.startedAt || new Date().toISOString();
    session.realRemovalEnabledAtInspection = root.realRemoval.realRemovalEnabled(settings, chrome.runtime.getManifest().version);
    const warning = warningText();
    const preflightMember = member ? { ...member, profileUrl: session.profileUrl || member.profileUrl } : member;
    const preflight = root.removalControlDiagnostic.buildPreflight({ member: preflightMember, decision, observedIdentity: observedIdentity(), warningText: warning });
    if (!preflight.allowed) {
      const result = root.removalControlDiagnostic.resolveResult({ preflight });
      const record = await persistRecord(session, member, preflight, { result, failureReason: preflight.blockingReasons.join(', ') });
      renderRecord(nodes, record); return;
    }
    if (document.visibilityState !== 'visible') {
      const tab = await chrome.runtime.sendMessage({ type: 'GET_TAB_CONTEXT' });
      if (Number.isInteger(tab?.tabId)) await chrome.runtime.sendMessage({ type: 'FOCUS_INSPECTION_TAB', tabId: tab.tabId }).catch(() => null);
      await wait(300);
    }
    if (document.visibilityState !== 'visible') {
      const record = await persistRecord(session, member, preflight, { result: root.removalControlDiagnostic.RESULTS.ABORTED, failureReason: root.realRemovalFocus.PAGE_NOT_VISIBLE_REASON });
      renderRecord(nodes, record); return;
    }
    nodes.status.textContent = 'Identity verified. Inventorying member-action menu triggers…';
    const discovery = await discoverMemberRemovalSurface({
      member, neutralMenuClickCount: session.neutralMenuClickCount, navigationStartedAt:session.navigationStartedAt||session.createdAt,
      onStage: async (stage) => {
        const messages = { REAL_PREFLIGHT_WAITING_FOR_ROUTE:'Opening member…', REAL_PREFLIGHT_WAITING_FOR_CONTENT_SCRIPT:'Waiting for Facebook…', REAL_PREFLIGHT_WAITING_FOR_MEMBER_PAGE_RENDER:'Checking member…', REAL_PREFLIGHT_WAITING_FOR_DOM_STABILITY:'Waiting for Facebook…', TRIGGER_DISCOVERY: 'Identity verified. Inventorying member-action menu triggers…', MENU_OPENING: 'Opening the verified neutral member-actions menu…', MENU_VERIFICATION: 'Verifying the newly opened member-actions menu…', REMOVE_CONTROL_DISCOVERY: 'Inspecting controls inside the verified menu…' };
        nodes.status.textContent = messages[stage] || nodes.status.textContent;
      }
    });
    session.neutralMenuClickCount = discovery.neutralMenuClickCount;
    await saveSession(session, { neutralMenuClickCount: discovery.neutralMenuClickCount, readiness:discovery.readiness, triggerDiscovery: discovery.triggerDiscovery, menuOpenClickAttempted: discovery.menuOpenClickAttempted === true });
    const { runtime: _runtime, ...persistableDiscovery } = discovery;
    const record = await persistRecord(session, member, preflight, persistableDiscovery);
    renderRecord(nodes, record);
  }

  async function initDiagnosticPage() {
    const session = await activeSession();
    if (!session) return false;
    const nodes = mountPanel(session);
    run(session, nodes).catch(async (error) => {
      const member = await root.db.get('members', session.memberKey).catch(() => null);
      const preflight = root.removalControlDiagnostic.buildPreflight({ member, decision: await root.db.get('manualDecisions', session.memberKey).catch(() => null), observedIdentity: observedIdentity() });
      const record = await persistRecord(session, member, preflight, { result: root.removalControlDiagnostic.RESULTS.ABORTED, failureReason: error.message });
      renderRecord(nodes, record);
    });
    return true;
  }

  async function stopActiveSession(reason = 'Diagnostic stopped') {
    const session = await activeSession();
    if (!session) return false;
    await saveSession(session, { status: root.removalControlDiagnostic.RESULTS.ABORTED, stopReason: reason });
    return true;
  }

  root.removalControlDiagnosticDom = { MEMBER_SURFACE_READY_TIMEOUT_MS, MAX_TRIGGER_READINESS_ATTEMPTS, initDiagnosticPage, stopActiveSession, memberPageReadinessSignals, waitForMemberRemovalSurfaceReady, inventoryMemberActionTriggers, visibleMenuSnapshot, detectOpenedMenuSurface, discoverMemberRemovalSurface };
})();
