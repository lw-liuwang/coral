import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { gunzipSync } from 'node:zlib';
import { buildDeb } from './package-deb.mjs';

const platforms = { debian12: 'debian:12', debian13: 'debian:13', ubuntu22: 'ubuntu:22.04', ubuntu24: 'ubuntu:24.04', ubuntu26: 'ubuntu:26.04' };
const usage = 'node scripts/test-install-linux.mjs --package <deb> --baseline-archive <older-linux-amd64.tar.gz> --platform <debian12|debian13|ubuntu22|ubuntu24|ubuntu26> --output <directory>';
const options = {};
for (let at = 2; at < process.argv.length; at += 2) {
  if (process.argv[at] === '--help') { console.log(usage); process.exit(0); }
  const key = process.argv[at].replace(/^--/, '');
  if (!process.argv[at].startsWith('--') || !['package', 'baseline-archive', 'platform', 'output'].includes(key) || !process.argv[at + 1] || options[key]) {
    console.error('Unknown, missing or repeated argument.\n' + usage); process.exit(2);
  }
  options[key] = process.argv[at + 1];
}
if (Object.keys(options).length !== 4 || !platforms[options.platform]) { console.error(usage); process.exit(2); }
const tag = options.platform;
const token = randomUUID();
const container = 'coral-install-' + tag + '-' + token.slice(0, 8);
const ownerLabel = 'io.coral.install-test';
const dockerCommand = process.platform === 'win32' ? 'docker.exe' : 'docker';
const systemRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = join(resolve(options.output), tag + '-' + token.slice(0, 8));
const report = { container, started: new Date().toISOString(), platform: tag, environment: 'Docker systemd PID1, private cgroup namespace, network=none; shared host kernel, container restart is not a VM/kernel reboot', checks: [], commands: [], status: 'running' };
const reportPath = join(root, 'report.json'), logPath = join(root, 'report.log');
let interrupted = false;
process.once('SIGINT', () => { interrupted = true; });
process.once('SIGTERM', () => { interrupted = true; });
let log = '';
async function save() { await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n'); await writeFile(logPath, log); }
function docker(args, { input, allowFailure = false, timeout = 60000 } = {}) {
  if (interrupted && !allowFailure) throw new Error('Installation test interrupted');
  const result = spawnSync(dockerCommand, args, { encoding: 'utf8', input, timeout, maxBuffer: 8 * 1024 * 1024 });
  const output = (result.stdout || '') + (result.stderr || '');
  report.commands.push({ args, status: result.status, output: output.slice(0, 12000), error: result.error?.message });
  log += '\n$ docker ' + args.map(x => JSON.stringify(x)).join(' ') + '\n' + output;
  if (!allowFailure && (result.status !== 0 || result.error)) throw new Error(`docker ${args.join(' ')} failed: ${output || result.error}`);
  return { ...result, output };
}
function cleanup() {
  const found = docker(['inspect', container], { allowFailure: true });
  if (found.status !== 0) {
    if (!found.output.includes('No such')) throw new Error('Cannot verify container cleanup: ' + found.output);
    return { removed: false, reason: 'Container was not created' };
  }
  const owned = JSON.parse(found.stdout)[0];
  assert.equal(owned.Config.Labels?.[ownerLabel], token, 'Refusing to remove a container without this run ownership label');
  assert.equal(owned.Name, '/' + container);
  const removed = docker(['rm', '--force', container], { allowFailure: true });
  assert.equal(removed.status, 0, removed.output);
  return { removed: true, container };
}
function tarFiles(compressed) {
  const bytes = gunzipSync(compressed), files = new Map();
  for (let at = 0; bytes[at];) {
    const header = bytes.subarray(at, at + 512);
    const name = header.subarray(0, 100).toString().replace(/\0.*$/, '').replace(/^\.\//, '');
    const size = parseInt(header.subarray(124, 136).toString(), 8);
    assert.ok(header.length === 512 && Number.isSafeInteger(size) && size >= 0 && at + 512 + size <= bytes.length, 'Invalid tar member');
    files.set(name, bytes.subarray(at + 512, at + 512 + size));
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}
function debData(bytes) {
  assert.equal(bytes.subarray(0, 8).toString(), '!<arch>\n', 'Invalid DEB archive');
  for (let at = 8; at < bytes.length;) {
    const header = bytes.subarray(at, at + 60).toString();
    const size = Number(header.substring(48, 58).trim());
    assert.ok(Number.isSafeInteger(size) && size >= 0 && at + 60 + size <= bytes.length, 'Invalid DEB member');
    if (header.substring(0, 16).trim().replace(/\/$/, '') === 'data.tar.gz') return tarFiles(bytes.subarray(at + 60, at + 60 + size));
    at += 60 + size + size % 2;
  }
  throw new Error('DEB data.tar.gz is missing');
}
const exec = (args, options) => docker(['exec', container, ...args], options);
const shell = script => docker(['exec', '-i', container, '/bin/sh', '-s'], { input: 'set -eu\n' + script });
const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
async function check(name, fn) { const detail = await fn(); report.checks.push({ name, passed: true, detail }); await save(); console.log(`${tag}: ${name}`); }
async function waitReady() {
  for (let i = 0; i < 100; i++) {
    const result = exec(['curl', '--silent', '--fail', '--noproxy', '*', '--max-time', '1', 'http://127.0.0.1:8300/'], { allowFailure: true, timeout: 3000 });
    if (result.status === 0) return;
    await sleep(100);
  }
  throw new Error(exec(['journalctl', '-u', 'coral', '--no-pager', '-n', '80'], { allowFailure: true }).output);
}
function request(path, { fields, json, method, headers = [], base = 'http://127.0.0.1:8300' } = {}) {
  const args = ['curl', '--silent', '--show-error', '--include', '--noproxy', '*', '--max-time', '15'];
  for (const header of headers) args.push('-H', header);
  if (json !== undefined) args.push('-H', 'Content-Type: application/json', '--data-binary', JSON.stringify(json));
  if (fields) for (const [name, value] of Object.entries(fields)) args.push('--data-urlencode', name + '=' + value);
  if (method) args.push('-X', method);
  args.push(base + path);
  const raw = exec(args).stdout;
  const at = raw.indexOf('\r\n\r\n');
  assert.ok(at >= 0, raw);
  const head = raw.slice(0, at), body = raw.slice(at + 4);
  return { status: Number(/^HTTP\/\S+ (\d+)/.exec(head)?.[1]), head, body, json: () => JSON.parse(body) };
}
let rpcID = 0, protocol = '2025-06-18';
function rpc(method, params) {
  const response = request('/mcp', { json: { jsonrpc: '2.0', id: ++rpcID, method, params }, headers: ['Accept: application/json, text/event-stream', 'MCP-Protocol-Version: ' + protocol] });
  assert.equal(response.status, 200, response.body);
  const value = response.json(); assert.ok(!value.error, response.body); return value.result;
}
function tool(name, args = {}) {
  let result = rpc('tools/call', { name, arguments: args });
  if (['create_document', 'update_document', 'create_language_version'].includes(name) && result.structuredContent?.saved === false) {
    assert.ok(result.isError, JSON.stringify(result));
    const checks = Object.fromEntries(['scope_and_counting', 'vocabulary_and_meaning', 'grammar_and_voice', 'instructions_and_conditions', 'clarity_and_consistency']
      .map(check => [check, { status: 'pass', reason: 'The fixture defines the source, expected text, and action. The text retains these facts.' }]));
    result = rpc('tools/call', { name, arguments: { ...args, ci_review: { content_sha256: createHash('sha256').update(args.content).digest('hex'), checks } } });
  }
  assert.ok(!result.isError, JSON.stringify(result));
  return result.structuredContent;
}
const query = fields => new URLSearchParams(fields).toString();
let stableUID, stableConfig, stableManifest;
let mainURI, version, baselineVersion;

try {
  await mkdir(root, { recursive: true });
  await save();
  await check('create isolated offline systemd server', async () => {
    report.dockerVersion = docker(['version', '--format', '{{.Server.Version}}']).stdout.trim();
    const image = `coral-install-test:${tag}`;
    if (docker(['image', 'inspect', image], { allowFailure: true }).status !== 0) {
      throw new Error(`Build the test image from ${systemRoot}: docker build -f tests/install/Dockerfile.linux --build-arg BASE=${platforms[tag]} -t ${image} .`);
    }
    const existing = docker(['inspect', container], { allowFailure: true });
    if (existing.status === 0) throw new Error('Fixture already exists; use a fresh explicitly named container');
    docker(['run', '--detach', '--name', container, '--pull=never', '--label', ownerLabel + '=' + token, '--network', 'none', '--privileged', '--cgroupns=private', '--security-opt', 'label=disable', '--tmpfs', '/run', '--tmpfs', '/run/lock', `coral-install-test:${tag}`]);
    for (let i = 0; i < 100; i++) {
      if (exec(['test', '-d', '/run/systemd/system'], { allowFailure: true }).status === 0) break;
      await sleep(100);
    }
    assert.equal(exec(['cat', '/proc/1/comm']).stdout.trim(), 'systemd');
    const inspection = JSON.parse(docker(['inspect', container]).stdout)[0];
    assert.equal(inspection.HostConfig.NetworkMode, 'none');
    report.imageID = inspection.Image;
    shell('if [ -e /usr/sbin/policy-rc.d ]; then mv /usr/sbin/policy-rc.d /usr/sbin/policy-rc.d.fixture-disabled; fi\n');
    const tools = exec(['sh', '-c', 'for tool in node npm go rustc cargo git; do if command -v "$tool"; then exit 1; fi; done']).stdout;
    report.os = exec(['cat', '/etc/os-release']).stdout;
    report.kernel = exec(['uname', '-a']).stdout.trim();
    return { baselineTools: tools || 'No Node/npm/Go/Rust/Git', image: inspection.Config.Image, network: 'none', pid1: 'systemd' };
  });
  const oldPayload = join(root, 'baseline-payload');
  await mkdir(oldPayload, { recursive: true });
  const baselineBytes = await readFile(resolve(options['baseline-archive']));
  for (const [name, bytes] of tarFiles(baselineBytes)) {
    const base = name.split('/').at(-1);
    if (['coral', 'BUILD.json', 'LICENSE'].includes(base)) await writeFile(join(oldPayload, base), bytes);
  }
  const baselineBuild = JSON.parse(await readFile(join(oldPayload, 'BUILD.json'), 'utf8'));
  baselineVersion = baselineBuild.version;
  assert.equal(baselineBuild.target, 'linux-amd64');
  const packagePath = resolve(options.package), packageBytes = await readFile(packagePath);
  const packageBuild = JSON.parse(debData(packageBytes).get('usr/share/doc/coral/BUILD.json').toString());
  version = packageBuild.version;
  assert.match(version, /^\d+\.\d+\.\d+$/); assert.match(baselineVersion, /^\d+\.\d+\.\d+$/);
  assert.ok(version.localeCompare(baselineVersion, 'en', { numeric: true }) > 0, 'Baseline archive must be an older version');
  report.packagePath = packagePath; report.packageBuild = packageBuild;
  report.packageSHA256 = createHash('sha256').update(packageBytes).digest('hex');
  report.baseline = { path: resolve(options['baseline-archive']), version: baselineVersion, sha256: createHash('sha256').update(baselineBytes).digest('hex'), purpose: 'Older released portable binary repackaged with current maintainer scripts as an upgrade fixture; not a previously published DEB' };
  await writeFile(join(oldPayload, 'THIRD_PARTY_NOTICES.txt'), report.baseline.purpose + '\n');
  const oldDeb = await buildDeb({ payload: oldPayload, output: root, version: baselineVersion, epoch: baselineBuild.source_date_epoch ?? 0 });
  const installedSnapshot = join(root, 'installed-package.deb');
  await writeFile(installedSnapshot, packageBytes);
  exec(['mkdir', '-p', '/opt/coral-fixtures']);
  docker(['cp', oldDeb, container + ':/opt/coral-fixtures/baseline.deb']);
  docker(['cp', installedSnapshot, container + ':/opt/coral-fixtures/current.deb']);
  const install = fixture => exec(['dpkg', '--force-confold', '-i', `/opt/coral-fixtures/${fixture}.deb`]);
  const assertState = (active, enabled) => {
    assert.equal(exec(['systemctl', 'is-active', 'coral'], { allowFailure: true }).stdout.trim(), active);
    assert.equal(exec(['systemctl', 'is-enabled', 'coral'], { allowFailure: true }).stdout.trim(), enabled);
  };
  await check(`fresh offline install enables and starts the ${baselineVersion} upgrade fixture`, async () => {
    install('baseline'); await waitReady(); assertState('active', 'enabled');
    assert.ok(exec(['coral', '--version']).stdout.includes(`coral ${baselineVersion} (Go)`));
    stableUID = exec(['id', '-u', 'coral']).stdout.trim(); assert.notEqual(stableUID, '0');
    assert.equal(exec(['stat', '-c', '%a:%U:%G', '/var/lib/coral']).stdout.trim(), '700:coral:coral');
    assert.equal(exec(['stat', '-c', '%a:%U:%G', '/etc/coral/config.yaml']).stdout.trim(), '640:root:coral');
    return { uid: stableUID, service: 'active/enabled', upgradeFixture: report.baseline.purpose };
  });
  await check('native HTTP create/edit/search, backups, trash and restoration without Git', async () => {
    const created = request('/new', { fields: { vault: 'default', title: 'Offline Installation', content: '# Offline installation\n\nOriginal offline fixture content.' }, headers: ['Accept: application/json'] });
    assert.equal(created.status, 200, created.body); mainURI = created.json().uri;
    const before = request('/api/document?' + query({ uri: mainURI })).json();
    const edited = request('/edit', { fields: { uri: mainURI, version: before.version, content: '# Offline installation\n\nUpdated offline fixture content.' }, headers: ['Accept: application/json'] });
    assert.equal(edited.status, 200, edited.body);
    const after = request('/api/document?' + query({ uri: mainURI })).json();
    const stale = request('/edit', { fields: { uri: mainURI, version: before.version, content: '# Stale overwrite' }, headers: ['Accept: application/json'] });
    assert.equal(stale.status, 409, stale.body);
    assert.ok(request('/api/search?' + query({ q: 'Updated offline fixture' })).json().results.some(result => result.uri === mainURI));
    assert.ok(exec(['find', '/var/lib/coral/obsdian/default/.coral-backups', '-type', 'f']).stdout.trim());
    const initialized = rpc('initialize', { protocolVersion: protocol, capabilities: {}, clientInfo: { name: 'offline-package-fixture', version: '1.0.0' } });
    protocol = initialized.protocolVersion;
    const read = tool('read_document', { uri: mainURI }); assert.match(JSON.stringify(read), /Updated offline fixture/);
    tool('delete_document', { uri: mainURI, version: after.version });
    const trash = tool('list_trash', { vault_id: 'default' }); assert.equal(trash.items.length, 1);
    tool('restore_trash', { vault_id: 'default', entry_id: trash.items[0].id, version: trash.items[0].version });
    assert.match(request('/api/document?' + query({ uri: mainURI })).body, /Updated offline fixture/);
    const trashed = tool('create_document', { vault_id: 'default', title: 'Keep in trash', filename: 'kept-trash.md', content: '# Retained trash' });
    tool('delete_document', { uri: trashed.uri, version: trashed.version });
    return { nativeForms: 'create/edit', staleVersion: 409, search: true, backups: true, trashRestore: true, retainedTrash: true, httpMCP: initialized.serverInfo };
  });
  await check('stdio MCP uses installed wrapper with protocol-only stdout', async () => {
    const transport = new StdioClientTransport({ command: dockerCommand, args: ['exec', '-i', '--user', 'coral', container, 'coral', '--stdio'], stderr: 'pipe' });
    const client = new Client({ name: 'offline-stdio-fixture', version: '1.0.0' });
    try {
      await client.connect(transport);
      const result = await client.callTool({ name: 'list_vaults', arguments: {} });
      assert.ok(!result.isError); assert.match(JSON.stringify(result), /default/);
      return { toolCount: (await client.listTools()).tools.length, listVaults: true };
    } finally { await client.close(); }
  });
  await check(`custom config and external vault permissions survive ${baselineVersion} to ${version} upgrade`, async () => {
    shell('install -d -m 0755 -o coral -g coral /srv/coral-external\ncat > /etc/coral/config.yaml <<\'EOF\'\nserver:\n  host: "0.0.0.0"\n  port: 8300\ndata_dir: "/var/lib/coral"\nsearch:\n  results_per_page: 13\nvaults:\n  external:\n    name: "External fixture"\n    path: "/srv/coral-external"\nEOF\nchgrp coral /etc/coral/config.yaml\nchmod 0640 /etc/coral/config.yaml\nsystemctl restart coral\n');
    await waitReady();
    const external = tool('create_document', { vault_id: 'external', title: 'External readable', filename: 'external.md', content: '# Outside default data\n\nExternal path remains writable.' });
    assert.match(tool('read_document', { uri: external.uri }).content, /External path/);
    stableConfig = exec(['cat', '/etc/coral/config.yaml']).stdout;
    install('current'); await waitReady(); assertState('active', 'enabled');
    assert.ok(exec(['coral', '--version']).stdout.includes(`coral ${version} (Rust)`));
    assert.equal(exec(['cat', '/etc/coral/config.yaml']).stdout, stableConfig);
    assert.match(tool('read_document', { uri: external.uri }).content, /External path/);
    const retained = tool('list_trash', { vault_id: 'default' }).items;
    assert.equal(retained.length, 1);
    tool('restore_trash', { vault_id: 'default', entry_id: retained[0].id, version: retained[0].version });
    const restoredURI = retained[0].uri;
    const restored = tool('read_document', { uri: restoredURI });
    assert.match(restored.content, /Retained trash/);
    tool('delete_document', { uri: restoredURI, version: restored.version });
    stableManifest = shell('find /var/lib/coral -type f ! -name "*.lock" -exec sha256sum {} + | sort\n').stdout;
    return { version, configPreserved: true, externalVaultReadWrite: true, priorGoTrashRestored: true };
  });
  await check('print-urls uses configured port without creating data or starting another instance', async () => {
    shell('cat > /opt/coral-fixtures/readonly.yaml <<\'EOF\'\nserver:\n  host: "0.0.0.0"\n  port: 8427\ndata_dir: "/var/lib/coral-readonly-never-created"\nvaults: {}\nEOF\n');
    const output = exec(['coral', '--config', '/opt/coral-fixtures/readonly.yaml', '--print-urls']).stdout;
    assert.match(output, /http:\/\/127\.0\.0\.1:8427/);
    assert.ok(!output.includes('0.0.0.0') && !output.includes('[::]'));
    assert.notEqual(exec(['test', '-e', '/var/lib/coral-readonly-never-created'], { allowFailure: true }).status, 0);
    assertState('active', 'enabled');
    return { output, dataDirectoryAbsent: true, existingInstanceStillActive: true };
  });
  await check('editing shared external 0644 note keeps it readable to a different local user', async () => {
    shell('useradd --system --no-create-home --shell /usr/sbin/nologin coral-fixture-reader\nprintf "# Shared external note\\n\\nBefore edit.\\n" > /srv/coral-external/shared-readable.md\nchmod 0644 /srv/coral-external/shared-readable.md\n');
    const sharedURI = 'coral://vault/external/shared-readable.md';
    docker(['exec', '--user', 'coral-fixture-reader', container, 'cat', '/srv/coral-external/shared-readable.md']);
    const before = tool('read_document', { uri: sharedURI });
    tool('update_document', { uri: sharedURI, version: before.version, content: '# Shared external note\n\nAfter Coral edit.' });
    assert.equal(exec(['stat', '-c', '%a', '/srv/coral-external/shared-readable.md']).stdout.trim(), '644');
    assert.match(docker(['exec', '--user', 'coral-fixture-reader', container, 'cat', '/srv/coral-external/shared-readable.md']).stdout, /After Coral edit/);
    return { mode: '0644', independentLocalReader: true };
  });
  for (const state of ['stopped', 'disabled', 'masked']) await check(`${state} service state survives version upgrades`, async () => {
    exec(['systemctl', 'stop', 'coral']);
    if (state === 'disabled') exec(['systemctl', 'disable', 'coral']);
    if (state === 'masked') exec(['systemctl', 'mask', 'coral']);
    const enabled = state === 'stopped' ? 'enabled' : state;
    install('baseline'); assertState('inactive', enabled);
    install('current'); assertState('inactive', enabled);
    assert.equal(exec(['cat', '/etc/coral/config.yaml']).stdout, stableConfig);
    assert.equal(exec(['id', '-u', 'coral']).stdout.trim(), stableUID);
    return { expected: enabled, active: false };
  });
  await check('enabled service starts after offline systemd container restart', async () => {
    exec(['systemctl', 'unmask', 'coral']); exec(['systemctl', 'enable', '--now', 'coral']); await waitReady();
    docker(['restart', container], { timeout: 60000 }); await waitReady(); assertState('active', 'enabled');
    assert.match(request('/api/document?' + query({ uri: mainURI })).body, /Updated offline fixture/);
    assert.equal(exec(['id', '-u', 'coral']).stdout.trim(), stableUID);
    return { restart: 'systemd PID1 container restart, not a kernel/VM reboot', dataPreserved: true };
  });
  await check('remove and reinstall retain config, notes, backups, trash and UID', async () => {
    exec(['dpkg', '-r', 'coral']);
    assert.equal(exec(['cat', '/etc/coral/config.yaml']).stdout, stableConfig);
    assert.equal(shell('find /var/lib/coral -type f ! -name "*.lock" -exec sha256sum {} + | sort\n').stdout, stableManifest);
    assert.equal(exec(['id', '-u', 'coral']).stdout.trim(), stableUID);
    assert.notEqual(exec(['test', '-e', '/usr/lib/coral/coral'], { allowFailure: true }).status, 0);
    install('current');
    const reinstalledState = exec(['systemctl', 'is-active', 'coral'], { allowFailure: true }).stdout.trim();
    exec(['systemctl', 'start', 'coral']); await waitReady();
    assert.match(tool('read_document', { uri: mainURI }).content, /Updated offline fixture/);
    assert.equal(tool('list_trash', { vault_id: 'default' }).items.length, 1);
    return { bytePreservation: true, reinstalledState, explicitStartForVerification: true };
  });
  await check('purge retains data and account, then fresh reinstall reuses content', async () => {
    exec(['dpkg', '-P', 'coral']);
    assert.notEqual(exec(['test', '-e', '/etc/coral/config.yaml'], { allowFailure: true }).status, 0);
    assert.equal(shell('find /var/lib/coral -type f ! -name "*.lock" -exec sha256sum {} + | sort\n').stdout, stableManifest);
    assert.equal(exec(['id', '-u', 'coral']).stdout.trim(), stableUID);
    install('current'); await waitReady(); assertState('active', 'enabled');
    assert.match(tool('read_document', { uri: mainURI }).content, /Updated offline fixture/);
    assert.equal(tool('list_trash', { vault_id: 'default' }).items.length, 1);
    return { conffileRemoved: true, dataPreserved: true, uidPreserved: true, freshDefaultsRecreated: true };
  });
  await check(`installed ${version} stdio MCP reports correct version and reads retained content`, async () => {
    const transport = new StdioClientTransport({ command: dockerCommand, args: ['exec', '-i', '--user', 'coral', container, 'coral', '--stdio'], stderr: 'pipe' });
    const client = new Client({ name: 'offline-stdio-current-fixture', version: '1.0.0' });
    try {
      await client.connect(transport);
      assert.equal(client.getServerVersion().version, version);
      const result = await client.callTool({ name: 'read_document', arguments: { uri: mainURI } });
      assert.ok(!result.isError); assert.match(JSON.stringify(result), /Updated offline fixture/);
      return { version: client.getServerVersion(), retainedContent: true };
    } finally { await client.close(); }
  });
  await check('direct non-loopback HTTP address supports native writes and MCP', async () => {
    exec(['ip', 'address', 'add', '10.200.1.2/32', 'dev', 'lo']);
    const base = 'http://10.200.1.2:8300';
    const created = request('/new', { base, fields: { title: 'Direct intranet IP', content: '# Direct IP\n\nOffline non-loopback request.' }, headers: ['Accept: application/json', 'Origin: ' + base] });
    assert.equal(created.status, 200, created.body);
    const response = request('/mcp', { base, json: { jsonrpc: '2.0', id: 9000, method: 'initialize', params: { protocolVersion: protocol, capabilities: {}, clientInfo: { name: 'direct-IP-fixture', version: '1.0.0' } } }, headers: ['Accept: application/json, text/event-stream', 'Origin: ' + base] });
    assert.equal(response.status, 200, response.body);
    assert.equal(response.json().result.serverInfo.version, version);
    return { address: base, network: 'still none; extra test IP assigned locally to loopback', nativeWrite: true, httpMCP: true };
  });
  report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.error = { message: error.message, stack: error.stack };
  try { report.journal = exec(['journalctl', '-u', 'coral', '--no-pager', '-n', '100'], { allowFailure: true }).output; } catch {}
  console.error(error); process.exitCode = 1;
} finally {
  try { report.cleanup = cleanup(); }
  catch (error) { report.cleanupError = error.message; report.status = 'failed'; process.exitCode = 1; }
  if (interrupted) { report.status = 'interrupted'; process.exitCode = 130; }
  report.finished = new Date().toISOString(); await save();
  console.log('Installation report: ' + reportPath);
}
