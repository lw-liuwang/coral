import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { buildDeb } from '../scripts/package-deb.mjs';
import { tarGz } from '../scripts/archives.mjs';

function arMembers(bytes: Buffer) {
  assert.equal(bytes.subarray(0, 8).toString(), '!<arch>\n');
  const entries = new Map<string, Buffer>();
  for (let at = 8; at < bytes.length;) {
    const header = bytes.subarray(at, at + 60).toString();
    assert.equal(header.substring(58), '`\n');
    const length = Number(header.substring(48, 58).trim());
    assert.ok(Number.isSafeInteger(length) && length >= 0);
    entries.set(header.substring(0, 16).trim().replace(/\/$/, ''), bytes.subarray(at + 60, at + 60 + length));
    at += 60 + length + length % 2;
  }
  return entries;
}

function tarMembers(compressed: Buffer) {
  const bytes = gunzipSync(compressed);
  const entries = new Map<string, { bytes: Buffer; mode: number; uid: number; gid: number; type: string }>();
  for (let at = 0; bytes[at];) {
    const header = bytes.subarray(at, at + 512);
    const field = (start: number, width: number) => header.subarray(start, start + width).toString().replace(/\0.*$/, '');
    const length = parseInt(field(124, 12), 8);
    entries.set(field(0, 100), { bytes: bytes.subarray(at + 512, at + 512 + length), mode: parseInt(field(100, 8), 8),
      uid: parseInt(field(108, 8), 8), gid: parseInt(field(116, 8), 8), type: field(156, 1) });
    at += 512 + Math.ceil(length / 512) * 512;
  }
  return entries;
}

async function fixture(run: (root: string, payload: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'coral-deb-test-'));
  const payload = join(root, 'payload');
  try {
    await mkdir(payload);
    const elf = Buffer.alloc(64);
    elf.write('\x7fELF'); elf[4] = 2; elf[5] = 1; elf.writeUInt16LE(62, 18);
    await writeFile(join(payload, 'coral'), elf);
    await writeFile(join(payload, 'BUILD.json'), JSON.stringify({ version: '3.2.0', target: 'linux-amd64' }));
    await writeFile(join(payload, 'LICENSE'), 'license fixture');
    await writeFile(join(payload, 'THIRD_PARTY_NOTICES.txt'), 'third-party fixture');
    await writeFile(join(payload, 'real-notes.md'), 'must never be packaged');
    await run(root, payload);
  } finally { await rm(root, { recursive: true, force: true }); }
}

test('Debian package carries offline program, config and executable lifecycle scripts without private payload files', async () => {
  await fixture(async (root, payload) => {
    const file = await buildDeb({ payload, output: join(root, 'out'), version: '3.2.0', epoch: 1730000000 });
    const members = arMembers(await readFile(file));
    assert.deepEqual([...members.keys()], ['debian-binary', 'control.tar.gz', 'data.tar.gz']);
    assert.equal(members.get('debian-binary')!.toString(), '2.0\n');
    const control = tarMembers(members.get('control.tar.gz')!);
    assert.match(control.get('./control')!.bytes.toString(), /^Architecture: amd64$/m);
    assert.match(control.get('./control')!.bytes.toString(), /^Depends: adduser, init-system-helpers \(>= 1\.52\), systemd-sysv$/m);
    assert.equal(control.get('./conffiles')!.bytes.toString(), '/etc/coral/config.yaml\n');
    assert.match(control.get('./md5sums')!.bytes.toString(), /^[a-f0-9]{32}  usr\/lib\/coral\/coral$/m);
    assert.ok(!control.get('./md5sums')!.bytes.toString().includes('etc/coral/config.yaml'));
    for (const name of ['preinst', 'postinst', 'prerm', 'postrm']) {
      const script = control.get('./' + name)!;
      assert.equal(script.mode, 0o755);
      assert.ok(script.bytes.toString().startsWith('#!/bin/sh\n'));
      assert.ok(!script.bytes.includes(13));
    }
    const data = tarMembers(members.get('data.tar.gz')!);
    assert.equal(data.get('./usr/lib/coral/coral')!.mode, 0o755);
    assert.equal(data.get('./usr/bin/coral')!.mode, 0o755);
    assert.equal(data.get('./etc/coral/config.yaml')!.mode, 0o640);
    assert.match(data.get('./etc/coral/config.yaml')!.bytes.toString(), /host: "0\.0\.0\.0"/);
    assert.equal(data.get('./usr/share/doc/coral/THIRD_PARTY_NOTICES.txt')!.bytes.toString(), 'third-party fixture');
    assert.ok([...data.keys()].every(name => !name.includes('real-notes')));
    assert.ok([...data.values()].every(file => file.uid === 0 && file.gid === 0));
  });
});

test('Debian package bytes reproduce independently of output path and local file timestamps', async () => {
  await fixture(async (root, payload) => {
    const options = { payload, version: '3.2.0', epoch: 1730000000 };
    const a = await buildDeb({ ...options, output: join(root, 'a') });
    const b = await buildDeb({ ...options, output: join(root, 'b') });
    assert.deepEqual(await readFile(a), await readFile(b));
  });
});

test('Debian packaging rejects a wrong architecture, dynamic linker and mismatched source metadata', async () => {
  await fixture(async (root, payload) => {
    const options = { payload, output: join(root, 'out'), version: '3.2.0', epoch: 1730000000 };
    const elf = await readFile(join(payload, 'coral'));
    elf.writeUInt16LE(183, 18);
    await writeFile(join(payload, 'coral'), elf);
    await assert.rejects(buildDeb(options), /amd64 ELF/);
    elf.writeUInt16LE(62, 18);
    const dynamic = Buffer.concat([elf, Buffer.alloc(56)]);
    dynamic.writeBigUInt64LE(64n, 32); dynamic.writeUInt16LE(56, 54); dynamic.writeUInt16LE(1, 56); dynamic.writeUInt32LE(3, 64);
    await writeFile(join(payload, 'coral'), dynamic);
    await assert.rejects(buildDeb(options), /dynamic linker/);
    await writeFile(join(payload, 'coral'), elf);
    await writeFile(join(payload, 'BUILD.json'), JSON.stringify({ version: '3.1.0', target: 'linux-amd64' }));
    await assert.rejects(buildDeb(options), /metadata/);
  });
});

test('shared archive builder rejects traversal and duplicate paths', () => {
  const file = { name: '../notes.md', bytes: Buffer.from('private'), mode: 0o644 };
  assert.throws(() => tarGz([file], 1730000000), /Unsafe/);
  assert.throws(() => tarGz([{ ...file, name: 'notes.md' }, { ...file, name: 'notes.md' }], 1730000000), /duplicate/);
});
