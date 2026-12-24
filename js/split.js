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

// split = {type, who:[ids] | exact:{id:paise} | pct:{id:n} | shr:{id:n} | items:[{name,price,who:[ids]}]}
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
        // tax/tip/discount spread in proportion to each person's item subtotal
        const ids = Object.keys(shares);
        const base = ids.map((id) => shares[id]);
        distribute(extra, base).forEach((v, i) => add(ids[i], v));
      }
      break;
    }
  }
  return shares;
}

// Returns an error key or null.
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
    bump(e.payer, e.amount);
    for (const [id, v] of Object.entries(e.shares)) bump(id, -v);
  }
  for (const s of live(group.settlements)) {
    bump(s.from, s.amount);
    bump(s.to, -s.amount);
  }
  return net;
}

// Fewest-payments settlement from net balances.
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

// Who-owes-whom exactly as expenses happened (no re-routing), netted per pair.
export function pairwise(group) {
  const p = {};
  // owe(debtor, creditor, v): debtor owes creditor v; key sign is relative to sorted order
  const owe = (debtor, creditor, v) => {
    if (debtor === creditor) return;
    const k = debtor < creditor ? debtor + '|' + creditor : creditor + '|' + debtor;
    p[k] = (p[k] || 0) + (debtor < creditor ? v : -v);
  };
  for (const e of live(group.expenses)) {
    for (const [id, v] of Object.entries(e.shares)) owe(id, e.payer, v);
  }
  // s.from paid s.to: reduces what from owes to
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
    (r[e.payer] ||= { paid: 0, owed: 0 }).paid += e.amount;
    for (const [id, v] of Object.entries(e.shares)) (r[id] ||= { paid: 0, owed: 0 }).owed += v;
  }
  return r;
}

// ---- recurring expenses ----
// n-th occurrence after dateStr; monthly keeps the original day (clamped to month end).
export function addPeriod(dateStr, freq, n = 1) {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (freq === 'weekly') return new Date(Date.UTC(y, m - 1, d + 7 * n)).toISOString().slice(0, 10);
  const idx = m - 1 + n;
  const ny = y + Math.floor(idx / 12);
  const nm = idx % 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return new Date(Date.UTC(ny, nm, Math.min(d, last))).toISOString().slice(0, 10);
}

// Deterministic ids (tplId@date) so two devices never create duplicates.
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
        created.push({ ...t, id, date: d, recur: null, from: t.id, u: now });
        have.add(id);
      }
    }
  }
  return created;
}
