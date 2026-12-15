import { spawnSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const normalize = value => value.replace(/\r\n/g, '\n').trim();

async function licenseTexts(directory) {
  const files = (await readdir(directory, { withFileTypes: true }))
    .filter(file => file.isFile() && /^(?:licen[sc]e|copying|copyright|notice|patents)(?:$|[._-])/i.test(file.name))
    .map(file => file.name).sort();
  return Promise.all(files.map(async name => `${name}\n${normalize(await readFile(join(directory, name), 'utf8'))}`));
}

export async function thirdPartyNotices(cargo, rustc, target = 'x86_64-unknown-linux-musl') {
  const sections = ['Coral third-party notices\n\nThe following components are distributed in the application or used to build its browser resources.'];
  sections.push('Vditor 4.0.1 (Coral fork)\n' + await readFile(join(root, 'vendor/vditor/LICENSE'), 'utf8'));
  sections.push(await readFile(join(root, 'vendor/vditor/LUTE_THIRD_PARTY_NOTICES.txt'), 'utf8'));
  sections.push('Vditor code highlighting\n' + await readFile(join(root, 'vendor/vditor/resources/js/highlight.js/LICENSE'), 'utf8'));
  const toolchain = spawnSync(rustc, ['--print', 'sysroot'], { encoding: 'utf8', env: process.env });
  if (toolchain.error) throw toolchain.error;
  if (toolchain.status !== 0) throw new Error('Cannot locate the Rust standard library licenses: ' + toolchain.stderr);
  const runtimeDocs = join(toolchain.stdout.trim(), 'share/doc/rust');
  sections.push('Rust standard library\n' + await readFile(join(runtimeDocs, 'COPYRIGHT-library.html'), 'utf8'));
  for (const name of (await readdir(join(runtimeDocs, 'licenses'))).sort()) {
    sections.push(`Rust license: ${name}\n` + await readFile(join(runtimeDocs, 'licenses', name), 'utf8'));
  }
  const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
  for (const relative of Object.keys(lock.packages).filter(Boolean).sort()) {
    if (!relative.startsWith('node_modules/') || relative.split('/').includes('..')) throw new Error('Unsafe dependency path');
    const directory = join(root, relative);
    let info;
    try { info = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8')); }
    catch (error) {
      if (error.code === 'ENOENT' && lock.packages[relative].optional) continue;
      throw error;
    }
    const licenses = await licenseTexts(directory);
    sections.push(`${info.name} ${info.version}\nLicense: ${typeof info.license === 'string' ? info.license : JSON.stringify(info.license ?? 'See component source')}\n${licenses.join('\n\n')}`);
  }
  const listed = spawnSync(cargo, ['metadata', '--locked', '--format-version', '1', '--filter-platform', target],
    { cwd: root, encoding: 'utf8', env: process.env, maxBuffer: 16 * 1024 * 1024 });
  if (listed.error) throw listed.error;
  if (listed.status !== 0) throw new Error('Cannot enumerate Rust dependencies: ' + listed.stderr);
  const metadata = JSON.parse(listed.stdout);
  const selected = new Set(metadata.resolve.nodes.map(node => node.id));
  for (const pkg of metadata.packages.filter(pkg => pkg.name !== 'coral' && selected.has(pkg.id)).sort((a, b) => a.id.localeCompare(b.id))) {
    const directory = dirname(pkg.manifest_path);
    const licenses = await licenseTexts(directory);
    if (pkg.license_file) licenses.push(await readFile(resolve(directory, pkg.license_file), 'utf8'));
    const supplied = {
      'include_dir@0.7.4': 'include-dir-LICENSE',
      'include_dir_macros@0.7.4': 'include-dir-LICENSE',
      'uuid-simd@0.8.0': 'simd-LICENSE',
      'vsimd@0.8.0': 'simd-LICENSE',
      'winapi-x86_64-pc-windows-gnu@0.4.0': 'winapi-LICENSE-MIT',
    }[`${pkg.name}@${pkg.version}`];
    if (!licenses.length && supplied) licenses.push(await readFile(join(root, 'third-party', supplied), 'utf8'));
    if (!licenses.length) throw new Error('Missing license for Rust crate: ' + pkg.name);
    sections.push(`${pkg.name} ${pkg.version}\nLicense: ${pkg.license ?? 'See component source'}\n${licenses.join('\n\n')}`);
  }
  return sections.join('\n\n' + '='.repeat(72) + '\n\n') + '\n';
}
