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

// Include build dependencies too, so the notice covers the complete locked bundle.
export async function thirdPartyNotices(go) {
  const sections = ['Coral third-party notices\n\nThe following components are distributed in the application or used to build its browser resources.'];
  const toolchain = spawnSync(go, ['env', 'GOROOT'], { encoding: 'utf8', env: { ...process.env, GOTOOLCHAIN: 'local' } });
  if (toolchain.error) throw toolchain.error;
  if (toolchain.status !== 0) throw new Error('Cannot locate the Go runtime license: ' + toolchain.stderr);
  const runtimeLicenses = await licenseTexts(toolchain.stdout.trim());
  if (!runtimeLicenses.some(text => text.startsWith('LICENSE\n'))) throw new Error('Missing Go runtime license');
  sections.push('Go runtime and standard library\n' + runtimeLicenses.join('\n\n'));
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
  const listed = spawnSync(go, ['list', '-deps', '-f', '{{if .Module}}{{.Module.Path}}|{{.Module.Version}}|{{.Module.Dir}}{{end}}', './cmd/coral'],
    { cwd: root, encoding: 'utf8', env: { ...process.env, GOOS: 'linux', GOARCH: 'amd64', CGO_ENABLED: '0', GOTOOLCHAIN: 'local' } });
  if (listed.error) throw listed.error;
  if (listed.status !== 0) throw new Error('Cannot enumerate Go dependencies: ' + listed.stderr);
  for (const line of [...new Set(listed.stdout.split(/\r?\n/).filter(line => line && !line.startsWith('coral|')))].sort()) {
    const [name, version, directory] = line.split('|');
    if (!directory) throw new Error('Missing cached Go module: ' + name);
    const licenses = await licenseTexts(directory);
    if (!licenses.length) throw new Error('Missing license for Go module: ' + name);
    sections.push(`${name} ${version}\n${licenses.join('\n\n')}`);
  }
  return sections.join('\n\n' + '='.repeat(72) + '\n\n') + '\n';
}
