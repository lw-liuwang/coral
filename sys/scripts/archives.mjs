import { gzipSync } from 'node:zlib';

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
