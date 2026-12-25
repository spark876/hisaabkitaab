// All money is integer paise. Pure functions, no DOM.

export function distribute(total, weights) {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (!weights.length) return [];
  if (sum <= 0) return distribute(total, weights.map(() => 1));
  const raw = weights.map((w) => (total * w) / sum);
  const out = raw.map(Math.floor);
  let rem = total - out.reduce((a, b) => a + b, 0);
  const order = raw
      .map((r, i) => [r - Math.floor(r), i])
      .sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; rem > 0; k = (k + 1) % order.length, rem--) out[order[k][1]]++;
  return out;
}

export function expensePayers(e) {
  if (e.payers && typeof e.payers === 'object') {
    const entries = Object.entries(e.payers).filter(([, v]) => v > 0);
    if (entries.length) return Object.fromEntries(entries);
  }
  return e.payer ? { [e.payer]: e.amount } : {};
}

export function validatePayers(total, payersMap) {
  if (!payersMap) return null;
  const vals = Object.values(payersMap).filter((v) => v > 0);
  if (!vals.length) return 'err_nobody';
  const sum = vals.reduce((a, b) => a + b, 0);
  return sum === total ? null : 'err_payers_sum';
}

export function computeShares(total, split) {
  const shares = {};
  const add = (id, v) => (shares[id] = (shares[id] || 0) + v);
  switch (split.type) {
    case 'equal': {
      const ids = split.who || [];
      distribute(total, ids.map(() => 1)).forEach((v, i) => add(ids[i], v));
      break;
    }
    case 'exact':
      for (const [id, v] of Object.entries(split.exact || {})) if (v > 0) add(id, v);
      break;
    case 'pct':
    case 'shr': {
      const m = split.type === 'pct' ? split.pct : split.shr;
      const ids = Object.keys(m || {}).filter((id) => m[id] > 0);
      distribute(total, ids.map((id) => m[id])).forEach((v, i) => add(ids[i], v));
      break;
    }
    case 'items': {
      const items = split.items || [];
      const sub = items.reduce((a, i) => a + i.price, 0);
      const extra = total - sub;
      for (const it of items) {
        distribute(it.price, it.who.map(() => 1)).forEach((v, i) => add(it.who[i], v));
      }
      if (extra !== 0) {
        const ids = Object.keys(shares);
        const base = ids.map((id) => shares[id]);
        distribute(extra, base).forEach((v, i) => add(ids[i], v));
      }
      break;
    }
  }
  return shares;
}

export function validateSplit(total, split) {
  if (!(total > 0)) return 'err_amount';
  const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
  switch (split.type) {
    case 'equal':
      return split.who && split.who.length ? null : 'err_nobody';
    case 'exact': {
      const s = sum(split.exact || {});
      if (!s) return 'err_nobody';
      return s === total ? null : 'err_exact_sum';
    }
    case 'pct': {
      const m = split.pct || {};
      if (!Object.values(m).some((v) => v > 0)) return 'err_nobody';
      return Math.abs(sum(m) - 100) < 0.001 ? null : 'err_pct_sum';
    }
    case 'shr':
      return Object.values(split.shr || {}).some((v) => v > 0) ? null : 'err_nobody';
    case 'items': {
      const items = split.items || [];
      if (!items.length || items.some((i) => !i.who.length || i.price <= 0)) return 'err_items';
      return items.reduce((a, i) => a + i.price, 0) <= total ? null : 'err_items_total';
    }
  }
  return 'err_nobody';
}

const live = (a) => (a || []).filter((x) => !x.del);

export function netBalances(group) {
  const net = {};
  for (const m of live(group.members)) net[m.id] = 0;
  const bump = (id, v) => (net[id] = (net[id] || 0) + v);
  for (const e of live(group.expenses)) {
    for (const [id, v] of Object.entries(expensePayers(e))) bump(id, v);
    for (const [id, v] of Object.entries(e.shares || {})) bump(id, -v);
  }
  for (const s of live(group.settlements)) {
    bump(s.from, s.amount);
    bump(s.to, -s.amount);
  }
  return net;
}

export function simplify(net) {
  const cred = [], debt = [];
  for (const [id, v] of Object.entries(net)) {
    if (v > 0) cred.push([id, v]);
    else if (v < 0) debt.push([id, -v]);
  }
  const out = [];
  while (cred.length && debt.length) {
    cred.sort((a, b) => b[1] - a[1]);
    debt.sort((a, b) => b[1] - a[1]);
    const amt = Math.min(cred[0][1], debt[0][1]);
    out.push({ from: debt[0][0], to: cred[0][0], amount: amt });
    cred[0][1] -= amt;
    debt[0][1] -= amt;
    if (cred[0][1] === 0) cred.shift();
    if (debt[0][1] === 0) debt.shift();
  }
  return out;
}

// Pairwise debts netted per pair; handles both single-payer and multi-payer expenses with exact paise conservation.
export function pairwise(group) {
  const p = {};
  const owe = (debtor, creditor, v) => {
    if (debtor === creditor || v === 0) return;
    const k = debtor < creditor ? debtor + '|' + creditor : creditor + '|' + debtor;
    p[k] = (p[k] || 0) + (debtor < creditor ? v : -v);
  };
  for (const e of live(group.expenses)) {
    const payers = expensePayers(e);
    const pIds = Object.keys(payers);
    if (pIds.length <= 1) {
      const payer = pIds[0] || e.payer;
      if (payer) {
        for (const [id, v] of Object.entries(e.shares || {})) owe(id, payer, v);
      }
    } else {
      const delta = {};
      for (const [id, v] of Object.entries(payers)) delta[id] = (delta[id] || 0) + v;
      for (const [id, v] of Object.entries(e.shares || {})) delta[id] = (delta[id] || 0) - v;
      const creds = Object.entries(delta).filter(([, d]) => d > 0);
      const debts = Object.entries(delta).filter(([, d]) => d < 0).map(([id, d]) => [id, -d]);
      for (const [dId, dAmt] of debts) {
        const alloc = distribute(dAmt, creds.map((c) => c[1]));
        for (let i = 0; i < alloc.length; i++) {
          if (alloc[i] > 0) {
            owe(dId, creds[i][0], alloc[i]);
            creds[i][1] -= alloc[i];
          }
        }
      }
    }
  }
  for (const s of live(group.settlements)) owe(s.to, s.from, s.amount);
  const out = [];
  for (const [k, v] of Object.entries(p)) {
    if (v === 0) continue;
    const [a, b] = k.split('|');
    out.push(v > 0 ? { from: a, to: b, amount: v } : { from: b, to: a, amount: -v });
  }
  return out.sort((x, y) => y.amount - x.amount);
}

export function categoryTotals(group) {
  const t = {};
  for (const e of live(group.expenses)) t[e.cat || 'other'] = (t[e.cat || 'other'] || 0) + e.amount;
  return Object.entries(t).sort((a, b) => b[1] - a[1]);
}

export function monthTotals(group) {
  const t = {};
  for (const e of live(group.expenses)) {
    const k = (e.date || '').slice(0, 7);
    t[k] = (t[k] || 0) + e.amount;
  }
  return Object.entries(t).sort((a, b) => a[0].localeCompare(b[0]));
}

export function paidAndOwed(group) {
  const r = {};
  for (const m of live(group.members)) r[m.id] = { paid: 0, owed: 0 };
  for (const e of live(group.expenses)) {
    for (const [id, v] of Object.entries(expensePayers(e))) (r[id] ||= { paid: 0, owed: 0 }).paid += v;
    for (const [id, v] of Object.entries(e.shares || {})) (r[id] ||= { paid: 0, owed: 0 }).owed += v;
  }
  return r;
}

export function addPeriod(dateStr, freq, n = 1) {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (freq === 'weekly') return new Date(Date.UTC(y, m - 1, d + 7 * n)).toISOString().slice(0, 10);
  const idx = m - 1 + n;
  const ny = y + Math.floor(idx / 12);
  const nm = idx % 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return new Date(Date.UTC(ny, nm, Math.min(d, last))).toISOString().slice(0, 10);
}

export function dueRecurring(group, todayStr, now) {
  const have = new Set((group.expenses || []).map((e) => e.id));
  const created = [];
  for (const t of live(group.expenses)) {
    if (!t.recur) continue;
    for (let n = 1; n <= 60; n++) {
      const d = addPeriod(t.date, t.recur, n);
      if (d > todayStr) break;
      const id = `${t.id}@${d}`;
      if (!have.has(id)) {
        const clone = {
          ...t,
          id,
          date: d,
          recur: null,
          from: t.id,
          shares: { ...t.shares },
          u: now,
        };
        if (t.payers) clone.payers = { ...t.payers };
        delete clone.edited;
        delete clone.by;
        created.push(clone);
        have.add(id);
      }
    }
  }
  return created;
}