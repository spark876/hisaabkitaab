import { uid } from './util.js';
import { dueRecurring } from './split.js';
import { today } from './util.js';

const KEY = 'hk_state_v1';

const blank = () => ({ profile: { name: '', lang: 'en' }, groups: {}, me: {}, lastSync: {} });

export let state = blank();
try {
  const raw = localStorage.getItem(KEY);
  if (raw) state = { ...blank(), ...JSON.parse(raw) };
} catch {
  state = blank();
}

const listeners = new Set();
export const onChange = (fn) => listeners.add(fn);

export function save(silent = false) {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    // storage full or blocked; keep in-memory state
  }
  if (!silent) listeners.forEach((f) => f());
}

const now = () => Date.now();

export function newGroup(name, currency, memberNames, meName) {
  const t = now();
  const g = {
    id: uid(16),
    name,
    currency,
    members: [],
    expenses: [],
    settlements: [],
    u: t,
  };
  const me = { id: uid(6), name: meName, upi: '', u: t };
  g.members.push(me);
  for (const n of memberNames) g.members.push({ id: uid(6), name: n, upi: '', u: t });
  state.groups[g.id] = g;
  state.me[g.id] = me.id;
  save();
  return g;
}

export const touch = (g) => {
  g.u = now();
};

export function addMember(g, name) {
  const m = { id: uid(6), name, upi: '', u: now() };
  g.members.push(m);
  touch(g);
  save();
  return m;
}

export function upsertExpense(g, e) {
  e.u = now();
  const i = g.expenses.findIndex((x) => x.id === e.id);
  if (i >= 0) g.expenses[i] = e;
  else g.expenses.push(e);
  touch(g);
  save();
}

export function deleteItem(g, kind, id) {
  const it = g[kind].find((x) => x.id === id);
  if (it) {
    it.del = true;
    it.u = now();
    touch(g);
    save();
  }
}

export function addSettlement(g, from, to, amount) {
  g.settlements.push({ id: uid(8), from, to, amount, date: today(), u: now() });
  touch(g);
  save();
}

// Last-writer-wins merge per item id; deletes are tombstones.
function mergeList(a = [], b = []) {
  const m = new Map();
  for (const x of [...a, ...b]) {
    const cur = m.get(x.id);
    if (!cur || (x.u || 0) > (cur.u || 0)) m.set(x.id, x);
  }
  return [...m.values()];
}

export function mergeGroups(local, remote) {
  if (!remote) return local;
  const newer = (remote.u || 0) > (local.u || 0) ? remote : local;
  return {
    ...newer,
    id: local.id,
    members: mergeList(local.members, remote.members),
    expenses: mergeList(local.expenses, remote.expenses),
    settlements: mergeList(local.settlements, remote.settlements),
    u: Math.max(local.u || 0, remote.u || 0),
  };
}

export function runRecurring(g) {
  const created = dueRecurring(g, today(), now());
  if (created.length) {
    g.expenses.push(...created);
    touch(g);
  }
  return created.length;
}

export function isValidGroup(g) {
  return (
    g &&
    typeof g === 'object' &&
    typeof g.name === 'string' &&
    Array.isArray(g.members) &&
    Array.isArray(g.expenses) &&
    Array.isArray(g.settlements)
  );
}
