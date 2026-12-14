import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { cpus, platform, release, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const systemRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const motionSections = 160;
export const motionFormulaCount = 40;
export const motionURI = 'coral://vault/motion/long.md';

export async function startMotionFixture(binary = join(systemRoot, 'dist', process.platform === 'win32' ? 'coral.exe' : 'coral')) {
  const directory = await mkdtemp(join(tmpdir(), 'coral-motion-'));
  if (dirname(directory) !== resolve(tmpdir()) || !basename(directory).startsWith('coral-motion-')) throw new Error('Unexpected fixture directory');
  const root = join(directory, 'obsdian/motion');
  await mkdir(root, { recursive: true });
  await writeFile(join(root, '.coral-vault.json'), JSON.stringify({ id: 'motion', name: 'Motion fixture' }));
  const prose = 'Long synthetic prose keeps text wrapping, selection and reading position realistic. 这是用于测量界面切换的合成段落。'.repeat(8);
  const sections = Array.from({ length: motionSections }, (_, index) => `## Section ${index}\n\n${prose}\n\n` +
    (index % 8 === 0 ? 'Inline $x_i+y_i$ and a display formula:\n\n$$\n\\frac{e^{x_i}}{\\sum_j e^{x_j}}\n$$\n\n' : '') +
    (index % 12 === 0 ? '| Item | Value |\n| --- | --- |\n| Example | 123 |\n\n' : '') +
    (index % 18 === 0 ? '```typescript\nconst stable = true;\n```\n\n' : '')).join('');
  await writeFile(join(root, 'long.md'), '---\ntitle: Long motion fixture\n---\n# Long motion fixture\n\n' + sections);
  for (let index = 0; index < 60; index++) await writeFile(join(root, `neighbor-${String(index).padStart(2, '0')}.md`), `# Neighbor ${index}\n\nSynthetic navigation entry.\n`);
  const config = join(directory, 'config.yaml');
  await writeFile(config, JSON.stringify({ data_dir: directory, vaults: {} }));
  const child = spawn(binary, ['--config', config, '--listen', '127.0.0.1:0'], {
    windowsHide: true, cwd: directory, env: { ...process.env, CORAL_DATA_DIR: directory, CORAL_CONFIG: config },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = new Promise(resolve => child.once('close', resolve));
  const close = async () => {
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
    if (dirname(directory) !== resolve(tmpdir()) || !basename(directory).startsWith('coral-motion-')) throw new Error('Unexpected cleanup directory');
    await rm(directory, { recursive: true, force: true });
  };
  try {
    const url = await new Promise((resolve, reject) => {
      let output = '';
      const timer = setTimeout(() => reject(new Error('Motion fixture startup timed out: ' + output)), 15000);
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('exit', code => { clearTimeout(timer); reject(new Error('Motion fixture exited: ' + code + ' ' + output)); });
      child.stderr.on('data', bytes => { output += bytes; });
      child.stdout.on('data', bytes => {
        output += bytes;
        const match = /coral: (http:\/\/127\.0\.0\.1:\d+)/.exec(output);
        if (match) { clearTimeout(timer); resolve(match[1]); }
      });
    });
    return { directory, url, close };
  } catch (error) { await close(); throw error; }
}

export async function measureMotion(page, session, kind) {
  const metrics = async () => Object.fromEntries((await session.send('Performance.getMetrics')).metrics.map(metric => [metric.name, metric.value]));
  const before = await metrics();
  const sample = await page.evaluate(async kind => {
    const frames = [], tasks = [];
    const observer = new PerformanceObserver(list => { for (const item of list.getEntries()) tasks.push({ start: item.startTime, duration: item.duration }); });
    observer.observe({ type: 'longtask' });
    let running = true, previous;
    const frame = time => { if (previous !== undefined) frames.push(time - previous); previous = time; if (running) requestAnimationFrame(frame); };
    requestAnimationFrame(frame);
    await new Promise(requestAnimationFrame);
    const started = performance.now();
    const count = kind === 'drawers' ? 21 : kind === 'menus' ? 20 : kind === 'modes' ? 18 : 12;
    for (let index = 0; index < count; index++) {
      if (kind === 'drawers') document.querySelectorAll('[data-drawer-toggle]')[index % 3].click();
      else if (kind === 'menus') document.querySelector('.page-head .tools-menu > summary').click();
      else if (kind === 'modes') {
        const modes = document.querySelectorAll('button[data-mode]');
        modes[index % modes.length].click();
      }
      else document.querySelector('[data-focus-editor]').click();
      await new Promise(resolve => setTimeout(resolve, 65));
    }
    await new Promise(resolve => setTimeout(resolve, 280));
    running = false;
    await new Promise(requestAnimationFrame);
    observer.disconnect();
    return { duration_ms: performance.now() - started, frame_ms: frames, long_tasks: tasks };
  }, kind);
  const after = await metrics();
  const sorted = sample.frame_ms.slice().sort((a, b) => a - b);
  const round = value => Math.round(value * 100) / 100;
  return {
    duration_ms: round(sample.duration_ms), frames: sorted.length,
    frame_median_ms: round(sorted[Math.floor(sorted.length / 2)] ?? 0),
    frame_p95_ms: round(sorted[Math.floor(sorted.length * 0.95)] ?? 0),
    frame_max_ms: round(sorted.at(-1) ?? 0), frames_over_33ms: sorted.filter(value => value > 33).length,
    long_task_count: sample.long_tasks.length,
    long_task_total_ms: round(sample.long_tasks.reduce((sum, task) => sum + task.duration, 0)),
    layout_count: after.LayoutCount - before.LayoutCount,
    recalc_style_count: after.RecalcStyleCount - before.RecalcStyleCount,
    layout_ms: round((after.LayoutDuration - before.LayoutDuration) * 1000),
    style_ms: round((after.RecalcStyleDuration - before.RecalcStyleDuration) * 1000),
    script_ms: round((after.ScriptDuration - before.ScriptDuration) * 1000),
    frame_ms: sample.frame_ms.map(round), long_tasks: sample.long_tasks.map(task => ({ start_ms: round(task.start), duration_ms: round(task.duration) })),
  };
}

async function main() {
  const args = process.argv.slice(2);
  let output = resolve(systemRoot, '../output/coral-3.1.0/motion.json');
  let binary;
  let quick = false;
  let cpuRate = 1;
  for (let index = 0; index < args.length; index++) {
    if (args[index] === '--output' && args[index + 1]) output = resolve(args[++index]);
    else if (args[index] === '--binary' && args[index + 1]) binary = resolve(args[++index]);
    else if (args[index] === '--quick') quick = true;
    else if (args[index] === '--cpu-rate' && args[index + 1]) cpuRate = Number(args[++index]);
    else throw new Error('Unknown argument: ' + args[index]);
  }
  if (!Number.isFinite(cpuRate) || cpuRate < 1 || cpuRate > 10) throw new Error('--cpu-rate must be a number between 1 and 10');
  const fixture = await startMotionFixture(binary);
  let browser;
  try {
    browser = await chromium.launch({ headless: true, executablePath: process.env.CORAL_BROWSER_EXECUTABLE });
    const cases = [];
    for (const width of [1440, 390]) for (const colorScheme of ['light', 'dark']) for (const reducedMotion of ['no-preference', 'reduce']) {
      if (quick && (colorScheme !== 'light' || reducedMotion !== 'no-preference')) continue;
      cases.push({ width, colorScheme, reducedMotion });
    }
    const executable = binary ?? join(systemRoot, 'dist', process.platform === 'win32' ? 'coral.exe' : 'coral');
    const report = { checkout_commit: spawnSync('git', ['rev-parse', 'HEAD'], { cwd: systemRoot, encoding: 'utf8' }).stdout.trim(),
      binary_version: spawnSync(executable, ['--version'], { cwd: systemRoot, encoding: 'utf8', windowsHide: true }).stdout?.trim(),
      binary_sha256: createHash('sha256').update(await readFile(executable)).digest('hex'),
      environment: { platform: platform(), release: release(), cpu: cpus()[0]?.model, logical_cpus: cpus().length, node: process.version },
      browser: browser.version(), cpu_throttle_rate: cpuRate, fixture: { sections: motionSections, formulas: motionFormulaCount, neighbor_notes: 60 }, cases: [] };
    await mkdir(dirname(output), { recursive: true });
    for (const settings of cases) {
      const context = await browser.newContext({ viewport: { width: settings.width, height: 960 }, colorScheme: settings.colorScheme, reducedMotion: settings.reducedMotion });
      try {
        const page = await context.newPage();
        const session = await context.newCDPSession(page);
        await session.send('Performance.enable');
        await session.send('Emulation.setCPUThrottlingRate', { rate: cpuRate });
        const result = { ...settings, scenarios: {} };
        await page.goto(fixture.url + '/document?' + new URLSearchParams({ uri: motionURI }));
        await page.waitForFunction(expected => document.querySelectorAll('[data-math-rendered]').length === expected, motionFormulaCount);
        await page.waitForFunction(() => !document.querySelector('.drawer-controls').hidden);
        await page.waitForTimeout(350);
        result.scenarios.drawers = await measureMotion(page, session, 'drawers');
        result.scenarios.menus = await measureMotion(page, session, 'menus');
        await page.goto(fixture.url + '/edit?' + new URLSearchParams({ uri: motionURI }));
        await page.waitForFunction(() => document.querySelector('button[data-mode]')?.disabled === false);
        await page.locator('button[data-mode="split"]').click();
        await page.waitForFunction(expected => document.querySelectorAll('#preview [data-math-rendered]').length === expected, motionFormulaCount);
        await page.waitForTimeout(350);
        result.scenarios.modes = await measureMotion(page, session, 'modes');
        await page.locator('button[data-mode="split"]').click();
        await page.waitForTimeout(250);
        result.scenarios.focus = await measureMotion(page, session, 'focus');
        report.cases.push(result);
        await writeFile(output, JSON.stringify(report, null, 2) + '\n');
        console.log(JSON.stringify({ ...settings, drawers_layout_count: result.scenarios.drawers.layout_count, drawers_max_frame_ms: result.scenarios.drawers.frame_max_ms }));
      } finally { await context.close(); }
    }
    console.log('Motion measurements saved: ' + output);
  } finally { await browser?.close(); await fixture.close(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
