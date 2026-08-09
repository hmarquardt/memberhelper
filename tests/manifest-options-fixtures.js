'use strict';

// v1.7.2.6 manifest/Options-page removal fixtures. Node-only (requires fs);
// skipped gracefully when loaded outside Node.
(() => {
  function run() {
    if (typeof require !== 'function' || typeof __repoRoot !== 'string') {
      return { passed: true, results: [{ name: 'Manifest/options fixtures skipped outside Node', passed: true, failure: null }] };
    }
    const fs = require('fs');
    const path = require('path');
    const root = __repoRoot;
    const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
    const exists = (file) => fs.existsSync(path.join(root, file));
    const cases = [
      () => { const manifest = JSON.parse(read('manifest.json')); return ['Manifest declares no options_page', !Object.hasOwn(manifest, 'options_page')]; },
      () => { const manifest = JSON.parse(read('manifest.json')); return ['Manifest declares no options_ui', !Object.hasOwn(manifest, 'options_ui')]; },
      () => ['Obsolete options.html removed from the package', !exists('options.html')],
      () => ['Obsolete options.js removed from the package', !exists('options.js')],
      () => ['Obsolete options.css removed from the package', !exists('options.css')],
      () => { const sources = ['manifest.json', 'service-worker.js', 'content.js', 'ui.js', 'db-client.js']; const hits = sources.filter((file) => /options\.html|options_page|options_ui|OPEN_OPTIONS|openOptionsPage/.test(read(file))); return [`No runtime references to the removed Options surface (${hits.join(', ') || 'clean'})`, hits.length === 0]; },
      () => { const manifest = JSON.parse(read('manifest.json')); return ['Manifest version is v1.7.2.7', manifest.version === '1.7.2.7']; },
      () => { const ui = read('ui.js'); return ['In-app Settings remains available (realRemovalEnabled accessible without Options)', ui.includes('async function showSettings') && ui.includes('ENABLE REAL REMOVAL') && ui.includes('DISABLE_REAL_REMOVAL')]; }
    ];
    const results = cases.map((test) => { try { const [name, passed] = test(); return { name, passed: Boolean(passed), failure: passed ? null : 'Expected manifest/options assertion failed.' }; } catch (error) { return { name: 'Fixture threw', passed: false, failure: error.message }; } });
    return { passed: results.every((item) => item.passed), results };
  }
  globalThis.MemberAuditManifestOptionsFixtures = { run };
})();
