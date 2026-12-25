// Optional free sync via Supabase RPC (plain fetch, no SDK). Works offline-first:
// if SUPABASE_URL is empty, the app still works fully on this device.
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import { state, save, mergeGroups, runRecurring, isValidGroup } from './store.js';
import { sha256Hex } from './util.js';

export const syncEnabled = () => !!(SUPABASE_URL && SUPABASE_ANON_KEY);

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

// Fetch a group by id (used when joining via invite code).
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

// Pull -> merge -> push with optimistic versioning; retries on conflict.
export async function syncGroup(gid) {
  if (!syncEnabled() || !navigator.onLine) return false;
  const original = structuredClone(state.groups[gid]);
  if (!original) return false;
  const actor = state.me[gid];
  const proof = state.profile.secret;
  if (!actor || !proof) return false;
  const cred = await sha256Hex(proof);
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await rpc('get_group', { gid });
    const remote = res && isValidGroup(res.data) ? res.data : null;
    const ver = res ? res.ver : 0;
    if (!remote && (state.cloudGroups[gid] || state.lastSync[gid])) {
      return 'deleted';
    }
    const local = attempt === 0 ? original : structuredClone(original);
    if (!local) return false;
    const merged = mergeGroups(structuredClone(local), remote ? structuredClone(remote) : null);
    const member = merged.members.find((m) => m.id === actor);
    if (!member) return false;
    if (member.del) return 'removed';
    if (!member.cred) member.cred = cred;
    if (!remote || !remote.members.some((m) => m.admin && !m.del)) member.admin = true;
    runRecurring(merged);
    state.groups[gid] = merged;
    const same = remote && JSON.stringify(strip(remote)) === JSON.stringify(strip(merged));
    if (same) {
      state.cloudGroups[gid] = true;
      state.lastSync[gid] = Date.now();
      save(true);
      return true;
    }
    const ok = await rpc('put_group', { gid, payload: merged, expected_ver: ver, actor_id: actor, proof });
    if (ok) {
      state.cloudGroups[gid] = true;
      state.lastSync[gid] = Date.now();
      save(true);
      return true;
    }
    state.groups[gid] = original;
  }
  state.groups[gid] = original;
  return false;
}

const strip = (g) => ({
  ...g,
  members: [...g.members].sort((a, b) => a.id.localeCompare(b.id)),
  expenses: [...g.expenses].sort((a, b) => a.id.localeCompare(b.id)),
  settlements: [...g.settlements].sort((a, b) => a.id.localeCompare(b.id)),
});
