import type { Page } from '@playwright/test';

export function editorContent(page: Page): Promise<string> {
  return page.locator('.writing-surface').evaluate(surface => new FormData(surface.closest('form')!).get('content') as string);
}
