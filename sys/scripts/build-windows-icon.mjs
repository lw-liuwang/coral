import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const source = await readFile(new URL('../static/coral.svg', import.meta.url), 'utf8');
const output = new URL('../packaging/windows/coral.ico', import.meta.url);
const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const browser = await chromium.launch({
  ...(process.env.CORAL_BROWSER_EXECUTABLE ? { executablePath: process.env.CORAL_BROWSER_EXECUTABLE } : {}),
});
try {
  const page = await browser.newPage({ colorScheme: 'light' });
  const frames = [];
  for (const size of sizes) {
    const png = await page.evaluate(async ({ source, size }) => {
      const image = new Image();
      image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(source);
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      canvas.getContext('2d').drawImage(image, 0, 0, size, size);
      return canvas.toDataURL('image/png').split(',')[1];
    }, { source, size });
    frames.push(Buffer.from(png, 'base64'));
  }
  const header = Buffer.alloc(6 + sizes.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  for (const [index, size] of sizes.entries()) {
    const entry = 6 + index * 16;
    header[entry] = size === 256 ? 0 : size;
    header[entry + 1] = size === 256 ? 0 : size;
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(frames[index].length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += frames[index].length;
  }
  await mkdir(new URL('../packaging/windows/', import.meta.url), { recursive: true });
  await writeFile(output, Buffer.concat([header, ...frames]));
  console.log(`Created ${fileURLToPath(output)} with ${sizes.join(', ')}px images.`);
} finally {
  await browser.close();
}
