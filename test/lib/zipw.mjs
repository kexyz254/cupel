// A small zip writer for tests: stored or deflated entries, UTF-8 names, optional lies about sizes (to test the guards).
import { deflateRawSync, crc32 } from 'node:zlib';
export function makeZip(files, { method = 8 } = {}) {
  const locals = []; const cds = []; let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.path, 'utf8');
    const data = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data === undefined ? '' : String(f.data), 'utf8');
    const m = f.path.endsWith('/') ? 0 : (f.method === undefined ? method : f.method);
    const comp = m === 8 ? deflateRawSync(data) : data; const crc = crc32(data) >>> 0;
    const flags = 0x800 | (f.encrypted ? 1 : 0); const size = f.fakeSize === undefined ? data.length : f.fakeSize;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(flags, 6); lh.writeUInt16LE(m, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(size, 22); lh.writeUInt16LE(name.length, 26);
    locals.push(lh, name, comp);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(flags, 8); cd.writeUInt16LE(m, 10);
    cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(comp.length, 20); cd.writeUInt32LE(size, 24); cd.writeUInt16LE(name.length, 28); cd.writeUInt32LE(offset, 42);
    cds.push(cd, name); offset += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(cds); const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
