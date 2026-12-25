import { uid, today } from './util.js';
import { dueRecurring } from './split.js';

const KEY = 'hk_state_v1';

const blank = () => ({
  profile: { name: '', lang: 'en', secret: uid(24), upi: '', theme: 'system' },
  groups: {},
  me: {},
  lastSync: {},
  cloudGroups: {},
});

export let state = blank();
try {
  const raw = localStorage.getItem(KEY);
  if (raw) state = { ...blank(), ...JSON.parse(raw) };
} catch {
  state = blank();
}
state.profile ||= {};
state.profile.secret ||= uid(24);
state.profile.upi ||= '';
state.profile.theme ||= 'system';
state.cloudGroups ||= {};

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

export function newGroup(name, currency, memberNames, meName, opts = {}) {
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
  if (opts.personal) g.personal = true;
  const me = { id: uid(6), name: meName, upi: state.profile.upi || '', admin: true, u: t };
  g.members.push(me);
  if (!opts.personal) {
    for (const n of memberNames) g.members.push({ id: uid(6), name: n, upi: '', u: t });
  }
  state.groups[g.id] = g;
  state.me[g.id] = me.id;
  save();
  return g;
}

export function ensurePersonalWallet(label, currency = 'INR') {
  const existing = Object.values(state.groups).find((g) => g && g.personal);
  if (existing) return existing;
  return newGroup(label, currency, [], state.profile.name || 'Me', { personal: true });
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
  if (i >= 0) {
    e.edited = true;
    e.by = state.me[g.id];
    g.expenses[i] = e;
  } else {
    g.expenses.push(e);
  }
  touch(g);
  save();
}

export function deleteItem(g, kind, id) {
  const it = g[kind].find((x) => x.id === id);
  if (it) {
    it.del = true;
    if (kind !== 'members') it.by = state.me[g.id];
    it.u = now();
    touch(g);
    save();
  }
}

export function addSettlement(g, from, to, amount, date = today(), note = '') {
  const cleanNote = String(note || '').trim().slice(0, 120);
  const item = { id: uid(8), from, to, amount, date: date || today(), createdBy: state.me[g.id], u: now() };
  if (cleanNote) item.note = cleanNote;
  g.settlements.push(item);
  touch(g);
  save();
}

export function forgetLocalGroup(gid) {
  delete state.groups[gid];
  delete state.me[gid];
  delete state.lastSync[gid];
  delete state.cloudGroups[gid];
  save();
}

const live = (items) => (items || []).filter((item) => !item.del);
export const actorId = (g) => state.me[g.id];
export const actorMember = (g) => live(g.members).find((m) => m.id === actorId(g));
export const isAdmin = (g) => actorMember(g)?.admin === true;
export const canManageExpense = (g, expense) =>
    isAdmin(g) || (!!expense?.createdBy && expense.createdBy === actorId(g));
export const canManageSettlement = (g, settlement) =>
    isAdmin(g) || (!!settlement?.createdBy && settlement.createdBy === actorId(g));
export const canManageMember = (g, member) => isAdmin(g) || member?.id === actorId(g);
export const canRecordPayment = (g, from, to) =>
    isAdmin(g) || from === actorId(g) || to === actorId(g);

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
    expenseTombstoneFloor: Math.max(local.expenseTombstoneFloor || 0, remote.expenseTombstoneFloor || 0) || undefined,
    settlementTombstoneFloor: Math.max(local.settlementTombstoneFloor || 0, remote.settlementTombstoneFloor || 0) || undefined,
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