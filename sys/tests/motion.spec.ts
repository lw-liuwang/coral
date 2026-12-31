import { test as base, expect, type Page } from '@playwright/test';
import { editorContent } from './editor-content.js';
import { motionFormulaCount, motionURI, startMotionFixture } from '../scripts/benchmark-motion.mjs';

interface MotionApplication { url: string; close(): Promise<void> }
const test = base.extend<{}, { motionApplication: MotionApplication }>({
  motionApplication: [async ({}, use) => {
    const application = await startMotionFixture();
    try { await use(application); }
    finally { await application.close(); }
  }, { scope: 'worker' }],
});

async function expectCompositedMotion(page: Page, reduced: boolean) {
  const animations = await page.evaluate(() => document.getAnimations().filter(animation =>
    animation.playState === 'running' || animation.pending).map(animation => {
    const target = (animation.effect as KeyframeEffect | null)?.target;
    const timing = animation.effect?.getTiming();
    const keyframes = animation.effect?.getKeyframes() ?? [];
    return {
      cssTransition: animation instanceof CSSTransition,
      caretBlink: animation instanceof CSSAnimation && ['cm-blink', 'cm-blink2'].includes(animation.animationName)
        && target instanceof Element && target.matches('.cm-focused > .cm-scroller > .cm-cursorLayer'),
      smallControl: target instanceof Element && target.matches('.btn, .icon-btn, .drawer-controls button, .folder-tree summary, .sidebar-nav a, .folder-tree a, .note-list-scroll a, .article-toc-scroll a, .sidebar-trash, .reading-neighbor, #save-status'),
      duration: Number(timing?.duration ?? 0),
      iterations: timing?.iterations ?? 0,
      keyframes: keyframes.map(frame => ({ offset: frame.computedOffset, opacity: frame.opacity, easing: frame.easing })),
      properties: Array.from(new Set(keyframes.flatMap(frame => Object.keys(frame))))
        .filter(key => !['offset', 'computedOffset', 'easing', 'composite'].includes(key)),
    };
  }));
  if (reduced) expect(animations).toEqual([]);
  for (const animation of animations) {
    if (animation.caretBlink) {
      expect(animation.duration).toBe(1200);
      expect(animation.iterations).toBe(Infinity);
      expect(animation.properties).toEqual(['opacity']);
      expect(animation.keyframes).toEqual([
        { offset: 0, opacity: '1', easing: 'steps(1)' },
        { offset: 0.5, opacity: '0', easing: 'steps(1)' },
        { offset: 1, opacity: '1', easing: 'steps(1)' },
      ]);
      continue;
    }
    expect(animation.iterations).toBe(1);
    if (animation.cssTransition) {
      expect(animation.smallControl).toBeTruthy();
      expect(animation.duration).toBeLessThanOrEqual(100);
      expect(animation.properties.every(property => ['opacity', 'transform', 'color', 'backgroundColor'].includes(property)
        || /^border(?:Top|Right|Bottom|Left)?Color$/.test(property))).toBeTruthy();
    } else {
      expect(animation.duration).toBeLessThanOrEqual(200);
      expect(animation.properties.every(property => ['opacity', 'transform'].includes(property))).toBeTruthy();
    }
  }
}

async function openInlineEditor(page: Page) {
  const editor = page.locator('#live-markdown-editor [contenteditable="true"]');
  if (!(await editor.isVisible().catch(() => false))) await page.locator('[data-inline-edit-toggle]').click();
  await expect(editor).toBeVisible({ timeout: 15000 });
}

for (const width of [1440, 390]) for (const colorScheme of ['light', 'dark'] as const) for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`motion remains reversible at ${width}px in ${colorScheme} with ${reducedMotion}`, async ({ page, motionApplication }, testInfo) => {
    test.setTimeout(45000);
    await page.setViewportSize({ width, height: 960 });
    await page.emulateMedia({ colorScheme, reducedMotion });
    const session = await page.context().newCDPSession(page);
    await session.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.goto(motionApplication.url + '/document?' + new URLSearchParams({ uri: motionURI }));
    await expect(page.locator('[data-math-rendered]')).toHaveCount(motionFormulaCount);
    const toggles = page.locator('[data-drawer-toggle]');
    await expect(toggles).toHaveCount(3);
    await expect(toggles.first()).toBeVisible();
    expect(await page.locator('.app-shell').evaluate(element => getComputedStyle(element).transitionProperty)).not.toContain('grid-template-columns');
    const selected = await page.locator('article > p').first().evaluate(element => {
      const text = element.firstChild!;
      const range = document.createRange(); range.setStart(text, 0); range.setEnd(text, Math.min(32, text.textContent!.length));
      const selection = getSelection()!; selection.removeAllRanges(); selection.addRange(range);
      return selection.toString();
    });
    await page.evaluate(() => {
      const buttons = document.querySelectorAll<HTMLButtonElement>('[data-drawer-toggle]');
      for (let index = 0; index < 15; index++) buttons[index % 3].click();
    });
    await expectCompositedMotion(page, reducedMotion === 'reduce');
    await page.waitForTimeout(350);
    for (const name of ['folders', 'notes', 'chapters']) {
      await expect(page.locator(`[data-drawer-toggle="${name}"]`)).toHaveAttribute('aria-expanded', 'false');
      expect(await page.locator(`[data-drawer="${name}"]`).evaluate(element => (element as HTMLElement).inert)).toBeTruthy();
    }
    expect(await page.evaluate(() => getSelection()?.toString())).toBe(selected);
    await toggles.first().focus();
    await page.keyboard.press('Space');
    await expect(toggles.first()).toHaveAttribute('aria-expanded', 'true');
    await expect(toggles.first()).toBeFocused();
    await expect(page.getByRole('complementary', { name: '知识库导航', exact: true })).toHaveCount(1);
    const summary = page.getByLabel('文档操作', { exact: true });
    await summary.focus(); await page.keyboard.press('Enter');
    await expect(page.locator('.page-head .tools-menu')).toHaveAttribute('open', '');
    await expectCompositedMotion(page, reducedMotion === 'reduce');
    await page.keyboard.press('Escape');
    await expect(page.locator('.page-head .tools-menu')).not.toHaveAttribute('open', '');
    await expect(summary).toBeFocused();
    const colors = await page.evaluate(() => {
      const style = getComputedStyle(document.body);
      const linear = (value: string) => value.match(/[\d.]+/g)!.slice(0, 3).map(Number).map(channel => {
        const normalized = channel / 255;
        return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
      }).reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
      const background = linear(style.backgroundColor), foreground = linear(style.color);
      return { background, contrast: (Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05) };
    });
    expect(colors.contrast).toBeGreaterThanOrEqual(4.5);
    if (colorScheme === 'dark') expect(colors.background).toBeLessThan(0.1);
    else expect(colors.background).toBeGreaterThan(0.8);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
    await page.screenshot({ path: testInfo.outputPath('reading-motion.png') });

    await openInlineEditor(page);
    await expect(page.locator('.writing-surface')).toHaveAttribute('data-editor-ready', 'true', { timeout: 15000 });
    await expect(page.locator('#live-markdown-editor [contenteditable="true"]')).toBeVisible();
    await expect(page.locator('button[data-mode], .writing-modes, #preview')).toHaveCount(0);
    await expect(page.locator('#live-markdown-editor [data-math-rendered]')).toHaveCount(motionFormulaCount);
    const content = await editorContent(page);
    await page.evaluate(() => {
      const focus = document.querySelector<HTMLButtonElement>('[data-focus-editor]')!;
      for (let index = 0; index < 13; index++) focus.click();
    });
    await expectCompositedMotion(page, reducedMotion === 'reduce');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(350);
    await expect(page.locator('body')).not.toHaveClass(/editor-focused/);
    await expect(page.locator('[data-focus-editor]')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('#live-markdown-editor [contenteditable="true"]')).toBeVisible();
    expect(await editorContent(page)).toBe(content);
    await expect(page.getByRole('button', { name: '保存', exact: true })).toBeEnabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
    await page.screenshot({ path: testInfo.outputPath('editor-motion.png') });
  });
}

test('enabling reduced motion cancels an active cue without changing the chosen drawer state', async ({ page, motionApplication }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(motionApplication.url + '/document?' + new URLSearchParams({ uri: motionURI }));
  await expect(page.locator('[data-math-rendered]')).toHaveCount(motionFormulaCount);
  await expect(page.locator('[data-drawer-toggle="folders"]')).toBeVisible();
  const active = await page.evaluate(async () => {
    const button = document.querySelector<HTMLButtonElement>('[data-drawer-toggle="folders"]')!;
    button.click(); button.click();
    const menu = document.querySelector<HTMLDetailsElement>('.page-head .tools-menu')!;
    const opened = new Promise(resolve => menu.addEventListener('toggle', resolve, { once: true }));
    menu.open = true;
    await opened;
    return document.getAnimations().some(animation => animation.playState === 'running' || animation.pending);
  });
  expect(active).toBeTruthy();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(() => page.evaluate(() => document.getAnimations().filter(animation => animation.playState === 'running' || animation.pending).length)).toBe(0);
  const drawer = page.locator('[data-drawer="folders"]');
  await expect(page.locator('[data-drawer-toggle="folders"]')).toHaveAttribute('aria-expanded', 'true');
  expect(await drawer.evaluate(element => ({ inert: (element as HTMLElement).inert,
    opacity: getComputedStyle(element).opacity, transform: getComputedStyle(element).transform }))).toEqual({ inert: false, opacity: '1', transform: 'none' });
  await page.locator('[data-drawer-toggle="folders"]').click();
  await expectCompositedMotion(page, true);
  await expect(page.locator('[data-drawer-toggle="folders"]')).toHaveAttribute('aria-expanded', 'false');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.locator('[data-drawer-toggle="folders"]').click();
  await expect(page.locator('[data-drawer-toggle="folders"]')).toHaveAttribute('aria-expanded', 'true');
  await page.waitForTimeout(250);
  await expect(page.locator('[data-drawer-toggle="folders"]')).toHaveAttribute('aria-expanded', 'true');
});

test('a delayed client preserves first-painted drawer preferences and never replays the page arrival fade', async ({ page, motionApplication }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto(motionApplication.url + '/?vault=motion');
  await page.evaluate(() => {
    localStorage.setItem('coral:drawer:v2:folders', 'closed');
    localStorage.setItem('coral:drawer:v2:notes', 'open');
    localStorage.setItem('coral:drawer:v2:chapters', 'closed');
  });
  await page.addInitScript(() => {
    const calls: { className: string; time: number }[] = [];
    (window as Window & { motionCalls?: typeof calls }).motionCalls = calls;
    const animate = Element.prototype.animate;
    Element.prototype.animate = function(keyframes, options) {
      calls.push({ className: String(this.className), time: performance.now() });
      return animate.call(this, keyframes, options);
    };
  });
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/static/client.js', async route => { await blocked; await route.continue(); });
  try {
    await page.goto(motionApplication.url + '/document?' + new URLSearchParams({ uri: motionURI }), { waitUntil: 'commit' });
    await expect(page.locator('article')).toBeVisible();
    await page.waitForFunction(() => performance.getEntriesByType('paint').some(entry => entry.name === 'first-contentful-paint'));
    const before = await page.locator('article').evaluate(element => element.getBoundingClientRect().left);
    expect(await page.locator('[data-drawer="folders"]').evaluate(element => element.getBoundingClientRect().width)).toBe(0);
    expect(await page.locator('[data-drawer="chapters"]').evaluate(element => element.getBoundingClientRect().width)).toBe(0);
    await page.waitForTimeout(300);
    release();
    await expect(page.locator('.drawer-controls')).toBeVisible();
    await expect(page.locator('[data-math-rendered]')).toHaveCount(motionFormulaCount);
    await page.waitForTimeout(230);
    expect(await page.evaluate(() => (window as Window & { motionCalls?: { className: string }[] }).motionCalls
      ?.filter(call => call.className.split(' ').includes('header-content')))).toEqual([]);
    expect(await page.locator('.header-content').evaluate(element => getComputedStyle(element).opacity)).toBe('1');
    expect(Math.abs(await page.locator('article').evaluate(element => element.getBoundingClientRect().left) - before)).toBeLessThanOrEqual(1);
    await expect(page.locator('[data-drawer-toggle="folders"]')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('[data-drawer-toggle="notes"]')).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('[data-drawer-toggle="chapters"]')).toHaveAttribute('aria-expanded', 'false');
  } finally { release(); }
});

test('paragraph edits finish diagram previews without replaying frame or error fades', async ({ page, motionApplication }) => {
  test.setTimeout(45000);
  const source = '# Diagram refresh\n\nParagraph edit 0.\n\n```mermaid\nflowchart LR\nA[Start] --> B[Done]\n```\n\n```mermaid\nflowchart TD\nA -->\n```\n\n```html\n<button id="example" onclick="this.textContent=\'Updated\'">Interactive diagram</button>\n```';
  const response = await page.request.post(motionApplication.url + '/new', { form: {
    vault: 'motion', title: 'Diagram refresh', content: source,
  }, headers: { Accept: 'application/json' } });
  expect(response.ok()).toBeTruthy();
  const created = await response.json();
  await page.goto(motionApplication.url + '/edit?' + new URLSearchParams({ uri: created.uri }));
  await expect(page.locator('.writing-surface')).toHaveAttribute('data-editor-ready', 'true');
  const editor = page.locator('#live-markdown-editor [contenteditable="true"]');
  await expect(editor).toBeVisible();
  const rendered = async () => {
    await expect(editor.locator('[data-mermaid-state="rendered"]')).toHaveCount(1);
    await expect(editor.locator('[data-mermaid-state="error"] .mermaid-error')).toHaveCount(1);
    await expect(editor.locator('[data-html-state="rendered"]')).toHaveCount(1);
    await expect(editor.locator('.diagram-status')).toHaveCount(0);
    await expect(editor.locator('.html-frame').contentFrame().getByRole('button', { name: 'Interactive diagram', exact: true })).toBeVisible();
  };
  await rendered();
  await page.evaluate(() => {
    const calls: string[] = [];
    (window as Window & { liveMotionCalls?: string[] }).liveMotionCalls = calls;
    const animate = Element.prototype.animate;
    Element.prototype.animate = function(keyframes, options) {
      if (this.closest('#live-markdown-editor') && this.matches('.mermaid-frame, .html-frame, .mermaid-error')) calls.push(String(this.className));
      return animate.call(this, keyframes, options);
    };
  });
  const paragraph = editor.locator(':scope > p').filter({ hasText: /^Paragraph edit \d+\.$/ });
  for (let index = 1; index <= 3; index++) {
    const before = `Paragraph edit ${index - 1}.`;
    const after = `Paragraph edit ${index}.`;
    await expect(paragraph).toHaveText(before);
    await paragraph.click();
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');
    expect(await page.evaluate(() => getSelection()?.toString())).toBe(before);
    await page.keyboard.insertText(after);
    await expect(paragraph).toHaveText(after);
    await expect.poll(() => editorContent(page)).toContain(after);
    await rendered();
  }
  const html = editor.locator('.html-frame').contentFrame();
  await html.getByRole('button', { name: 'Interactive diagram', exact: true }).click();
  await expect(html.getByRole('button', { name: 'Updated', exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as Window & { liveMotionCalls?: string[] }).liveMotionCalls)).toEqual([]);
});

test('blocked diagram rendering keeps its source readable in a narrow dark window', async ({ page, motionApplication }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark' });
  const response = await page.request.post(motionApplication.url + '/new', { form: {
    vault: 'motion', title: 'Blocked diagram', content: '# Blocked diagram\n\n```mermaid\nflowchart LR\nA[Start] --> B[Done]\n```',
  }, headers: { Accept: 'application/json' } });
  expect(response.ok()).toBeTruthy();
  const created = await response.json();
  await page.route('**/static/mermaid-frame.js', route => route.abort());
  await page.goto(motionApplication.url + created.url);
  await expect(page.locator('[data-mermaid-state="loading"] .diagram-status')).toHaveText('正在绘制图表…');
  await expect(page.locator('[data-mermaid] pre')).toBeVisible();
  await expect(page.locator('[data-mermaid] pre')).toContainText('A[Start] --> B[Done]');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
});
