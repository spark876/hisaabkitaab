// Optional free sync via Supabase RPC (plain fetch, no SDK).
// Personal wallets (g.personal === true) stay local-only so 90-day cloud cleanup never deletes them.
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import { state, save, mergeGroups, runRecurring, isValidGroup } from './store.js';
import { sha256Hex } from './util.js';

export const syncEnabled = () => !!(SUPABASE_URL && SUPABASE_ANON_KEY);

const statusMap = {};
const statusListeners = new Set();

export const onSyncStatus = (fn) => statusListeners.add(fn);

function setStatus(gid, st) {
  statusMap[gid] = st;
  statusListeners.forEach((fn) => fn(gid, st));
}

export function getSyncStatus(g) {
  if (!g) return 'off';
  if (g.personal) return 'local';
  if (!syncEnabled()) return 'off';
  if (!navigator.onLine) return 'offline';
  if (statusMap[g.id] === 'syncing') return 'syncing';
  if (statusMap[g.id] === 'error') return 'error';
  const last = state.lastSync[g.id] || 0;
  if (!last || (g.u || 0) > last) return 'dirty';
  return 'synced';
}

async function rpc(fn, body) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_ANON_KEY,
      ...(SUPABASE_ANON_KEY.startsWith('eyJ')
          ? { Authorization: 'Bearer ' + SUPABASE_ANON_KEY }
          : {}),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`sync ${r.status}`);
  return r.json();
}

export async function fetchRemote(gid) {
  const res = await rpc('get_group', { gid });
  if (!res || !isValidGroup(res.data)) return null;
  return res;
}

export async function deleteRemoteGroup(gid) {
  if (!syncEnabled() || !navigator.onLine) return false;
  return rpc('delete_group', {
    gid,
    actor_id: state.me[gid],
    proof: state.profile.secret,
  });
}

export async function leaveRemoteGroup(gid) {
  if (!syncEnabled() || !navigator.onLine) return false;
  return rpc('leave_group', {
    gid,
    actor_id: state.me[gid],
    proof: state.profile.secret,
  });
}

export async function syncGroup(gid) {
  const original = state.groups[gid] ? structuredClone(state.groups[gid]) : null;
  if (!original || original.personal) return false;
  if (!syncEnabled() || !navigator.onLine) {
    setStatus(gid, 'offline');
    return false;
  }
  if (statusMap[gid] === 'syncing') return false;
  const actor = state.me[gid];
  const proof = state.profile.secret;
  if (!actor || !proof) return false;

  setStatus(gid, 'syncing');
  try {
    const cred = await sha256Hex(proof);
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await rpc('get_group', { gid });
      const remote = res && isValidGroup(res.data) ? res.data : null;
      const ver = res ? res.ver : 0;
      if (!remote && (state.cloudGroups[gid] || state.lastSync[gid])) {
        setStatus(gid, 'idle');
        return 'deleted';
      }
      const local = attempt === 0 ? original : structuredClone(original);
      const merged = mergeGroups(structuredClone(local), remote ? structuredClone(remote) : null);
      const member = merged.members.find((m) => m.id === actor);
      if (!member) {
        setStatus(gid, 'error');
        return false;
      }
      if (member.del) {
        setStatus(gid, 'idle');
        return 'removed';
      }
      const remoteActor = remote?.members.find((m) => m.id === actor);
      const isClaiming = !!remote && (!remoteActor || !remoteActor.cred);
      if (!member.cred) member.cred = cred;
      if (!remote || !remote.members.some((m) => m.admin && !m.del)) member.admin = true;
      if (!isClaiming && remote) runRecurring(merged);

      state.groups[gid] = merged;
      const same = remote && JSON.stringify(strip(remote)) === JSON.stringify(strip(merged));
      if (same) {
        state.cloudGroups[gid] = true;
        state.lastSync[gid] = Math.max(Date.now(), merged.u || 0);
        save(true);
        setStatus(gid, 'idle');
        return true;
      }
      const ok = await rpc('put_group', { gid, payload: merged, expected_ver: ver, actor_id: actor, proof });
      if (ok) {
        state.cloudGroups[gid] = true;
        state.lastSync[gid] = Math.max(Date.now(), merged.u || 0);
        save(true);
        setStatus(gid, 'idle');
        return true;
      }
      state.groups[gid] = original;
    }
    state.groups[gid] = original;
    setStatus(gid, 'error');
    return false;
  } catch (err) {
    state.groups[gid] = original;
    setStatus(gid, 'error');
    throw err;
  }
}

const strip = (g) => ({
  ...g,
  members: [...g.members].sort((a, b) => a.id.localeCompare(b.id)),
  expenses: [...g.expenses].sort((a, b) => a.id.localeCompare(b.id)),
  settlements: [...g.settlements].sort((a, b) => a.id.localeCompare(b.id)),
});