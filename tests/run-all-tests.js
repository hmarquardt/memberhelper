'use strict';

const childProcess = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const vm = require('vm');

const repoRoot = path.resolve(__dirname, '..');

// Browser-suite registration lives here. Add a maintained *-tests.html page to
// this list so the aggregate count and per-suite reporting stay deterministic.
const browserSuites = [
  'action-tab-focus-tests.html',
  'activity-control-tests.html',
  'activity-evidence-tests.html',
  'element-provenance-tests.html',
  'legacy-scope-repair-tests.html',
  'live-card-binding-tests.html',
  'live-text-fallback-tests.html',
  'real-preflight-tests.html',
  'real-removal-diagnostics-tests.html',
  'real-removal-tests.html',
  'recency-policy-tests.html',
  'removal-control-diagnostic-tests.html',
  'removal-readiness-tests.html',
  'removal-workflow-tests.html',
  'review-queue-tests.html',
  'revisit-dispatch-tests.html',
  'scoped-recency-tests.html',
  'semantic-window-tests.html',
  'totals-integrity-tests.html',
  'two-stage-assessment-tests.html',
  'unresolved-authorship-tests.html',
  'visible-activity-timestamp-tests.html'
];

const pureRuntimeFiles = [
  'facebook-rules.js',
  'classifier.js',
  'activity-recon.js',
  'review-queue.js',
  'removal-workflow.js',
  'real-removal-session.js',
  'real-removal.js',
  'real-removal-focus.js',
  'real-removal-diagnostics.js',
  'removal-control-diagnostic.js',
  'real-removal-dom.js'
];

// This fixture deliberately creates real Elements and is covered by its HTML
// suite. Every other *-fixtures.js file is loaded automatically under Node.
const browserOnlyPureFixtures = new Set(['element-provenance-fixtures.js']);

function listJavaScriptFiles() {
  const topLevel = fs.readdirSync(repoRoot)
    .filter((file) => file.endsWith('.js'))
    .map((file) => path.join(repoRoot, file));
  const tests = fs.readdirSync(__dirname)
    .filter((file) => file.endsWith('.js'))
    .map((file) => path.join(__dirname, file));
  return [...topLevel, ...tests].sort();
}

function runSyntaxChecks() {
  const files = listJavaScriptFiles();
  for (const file of files) {
    const result = childProcess.spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`Syntax check failed for ${path.relative(repoRoot, file)}\n${result.stderr || result.stdout}`);
  }
  console.log(`PASS syntax: ${files.length} JavaScript files`);
}

function validateManifest() {
  const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'manifest.json'), 'utf8'));
  const referenced = [
    manifest.background?.service_worker,
    ...manifest.content_scripts.flatMap((entry) => [...(entry.js || []), ...(entry.css || [])])
  ].filter(Boolean);
  const missing = referenced.filter((file) => !fs.existsSync(path.join(repoRoot, file)));
  if (manifest.manifest_version !== 3 || missing.length) throw new Error(`Invalid manifest references: ${missing.join(', ')}`);
  if (Object.hasOwn(manifest, 'options_page') || Object.hasOwn(manifest, 'options_ui')) throw new Error('Obsolete Chrome Options surface remains in manifest');
  console.log(`PASS manifest: MV3 ${manifest.version}, ${referenced.length} referenced files present`);
}

async function runPureFixtures() {
  global.require = require;
  global.__repoRoot = repoRoot;
  global.location = {
    href: 'https://www.facebook.com/groups/safe-group/user/member-1/',
    hostname: 'www.facebook.com',
    pathname: '/groups/safe-group/user/member-1/',
    protocol: 'https:'
  };
  global.MemberAudit = {};
  for (const file of pureRuntimeFiles) {
    vm.runInThisContext(fs.readFileSync(path.join(repoRoot, file), 'utf8'), { filename: file });
  }
  const fixtures = fs.readdirSync(__dirname)
    .filter((file) => file.endsWith('-fixtures.js') && !browserOnlyPureFixtures.has(file))
    .sort();
  for (const file of fixtures) {
    vm.runInThisContext(fs.readFileSync(path.join(__dirname, file), 'utf8'), { filename: file });
  }

  let assertions = 0;
  let failures = 0;
  let suites = 0;
  const fixtureGlobals = Object.entries(global)
    .filter(([name, value]) => /^MemberAudit.*Fixtures$/.test(name) && typeof value?.run === 'function')
    .sort(([left], [right]) => left.localeCompare(right));
  for (const [name, fixture] of fixtureGlobals) {
    suites += 1;
    try {
      const result = await fixture.run();
      const results = Array.isArray(result.results) ? result.results : [];
      const failed = results.filter((item) => !item.passed);
      assertions += results.length;
      failures += failed.length;
      console.log(`${failed.length ? 'FAIL' : 'PASS'} pure ${name}: ${results.length - failed.length}/${results.length}`);
      for (const item of failed) console.log(`  ${item.name}: ${item.failure || 'assertion failed'}`);
    } catch (error) {
      failures += 1;
      console.log(`FAIL pure ${name}: ${error.stack || error.message}`);
    }
  }
  console.log(`${failures ? 'FAIL' : 'PASS'} pure summary: ${suites} suites, ${assertions} assertions, ${failures} failures`);
  return { suites, assertions, failures };
}

function chromeExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ].filter(Boolean);
  const executable = candidates.find((candidate) => fs.existsSync(candidate));
  if (!executable) throw new Error('Chrome/Chromium not found. Set CHROME_PATH to a compatible executable.');
  return executable;
}

function decodeHtml(value) {
  return String(value || '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function elementText(html, id) {
  const match = html.match(new RegExp(`<[^>]+id=["']${id}["'][^>]*>([\\s\\S]*?)<\\/[^>]+>`, 'i'));
  return decodeHtml(match?.[1] || '').replace(/<[^>]+>/g, '').trim();
}

function runBrowserSuites() {
  const chrome = chromeExecutable();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'memberhelper-tests-'));
  try {
    const discovered = fs.readdirSync(__dirname).filter((file) => file.endsWith('-tests.html')).sort();
    const registeredNames = [...browserSuites].sort();
    if (JSON.stringify(discovered) !== JSON.stringify(registeredNames)) {
      const missing = discovered.filter((file) => !registeredNames.includes(file));
      const stale = registeredNames.filter((file) => !discovered.includes(file));
      throw new Error(`Browser-suite registry mismatch. Unregistered: ${missing.join(', ') || 'none'}; missing files: ${stale.join(', ') || 'none'}`);
    }
    const registered = browserSuites.map((suite) => {
      const suitePath = path.join(__dirname, suite);
      if (!fs.existsSync(suitePath)) throw new Error(`Registered browser suite not found: ${suite}`);
      return { name: suite, url: pathToFileURL(suitePath).href };
    });
    const aggregatePath = path.join(tempRoot, 'all-browser-tests.html');
    const aggregateSource = `<!doctype html><meta charset="utf-8"><title>MemberHelper aggregate tests</title><body><pre id="results">Running…</pre><script>
const suites=${JSON.stringify(registered)};
function read(frame,name){
  const doc=frame.contentDocument,summary=doc?.querySelector('#summary')?.textContent?.trim()||'',error=doc?.querySelector('#error')?.textContent?.trim()||'',dataset=doc?.body?.dataset?.passed||null;
  let assertions=0,passedAssertions=0;const summaryCount=summary.match(/(\\d+)\\s*\\/\\s*(\\d+)\\s+passed/i);
  if(summaryCount){passedAssertions=Number(summaryCount[1]);assertions=Number(summaryCount[2]);}
  if(!assertions){try{const parsed=JSON.parse(doc?.querySelector('#results')?.textContent||'');assertions=Array.isArray(parsed.results)?parsed.results.length:0;passedAssertions=Array.isArray(parsed.results)?parsed.results.filter(item=>item.passed).length:0;}catch(_){}}
  const passed=(dataset==='true'||(dataset===null&&/\\bPASS\\b/.test(summary)&&!/\\bFAIL\\b/.test(summary)))&&!error;
  return{name,passed,assertions,passedAssertions,summary,error};
}
function run(suite){return new Promise(resolve=>{const frame=document.createElement('iframe');frame.style.cssText='position:absolute;left:-10000px;top:0;width:1280px;height:900px;border:0';frame.src=suite.url;document.body.append(frame);const started=Date.now();const poll=()=>{try{const result=read(frame,suite.name);if(result.passed||result.error||/\\bFAIL\\b/.test(result.summary)||frame.contentDocument?.body?.dataset?.passed==='false'){resolve(result);return;}}catch(_){}if(Date.now()-started>=15000){resolve({name:suite.name,passed:false,assertions:0,passedAssertions:0,summary:'Timed out',error:'Suite did not report completion'});return;}setTimeout(poll,25);};frame.addEventListener('load',poll,{once:true});});}
Promise.all(suites.map(run)).then(results=>{document.querySelector('#results').textContent=JSON.stringify(results);document.body.dataset.passed=String(results.every(item=>item.passed));});
</script></body>`;
    fs.writeFileSync(aggregatePath, aggregateSource);
    const result = childProcess.spawnSync(chrome, [
      '--headless=new', '--disable-gpu', '--disable-background-networking',
      '--disable-component-update', '--disable-default-apps', '--disable-sync',
      '--metrics-recording-only', '--no-first-run', '--allow-file-access-from-files',
      '--virtual-time-budget=20000', `--user-data-dir=${path.join(tempRoot, 'chrome-profile')}`,
      '--dump-dom', pathToFileURL(aggregatePath).href
    ], { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024, timeout: 30000 });
    if (result.status !== 0) {
      throw new Error(`Chrome exited ${result.status ?? 'without a status'}${result.error ? ` (${result.error.message})` : ''}`);
    }
    let results;
    try { results = JSON.parse(elementText(result.stdout, 'results')); }
    catch (error) { throw new Error(`Could not parse aggregate browser results: ${error.message}`); }
    let assertions = 0;
    let passedSuites = 0;
    for (const parsed of results) {
      assertions += parsed.assertions;
      if (parsed.passed) passedSuites += 1;
      console.log(`${parsed.passed ? 'PASS' : 'FAIL'} browser ${parsed.name}: ${parsed.passedAssertions}/${parsed.assertions}${parsed.summary ? ` — ${parsed.summary}` : ''}${parsed.error ? ` — ${parsed.error}` : ''}`);
    }
    const failures = browserSuites.length - passedSuites;
    console.log(`${failures ? 'FAIL' : 'PASS'} browser summary: ${passedSuites}/${browserSuites.length} suites, ${assertions} assertions`);
    return { suites: browserSuites.length, passedSuites, assertions, failures };
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

(async () => {
  try {
    runSyntaxChecks();
    validateManifest();
    const pure = await runPureFixtures();
    const browser = runBrowserSuites();
    const failures = pure.failures + browser.failures;
    console.log(`${failures ? 'FAIL' : 'PASS'} overall: ${pure.assertions} pure assertions; ${browser.passedSuites}/${browser.suites} browser suites; ${browser.assertions} browser assertions`);
    process.exitCode = failures ? 1 : 0;
  } catch (error) {
    console.error(`FAIL validation: ${error.stack || error.message}`);
    process.exitCode = 1;
  }
})();
