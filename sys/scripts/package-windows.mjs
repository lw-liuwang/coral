import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { thirdPartyNotices } from './third-party.mjs';
import { inspectInnoCompiler } from './inno-compiler.mjs';

const systemRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(systemRoot, '..');
const args = process.argv.slice(2);
let sourceRef = 'HEAD', output, dryRun = false;
let workDirectory = join(dirname(repoRoot), 'tmp');
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--dry-run') dryRun = true;
  else if (args[i] === '--commit' && args[i + 1]) sourceRef = args[++i];
  else if (args[i] === '--output' && args[i + 1]) output = resolve(args[++i]);
  else if (args[i] === '--work-dir' && args[i + 1]) workDirectory = resolve(args[++i]);
  else throw new Error(`Unknown or incomplete argument: ${args[i]}`);
}

function run(command, parameters, options = {}) {
  const result = spawnSync(command, parameters, { cwd: systemRoot, env: process.env, encoding: 'utf8', windowsHide: true, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed: ${result.stderr || result.stdout || result.status}`);
  return (result.stdout || '').trim();
}

function verifyExecutable(bytes, name, subsystem) {
  const offset = bytes.length >= 64 ? bytes.readUInt32LE(60) : bytes.length;
  if (bytes.subarray(0, 2).toString() !== 'MZ' || offset + 94 > bytes.length
    || bytes.readUInt32LE(offset) !== 0x4550 || bytes.readUInt16LE(offset + 4) !== 0x8664
    || bytes.readUInt16LE(offset + 24) !== 0x20b || bytes.readUInt16LE(offset + 92) !== subsystem) {
    throw new Error(`${name} is not the expected Windows x64 executable`);
  }
}

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const info = JSON.parse(await readFile(join(systemRoot, 'package.json'), 'utf8'));
const lock = JSON.parse(await readFile(join(systemRoot, 'package-lock.json'), 'utf8'));
const version = info.version;
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Package version must be major.minor.patch');
const cargoSource = await readFile(join(systemRoot, 'Cargo.toml'), 'utf8');
if (lock.version !== version || lock.packages[''].version !== version || !new RegExp(`^version = "${version.replaceAll('.', '\\.')}"$`, 'm').test(cargoSource)) {
  throw new Error('Runtime, package and lockfile versions differ');
}
output ??= join(repoRoot, 'output', `coral-${version}`, 'windows');
const commit = run('git', ['rev-parse', '--verify', '--end-of-options', `${sourceRef}^{commit}`]);
if (commit !== run('git', ['rev-parse', 'HEAD'])) throw new Error('--commit must identify HEAD; builds use the current working tree');
const epoch = Number(run('git', ['show', '-s', '--format=%ct', commit]));
if (!Number.isSafeInteger(epoch) || epoch < 0 || epoch > 0xffffffff) throw new Error('Unsupported source commit timestamp');
const tracked = run('git', ['status', '--porcelain', '--untracked-files=no']);
const untracked = run('git', ['ls-files', '--others', '--exclude-standard', '--', 'sys', '.github', '.gitattributes', 'README.md', 'LICENSE', 'run.cmd'], { cwd: repoRoot });
const cargo = process.env.CORAL_CARGO || 'cargo';
const rustc = process.env.RUSTC || (cargo.includes('/') || cargo.includes('\\') ? join(dirname(resolve(cargo)), process.platform === 'win32' ? 'rustc.exe' : 'rustc') : 'rustc');
const rustTarget = process.env.CARGO_BUILD_TARGET || 'x86_64-pc-windows-msvc';
if (!['x86_64-pc-windows-msvc', 'x86_64-pc-windows-gnu'].includes(rustTarget)) throw new Error('CARGO_BUILD_TARGET must select a Windows x64 target');
const buildFlags = ['--release', '--locked', '--target', rustTarget, '--features', 'windows-desktop', '--bin', 'coral', '--bin', 'coral-desktop'];
const buildEnvironment = { ...process.env, SOURCE_DATE_EPOCH: String(epoch) };
if (process.env.CARGO_ENCODED_RUSTFLAGS !== undefined) {
  buildEnvironment.CARGO_ENCODED_RUSTFLAGS = [process.env.CARGO_ENCODED_RUSTFLAGS, '-C', 'target-feature=+crt-static'].filter(Boolean).join('\x1f');
} else {
  buildEnvironment.RUSTFLAGS = [process.env.RUSTFLAGS, '-C target-feature=+crt-static'].filter(Boolean).join(' ');
}
const installerName = `coral-${version}-windows-amd64-setup.exe`;
const suppliedAppId = process.env.CORAL_INSTALLER_APP_ID || '499C4254-1362-4AC0-ACB8-A12BD6863402';
const bareAppId = suppliedAppId.startsWith('{') && suppliedAppId.endsWith('}') ? suppliedAppId.slice(1, -1) : suppliedAppId;
if (!/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(bareAppId)) throw new Error('CORAL_INSTALLER_APP_ID must be a GUID');
const appId = `{${bareAppId.toUpperCase()}}`;
const source = {
  version, commit, tree: run('git', ['rev-parse', `${commit}^{tree}`]), source_date_epoch: epoch,
  working_tree: tracked || untracked ? 'dirty' : 'clean', rustc: run(rustc, ['--version']), cargo: run(cargo, ['--version']),
  target: 'windows-amd64', rust_target: rustTarget, build_flags: buildFlags,
  app_id: appId,
  rustflags: buildEnvironment.CARGO_ENCODED_RUSTFLAGS ?? buildEnvironment.RUSTFLAGS,
};
if (dryRun) {
  console.log(JSON.stringify({ ...source, output, work_directory: workDirectory, assets: [installerName] }, null, 2));
  process.exit(0);
}
if (process.platform !== 'win32') throw new Error('Build the Windows installer on Windows with Rust, Node.js, and an existing Inno Setup compiler');
const compiler = process.env.CORAL_INNO_COMPILER;
if (!compiler) throw new Error('Set CORAL_INNO_COMPILER to an existing ISCC.exe');
const compilerVersion = inspectInnoCompiler(compiler, systemRoot);
source.installer_compiler_version = compilerVersion;
source.installer_compiler_sha256 = hash(await readFile(compiler));
if (source.working_tree === 'dirty') console.warn('Unpublished changes: this is a preview installer. Rebuild from the final clean release commit.');
await mkdir(output, { recursive: true });
const allowed = new Set([installerName, 'manifest.json', 'SHA256SUMS']);
if ((await readdir(output)).some(name => !allowed.has(name))) throw new Error('Package output contains unrelated files; choose a separate output directory');
await mkdir(workDirectory, { recursive: true });
const temporary = await mkdtemp(join(workDirectory, 'coral-windows-package-'));
try {
  run(process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit'], { stdio: 'inherit' });
  run(process.execPath, ['scripts/build-assets.mjs'], { stdio: 'inherit' });
  run(cargo, ['build', ...buildFlags], { env: buildEnvironment, stdio: 'inherit' });
  const metadata = JSON.parse(run(cargo, ['metadata', '--no-deps', '--locked', '--format-version', '1']));
  const payload = join(temporary, 'payload');
  await mkdir(payload);
  for (const [name, subsystem] of [['coral.exe', 3], ['coral-desktop.exe', 2]]) {
    const bytes = await readFile(join(metadata.target_directory, rustTarget, 'release', name));
    verifyExecutable(bytes, name, subsystem);
    await writeFile(join(payload, name), bytes);
  }
  const innoLicense = await readFile(join(dirname(compiler), 'License.txt'), 'utf8');
  const readme = `# Coral ${version} for Windows\n\n` +
    'Open Coral from the desktop or Start menu. The program runs in the notification area and opens your browser. Close the browser to leave the service running. Select Quit Coral from the tray menu to stop it.\n\n' +
    'Notes use the Windows Documents folder under Coral by default. Configuration, the desktop profile, and logs use %LOCALAPPDATA%\\Coral. Program files use %LOCALAPPDATA%\\Programs\\Coral. Documents can be on another drive or in OneDrive; Coral uses the location selected by Windows.\n\n' +
    'Setup can select an existing data folder or config.yaml. It uses that location directly and does not move notes. An existing desktop profile keeps its configuration during upgrades and reinstallation. Setup and uninstall retain notes, configuration, history, trash, and backups.\n\n' +
    'Startup at sign-in is optional and disabled by default. You can select it in setup. The service listens on http://127.0.0.1:8300 by default. Keep your usual hostname and port to retain browser drafts and reading state.\n\n' +
    'The executables include the web resources and need no runtime Rust, Go, Node.js, or npm. Coral does not run Git for note operations. It preserves existing Git data. External images, websites, and services need their own network access.\n\n' +
    'For stdio MCP, use coral.exe --stdio --config with the configuration path recorded in %LOCALAPPDATA%\\Coral\\desktop.json. Use coral-desktop.exe for the tray application.\n\n' +
    'BUILD.json records the source and build tools. THIRD_PARTY_NOTICES.txt and INNO-LICENSE.txt contain license notices. Verify the installer with SHA256SUMS from the same build.\n';
  const files = [
    ['coral.ico', await readFile(join(systemRoot, 'packaging/windows/coral.ico'))],
    ['LICENSE', await readFile(join(repoRoot, 'LICENSE'))],
    ['README.md', readme],
    ['config.example.yaml', 'server:\n  host: "127.0.0.1"\n  port: 8300\ndata_dir: "."\nsearch:\n  results_per_page: 20\nvaults: {}\n'],
    ['BUILD.json', JSON.stringify(source, null, 2) + '\n'],
    ['INNO-LICENSE.txt', innoLicense],
    ['THIRD_PARTY_NOTICES.txt', await thirdPartyNotices(cargo, rustc, rustTarget) + '\nInno Setup installer engine\n' + innoLicense.replace(/\r\n/g, '\n')],
  ];
  for (const [name, bytes] of files) await writeFile(join(payload, name), bytes);
  console.log(run(compiler, ['/DPayloadDir=' + payload, '/DOutputDir=' + output, '/DAppVersion=' + version, '/DSetupAppId={' + appId, join(systemRoot, 'packaging/windows/coral.iss')]));
  const installer = await readFile(join(output, installerName));
  const assets = [{ name: installerName, sha256: hash(installer), size: installer.length }];
  const manifest = Buffer.from(JSON.stringify({ ...source, assets }, null, 2) + '\n');
  await writeFile(join(output, 'manifest.json'), manifest);
  await writeFile(join(output, 'SHA256SUMS'), [...assets, { name: 'manifest.json', sha256: hash(manifest) }].map(asset => `${asset.sha256}  ${asset.name}\n`).join(''));
  console.log(`Created the Windows x64 installer, manifest and checksums in ${output}`);
} finally {
  await rm(temporary, { recursive: true, force: true });
}
