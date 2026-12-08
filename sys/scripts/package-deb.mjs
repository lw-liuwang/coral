import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tarGz } from './archives.mjs';

const packaging = resolve(dirname(fileURLToPath(import.meta.url)), '../packaging/linux');

function ar(files, epoch) {
  const blocks = [Buffer.from('!<arch>\n')];
  for (const file of files) {
    const header = `${(file.name + '/').padEnd(16)}${String(epoch).padEnd(12)}${'0'.padEnd(6)}${'0'.padEnd(6)}${'100644'.padEnd(8)}${String(file.bytes.length).padEnd(10)}\`\n`;
    if (Buffer.byteLength(header) !== 60) throw new Error('DEB member exceeds ar limits');
    blocks.push(Buffer.from(header), file.bytes);
    if (file.bytes.length % 2) blocks.push(Buffer.from('\n'));
  }
  return Buffer.concat(blocks);
}

function requireStaticAmd64(binary) {
  if (binary.length < 64 || binary.subarray(0, 4).toString('hex') !== '7f454c46'
    || binary[4] !== 2 || binary[5] !== 1 || binary.readUInt16LE(18) !== 62) {
    throw new Error('Debian payload must be a Linux amd64 ELF executable');
  }
  const offset = Number(binary.readBigUInt64LE(32));
  const size = binary.readUInt16LE(54), count = binary.readUInt16LE(56);
  if (!Number.isSafeInteger(offset) || (count && size < 56) || offset + size * count > binary.length) throw new Error('Invalid ELF program headers');
  for (let i = 0; i < count; i++) {
    if (binary.readUInt32LE(offset + i * size) === 3) throw new Error('Debian payload must not require a dynamic linker');
  }
}

export async function buildDeb({ payload, output, version, epoch }) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Debian version must be major.minor.patch');
  if (!Number.isSafeInteger(epoch) || epoch < 0 || epoch > 0xffffffff) throw new Error('Unsupported archive timestamp');
  const binary = await readFile(join(payload, 'coral'));
  requireStaticAmd64(binary);
  const metadata = JSON.parse(await readFile(join(payload, 'BUILD.json'), 'utf8'));
  if (metadata.version !== version || metadata.target !== 'linux-amd64') throw new Error('Debian payload metadata does not match version/architecture');
  const text = async name => Buffer.from((await readFile(join(packaging, name), 'utf8')).replace(/\r\n/g, '\n'));
  const directories = ['etc/', 'etc/coral/', 'usr/', 'usr/bin/', 'usr/lib/', 'usr/lib/coral/',
    'usr/lib/systemd/', 'usr/lib/systemd/system/', 'usr/share/', 'usr/share/doc/', 'usr/share/doc/coral/'];
  const files = directories.map(name => ({ name: `./${name}`, bytes: Buffer.alloc(0), mode: 0o755, type: '5' }));
  files.push(
    { name: './usr/lib/coral/coral', bytes: binary, mode: 0o755 },
    { name: './usr/bin/coral', bytes: await text('coral'), mode: 0o755 },
    { name: './etc/coral/config.yaml', bytes: await text('config.yaml'), mode: 0o640 },
    { name: './usr/lib/systemd/system/coral.service', bytes: await text('coral.service'), mode: 0o644 },
    { name: './usr/share/doc/coral/README.md', bytes: await text('README.md'), mode: 0o644 },
  );
  for (const name of ['LICENSE', 'BUILD.json', 'THIRD_PARTY_NOTICES.txt']) {
    files.push({ name: `./usr/share/doc/coral/${name}`, bytes: await readFile(join(payload, name)), mode: 0o644 });
  }
  const control = `Package: coral\nVersion: ${version}\nArchitecture: amd64\nMaintainer: Coral contributors <noreply@github.com>\nSection: web\nPriority: optional\nDepends: adduser, init-system-helpers (>= 1.52), systemd-sysv\nInstalled-Size: ${Math.ceil(files.reduce((sum, file) => sum + file.bytes.length, 0) / 1024)}\nHomepage: https://github.com/lw-liuwang/coral\nDescription: Offline Markdown knowledge base and MCP server\n Native Rust server with embedded editor, formulas, diagrams and fonts.\n Intended for trusted intranets; HTTP access has no login authentication.\n`;
  const controls = [
    { name: './control', bytes: Buffer.from(control), mode: 0o644 },
    { name: './conffiles', bytes: Buffer.from('/etc/coral/config.yaml\n'), mode: 0o644 },
    { name: './md5sums', bytes: Buffer.from(files.filter(file => file.type !== '5' && file.name !== './etc/coral/config.yaml')
      .map(file => `${createHash('md5').update(file.bytes).digest('hex')}  ${file.name.substring(2)}\n`).join('')), mode: 0o644 },
  ];
  for (const name of ['preinst', 'postinst', 'prerm', 'postrm']) {
    controls.push({ name: `./${name}`, bytes: await text(name), mode: 0o755 });
  }
  const bytes = ar([
    { name: 'debian-binary', bytes: Buffer.from('2.0\n') },
    { name: 'control.tar.gz', bytes: tarGz(controls, epoch) },
    { name: 'data.tar.gz', bytes: tarGz(files, epoch) },
  ], epoch);
  await mkdir(output, { recursive: true });
  const filename = join(output, `coral_${version}_amd64.deb`);
  await writeFile(filename, bytes);
  return filename;
}
