// Database access for the API. Every request runs in its own transaction with the request role set locally
// (authenticated, anon or service_role) and, for signed-in users, the verified identity subject as the JWT claim.
// Row-level security and the checked functions in db/migrations then decide what is allowed; the API adds nothing
// it would have to be trusted for.

const ROLES = new Set(['authenticated', 'anon', 'service_role']);

// connect(): Promise<{ query(text, params) -> { rows }, release() }>
export function makeDb(connect) {
  async function run(role, claims, fn) {
    if (!ROLES.has(role)) throw new Error('unknown database role');
    const c = await connect();
    let done = false;
    try {
      await c.query('begin');
      await c.query(`set local role ${role}`);
      if (claims) await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
      const tx = {
        rows: async (text, params = []) => (await c.query(text, params)).rows,
        one: async (text, params = []) => (await c.query(text, params)).rows[0] ?? null,
        value: async (text, params = []) => { const r = (await c.query(text, params)).rows[0]; return r ? Object.values(r)[0] : null; },
      };
      const out = await fn(tx);
      await c.query('commit');
      done = true;
      return out;
    } finally {
      if (!done) { try { await c.query('rollback'); } catch { /* connection already broken */ } }
      c.release();
    }
  }
  return {
    asUser: (sub, fn) => run('authenticated', { sub, role: 'authenticated' }, fn),
    asAnon: (fn) => run('anon', null, fn),
    // service role for server-only steps; when an admin triggered the step, their id is kept so the audit log names them
    asService: (fn, actorSub = null) => run('service_role', actorSub ? { sub: actorSub, role: 'service_role' } : null, fn),
  };
}

// Production connector: node-postgres over the Netlify Database connection string.
// Netlify documents NETLIFY_DB_URL and getConnectionString() from @netlify/database (which returns the right database
// for the deploy context, including preview branches). The helper is preferred when present; the variable is the fallback.
async function connectionString(explicit) {
  if (explicit) return explicit;
  try {
    const mod = await import('@netlify/database');
    if (mod && typeof mod.getConnectionString === 'function') { const cs = await mod.getConnectionString(); if (cs) return cs; }
  } catch { /* package not installed or not on Netlify: use the environment */ }
  return process.env.NETLIFY_DB_URL || process.env.DATABASE_URL || null;
}
function tlsFor(cs) {
  try {
    const u = new URL(cs);
    if (['localhost', '127.0.0.1', '::1', '[::1]'].includes(u.hostname) || u.searchParams.get('sslmode') === 'disable') return false;
  } catch { /* not a URL: let the driver decide */ }
  return { rejectUnauthorized: true };
}
export function pgConnector(explicit) {
  let pool;
  return async () => {
    if (!pool) {
      const cs = await connectionString(explicit);
      if (!cs) throw Object.assign(new Error('database is not configured'), { expose: true, status: 503 });
      const { default: pg } = await import('pg');
      pool = new pg.Pool({ connectionString: cs, max: 3, idleTimeoutMillis: 10000, ssl: tlsFor(cs) });
    }
    return pool.connect();
  };
}
