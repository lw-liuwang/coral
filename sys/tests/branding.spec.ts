import { test as base, expect } from '@playwright/test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';

const test = base.extend<{ brandingServer: string }>({
  brandingServer: async ({}, use) => {
    const directory = mkdtempSync(join(tmpdir(), 'coral-branding-browser-'));
    const config = join(directory, 'config.yaml');
    writeFileSync(config, JSON.stringify({ data_dir: directory, vaults: {} }));
    const child = spawn(resolve('dist', process.platform === 'win32' ? 'coral.exe' : 'coral'),
      ['--config', config, '--listen', '127.0.0.1:0'], {
        env: { ...process.env, CORAL_DATA_DIR: directory, CORAL_CONFIG: config },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    const closed = new Promise<void>(done => child.once('close', () => done()));
    let output = '';
    try {
      const url = await new Promise<string>((done, fail) => {
        const timeout = setTimeout(() => fail(new Error('Branding server startup timeout: ' + output)), 15000);
        child.once('error', error => { clearTimeout(timeout); fail(error); });
        child.once('exit', code => { clearTimeout(timeout); fail(new Error(`Branding server exited ${code}: ${output}`)); });
        child.stderr.on('data', bytes => { output += bytes.toString(); });
        child.stdout.on('data', bytes => {
          output += bytes.toString();
          const match = /coral: (http:\/\/[^\s]+)/.exec(output);
          if (match) { clearTimeout(timeout); done(match[1]); }
        });
      });
      await use(url);
    } finally {
      child.kill(); await closed;
      rmSync(directory, { recursive: true, force: true });
    }
  },
});

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript', () => {
    test.use({ javaScriptEnabled });

    test('brand and local favicon use the original coral emoji', async ({ page, brandingServer }) => {
      await page.goto(brandingServer);
      const brand = page.getByRole('link', { name: 'coral · 全部知识库', exact: true });
      await expect(brand).toBeVisible();
      await expect(brand).toHaveAttribute('href', '/');
      const logo = brand.locator('.brand-icon');
      await expect(logo).toHaveText('🪸');
      await expect(logo).toHaveAttribute('aria-hidden', 'true');
      await expect(brand.locator('img')).toHaveCount(0);
      const favicon = page.locator('link[rel="icon"]');
      await expect(favicon).toHaveAttribute('type', 'image/svg+xml');
      await expect(favicon).toHaveAttribute('href', '/static/coral.svg');
      const response = await page.request.get(brandingServer + '/static/coral.svg');
      expect(response.ok()).toBe(true);
      expect(response.headers()['content-type']).toContain('image/svg+xml');
      expect(await response.text()).toContain('🪸');
      expect(await page.evaluate(async () => {
        const image = new Image();
        image.src = '/static/coral.svg';
        await image.decode();
        return image.complete && image.naturalWidth > 0;
      })).toBe(true);
      await brand.focus();
      await expect(brand).toBeFocused();
    });
  });
}
