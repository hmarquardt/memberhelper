'use strict';

(() => {
  const db = globalThis.MemberAudit.db;
  const form = document.getElementById('settings-form');
  const status = document.getElementById('status');

  async function load() {
    const settings = await db.getSettings();
    document.getElementById('grace-period').value = settings.gracePeriodMonths;
    document.getElementById('inactivity-window').value = String(settings.inactivityRecencyDays);
    document.getElementById('operation-delay').value = settings.operationDelayMs;
    document.getElementById('recon-delay').value = settings.reconNavigationDelayMs;
    document.getElementById('recon-batch').value = String(settings.reconBatchSize);
    document.getElementById('inspection-tab-behavior').value = settings.inspectionTabBehavior;
    document.getElementById('failure-limit').value = settings.maxConsecutiveFailures;
    document.getElementById('test-mode').checked = Boolean(settings.testMode);
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const current = await db.getSettings();
    const settings = {
      ...current,
      key: 'global',
      gracePeriodMonths: Number(document.getElementById('grace-period').value),
      inactivityRecencyDays: Number(document.getElementById('inactivity-window').value),
      operationDelayMs: Number(document.getElementById('operation-delay').value),
      reconNavigationDelayMs: Number(document.getElementById('recon-delay').value),
      reconBatchSize: document.getElementById('recon-batch').value === 'all' ? 'all' : Number(document.getElementById('recon-batch').value),
      inspectionTabBehavior: document.getElementById('inspection-tab-behavior').value === 'visible' ? 'visible' : 'background',
      maxConsecutiveFailures: Number(document.getElementById('failure-limit').value),
      testMode: document.getElementById('test-mode').checked,
      updatedAt: new Date().toISOString()
    };
    await db.put('settings', settings);
    status.textContent = 'Settings saved. Reload an open Facebook tab; use Reassess Stored Results to apply a changed inactivity window to captured evidence.';
  });

  const clearDialog = document.getElementById('clear-audit-dialog');
  document.getElementById('clear-audit-data').addEventListener('click', () => clearDialog.showModal());
  document.getElementById('cancel-clear').addEventListener('click', () => clearDialog.close());
  document.getElementById('confirm-clear').addEventListener('click', async () => {
    document.getElementById('confirm-clear').disabled = true;
    try {
      await db.clearAuditData();
      clearDialog.close();
      status.textContent = 'Audit data cleared. Ready for a fresh discovery run.';
      await load();
    } catch (error) {
      status.textContent = `Could not clear audit data: ${error.message}`;
    } finally {
      document.getElementById('confirm-clear').disabled = false;
    }
  });

  document.getElementById('remove-mocks').addEventListener('click', async () => {
    const members = (await db.getAll('members')).filter((item) => item.sourceMechanism === 'mock_test_data');
    const keys = new Set(members.map((item) => item.key));
    const [classifications, decisions, workflows, actions] = await Promise.all([db.getAll('classifications'), db.getAll('manualDecisions'), db.getAll('removalWorkflows'), db.getAll('moderationActions')]);
    await Promise.all([
      ...members.map((item) => db.delete('members', item.key)),
      ...classifications.filter((item) => keys.has(item.memberKey || item.key)).map((item) => db.delete('classifications', item.key)),
      ...decisions.filter((item) => keys.has(item.memberKey)).map((item) => db.delete('manualDecisions', item.key)),
      ...workflows.filter((item) => keys.has(item.memberKey)).map((item) => db.delete('removalWorkflows', item.key)),
      ...actions.filter((item) => keys.has(item.memberKey)).map((item) => db.delete('moderationActions', item.actionId))
    ]);
    status.textContent = `Removed ${members.length} synthetic member records and their local results. Facebook was not contacted.`;
  });

  load().catch((error) => { status.textContent = `Could not load settings: ${error.message}`; });
})();
