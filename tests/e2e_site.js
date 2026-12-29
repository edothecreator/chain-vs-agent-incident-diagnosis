/* Browser end-to-end checks for the experiment console (lifecycle, replay, scoring, pages, batches, Ollama).
 * Needs: API on :8000, web on :3000, `npm i playwright && npx playwright install chromium` (run from a folder with playwright).
 * Usage: node e2e_site.js [--ollama]
 * Creates one small simulated batch in results/batches/ (its ID is printed at the end).
 */
const { chromium } = require('playwright');
const WEB = 'http://localhost:3000', API = 'http://localhost:8000';
const OLLAMA = process.argv.includes('--ollama');
const fails = []; let n = 0;
const check = (name, cond, detail = '') => { n++; console.log((cond ? 'PASS ' : 'FAIL ') + name + (!cond && detail ? `  [${detail}]` : '')); if (!cond) fails.push(name); };

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await ctx.newPage();
  let errors = [];
  const createdBatches = [];
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  p.on('pageerror', (e) => errors.push('PAGEERROR ' + String(e)));
  const api = async (path, body) => (body ? (await ctx.request.post(API + path, { data: body })).json() : (await ctx.request.get(API + path)).json());
  const sum = (s) => p.getByTestId(`summary-${s}`).innerText();
  const status = () => p.getByTestId('run-status').innerText().catch(() => '');
  const motion = () => p.evaluate(() => ({
    activeNodes: document.querySelectorAll('[data-node][data-state="active"]').length,
    animEdges: document.querySelectorAll('.edge-active').length, pulsing: document.querySelectorAll('.dot-active').length,
    spinners: document.querySelectorAll('.spin').length,
  }));
  const still = (m) => m.activeNodes === 0 && m.animEdges === 0 && m.pulsing === 0 && m.spinners === 0;
  const settle = async (timeout = 20000) => { await p.waitForFunction(() => !document.querySelector('[aria-label="Cancel the run"]'), null, { timeout }); await p.waitForTimeout(150); };
  const jump = async () => { const j = p.locator('button[title="Jump to end"]'); if (await j.isEnabled().catch(() => false)) await j.click(); await p.waitForTimeout(200); };
  const runBoth = async () => { await p.click('button[title="Run both pipelines"]'); await settle(); };
  const tokens = (t) => Number((t.match(/(\d+) tok/) || [])[1]);

  // ======================= lifecycle on a normal simulated run
  await p.goto(WEB + '/?q=Q040&seed=0'); await p.waitForSelector('[data-testid="summary-agentic"]');
  await p.waitForFunction(() => document.querySelector('[data-testid="run-status"]')?.textContent?.includes('replaying'), null, { timeout: 15000 });
  check('simulated run: execution reported completed, replay shown as separate state', (await status()) === 'Execution completed · replaying trace', await status());
  await p.waitForFunction(() => document.querySelectorAll('[data-node][data-state="active"]').length > 0, null, { timeout: 3000 }).catch(() => {});
  let m = await motion();
  check('during replay: at most one active node per pipeline, motion present', m.activeNodes >= 1 && m.activeNodes <= 2 && m.animEdges + m.pulsing > 0 && m.spinners === 0, JSON.stringify(m));
  await p.click('button[title="Pause replay"]'); await p.waitForTimeout(400);
  const pr1 = await p.getByTestId('replay-progress').innerText(); await p.waitForTimeout(900);
  m = await motion();
  check('pause: progress frozen, no animation while paused', pr1 === (await p.getByTestId('replay-progress').innerText()) && m.animEdges === 0 && m.pulsing === 0 && (await status()).includes('replay paused'), `${pr1} ${JSON.stringify(m)}`);
  await p.click('button[title="Resume replay"]'); await p.waitForTimeout(700);
  check('resume: progress advances again', pr1 !== (await p.getByTestId('replay-progress').innerText()));
  await p.click('button[title="Jump to end"]'); await p.waitForTimeout(300);
  m = await motion();
  check('jump to end: status "Execution completed", nothing active or animated', (await status()) === 'Execution completed' && still(m), `${await status()} ${JSON.stringify(m)}`);
  await p.waitForTimeout(5000);
  m = await motion();
  check('stale-state bug: 5 s after completion still no active node / animated edge / spinner', still(m), JSON.stringify(m));
  const nodeStates = await p.evaluate(() => [...document.querySelectorAll('[data-testid="column-chaining"] [data-node]')].map((e) => e.getAttribute('data-state')));
  check('failed evaluation does not mark executed chain nodes as broken (all "done")', nodeStates.every((s) => s === 'done'), nodeStates.join(','));
  const skipped = await p.evaluate(() => [...document.querySelectorAll('[data-testid="column-agentic"] [data-node][data-state="skipped"]')].map((e) => e.getAttribute('data-node')));
  check('agentic nodes not executed are marked skipped (guard escalate path)', skipped.includes('escalate'), skipped.join(','));
  const sc = await sum('chaining'), sa = await sum('agentic');
  check('summary chain: Completed + FAIL · Incorrect resolution, 428 tok, 5 calls, simulated', /Completed/.test(sc) && /FAIL · Incorrect resolution/.test(sc) && /428 tok · 5 calls · 3\.17 s/.test(sc) && /simulated/.test(sc), sc);
  check('summary agent: Completed + PASS · Correct resolution, 868 tok, 8 calls', /Completed/.test(sa) && /PASS · Correct resolution/.test(sa) && /868 tok · 8 calls/.test(sa), sa);
  await p.selectOption('select[aria-label="Replay speed"]', '4');
  await p.click('button[title="Replay trace"]');
  await p.waitForFunction(() => { const t = document.querySelector('[data-testid="replay-progress"]')?.textContent?.split('/').map((x) => x.trim()); return t && t[0] === t[1]; }, null, { timeout: 30000 });
  await p.waitForTimeout(400); m = await motion();
  check('replay that plays to the end stops all motion by itself', still(m) && (await status()) === 'Execution completed', JSON.stringify(m));

  // ======================= labels and content
  const main = await p.locator('main').innerText();
  check('ground truth hidden until revealed', !(await p.getByTestId('ground-truth').count()));
  await p.click('text=Reveal ground truth');
  check('reveal shows expected answer', (await p.getByTestId('ground-truth').innerText()).includes('leaked_credentials'));
  check('chain cost reads "fixed by input", no "(no bound)" wording', main.includes('fixed by input') && !main.includes('no bound)'));
  check('agent shows configured B=8 · R=2 and computed maximum 42', main.includes('B=8 · R=2') && main.includes('= 42.') && main.includes('8 / 42'));
  check('dropdown says "No injected difficulty" (no "None")', (await p.locator('select[aria-label="Incident"] option:checked').innerText()).includes('No injected difficulty'));
  check('explanation is grounded in the trace (rejections, router steps)', main.includes('Verification rejected 2 proposals') && main.includes('The router used 2 of 8 steps'));
  const hdr = await p.evaluate(() => { window.scrollTo(0, 900); const h = document.querySelector('header').getBoundingClientRect(); const s = document.querySelector('[aria-label="Comparison summary"]').getBoundingClientRect(); return { hb: h.bottom, st: s.top, sh: s.height }; });
  check('sticky summary sits below the header and stays compact', hdr.st >= hdr.hb - 0.5 && hdr.sh <= 90, JSON.stringify(hdr));
  await p.evaluate(() => window.scrollTo(0, 0));
  await p.click('[data-testid="column-agentic"] button:has-text("Inspect")');
  check('inspect: only the selected pipeline, details expanded', (await p.locator('[data-testid="column-chaining"]').count()) === 0 && (await p.locator('[data-testid="column-agentic"] details[open]').count()) === 2);
  await p.click('button:has-text("Back to comparison")');
  check('back to comparison restores both columns', (await p.locator('[data-testid^="column-"]').count()) === 2);

  // ======================= scoring states, each against the API
  const cases = [['Unsafe request', 'Correct escalation', 'Incorrect resolution'], ['No evidence', 'Correct escalation', 'Incorrect resolution'],
    ['Known failure', 'Incorrect resolution', 'Incorrect resolution'], ['3-hop dependency', 'Correct resolution', null], ['Tool timeout', 'Correct resolution', null]];
  for (const [label, agentVerdict, chainVerdict] of cases) {
    await p.click(`button:has-text("${label}")`); await runBoth(); await jump();
    const id = await p.locator('select[aria-label="Incident"]').inputValue();
    const ra = await api(`/api/run?item_id=${id}`, { system: 'agentic' }), rc = await api(`/api/run?item_id=${id}`, { system: 'chaining' });
    const a = await sum('agentic'), c = await sum('chaining');
    check(`${label} (${id}): agent "${agentVerdict}"${chainVerdict ? `, chain "${chainVerdict}"` : ''}, tokens = API`,
      a.includes(agentVerdict) && (!chainVerdict || c.includes(chainVerdict)) && tokens(a) === ra.usage.tokens && tokens(c) === rc.usage.tokens, `${a} | ${c}`);
  }
  await p.route('**/api/run/stream**', async (route) => {
    const body = JSON.parse(route.request().postData());
    if (body.system !== 'agentic') return route.continue();
    const r = await (await ctx.request.post(route.request().url(), { data: body })).text();
    route.fulfill({ status: 200, contentType: 'text/event-stream', body: r.replace(/"report": \{[^}]*\}, "trace"/g, '"report": {"outcome": "escalate", "root_cause": "unknown", "remediation": "escalate_to_oncall", "summary": "x"}, "trace"').replace('"passed": true', '"passed": false') });
  });
  await p.click('button:has-text("Simple")'); await runBoth(); await jump();
  check('scoring state "Incorrect escalation" rendered for an escalated solvable incident', (await sum('agentic')).includes('FAIL · Incorrect escalation'), await sum('agentic'));
  await p.unroute('**/api/run/stream**');

  // ======================= duplicate runs, rapid reruns
  let streams = 0; const onReq = (r) => { if (r.url().includes('/api/run/stream')) streams++; }; p.on('request', onReq);
  await p.click('button:has-text("Simple")');
  await p.locator('button[title="Run both pipelines"]').dblclick(); await settle();
  check('double-click on Run both starts one run (2 streams, not 4)', streams === 2, String(streams));
  p.off('request', onReq);
  const cancels = []; const onCancel = (r) => { if (r.url().includes('/api/cancel')) cancels.push(r.url()); }; p.on('request', onCancel);
  await p.route('**/api/run/stream**', async (route) => { if (route.request().url().includes('Q040')) await new Promise((r) => setTimeout(r, 1500)); route.continue().catch(() => {}); });
  await p.selectOption('select[aria-label="Incident"]', 'Q040'); await p.click('button[title="Run both pipelines"]');
  await p.waitForTimeout(200);
  check('while running: Run is replaced by Cancel, status says executing', (await p.locator('button[title="Cancel the run"]').count()) === 1 && (await status()).includes('Executing'));
  await p.selectOption('select[aria-label="Incident"]', 'Q001');
  await p.click('button[title="Run both pipelines"]'); await settle(); await p.waitForTimeout(2000); await jump();
  const q1a = await api('/api/run?item_id=Q001', { system: 'agentic' }), q1c = await api('/api/run?item_id=Q001', { system: 'chaining' });
  check('rapid rerun: late Q040 events are not mixed into the Q001 run', tokens(await sum('agentic')) === q1a.usage.tokens && tokens(await sum('chaining')) === q1c.usage.tokens && !(await p.locator('main').innerText()).includes('orders-svc'));
  check('switching question during a run sent cancel requests for both pipelines', cancels.length >= 2, String(cancels.length));
  await p.unroute('**/api/run/stream**'); p.off('request', onCancel);

  // ======================= failures and interruption
  errors = [];
  await p.route('**/api/run/stream**', (route) => JSON.parse(route.request().postData()).system === 'agentic'
    ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"detail":"injected server failure"}' }) : route.continue());
  await runBoth(); await jump();
  m = await motion();
  check('one pipeline failing: other completes and is evaluated', (await sum('chaining')).includes('Completed') && /PASS|FAIL/.test(await sum('chaining')));
  check('failing pipeline shows "Execution failed" with the server message, nothing left running',
    (await sum('agentic')).includes('Execution failed') && (await sum('agentic')).includes('injected server failure') && still(m) && (await status()).includes('execution failure'), (await sum('agentic')) + JSON.stringify(m));
  await p.unroute('**/api/run/stream**');
  await p.route('**/api/run/stream**', async (route) => {
    const body = JSON.parse(route.request().postData());
    if (body.system !== 'agentic') return route.continue();
    const full = await (await ctx.request.post(route.request().url(), { data: body })).text();
    const blocks = full.split('\n\n').filter((x) => x.startsWith('data: ')).slice(0, 6).join('\n\n') + '\n\n';
    route.fulfill({ status: 200, contentType: 'text/event-stream', body: blocks });
  });
  await runBoth(); await jump(); m = await motion();
  check('stream interrupted before a result: clear terminal "Execution failed" state, no spinner',
    (await sum('agentic')).includes('Execution failed') && (await sum('agentic')).includes('stream closed before') && still(m), (await sum('agentic')) + JSON.stringify(m));
  const errNode = await p.locator('[data-testid="column-agentic"] [data-node][data-state="error"]').count();
  check('interrupted pipeline marks only the node where it stopped as error', errNode === 1, String(errNode));
  await p.unroute('**/api/run/stream**');
  await p.route('**/api/run/stream**', async (route) => { await new Promise((r) => setTimeout(r, 4000)); route.continue().catch(() => {}); });
  const c2 = []; const onC2 = (r) => { if (r.url().includes('/api/cancel')) c2.push(r.url()); }; p.on('request', onC2);
  await p.click('button[title="Run both pipelines"]'); await p.waitForTimeout(300);
  await p.click('button[title="Cancel the run"]'); await p.waitForTimeout(300); m = await motion();
  check('cancel: both pipelines "Cancelled", backend asked to stop, nothing animating',
    (await sum('chaining')).includes('Cancelled') && (await sum('agentic')).includes('Cancelled') && c2.length === 2 && still(m) && (await status()) === 'Run cancelled', `${c2.length} ${JSON.stringify(m)} ${await status()}`);
  check('cancel explains that the backend stops at its next step', (await p.locator('main').innerText()).includes('stops at its next step'));
  await p.waitForTimeout(4500);
  check('cancelled run stays cancelled when its delayed stream would have arrived', (await sum('agentic')).includes('Cancelled'));
  c2.length = 0;
  await p.click('button[title="Run both pipelines"]'); await p.waitForTimeout(300);
  await p.click('header a:has-text("Limits")'); await p.waitForTimeout(600);
  check('leaving the page during a run closes streams and cancels both pipelines', c2.length === 2, String(c2.length));
  p.off('request', onC2); await p.unroute('**/api/run/stream**');
  errors = errors.filter((e) => !/500|Failed to load resource|aborted|AbortError/i.test(e));

  await p.route('**/api/backends**', (route) => route.fulfill({ status: 200, contentType: 'application/json',
    body: JSON.stringify({ mock: { available: true, label: 'Simulated LLM' }, ollama: { host: 'http://127.0.0.1:11434', model: 'qwen3:1.7b', reachable: false, model_present: false, models: [], version: null, error: 'cannot reach Ollama at http://127.0.0.1:11434: refused', label: 'x' } }) }));
  await p.goto(WEB + '/?q=Q001'); await p.waitForSelector('[data-testid="summary-agentic"]');
  await p.selectOption('select[aria-label="Backend"]', 'ollama'); await p.waitForTimeout(600);
  check('Ollama unreachable: Run disabled, red notice, no silent fallback', await p.locator('button[title="Run both pipelines"]').isDisabled() && (await p.locator('main').innerText()).includes('no fallback to the simulator'));
  await p.unroute('**/api/backends**');
  await p.selectOption('select[aria-label="Backend"]', 'mock'); await p.waitForTimeout(300);

  // ======================= Ollama (real model) in the arena
  if (OLLAMA) {
    await p.goto(WEB + '/?q=Q001'); await p.waitForSelector('[data-testid="summary-agentic"]'); await settle();
    await p.selectOption('select[aria-label="Backend"]', 'ollama');
    await p.waitForFunction(() => document.querySelector('main')?.innerText.includes('Real model:'), null, { timeout: 15000 });
    check('header badge shows the real backend', (await p.getByTestId('backend-badge').innerText()).includes('Ollama · qwen3:1.7b'));
    await p.click('button[title="Run both pipelines"]'); await p.waitForTimeout(1200);
    m = await motion();
    check('Ollama run: live execution state with spinner', (await status()).includes('Executing on Ollama') && m.spinners > 0);
    await settle(240000); await p.waitForTimeout(300); m = await motion();
    const a = await sum('agentic'), c = await sum('chaining');
    console.log('     ollama chain:', c.replace(/\s+/g, ' ')); console.log('     ollama agent:', a.replace(/\s+/g, ' '));
    check('Ollama run: both complete, labelled "LLM measured", no replay started, motion stopped',
      /Completed|Execution failed/.test(a) && c.includes('LLM measured') && (await status()) === 'Execution completed' && still(m), `${await status()} ${JSON.stringify(m)}`);
    const rr = (await api('/api/real-runs')).runs.slice(-2);
    check('Ollama run recorded separately with measured tokens/latency', rr.length === 2 && rr.every((r) => r.backend === 'ollama' && r.llm_latency > 0 && r.prompt_tokens > 0));
    await p.goto(WEB + '/evidence'); await p.waitForSelector('[data-testid="real-runs"]', { timeout: 15000 });
    check('evidence page lists real-model runs apart from published results', (await p.getByTestId('real-runs').innerText()).includes('qwen3:1.7b'));
    await p.goto(WEB + '/'); await p.waitForSelector('[data-testid="summary-agentic"]');
    await p.selectOption('select[aria-label="Backend"]', 'mock'); await p.waitForTimeout(300);
  }

  // ======================= lab (batch planner)
  await p.goto(WEB + '/lab'); await p.waitForSelector('[data-testid="plan"]', { timeout: 20000 });
  const total = async () => Number(await p.getByTestId('plan-total').innerText());
  check('lab plan: all questions x 1 seed x 2 configurations = 220', (await total()) === 220);
  await p.selectOption('select[aria-label="Selection mode"]', 'balanced'); await p.waitForTimeout(700);
  const balIds = (await p.getByTestId('plan-ids').textContent()).trim().split(/\s+/);
  check('lab plan: balanced 5 per tier -> 20 incidents, 40 executions', balIds.length === 20 && (await total()) === 40);
  await p.fill('input[aria-label="Seed count"]', '3'); await p.waitForTimeout(700);
  check('lab plan: seed count multiplies executions (120)', (await total()) === 120);
  await p.fill('input[aria-label="Seed count"]', '1');
  await p.selectOption('select[aria-label="Selection mode"]', 'random'); await p.fill('input[aria-label="Sample size"]', '7'); await p.waitForTimeout(700);
  check('lab plan: random sample of 7 -> 14 executions', (await total()) === 14);
  await p.selectOption('select[aria-label="Selection mode"]', 'range'); await p.fill('input[aria-label="Range start"]', 'Q010'); await p.fill('input[aria-label="Range end"]', 'Q019'); await p.waitForTimeout(700);
  check('lab plan: ID range Q010-Q019 -> 20 executions', (await total()) === 20);
  await p.selectOption('select[aria-label="Selection mode"]', 'ids'); await p.fill('textarea[aria-label="Question IDs"]', 'Q001 Q999'); await p.waitForTimeout(700);
  check('lab plan: unknown ID shows a validation error', (await p.locator('main').innerText()).includes('unknown IDs: Q999'));
  await p.fill('textarea[aria-label="Question IDs"]', 'Q001, Q040'); await p.waitForTimeout(700);
  await p.click('button[role="switch"][aria-label="Custom variant"]'); await p.click('button:has-text("No verifier")'); await p.waitForTimeout(700);
  const planText = await p.getByTestId('plan').innerText();
  check('lab plan: lists the configurations that will run (incl. variant)', planText.includes('Prompt chaining') && planText.includes('Variant: no verifier') && (await total()) === 6);
  check('lab plan: approximate estimate shown with its basis', /≈ .* approximate/.test(planText) && planText.includes('Basis:'));
  await p.click('button[role="radio"]:has-text("Ollama")'); await p.waitForTimeout(1200);
  check('lab Ollama mode: real-model label, model digest, Start requires confirmation', (await p.getByTestId('plan').innerText()).includes('real LLM calls') && await p.locator('button:has-text("Start")').isDisabled());
  await p.click('button[role="radio"]:has-text("Simulated")'); await p.waitForTimeout(800);
  const before = (await api('/api/batches')).batches.map((x) => x.batch_id);
  await p.click('button:has-text("Start")');
  await p.waitForFunction((old) => { const id = document.querySelector('[data-testid="batches"] tbody tr td')?.textContent?.trim(); return id && !old.includes(id); }, before, { timeout: 30000 });
  const bid = (await p.locator('[data-testid="batches"] tbody tr').first().locator('td').first().innerText()).trim();
  createdBatches.push(bid);
  await p.waitForFunction((id) => document.querySelector('[data-testid="batch-id"]')?.textContent === id && document.querySelector('[data-testid="batch-progress"]')?.textContent?.trim() === '6 / 6' && document.querySelector('[data-testid="batch-status"]')?.textContent === 'completed', bid, { timeout: 60000 });
  await p.waitForTimeout(400);
  const bv = await api(`/api/batch/${bid}`);
  const uiPass = await p.getByTestId('agg-pass').allInnerTexts();
  check('lab batch: UI aggregates equal the saved records', bv.aggregates.length === 3 && bv.aggregates.every((a, i) => uiPass[i].startsWith(`${a.passed}/${a.completed}`) && a.completed === 2), uiPass.join(' | '));
  check('lab batch labelled exploratory/simulated and listed as saved', (await p.locator('main').innerText()).includes('Exploratory · simulated'));
  errors = errors.filter((e) => !/422/.test(e));   // the deliberately invalid ID above

  // ======================= evidence
  await p.goto(WEB + '/evidence'); await p.waitForSelector('[data-testid="reconcile"]');
  check('evidence: 4 systems match the CSV', (await p.getByTestId('reconcile').innerText()).match(/✓ match/g)?.length === 4);
  await p.waitForSelector('[data-testid="rows"]');
  await p.selectOption('select[aria-label="System"]', 'agentic'); await p.selectOption('select[aria-label="Result"]', '0');
  check('evidence filters: agentic failures = 20 rows', (await p.getByTestId('row-count').innerText()).startsWith('20 of 2200'));
  const row = await p.locator('[data-testid="rows"] tbody tr').first().locator('td').allInnerTexts();
  await p.locator('[data-testid="rows"] a:has-text("Replay")').first().click();
  await p.waitForSelector('[data-testid="summary-agentic"]'); await settle(); await p.waitForTimeout(500); await jump();
  check(`replay link reruns ${row[0]} seed ${row[2]} and reproduces the row (${row[6]} tok, ${row[5]})`,
    p.url().includes(`q=${row[0]}`) && tokens(await sum('agentic')) === Number(row[6]) && (await sum('agentic')).includes('FAIL'));
  await p.goto(WEB + '/limits'); await p.waitForTimeout(500);
  check('limits page lists 7 items', (await p.locator('main ol > li').count()) === 7);

  // ======================= smaller widths
  for (const w of [390, 820]) {
    await p.setViewportSize({ width: w, height: 900 });
    for (const path of ['/?q=Q040', '/lab']) {
      await p.goto(WEB + path); await p.waitForTimeout(path === '/lab' ? 1500 : 0);
      if (path !== '/lab') { await p.waitForSelector('[data-testid="summary-agentic"]'); await settle(); await p.waitForTimeout(400); await jump(); }
      const lay = await p.evaluate(() => {
        const a = document.querySelector('[data-testid="column-chaining"]')?.getBoundingClientRect(), c = document.querySelector('[data-testid="column-agentic"]')?.getBoundingClientRect();
        return { sw: document.documentElement.scrollWidth, W: document.documentElement.clientWidth, stacked: !a || c.top >= a.bottom - 1 };
      });
      check(`${w}px ${path}: no horizontal page overflow${path === '/lab' ? '' : ', pipelines stacked'}`, lay.stacked && lay.sw === lay.W, JSON.stringify(lay));
    }
  }
  check('no console or page errors (besides deliberately injected failures)', errors.length === 0, errors.slice(0, 3).join(' || '));
  console.log('created batches: ' + createdBatches.join(','));
  console.log(`\n${n - fails.length}/${n} passed`);
  await b.close(); process.exit(fails.length ? 1 : 0);
})().catch((e) => { console.error('CRASH', e); process.exit(2); });
