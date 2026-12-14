import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tarGz } from './archives.mjs';
import { buildDeb } from './package-deb.mjs';
import { thirdPartyNotices } from './third-party.mjs';

const systemRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(systemRoot, '..');
const target = 'linux-amd64';
const args = process.argv.slice(2);
let sourceRef = 'HEAD', output, dryRun = false;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--dry-run') dryRun = true;
  else if (args[i] === '--commit' && args[i + 1]) sourceRef = args[++i];
  else if (args[i] === '--output' && args[i + 1]) output = resolve(args[++i]);
  else throw new Error(`Unknown or incomplete argument: ${args[i]}`);
}
function run(command, parameters, options = {}) {
  const result = spawnSync(command, parameters, { cwd: systemRoot, env: process.env, encoding: 'utf8', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed: ${result.stderr || result.stdout || result.status}`);
  return (result.stdout || '').trim();
}
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const info = JSON.parse(await readFile(join(systemRoot, 'package.json'), 'utf8'));
const lock = JSON.parse(await readFile(join(systemRoot, 'package-lock.json'), 'utf8'));
const version = info.version;
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Release version must be major.minor.patch');
const cargoSource = await readFile(join(systemRoot, 'Cargo.toml'), 'utf8');
if (lock.version !== version || lock.packages[''].version !== version || !new RegExp(`^version = "${version.replaceAll('.', '\\.')}"$`, 'm').test(cargoSource)) {
  throw new Error('Runtime, package and lockfile versions differ');
}
output ??= join(repoRoot, 'output', `coral-${version}`, 'release');
const commit = run('git', ['rev-parse', '--verify', '--end-of-options', `${sourceRef}^{commit}`]);
if (commit !== run('git', ['rev-parse', 'HEAD'])) throw new Error('--commit must identify HEAD; builds use the current working tree');
const epoch = Number(run('git', ['show', '-s', '--format=%ct', commit]));
if (!Number.isSafeInteger(epoch) || epoch < 0 || epoch > 0xffffffff) throw new Error('Unsupported source commit timestamp');
const tracked = run('git', ['status', '--porcelain', '--untracked-files=no']);
const untracked = run('git', ['ls-files', '--others', '--exclude-standard', '--', 'sys', '.github', '.gitattributes', 'README.md', 'LICENSE', 'run.cmd'], { cwd: repoRoot });
const dirty = Boolean(tracked || untracked);
const cargo = process.env.CORAL_CARGO || 'cargo';
const rustc = process.env.RUSTC || (cargo.includes('/') || cargo.includes('\\') ? join(dirname(resolve(cargo)), process.platform === 'win32' ? 'rustc.exe' : 'rustc') : 'rustc');
const rustTarget = 'x86_64-unknown-linux-musl';
const buildFlags = ['--release', '--locked', '--target', rustTarget];
const source = { version, commit, tree: run('git', ['rev-parse', `${commit}^{tree}`]), source_date_epoch: epoch,
  working_tree: dirty ? 'dirty' : 'clean', rustc: run(rustc, ['--version']), cargo: run(cargo, ['--version']) };
const archiveName = `coral-${version}-${target}.tar.gz`;
const debName = `coral_${version}_amd64.deb`;
if (dryRun) {
  console.log(JSON.stringify({ ...source, output, target, assets: [archiveName, debName], build_flags: buildFlags }, null, 2));
  process.exit(0);
}
if (dirty) console.warn('Unpublished changes: these are preview packages. Rebuild from the final clean release commit.');
await mkdir(output, { recursive: true });
const allowed = new Set([archiveName, debName, 'manifest.json', 'SHA256SUMS']);
if ((await readdir(output)).some(name => !allowed.has(name))) throw new Error('Release output contains unrelated files; choose a separate output directory');
const temp = await mkdtemp(join(tmpdir(), 'coral-release-'));
if (dirname(temp) !== resolve(tmpdir()) || !basename(temp).startsWith('coral-release-')) throw new Error('Unexpected temporary directory');
try {
  run(process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit'], { stdio: 'inherit' });
  run(process.execPath, ['scripts/build-assets.mjs'], { stdio: 'inherit' });
  const payload = join(temp, 'payload');
  await mkdir(payload);
  console.log(`Building ${target}`);
  run(cargo, ['build', ...buildFlags], { env: { ...process.env, SOURCE_DATE_EPOCH: String(epoch) }, stdio: 'inherit' });
  const metadata = JSON.parse(run(cargo, ['metadata', '--no-deps', '--locked', '--format-version', '1']));
  await writeFile(join(payload, 'coral'), await readFile(join(metadata.target_directory, rustTarget, 'release', 'coral')));
  const readme = `# Coral ${version} — Linux x86_64\n\n` +
    'This portable program needs no runtime Rust, Go, Node.js, npm, or extra C runtime. The editor, math rendering, diagrams, and fonts are embedded.\n\n' +
    'Extract into a writable directory, run ./coral, and open http://127.0.0.1:8300. Press Ctrl+C to stop. HTTP MCP is available at http://127.0.0.1:8300/mcp; use ./coral --stdio for stdio MCP.\n\n' +
    'The first run creates obsdian/default/ beside the program. When upgrading, retain obsdian/, todolists/, .coral/, config.yaml, and each vault\'s history, trash, and backups; replace only the program and instructions. The optional config.example.yaml uses data_dir: ".". No configuration is needed by default.\n\n' +
    'The portable version listens on loopback by default. For an Ubuntu/Debian systemd service with trusted-intranet HTTP access, use the DEB from the same release. The server needs no browser; the client computer needs an existing browser.\n\n' +
    'Coral does not run Git for note operations. It preserves existing Git data. Search, version-conflict checks, local backups, and trash work without Git. External images, websites, and services retain their own connectivity requirements.\n\n' +
    'BUILD.json records build provenance. THIRD_PARTY_NOTICES.txt contains third-party license notices. Verify downloads using SHA256SUMS from the same release.\n';
  const config = 'server:\n  host: "127.0.0.1"\n  port: 8300\ndata_dir: "."\nsearch:\n  results_per_page: 20\nvaults: {}\n';
  const entries = [
    { name: 'coral', bytes: await readFile(join(payload, 'coral')), mode: 0o755 },
    { name: 'LICENSE', bytes: await readFile(join(repoRoot, 'LICENSE')), mode: 0o644 },
    { name: 'README.md', bytes: Buffer.from(readme), mode: 0o644 },
    { name: 'config.example.yaml', bytes: Buffer.from(config), mode: 0o644 },
    { name: 'BUILD.json', bytes: Buffer.from(JSON.stringify({ ...source, target, build_flags: buildFlags }, null, 2) + '\n'), mode: 0o644 },
    { name: 'THIRD_PARTY_NOTICES.txt', bytes: Buffer.from(await thirdPartyNotices(cargo, rustc)), mode: 0o644 },
  ];
  for (const entry of entries) await writeFile(join(payload, entry.name), entry.bytes);
  const prefix = `coral-${version}-${target}`;
  const archive = tarGz(entries.sort((a, b) => a.name.localeCompare(b.name, 'en')).map(file => ({ ...file, name: `${prefix}/${file.name}` })), epoch);
  await writeFile(join(output, archiveName), archive);
  await buildDeb({ payload, output, version, epoch });
  const assets = [];
  for (const name of [archiveName, debName]) {
    const bytes = await readFile(join(output, name));
    assets.push({ name, sha256: hash(bytes), size: bytes.length });
  }
  const manifest = Buffer.from(JSON.stringify({ ...source, assets }, null, 2) + '\n');
  await writeFile(join(output, 'manifest.json'), manifest);
  await writeFile(join(output, 'SHA256SUMS'), [...assets, { name: 'manifest.json', sha256: hash(manifest) }].map(asset => `${asset.sha256}  ${asset.name}\n`).join(''));
  console.log(`Created Linux x86_64 DEB, portable archive, manifest and checksums in ${output}`);
} finally {
  await rm(temp, { recursive: true, force: true });
}
