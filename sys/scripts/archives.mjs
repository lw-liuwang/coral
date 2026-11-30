import { deflateRawSync, gzipSync } from 'node:zlib';

function validate(files, epoch) {
  if (!Number.isSafeInteger(epoch) || epoch < 0 || epoch > 0xffffffff) throw new Error('Unsupported archive timestamp');
  const names = new Set();
  for (const file of files) {
    if (!file.name || file.name.startsWith('/') || file.name.includes('\\') || file.name.includes('\0')
      || file.name.split('/').includes('..') || names.has(file.name)) throw new Error('Unsafe or duplicate archive path');
    if (!Buffer.isBuffer(file.bytes)) throw new Error('Archive contents must be a Buffer');
    names.add(file.name);
  }
}

const crcTable = Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value >>> 0;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}

export function zip(files, epoch) {
  validate(files, epoch);
  if (files.length > 65535) throw new Error('ZIP64 is not supported');
  const date = new Date(Math.max(epoch, 315532800) * 1000);
  const dosTime = date.getUTCHours() << 11 | date.getUTCMinutes() << 5 | Math.floor(date.getUTCSeconds() / 2);
  const dosDate = (Math.min(date.getUTCFullYear(), 2107) - 1980) << 9 | (date.getUTCMonth() + 1) << 5 | date.getUTCDate();
  const local = [], central = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name);
    const compressed = deflateRawSync(file.bytes, { level: 9 });
    const crc = crc32(file.bytes);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x800, 6);
    header.writeUInt16LE(8, 8);
    header.writeUInt16LE(dosTime, 10);
    header.writeUInt16LE(dosDate, 12);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(compressed.length, 18);
    header.writeUInt32LE(file.bytes.length, 22);
    header.writeUInt16LE(name.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(0x0314, 4);
    header.copy(record, 6, 4, 30);
    record.writeUInt32LE(((0o100000 | file.mode) << 16) >>> 0, 38);
    record.writeUInt32LE(offset, 42);
    central.push(record, name);
    local.push(header, name, compressed);
    offset += header.length + name.length + compressed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

export function tarGz(files, epoch) {
  validate(files, epoch);
  const blocks = [];
  for (const file of files) {
    const header = Buffer.alloc(512);
    if (Buffer.byteLength(file.name) > 100) throw new Error('Archive filename exceeds ustar limit');
    header.write(file.name, 0, 100);
    const octal = (value, start, width) => {
      const text = value.toString(8);
      if (text.length >= width) throw new Error('Archive field exceeds ustar limit');
      header.write(text.padStart(width - 1, '0') + '\0', start, width);
    };
    octal(file.mode, 100, 8);
    octal(0, 108, 8);
    octal(0, 116, 8);
    octal(file.bytes.length, 124, 12);
    octal(epoch, 136, 12);
    header.fill(32, 148, 156);
    header.write(file.type ?? '0', 156);
    header.write('ustar\0', 257);
    header.write('00', 263);
    header.write('root', 265);
    header.write('root', 297);
    const checksum = header.reduce((sum, byte) => sum + byte, 0);
    header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
    blocks.push(header, file.bytes, Buffer.alloc((512 - file.bytes.length % 512) % 512));
  }
  const bytes = gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]), { level: 9 });
  bytes[9] = 255;
  return bytes;
}
