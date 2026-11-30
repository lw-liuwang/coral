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
const configSource = await readFile(join(systemRoot, 'internal/coral/config.go'), 'utf8');
if (lock.version !== version || lock.packages[''].version !== version || !configSource.includes(`const Version = "${version}"`)) {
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
const go = process.env.CORAL_GO || 'go';
const buildFlags = ['-trimpath', '-buildvcs=false', '-ldflags=-s -w -buildid='];
const source = { version, commit, tree: run('git', ['rev-parse', `${commit}^{tree}`]), source_date_epoch: epoch,
  working_tree: dirty ? 'dirty' : 'clean', go: run(go, ['version']) };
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
  run(go, ['build', ...buildFlags, '-o', join(payload, 'coral'), './cmd/coral'], {
    env: { ...process.env, GOOS: 'linux', GOARCH: 'amd64', GOAMD64: 'v1', CGO_ENABLED: '0', GOTOOLCHAIN: 'local' }, stdio: 'inherit',
  });
  const readme = `# Coral ${version} — Linux x86_64\n\n` +
    '这是便携程序，运行不需要 Go、Node.js、npm 或额外的 C 运行库。编辑器、公式、图表和字体已内嵌。\n\n' +
    '在可写目录解压后运行 ./coral，再打开 http://127.0.0.1:8300。按 Ctrl+C 停止。HTTP MCP 地址为 http://127.0.0.1:8300/mcp；stdio 使用 ./coral --stdio。\n\n' +
    '首次运行在程序旁创建 obsdian/default/。升级保留 obsdian/、.coral/、config.yaml 及知识库中的历史、回收站和备份，只替换程序与说明。示例配置使用 data_dir: "."；默认无需配置。\n\n' +
    '便携版默认只监听本机。需要 Ubuntu/Debian systemd 服务和可信内网 HTTP 访问时，请使用同一发行页的 DEB。服务器不需要浏览器，客户端需要已有浏览器。\n\n' +
    'Git 为可选历史记录工具；没有 Git 时，保存、搜索、冲突保护、本地备份和回收站仍可使用。外部图片、网站或服务仍需要相应网络。\n\n' +
    'BUILD.json 记录构建来源，THIRD_PARTY_NOTICES.txt 保留第三方许可。下载校验见同一发行页的 SHA256SUMS。\n';
  const config = 'server:\n  host: "127.0.0.1"\n  port: 8300\ndata_dir: "."\nsearch:\n  results_per_page: 20\nvaults: {}\n';
  const entries = [
    { name: 'coral', bytes: await readFile(join(payload, 'coral')), mode: 0o755 },
    { name: 'LICENSE', bytes: await readFile(join(repoRoot, 'LICENSE')), mode: 0o644 },
    { name: 'README.md', bytes: Buffer.from(readme), mode: 0o644 },
    { name: 'config.example.yaml', bytes: Buffer.from(config), mode: 0o644 },
    { name: 'BUILD.json', bytes: Buffer.from(JSON.stringify({ ...source, target, build_flags: buildFlags }, null, 2) + '\n'), mode: 0o644 },
    { name: 'THIRD_PARTY_NOTICES.txt', bytes: Buffer.from(await thirdPartyNotices(go)), mode: 0o644 },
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
