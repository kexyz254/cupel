// Paid task submissions (Cupel 2.2): reading the zip a worker uploads, the automatic checks, and the text files the
// automatic first look reads. Plain functions on Buffers, no packages, so they can be tested without a server.
//
// readZip(buf)   -> entries from the central directory (path, sizes, method, offset); throws ZipError on a broken file
// taskChecks()   -> { ok, hard, flags, info, manifest, root } in the same shape as the assessment checks
//                   hard  -> refused until fixed (not a zip, encrypted, unsafe paths, a required file missing, keys or passwords)
//                   flags -> shown to the worker and the reviewer; they never block
// textForReview() -> the readable files (code, notes, the head of data files) for the first look, capped in size

import { inflateRawSync, constants } from 'node:zlib';

export const MAX_ZIP_BYTES = 4 * 1024 * 1024;       // fits Netlify's 6 MB request limit once base64-encoded
const MAX_ENTRIES = 300;
const MAX_UNPACKED = 50 * 1024 * 1024;               // stops zip bombs
const TEXT_EXT = new Set(['py', 'ipynb', 'md', 'txt', 'rst', 'csv', 'tsv', 'json', 'jsonl', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'sql', 'r', 'rmd', 'js', 'mjs', 'ts',
  'jsx', 'tsx', 'java', 'kt', 'go', 'rs', 'c', 'h', 'cpp', 'hpp', 'cs', 'rb', 'php', 'sh', 'bash', 'ps1', 'swift', 'scala', 'jl', 'm', 'tex', 'html', 'css', 'xml', 'lock']);
const DATA_EXT = new Set(['csv', 'tsv', 'jsonl']);
const EXEC_EXT = new Set(['exe', 'dll', 'so', 'dylib', 'bat', 'cmd', 'msi', 'apk', 'jar', 'com', 'scr', 'app', 'bin']);
const SECRET_RE = /(^|\/)(\.env(\.[\w-]+)?|id_rsa|id_ed25519|id_dsa|credentials\.json|service[-_]account.*\.json|.*\.pem|.*\.p12|.*\.pfx|\.netrc|\.npmrc|\.pypirc)$/i;
const JUNK_RE = /(^|\/)(__MACOSX\/|\.DS_Store$|Thumbs\.db$|desktop\.ini$)/;

export class ZipError extends Error {}

export function readZip(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new ZipError('The file is not a zip archive.');
  let eocd = -1;
  const lowest = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= lowest; i--) { if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; } }
  if (eocd < 0) throw new ZipError('The file is not a zip archive (or it is damaged).');
  const total = buf.readUInt16LE(eocd + 10); const cdSize = buf.readUInt32LE(eocd + 12); const cdOff = buf.readUInt32LE(eocd + 16);
  if (total === 0xffff || cdOff === 0xffffffff) throw new ZipError('This zip uses the ZIP64 format. Make a normal zip of a smaller folder.');
  if (cdOff + cdSize > eocd) throw new ZipError('The zip file is damaged. Make it again and upload the new file.');
  const entries = []; let p = cdOff;
  for (let n = 0; n < total; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new ZipError('The zip file is damaged. Make it again and upload the new file.');
    const flags = buf.readUInt16LE(p + 8); const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20); const size = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28); const elen = buf.readUInt16LE(p + 30); const clen = buf.readUInt16LE(p + 32);
    const offset = buf.readUInt32LE(p + 42);
    const path = buf.toString(flags & 0x800 ? 'utf8' : 'latin1', p + 46, p + 46 + nlen);
    entries.push({ path, size, csize, method, offset, dir: path.endsWith('/'), encrypted: Boolean(flags & 1) });
    p += 46 + nlen + elen + clen;
  }
  return entries;
}

export function readEntry(buf, e, maxBytes = 2_000_000) {
  const lh = e.offset;
  if (lh + 30 > buf.length || buf.readUInt32LE(lh) !== 0x04034b50) throw new ZipError('The zip file is damaged.');
  const start = lh + 30 + buf.readUInt16LE(lh + 26) + buf.readUInt16LE(lh + 28);
  const data = buf.subarray(start, start + e.csize);
  if (e.method === 0) return data.subarray(0, maxBytes);
  if (e.method === 8) {
    try {
      if (e.size <= maxBytes) return inflateRawSync(data, { maxOutputLength: maxBytes + 65536 });
      // a large file: unpack only its beginning (a sync flush accepts the cut-off input)
      return inflateRawSync(data.subarray(0, 262144), { finishFlush: constants.Z_SYNC_FLUSH, maxOutputLength: 8_000_000 }).subarray(0, maxBytes);
    } catch { throw new ZipError('A file in the zip could not be unpacked.'); }
  }
  throw new ZipError('A file in the zip uses a compression method Cupel cannot read. Use a normal zip.');
}

const unsafe = (p) => p.startsWith('/') || /^[a-zA-Z]:/.test(p) || p.includes('\\') || p.split('/').includes('..');
const ext = (p) => { const m = /\.([A-Za-z0-9]+)$/.exec(p); return m ? m[1].toLowerCase() : ''; };
const kb = (n) => (n >= 1024 * 1024 ? (n / 1024 / 1024).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

// When everything sits in one top folder (zipping a folder does that), paths are read from inside it.
function rootOf(files) {
  const tops = new Set(files.map((e) => e.path.split('/')[0]));
  if (tops.size === 1 && files.every((e) => e.path.includes('/'))) return [...tops][0] + '/';
  return '';
}

export function taskChecks({ buf, fileName, requiredFiles = [] }) {
  const hard = []; const flags = []; const info = [];
  const out = (ok) => ({ ok, hard, flags, info, manifest: [], root: '' });
  if (!/\.zip$/i.test(String(fileName || ''))) hard.push({ id: 'not_zip_name', message: 'Upload one .zip file.' });
  if (!buf || buf.length > MAX_ZIP_BYTES) { hard.push({ id: 'too_big', message: 'The zip is ' + kb(buf ? buf.length : 0) + '. The limit is 4 MB: leave out data you were given, virtual environments and build folders.' }); return out(false); }
  let entries;
  try { entries = readZip(buf); } catch (e) { hard.push({ id: 'not_zip', message: e instanceof ZipError ? e.message : 'The file is not a zip archive.' }); return out(false); }
  const files = entries.filter((e) => !e.dir && !JUNK_RE.test(e.path));
  if (!files.length) { hard.push({ id: 'empty', message: 'The zip has no files in it.' }); return out(false); }
  if (entries.length > MAX_ENTRIES) hard.push({ id: 'too_many', message: 'The zip has ' + entries.length + ' entries. Keep it under ' + MAX_ENTRIES + ': leave out installed packages and caches.' });
  if (entries.some((e) => e.encrypted)) hard.push({ id: 'encrypted', message: 'The zip is password-protected. Upload it without a password.' });
  const bad = entries.filter((e) => unsafe(e.path));
  if (bad.length) hard.push({ id: 'unsafe_path', message: 'Some paths in the zip are not allowed (absolute paths, .. or backslashes): ' + bad.slice(0, 3).map((e) => e.path).join(', ') + '.' });
  const unpacked = files.reduce((s, e) => s + e.size, 0);
  if (unpacked > MAX_UNPACKED) hard.push({ id: 'too_big_unpacked', message: 'Unpacked, the zip is ' + kb(unpacked) + '. The limit is 50 MB.' });
  const secrets = files.filter((e) => SECRET_RE.test(e.path));
  if (secrets.length) hard.push({ id: 'secrets', message: 'Remove files that can hold passwords or keys before you submit: ' + secrets.slice(0, 3).map((e) => e.path).join(', ') + '.' });
  const root = rootOf(files);
  const rel = (e) => (root && e.path.startsWith(root) ? e.path.slice(root.length) : e.path);
  const have = new Set(files.map((e) => rel(e).toLowerCase()));
  for (const r of requiredFiles || []) {
    if (!have.has(String(r).toLowerCase())) hard.push({ id: 'missing_file', file: r, message: 'The task asks for ' + r + ', and the zip does not have it' + (root ? ' (inside the folder ' + root.slice(0, -1) + ')' : '') + '.' });
  }
  const exes = files.filter((e) => EXEC_EXT.has(ext(e.path)));
  if (exes.length) flags.push({ id: 'executables', message: 'The zip contains programs (' + exes.slice(0, 3).map((e) => rel(e)).join(', ') + '). Reviewers will not run them; include source code instead.' });
  const caches = files.filter((e) => /(^|\/)(node_modules|__pycache__|\.venv|venv|\.git|\.ipynb_checkpoints|dist|build)\//.test(e.path));
  if (caches.length) flags.push({ id: 'caches', message: caches.length + ' file(s) come from installed packages, caches or version history. Leave those out next time.' });
  const big = files.filter((e) => e.size > 2 * 1024 * 1024);
  if (big.length) info.push({ id: 'big_files', message: 'Large files: ' + big.slice(0, 3).map((e) => rel(e) + ' (' + kb(e.size) + ')').join(', ') + '.' });
  info.push({ id: 'files', message: files.length + ' file' + (files.length === 1 ? '' : 's') + ', ' + kb(unpacked) + ' unpacked, ' + kb(buf.length) + ' as a zip.' });
  const manifest = files.slice(0, MAX_ENTRIES).map((e) => ({ path: rel(e), size: e.size }));
  return { ok: hard.length === 0, hard, flags, info, manifest, root };
}

function notebookText(raw) {
  try {
    const nb = JSON.parse(raw); const cells = Array.isArray(nb.cells) ? nb.cells : [];
    return cells.map((c, i) => '# [' + (c.cell_type || 'cell') + ' ' + (i + 1) + ']\n' + (Array.isArray(c.source) ? c.source.join('') : String(c.source || ''))).join('\n\n');
  } catch { return raw; }
}

// The readable part of the work, for the first look: source and notes whole (up to a cap), data files by their first lines.
export function textForReview(buf, { maxChars = 80_000, perFile = 24_000 } = {}) {
  const entries = readZip(buf).filter((e) => !e.dir && !JUNK_RE.test(e.path) && !e.encrypted && !SECRET_RE.test(e.path) && !unsafe(e.path));
  const root = rootOf(entries);
  const rel = (e) => (root && e.path.startsWith(root) ? e.path.slice(root.length) : e.path);
  const order = (e) => { const x = ext(e.path); const r = rel(e).toLowerCase(); return r.startsWith('readme') ? 0 : DATA_EXT.has(x) ? 2 : 1; };
  const files = []; let used = 0; const skipped = [];
  for (const e of entries.filter((x) => (TEXT_EXT.has(ext(x.path)) || /(^|\/)Dockerfile$/i.test(x.path)) && !/(^|\/)(node_modules|__pycache__|\.venv|venv|\.git)\//.test(x.path)).sort((a, b) => order(a) - order(b) || a.path.localeCompare(b.path))) {
    if (used >= maxChars) { skipped.push(rel(e)); continue; }
    let text;
    try { text = readEntry(buf, e, 600_000).toString('utf8'); } catch { skipped.push(rel(e)); continue; }
    if (/\u0000/.test(text.slice(0, 2000))) { skipped.push(rel(e)); continue; }
    if (ext(e.path) === 'ipynb') text = notebookText(text);
    let note = '';
    if (DATA_EXT.has(ext(e.path))) { const lines = text.split('\n'); if (lines.length > 40) { note = ' (first 40 of ' + lines.length + ' lines)'; text = lines.slice(0, 40).join('\n'); } }
    const room = Math.min(perFile, maxChars - used);
    if (text.length > room) { note += ' (cut at ' + room + ' characters)'; text = text.slice(0, room); }
    files.push({ path: rel(e) + note, text }); used += text.length;
  }
  return { files, skipped };
}
