// Minimal PostgreSQL client for local tests only (no driver can be installed in this workspace).
// It speaks the extended query protocol with text parameters, so the server infers parameter types
// exactly as it does for node-postgres, and returns { rows } shaped like node-postgres results.
// Trust authentication only: it is meant for the throwaway local test cluster, never for production.
import net from 'node:net';

const PARSERS = {
  16: (v) => v === 't',
  21: Number, 23: Number, 26: Number, 700: Number, 701: Number,
  114: JSON.parse, 3802: JSON.parse,
  1114: (v) => new Date(v.replace(' ', 'T') + 'Z'),
  1184: (v) => new Date(v.replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00')),
  1009: parseArray, 1015: parseArray, 2951: parseArray,
  1007: (v) => parseArray(v).map((x) => (x === null ? null : Number(x))),
};

function parseArray(s) {
  const out = []; let i = 1; // skip '{'
  if (s === '{}') return out;
  while (i < s.length) {
    let val = '';
    if (s[i] === '"') {
      i++;
      while (s[i] !== '"') { if (s[i] === '\\') i++; val += s[i++]; }
      i++; out.push(val);
    } else {
      while (s[i] !== ',' && s[i] !== '}') val += s[i++];
      out.push(val === 'NULL' ? null : val);
    }
    i++; // skip ',' or '}'
  }
  return out;
}

function toParam(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return '{' + v.map((x) => (x === null || x === undefined ? 'NULL' : '"' + String(x).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"')).join(',') + '}';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

const cstr = (s) => Buffer.concat([Buffer.from(s, 'utf8'), Buffer.from([0])]);
function msg(type, ...parts) {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(5); head.write(type, 0, 'latin1'); head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
}
const i16 = (n) => { const b = Buffer.alloc(2); b.writeInt16BE(n); return b; };
const i32 = (n) => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; };

export function connect({ host = '/tmp', port = 5433, user = 'postgres', database = 'cupel_test' } = {}) {
  return new Promise((resolve, reject) => {
    const sock = host.startsWith('/') ? net.createConnection(`${host}/.s.PGSQL.${port}`) : net.createConnection(port, host);
    let buf = Buffer.alloc(0); let waiter = null; let ready = false; let current = null; let chain = Promise.resolve();
    const fail = (e) => { if (!ready) reject(e); else if (waiter) waiter.reject(e); };
    sock.on('error', fail);
    sock.on('connect', () => {
      const params = Buffer.concat([i32(196608), cstr('user'), cstr(user), cstr('database'), cstr(database), cstr('client_encoding'), cstr('UTF8'), Buffer.from([0])]);
      sock.write(Buffer.concat([i32(params.length + 4), params]));
    });
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 5) {
        const len = buf.readInt32BE(1); if (buf.length < len + 1) break;
        const type = String.fromCharCode(buf[0]); const body = buf.subarray(5, len + 1); buf = buf.subarray(len + 1);
        handle(type, body);
      }
    });
    function fields(body) { const f = {}; let i = 0; while (body[i] !== 0) { const k = String.fromCharCode(body[i]); const end = body.indexOf(0, i + 1); f[k] = body.toString('utf8', i + 1, end); i = end + 1; } return f; }
    function handle(type, body) {
      if (type === 'R') { if (body.readInt32BE(0) !== 0) fail(new Error('only trust authentication is supported by the test client')); return; }
      if (type === 'Z') {
        if (!ready) { ready = true; resolve(client); return; }
        const c = current; current = null;
        if (c) { if (c.error) c.reject(c.error); else c.resolve({ rows: c.rows, rowCount: c.rows.length, command: c.command }); }
        return;
      }
      if (type === 'E') { const f = fields(body); const e = new Error(f.M); e.code = f.C; e.detail = f.D; e.hint = f.H; e.severity = f.S; if (!ready) reject(e); else if (current) current.error = e; return; }
      if (!current) return;
      if (type === 'T') {
        const n = body.readInt16BE(0); let i = 2; current.cols = [];
        for (let k = 0; k < n; k++) { const end = body.indexOf(0, i); const name = body.toString('utf8', i, end); i = end + 1; const oid = body.readInt32BE(i + 6); i += 18; current.cols.push({ name, oid }); }
      } else if (type === 'D') {
        const n = body.readInt16BE(0); let i = 2; const row = {};
        for (let k = 0; k < n; k++) {
          const l = body.readInt32BE(i); i += 4; const col = current.cols[k];
          if (l < 0) row[col.name] = null; else { const raw = body.toString('utf8', i, i + l); i += l; const p = PARSERS[col.oid]; row[col.name] = p ? p(raw) : raw; }
        }
        current.rows.push(row);
      } else if (type === 'C') current.command = body.toString('utf8', 0, body.length - 1);
    }
    const client = {
      query(text, params = []) {
        const run = () => new Promise((res, rej) => {
          current = { rows: [], cols: [], resolve: res, reject: rej, error: null };
          const vals = params.map(toParam);
          const bind = [cstr(''), cstr(''), i16(0), i16(vals.length)];
          for (const v of vals) { if (v === null) bind.push(i32(-1)); else { const b = Buffer.from(v, 'utf8'); bind.push(i32(b.length), b); } }
          bind.push(i16(0));
          sock.write(Buffer.concat([msg('P', cstr(''), cstr(text), i16(0)), msg('B', ...bind), msg('D', Buffer.from('P'), cstr('')), msg('E', cstr(''), i32(0)), msg('S')]));
        });
        const p = chain.then(run, run); chain = p.catch(() => {}); return p;
      },
      release() { try { sock.write(msg('X')); } catch {} sock.end(); },
      end() { this.release(); },
    };
  });
}
