import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { tarGz } from '../scripts/archives.mjs';
import { buildDeb } from '../scripts/package-deb.mjs';

const random = (seed: number) => (bound: number) => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed % bound;
};

interface Member { name: string; bytes: Buffer; mode: number; epoch: number; type: string }

// Decode the ustar wire format independently, checking its checksum, padding,
// ownership fields and terminator rather than trusting the archive writer.
function parseTar(compressed: Buffer): Member[] {
  const bytes = gunzipSync(compressed), members: Member[] = [];
  assert.equal(bytes.length % 512, 0);
  for (let at = 0; ; ) {
    assert.ok(at + 512 <= bytes.length, 'missing tar terminator');
    const header = bytes.subarray(at, at + 512);
    if (header.every(byte => byte === 0)) {
      assert.ok(bytes.length - at >= 1024, 'tar requires two zero blocks');
      assert.ok(bytes.subarray(at).every(byte => byte === 0));
      return members;
    }
    const string = (start: number, width: number) => header.subarray(start, start + width).toString('utf8').split('\0', 1)[0];
    const octal = (start: number, width: number) => {
      const value = string(start, width).trim();
      assert.match(value, /^[0-7]+$/);
      return parseInt(value, 8);
    };
    let checksum = 0;
    for (let index = 0; index < 512; index++) checksum += index >= 148 && index < 156 ? 32 : header[index];
    assert.equal(octal(148, 8), checksum, 'tar header checksum mismatch');
    assert.equal(string(257, 6), 'ustar');
    assert.equal(string(263, 2), '00');
    assert.equal(octal(108, 8), 0);
    assert.equal(octal(116, 8), 0);
    const length = octal(124, 12), end = at + 512 + length;
    assert.ok(Number.isSafeInteger(length) && length >= 0 && end <= bytes.length, 'tar member exceeds archive');
    const next = Math.ceil(end / 512) * 512;
    assert.ok(bytes.subarray(end, next).every(byte => byte === 0), 'tar padding contains data');
    members.push({ name: string(0, 100), bytes: bytes.subarray(at + 512, end), mode: octal(100, 8), epoch: octal(136, 12), type: string(156, 1) });
    at = next;
  }
}

function parseAr(bytes: Buffer, epoch: number) {
  assert.equal(bytes.subarray(0, 8).toString(), '!<arch>\n');
  const members = new Map<string, Buffer>();
  let at = 8;
  while (at < bytes.length) {
    assert.ok(at + 60 <= bytes.length);
    const header = bytes.subarray(at, at + 60).toString('ascii');
    assert.equal(header.slice(58), '`\n');
    assert.equal(Number(header.slice(16, 28).trim()), epoch);
    assert.equal(Number(header.slice(28, 34).trim()), 0);
    assert.equal(Number(header.slice(34, 40).trim()), 0);
    assert.equal(parseInt(header.slice(40, 48).trim(), 8), 0o100644);
    const length = Number(header.slice(48, 58).trim()), name = header.slice(0, 16).trim().replace(/\/$/, '');
    assert.ok(Number.isSafeInteger(length) && length >= 0 && at + 60 + length <= bytes.length);
    assert.ok(!members.has(name), 'duplicate ar member');
    members.set(name, bytes.subarray(at + 60, at + 60 + length));
    at += 60 + length;
    if (length % 2) assert.equal(bytes[at++], 10);
  }
  assert.equal(at, bytes.length);
  return members;
}

test('generated tar archives preserve member bytes, modes and timestamps across block boundaries', () => {
  const boundaries = [0, 1, 2, 511, 512, 513, 1023, 1024, 1025, 4095, 4096];
  const modes = [0, 0o600, 0o640, 0o644, 0o755, 0o777];
  for (let seed = 1; seed <= 64; seed++) {
    const next = random(seed), epoch = [0, 1, 0x7fffffff, 0x80000000, 0xffffffff, next(0x100000000)][seed % 6];
    const files = Array.from({ length: seed % 9 }, (_, index) => {
      const length = boundaries[(seed + index) % boundaries.length];
      const name = index === 0 && seed % 3 === 0 ? 'a'.repeat(100)
        : index === 0 && seed % 3 === 1 ? '中'.repeat(33) + 'a' : `root-${seed}/note-${index}-中文😀.md`;
      return Object.freeze({ name, bytes: Buffer.from(Array.from({ length }, () => next(256))), mode: modes[next(modes.length)] });
    });
    const before = files.map(file => ({ ...file, bytes: Buffer.from(file.bytes) }));
    Object.freeze(files);
    const archive = tarGz(files, epoch);
    assert.deepEqual(parseTar(archive), before.map(file => ({ ...file, epoch, type: '0' })), `tar roundtrip seed=${seed}`);
    assert.deepEqual(tarGz(before, epoch), archive, `nondeterministic tar seed=${seed}`);
    assert.deepEqual(files, before, `tar mutated inputs seed=${seed}`);
  }
});

test('generated archive guards reject unsafe and duplicate member names and invalid timestamps', () => {
  for (let seed = 1; seed <= 64; seed++) {
    const name = `notes-${seed}/中文-${seed}.md`, bytes = Buffer.from(`private-${seed}`), mode = 0o644;
    for (const unsafe of ['', '/' + name, '\\' + name, `dir\\${name}`, `../${name}`, `dir/../${name}`, name + '\0suffix']) {
      assert.throws(() => tarGz([{ name: unsafe, bytes, mode }], seed), /Unsafe/, `unsafe path seed=${seed}, path=${JSON.stringify(unsafe)}`);
    }
    assert.throws(() => tarGz([{ name, bytes, mode }, { name, bytes: Buffer.from('replacement'), mode: 0o755 }], seed), /duplicate/, `duplicate seed=${seed}`);
    assert.throws(() => tarGz([{ name: '中'.repeat(34), bytes, mode }], seed), /filename/, `UTF8 name bound seed=${seed}`);
    assert.throws(() => tarGz([{ name, bytes: new Uint8Array(bytes), mode }], seed), /Buffer/);
    for (const epoch of [-seed, 0xffffffff + seed, seed + 0.5, NaN, Infinity, -Infinity]) {
      assert.throws(() => tarGz([{ name, bytes, mode }], epoch), /timestamp/, `invalid timestamp seed=${seed}`);
    }
  }
});

function elfFixture(seed: number) {
  const next = random(seed), count = seed % 4 + 1;
  const binary = Buffer.alloc(64 + count * 56 + seed % 17);
  binary.write('\x7fELF'); binary[4] = 2; binary[5] = 1; binary[6] = 1;
  binary.writeUInt16LE(2, 16); binary.writeUInt16LE(62, 18); binary.writeUInt32LE(1, 20);
  binary.writeBigUInt64LE(64n, 32); binary.writeUInt16LE(64, 52); binary.writeUInt16LE(56, 54); binary.writeUInt16LE(count, 56);
  for (let index = 0; index < count; index++) binary.writeUInt32LE([1, 4, 6, 7][next(4)], 64 + index * 56);
  return binary;
}

async function payloadFixture(seed: number, run: (root: string, payload: string, version: string, binary: Buffer) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'coral-archive-properties-')), payload = join(root, 'payload');
  try {
    await mkdir(payload);
    const version = `${seed % 13}.${seed % 17}.${seed % 19}`, binary = elfFixture(seed);
    for (const [name, bytes] of Object.entries({ coral: binary, 'BUILD.json': Buffer.from(JSON.stringify({ version, target: 'linux-amd64' })),
      LICENSE: Buffer.from(`license ${seed}`), 'THIRD_PARTY_NOTICES.txt': Buffer.from(`notices ${seed}`),
      'private-notes.md': Buffer.from(`private content ${seed}`), 'README.md': Buffer.from(`private README ${seed}`) })) {
      await writeFile(join(payload, name), bytes);
    }
    await mkdir(join(payload, '.coral-backups'));
    await writeFile(join(payload, '.coral-backups', 'old.md'), `backup ${seed}`);
    await run(root, payload, version, binary);
  } finally {
    assert.equal(dirname(resolve(root)), resolve(tmpdir()));
    assert.ok(basename(root).startsWith('coral-archive-properties-'));
    await rm(root, { recursive: true, force: true });
  }
}

test('generated Debian payloads package only the whitelist and reproduce after local timestamp changes', async () => {
  const expectedFiles = ['usr/lib/coral/coral', 'usr/bin/coral', 'etc/coral/config.yaml', 'usr/lib/systemd/system/coral.service',
    'usr/share/doc/coral/README.md', 'usr/share/doc/coral/LICENSE', 'usr/share/doc/coral/BUILD.json', 'usr/share/doc/coral/THIRD_PARTY_NOTICES.txt'];
  const expectedDirectories = ['etc/', 'etc/coral/', 'usr/', 'usr/bin/', 'usr/lib/', 'usr/lib/coral/',
    'usr/lib/systemd/', 'usr/lib/systemd/system/', 'usr/share/', 'usr/share/doc/', 'usr/share/doc/coral/'];
  for (let seed = 1; seed <= 8; seed++) {
    await payloadFixture(seed, async (root, payload, version, binary) => {
      const epoch = [0, 1730000000, 0xffffffff][seed % 3];
      const first = await buildDeb({ payload, output: join(root, 'first'), version, epoch });
      const bytes = await readFile(first), ar = parseAr(bytes, epoch);
      assert.deepEqual([...ar.keys()], ['debian-binary', 'control.tar.gz', 'data.tar.gz']);
      assert.equal(ar.get('debian-binary')!.toString(), '2.0\n');
      const control = new Map(parseTar(ar.get('control.tar.gz')!).map(member => [member.name, member]));
      const data = parseTar(ar.get('data.tar.gz')!);
      assert.ok(data.every(member => member.epoch === epoch));
      assert.deepEqual(data.map(member => member.name.substring(2)).sort(), [...expectedFiles, ...expectedDirectories].sort());
      assert.ok(data.every(member => member.type === '0' || member.type === '5'));
      const files = new Map(data.filter(member => member.type === '0').map(member => [member.name.substring(2), member]));
      assert.deepEqual([...files.keys()].sort(), expectedFiles.slice().sort(), `payload whitelist seed=${seed}`);
      assert.deepEqual([...control.keys()].sort(), ['./control', './conffiles', './md5sums', './preinst', './postinst', './prerm', './postrm'].sort());
      for (const [name, member] of control) {
        assert.equal(member.epoch, epoch);
        assert.equal(member.type, '0');
        assert.equal(member.mode, ['./preinst', './postinst', './prerm', './postrm'].includes(name) ? 0o755 : 0o644);
      }
      assert.deepEqual(files.get('usr/lib/coral/coral')!.bytes, binary);
      for (const member of data) {
        assert.equal(member.mode, member.type === '5' || ['usr/lib/coral/coral', 'usr/bin/coral'].includes(member.name.substring(2)) ? 0o755
          : member.name === './etc/coral/config.yaml' ? 0o640 : 0o644);
        if (member.type === '5') assert.equal(member.bytes.length, 0);
      }
      const description = control.get('./control')!.bytes.toString();
      assert.ok(description.split('\n').includes('Version: ' + version));
      assert.ok(description.split('\n').includes('Architecture: amd64'));
      const checksums = control.get('./md5sums')!.bytes.toString().trimEnd().split('\n').sort();
      const expectedChecksums = [...files].filter(([name]) => name !== 'etc/coral/config.yaml')
        .map(([name, member]) => createHash('md5').update(member.bytes).digest('hex') + '  ' + name).sort();
      assert.deepEqual(checksums, expectedChecksums);
      for (const name of ['LICENSE', 'BUILD.json', 'THIRD_PARTY_NOTICES.txt']) {
        assert.deepEqual(files.get('usr/share/doc/coral/' + name)!.bytes, await readFile(join(payload, name)));
      }
      for (const name of ['coral', 'LICENSE', 'BUILD.json', 'THIRD_PARTY_NOTICES.txt']) {
        await utimes(join(payload, name), seed * 1000, seed * 2000);
      }
      const second = await buildDeb({ payload, output: join(root, 'second'), version, epoch });
      assert.deepEqual(await readFile(second), bytes, `package determinism seed=${seed}`);
    });
  }
});

test('generated Debian architecture, program-header, metadata and version failures are rejected', async () => {
  for (let seed = 1; seed <= 12; seed++) {
    await payloadFixture(seed, async (root, payload, version, binary) => {
      const options = { payload, output: join(root, 'out'), version, epoch: 1730000000 };
      const invalid = [binary.subarray(0, seed % 64)];
      const machine = Buffer.from(binary); machine.writeUInt16LE([0, 3, 40, 183, 243, 65535][seed % 6], 18); invalid.push(machine);
      const width = Buffer.from(binary); width[4] = [0, 1, 3][seed % 3]; invalid.push(width);
      const endian = Buffer.from(binary); endian[5] = [0, 2, 3][seed % 3]; invalid.push(endian);
      for (const bytes of invalid) {
        await writeFile(join(payload, 'coral'), bytes);
        await assert.rejects(buildDeb(options), /amd64 ELF/, `architecture seed=${seed}`);
      }
      const dynamic = Buffer.from(binary); dynamic.writeUInt32LE(3, 64 + (seed % dynamic.readUInt16LE(56)) * 56);
      await writeFile(join(payload, 'coral'), dynamic);
      await assert.rejects(buildDeb(options), /dynamic linker/, `interpreter seed=${seed}`);
      const outside = Buffer.from(binary); outside.writeBigUInt64LE(9007199254740993n + BigInt(seed), 32);
      await writeFile(join(payload, 'coral'), outside);
      await assert.rejects(buildDeb(options), /program headers/, `header offset seed=${seed}`);
      const short = Buffer.from(binary); short.writeUInt16LE(seed % 56, 54);
      await writeFile(join(payload, 'coral'), short);
      await assert.rejects(buildDeb(options), /program headers/, `header width seed=${seed}`);
      await writeFile(join(payload, 'coral'), binary);
      for (const metadata of [{ version: version + '.1', target: 'linux-amd64' }, { version, target: ['linux-arm64', 'darwin-amd64', 'windows-amd64'][seed % 3] }]) {
        await writeFile(join(payload, 'BUILD.json'), JSON.stringify(metadata));
        await assert.rejects(buildDeb(options), /metadata/, `metadata seed=${seed}`);
      }
      for (const bad of ['', `v${version}`, version + '-beta', version + '\n', version + '\nArchitecture: arm64', '1..3']) {
        await writeFile(join(payload, 'BUILD.json'), JSON.stringify({ version: bad, target: 'linux-amd64' }));
        await assert.rejects(buildDeb({ ...options, version: bad }), /Debian version/, `version seed=${seed}, value=${JSON.stringify(bad)}`);
      }
    });
  }
});
