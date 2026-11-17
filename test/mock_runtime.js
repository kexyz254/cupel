(() => {
  const store = {}; const subs = {};
  const colOf = p => p.split('/').slice(0, -1).join('/'), idOf = p => p.split('/').pop();
  const snapDoc = (id, data) => ({ id, exists: data !== undefined, data: () => data && JSON.parse(JSON.stringify(data)), metadata: { fromCache: false, hasPendingWrites: false } });
  const emit = col => (subs[col] || []).forEach(fn => fn());
  const coll = path => {
    store[path] = store[path] || new Map();
    const q = {
      path,
      doc: id => docRef(path + '/' + (id || Math.random().toString(36).slice(2))),
      add: async d => { const r = docRef(path + '/' + Math.random().toString(36).slice(2)); await r.set(d); return r; },
      where() { return q; }, orderBy() { return q; }, limit() { return q; },
      get: async () => mkq(path),
      onSnapshot(next, err) { const fn = () => next(mkq(path)); (subs[path] = subs[path] || []).push(fn); setTimeout(fn, 30); return () => { subs[path] = subs[path].filter(f => f !== fn); }; }
    };
    return q;
  };
  const mkq = path => { const docs = Array.from((store[path] || new Map()).entries()).sort((a, b) => a[0].localeCompare(b[0])).map(([id, d]) => snapDoc(id, d)); return { docs, size: docs.length, empty: !docs.length, docChanges: () => [], metadata: { fromCache: false, hasPendingWrites: false } }; };
  const docRef = p => {
    const c = colOf(p), id = idOf(p);
    return {
      id, path: p,
      get: async () => snapDoc(id, (store[c] || new Map()).get(id)),
      set: async d => { if (typeof d !== 'object' || Array.isArray(d)) throw { code: 'invalid_argument' }; JSON.stringify(d); (store[c] = store[c] || new Map()).set(id, JSON.parse(JSON.stringify(d))); window.__writes = (window.__writes || 0) + 1; emit(c); emit('doc:' + p); },
      update: async d => { const m = store[c] || new Map(); if (!m.has(id)) throw { code: 'invalid_argument', message: 'missing' }; m.set(id, Object.assign({}, m.get(id), JSON.parse(JSON.stringify(d)))); window.__writes = (window.__writes || 0) + 1; emit(c); emit('doc:' + p); },
      delete: async () => { (store[c] || new Map()).delete(id); emit(c); emit('doc:' + p); },
      onSnapshot(next) { const fn = () => next(snapDoc(id, (store[c] || new Map()).get(id))); (subs['doc:' + p] = subs['doc:' + p] || []).push(fn); setTimeout(fn, 30); return () => {}; },
      collection: s => coll(p + '/' + s)
    };
  };
  const db = { doc: docRef, collection: coll };
  window.__seed = ex => Object.entries(ex).forEach(([c, list]) => list.forEach(x => { const d = Object.assign({}, x); const id = d.id; delete d.id; (store[c] = store[c] || new Map()).set(id, d); }));
  window.__store = store; window.__saved = [];
  const user = { id: async () => 'u-owner', me: async () => ({ id: 'u-owner', name: 'Ivan' }), canEdit: async () => true, isOwner: async () => true, can: async () => true, profiles: async ids => Object.fromEntries(ids.map(i => [i, { name: i === 'u-owner' ? 'Ivan' : '' }])) };
  const sample = async (input, opts) => ({ text: 'Here you go:\n{"found":["d1","d2","d3","d4","d6","d7","d9"],"scores":{"c1":3,"c2":3,"c3":3,"c4":2,"c5":2,"c6":3},"notes":{"c1":"Seven issues found."},"summary":"Careful defect review; own task is clear.","followUps":["Why an env var for the clock?","What is tested at the cutoff?","How do you block fixture hardcoding?"],"concerns":["none"]}', truncated: false });
  const downloads = { save: async ({ filename, data }) => { window.__saved.push({ filename, size: (data && data.length) || 0 }); return { status: 'saved' }; } };
  const caps = { db, user, sample, downloads };
  window.claude = { use: n => new Promise(r => setTimeout(() => r(caps[n] || null), 20)) };
})();
