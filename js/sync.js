// Optional free sync via Supabase RPC (plain fetch, no SDK). Works offline-first:
// if SUPABASE_URL is empty, the app still works fully on this device.
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import { state, save, mergeGroups, runRecurring, isValidGroup } from './store.js';

export const syncEnabled = () => !!(SUPABASE_URL && SUPABASE_ANON_KEY);

async function rpc(fn, body) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_ANON_KEY,
      // legacy anon keys are JWTs and need Bearer; new sb_publishable_ keys must not be sent as Bearer
      ...(SUPABASE_ANON_KEY.startsWith('eyJ') ? { Authorization: `Bearer ${SUPABASE_ANON_KEY}` } : {}),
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

// Pull -> merge -> push with optimistic versioning; retries on conflict.
export async function syncGroup(gid) {
  if (!syncEnabled() || !navigator.onLine) return false;
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await rpc('get_group', { gid });
    const remote = res && isValidGroup(res.data) ? res.data : null;
    const ver = res ? res.ver : 0;
    const local = state.groups[gid];
    if (!local) return false;
    const merged = mergeGroups(local, remote);
    runRecurring(merged);
    state.groups[gid] = merged;
    const same = remote && JSON.stringify(strip(remote)) === JSON.stringify(strip(merged));
    if (same) {
      state.lastSync[gid] = Date.now();
      save(true);
      return true;
    }
    const ok = await rpc('put_group', { gid, payload: merged, expected_ver: ver });
    if (ok) {
      state.lastSync[gid] = Date.now();
      save(true);
      return true;
    }
  }
  return false;
}

const strip = (g) => ({
  ...g,
  members: [...g.members].sort((a, b) => a.id.localeCompare(b.id)),
  expenses: [...g.expenses].sort((a, b) => a.id.localeCompare(b.id)),
  settlements: [...g.settlements].sort((a, b) => a.id.localeCompare(b.id)),
});
