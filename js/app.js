import { state, save, onChange, newGroup, addMember, upsertExpense, deleteItem, addSettlement, runRecurring, touch, isValidGroup, actorId, isAdmin, canManageExpense, canManageSettlement, canManageMember, canRecordPayment, forgetLocalGroup } from './store.js';
import { syncEnabled, syncGroup, fetchRemote, deleteRemoteGroup, leaveRemoteGroup } from './sync.js';
import { scanReceipt } from './ocr.js';
import { t, lang, catName, CATS, CAT_ICON } from './i18n.js';
import { computeShares, validateSplit, netBalances, simplify, pairwise, categoryTotals, monthTotals, paidAndOwed } from './split.js';
import { uid, esc, toPaise, toRupeeStr, fmt, today, fmtDate, initials, colorFor, download, csvCell, upiLink, validUpi, CURRENCIES } from './util.js';

const app = document.getElementById('app');
const ui = { tab: 'exp', simplify: false, q: '', draft: null, modal: null, toast: '', join: null, refocus: null };
let installEvt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installEvt = e;
  render();
});

// ---------- helpers ----------
const G = (id) => state.groups[id];
const liveM = (g) => g.members.filter((m) => !m.del);
const M = (g, id) => g.members.find((m) => m.id === id);
const mname = (g, id) => M(g, id)?.name ?? '?';
const me = (g) => state.me[g.id];
const $ = (id) => document.getElementById(id);
const inviteLink = (g) => location.origin + location.pathname + '#/join/' + g.id;
const nav = (h) => {
  location.hash = h;
};

let toastTimer;
function toast(msg) {
  ui.toast = msg;
  render();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    ui.toast = '';
    const el = document.querySelector('.toast');
    if (el) el.remove();
  }, 2600);
}

const avatar = (g, id) => {
  const n = mname(g, id);
  return `<span class="av" style="background:${colorFor(id)}">${esc(initials(n))}</span>`;
};

// ---------- routing ----------
function route() {
  const h = location.hash.replace(/^#\/?/, '');
  const p = h.split('/');
  return { page: p[0] || 'home', a: p[1], b: p[2], c: p[3] };
}

function render() {
  const r = route();
  let html;
  if (!state.profile.name) html = welcomeView();
  else if (r.page === 'join') html = joinView(r.a);
  else if (r.page === 'g' && G(r.a)) {
    const g = G(r.a);
    if (r.b === 'add' || r.b === 'e') html = formView(g, r.c);
    else html = groupView(g);
  } else html = homeView();
  app.innerHTML = html + (ui.modal ? modalView() : '') + (ui.toast ? `<div class="toast" role="status">${esc(ui.toast)}</div>` : '');
  if (ui.refocus) {
    const el = $(ui.refocus);
    if (el) {
      el.focus();
      const v = el.value;
      el.setSelectionRange?.(v.length, v.length);
    }
    ui.refocus = null;
  }
}

// ---------- views ----------
function langBtn() {
  return `<button class="chip" data-a="lang">${lang() === 'hi' ? 'English' : 'हिंदी'}</button>`;
}

function welcomeView() {
  return `<main class="center card pad">
    <h1>💸 ${t('app')}</h1><p class="muted">${t('tagline')}</p>
    <form data-form="welcome">
      <label>${t('your_name')}<input name="name" required maxlength="40" autofocus autocomplete="name"></label>
      <button class="btn primary block">${t('continue')}</button>
    </form>
    <div class="row center-row">${langBtn()}</div>
  </main>`;
}

function homeView() {
  const gs = Object.values(state.groups).sort((a, b) => (b.u || 0) - (a.u || 0));
  const cards = gs
    .map((g) => {
      const n = netBalances(g)[me(g)] || 0;
      const txt = n > 0 ? `<span class="pos">${t('you_are_owed')} ${fmt(n, g.currency)}</span>` : n < 0 ? `<span class="neg">${t('you_owe')} ${fmt(-n, g.currency)}</span>` : `<span class="muted">${t('settled')}</span>`;
      return `<a class="card pad gcard" href="#/g/${g.id}"><div><b>${esc(g.name)}</b><div class="muted small">${liveM(g).length} ${t('members').toLowerCase()}</div></div><div>${txt}</div></a>`;
    })
    .join('');
  return `<header class="top"><h1>💸 ${t('app')}</h1><div>${installEvt ? `<button class="chip" data-a="install">${t('install')}</button>` : ''}${langBtn()}</div></header>
  <main>
    <p class="muted">${esc(state.profile.name)}</p>
    ${cards || `<p class="muted empty">${t('no_groups')}</p>`}
    <div class="row"><button class="btn primary" data-a="modal" data-v="new">＋ ${t('new_group')}</button><button class="btn" data-a="modal" data-v="join">${t('join')}</button></div>
    ${syncEnabled() ? '' : `<p class="muted small">${t('sync_off')}</p>`}
  </main>`;
}

function modalView() {
  if (ui.modal === 'new')
    return `<div class="overlay"><form class="card pad modal" data-form="newgroup"><h2>${t('new_group')}</h2>
      <label>${t('group_name')}<input name="name" required maxlength="60"></label>
      <label>${t('members_hint')}<input name="members" placeholder="Rahul, Priya"></label>
      <label>${t('currency')}<select name="cur">${CURRENCIES.map((c) => `<option>${c}</option>`).join('')}</select></label>
      <div class="row"><button class="btn primary">${t('create')}</button><button type="button" class="btn" data-a="modal" data-v="">${t('cancel')}</button></div></form></div>`;
  if (ui.modal === 'join')
    return `<div class="overlay"><form class="card pad modal" data-form="joincode"><h2>${t('join')}</h2>
      <label>${t('code')}<input name="code" required></label>
      <div class="row"><button class="btn primary">${t('join')}</button><button type="button" class="btn" data-a="modal" data-v="">${t('cancel')}</button></div></form></div>`;
  return '';
}

function joinView(code) {
  const local = G(code);
  if (local) {
    setTimeout(() => nav('g/' + code), 0);
    return '';
  }
  if (!ui.join || ui.join.code !== code) {
    ui.join = { code, status: 'loading' };
    (async () => {
      try {
        const res = syncEnabled() ? await fetchRemote(code) : null;
        ui.join = res ? { code, status: 'pick', group: res.data } : { code, status: 'fail' };
      } catch {
        ui.join = { code, status: 'fail' };
      }
      render();
    })();
  }
  const j = ui.join;
  if (j.status === 'loading') return `<main class="center card pad"><p>${t('joining')}</p></main>`;
  if (j.status === 'fail') return `<main class="center card pad"><p>${t('join_fail')}</p><a class="btn" href="#/">${t('cancel')}</a></main>`;
  const g = j.group;
  return `<main class="center card pad"><h2>${esc(g.name)}</h2><p>${t('who_are_you')}</p>
    ${g.members.filter((m) => !m.del).map((m) => `<button class="btn block" data-a="joinas" data-v="${esc(m.id)}">${esc(m.name)}</button>`).join('')}
    <button class="btn primary block" data-a="joinas" data-v="__new">${t('none_add_me')}</button></main>`;
}

function groupView(g) {
  const tabs = [['exp', t('expenses')], ['bal', t('balances')], ['chart', t('charts')], ['mem', t('members')]];
  const body = { exp: expTab, bal: balTab, chart: chartTab, mem: memTab }[ui.tab](g);
  const off = !navigator.onLine && syncEnabled() ? `<div class="banner">${t('offline')}</div>` : '';
  return `<header class="top"><a class="back" href="#/">←</a><h1>${esc(g.name)}</h1><div></div></header>${off}
  <nav class="tabs">${tabs.map(([k, l]) => `<button class="${ui.tab === k ? 'on' : ''}" data-a="tab" data-v="${k}">${l}</button>`).join('')}</nav>
  <main>${body}</main>
  <button class="fab" data-a="add" aria-label="${t('add_expense')}">＋</button>`;
}

function expTab(g) {
  const q = ui.q.trim().toLowerCase();
  const list = g.expenses
    .filter((e) => !e.del && (!q || e.desc.toLowerCase().includes(q) || mname(g, e.payer).toLowerCase().includes(q)))
    .sort((a, b) => b.date.localeCompare(a.date) || (b.u || 0) - (a.u || 0));
  const mine = me(g);
  let last = '';
  const rows = list
    .map((e) => {
      const head = e.date !== last ? `<div class="dateh">${fmtDate(e.date, lang())}</div>` : '';
      last = e.date;
      const my = e.shares[mine];
      const lent = e.payer === mine ? e.amount - (my || 0) : 0;
      const side = e.payer === mine ? `<span class="pos">${t('you_are_owed')} ${fmt(lent, g.currency)}</span>` : my ? `<span class="neg">${t('you_owe')} ${fmt(my, g.currency)}</span>` : `<span class="muted">${t('not_involved')}</span>`;
      return `${head}<a class="card pad erow" href="#/g/${g.id}/e/${e.id}"><span class="ic">${CAT_ICON[e.cat] || '📦'}</span>
        <div class="grow"><b>${esc(e.desc)}</b>${e.recur ? ' 🔁' : ''}<div class="muted small">${esc(mname(g, e.payer))} ${t('paid')} ${fmt(e.amount, g.currency)}</div></div><div class="small right">${side}</div></a>`;
    })
    .join('');
  return `<input id="q" class="search" data-b="q" placeholder="🔎 ${t('search')}" value="${esc(ui.q)}">${rows || `<p class="muted empty">${t('empty_exp')}</p>`}`;
}

function txRow(g, x, mine) {
  const cur = g.currency;
  const from = M(g, x.from), to = M(g, x.to);
  const iPay = x.from === mine, iGet = x.to === mine;
  const label = `${iPay ? t('you') : esc(from?.name)} → ${iGet ? t('you') : esc(to?.name)}`;
  let acts = '';
  if (g.currency === 'INR' && iPay) {
    if (to?.upi && validUpi(to.upi)) acts += `<a class="btn primary sm" href="${esc(upiLink({ pa: to.upi, pn: to.name, am: x.amount, tn: g.name }))}">${t('pay_upi')}</a>`;
    else acts += `<span class="muted small">${t('upi_missing')}</span>`;
  }
  if (iGet) {
    const myUpi = M(g, mine)?.upi;
    const msg = t('remind_msg')(from?.name, fmt(x.amount, cur), g.name, myUpi ? 'UPI ' + myUpi : '');
    acts += `<a class="btn sm" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(msg)}">${t('remind')}</a>`;
  }
  if (canRecordPayment(g, x.from, x.to)) acts += `<button class="btn sm" data-a="settle" data-f="${esc(x.from)}" data-to="${esc(x.to)}" data-v="${x.amount}">${t('mark_paid')}</button>`;
  return `<div class="card pad tx"><div class="between"><b>${label}</b><b>${fmt(x.amount, cur)}</b></div><div class="row wrap">${acts}</div></div>`;
}

function balTab(g) {
  const mine = me(g);
  const net = netBalances(g);
  const txs = ui.simplify ? simplify(net) : pairwise(g);
  const members = Object.keys(net).filter((id) => net[id] !== 0 || !M(g, id)?.del);
  const memberRows = members
    .map((id) => `<div class="between mrow"><span>${avatar(g, id)} ${esc(mname(g, id))}${id === mine ? ' (' + t('you') + ')' : ''}</span>${net[id] > 0 ? `<span class="pos">+${fmt(net[id], g.currency)}</span>` : net[id] < 0 ? `<span class="neg">${fmt(net[id], g.currency)}</span>` : `<span class="muted">${t('settled')}</span>`}</div>`)
    .join('');
  const pays = g.settlements
    .filter((s) => !s.del)
    .sort((a, b) => b.date.localeCompare(a.date) || (b.u || 0) - (a.u || 0))
    .map((s) => `<div class="between mrow small"><span>${fmtDate(s.date, lang())} · ${esc(mname(g, s.from))} → ${esc(mname(g, s.to))}</span><span>${fmt(s.amount, g.currency)} ${canManageSettlement(g, s) ? `<button class="link" data-a="delset" data-v="${s.id}">✕</button>` : ''}</span></div>`)
    .join('');
  return `<label class="switch"><input type="checkbox" data-b="simplify" ${ui.simplify ? 'checked' : ''}> ${t('simplify')}</label>
    <p class="muted small">${ui.simplify ? t('simplify_hint') : t('direct_hint')}</p>
    ${txs.length ? txs.map((x) => txRow(g, x, mine)).join('') : `<p class="empty">${t('all_settled')}</p>`}
    <div class="card pad">${memberRows}</div>
    ${pays ? `<h3>${t('history')}</h3><div class="card pad">${pays}</div>` : ''}`;
}

function bars(rows, cur, color) {
  const max = Math.max(1, ...rows.map((r) => r[1]));
  return rows.map(([k, v]) => `<div class="bar"><span>${esc(k)}</span><div class="track"><i style="width:${Math.round((v / max) * 100)}%;background:${color}"></i></div><b>${fmt(v, cur)}</b></div>`).join('');
}

function chartTab(g) {
  const cats = categoryTotals(g).map(([c, v]) => [`${CAT_ICON[c] || ''} ${catName(c)}`, v]);
  const months = monthTotals(g);
  const po = paidAndOwed(g);
  const max = Math.max(1, ...Object.values(po).flatMap((x) => [x.paid, x.owed]));
  const people = Object.entries(po)
    .map(([id, x]) => `<div class="bar2"><b>${esc(mname(g, id))}</b>
      <div class="track"><i style="width:${(x.paid / max) * 100}%;background:#16a34a"></i></div><small>${t('paid')} ${fmt(x.paid, g.currency)}</small>
      <div class="track"><i style="width:${(x.owed / max) * 100}%;background:#f97316"></i></div><small>${t('your_share')} ${fmt(x.owed, g.currency)}</small></div>`)
    .join('');
  const total = g.expenses.filter((e) => !e.del).reduce((a, e) => a + e.amount, 0);
  if (!total) return `<p class="muted empty">${t('empty_exp')}</p>`;
  return `<div class="card pad"><div class="between"><span>${t('total')}</span><b>${fmt(total, g.currency)}</b></div></div>
    <h3>${t('spend_cat')}</h3><div class="card pad">${bars(cats, g.currency, '#6366f1')}</div>
    <h3>${t('spend_month')}</h3><div class="card pad">${bars(months, g.currency, '#0ea5e9')}</div>
    <h3>${t('paid_owed')}</h3><div class="card pad">${people}</div>`;
}

function memTab(g) {
  const net = netBalances(g);
  const rows = liveM(g)
    .map((m) => `<div class="mrow"><div class="between">${'<span>' + avatar(g, m.id) + ' <b>' + esc(m.name) + '</b>' + (m.id === me(g) ? ' (' + t('you') + ')' : '') + (m.admin ? ' · Admin' : '') + '</span>'}${isAdmin(g) && m.id !== me(g) && !(net[m.id] || 0) ? `<button class="link" data-a="rmmember" data-v="${m.id}">${t('remove')}</button>` : ''}</div>
      <input class="upi" data-b="upi" data-id="${m.id}" placeholder="${t('upi_id')} (name@bank)" value="${esc(m.upi || '')}" ${canManageMember(g, m) ? '' : 'readonly'} ${g.currency === 'INR' ? '' : 'hidden'}></div>`)
    .join('');
  const link = inviteLink(g);
  const last = state.lastSync[g.id];
  return `<div class="card pad">${rows}
      ${isAdmin(g) ? `<form data-form="addmember" class="row"><input name="name" required maxlength="40" placeholder="${t('add_member')}"><button class="btn">＋</button></form>` : ''}</div>
    <h3>${t('invite')}</h3>
    <div class="card pad">${syncEnabled() ? `<input readonly value="${esc(link)}">
      <div class="row"><button class="btn" data-a="copy" data-v="${esc(link)}">${t('copy_link')}</button><button class="btn primary" data-a="share">${t('share')}</button></div>
      <p class="muted small">${t('code')}: <b>${g.id}</b></p>
      <div class="row"><button class="btn" data-a="sync">${t('sync_now')}</button>${last ? `<span class="muted small">${t('synced')} ${new Date(last).toLocaleTimeString()}</span>` : ''}</div>` : `<p class="muted small">${t('sync_off')}</p>`}</div>
    <div class="row"><button class="btn" data-a="csv">${t('export_csv')}</button>
      <button class="btn danger" data-a="${isAdmin(g) ? 'deletecloud' : 'leavegroup'}">${isAdmin(g) ? t('delete_everywhere') : t('leave_group')}</button></div>`;
}

// ---------- expense form ----------
function newDraft(g, e) {
  const ms = liveM(g);
  const d = { id: e?.id || uid(10), desc: e?.desc || '', amount: e ? toRupeeStr(e.amount) : '', payer: e?.payer || me(g), date: e?.date || today(), cat: e?.cat || 'food', type: e?.split.type || 'equal', who: {}, exact: {}, pct: {}, shr: {}, items: [], recur: e?.recur || '', note: e?.note || '', scanning: false, scanPct: 0 };
  for (const m of ms) {
    d.who[m.id] = !e || (e.split.type === 'equal' ? e.split.who.includes(m.id) : true);
    d.shr[m.id] = '1';
  }
  if (e) {
    const s = e.split;
    if (s.type === 'exact') for (const [k, v] of Object.entries(s.exact)) d.exact[k] = toRupeeStr(v);
    if (s.type === 'pct') for (const m of ms) d.pct[m.id] = s.pct[m.id] ? String(s.pct[m.id]) : '';
    if (s.type === 'shr') for (const m of ms) d.shr[m.id] = s.shr[m.id] ? String(s.shr[m.id]) : '0';
    if (s.type === 'items') d.items = s.items.map((i) => ({ name: i.name, price: toRupeeStr(i.price), who: Object.fromEntries(i.who.map((w) => [w, true])) }));
  }
  return d;
}

function buildSplit(g, d) {
  const ms = liveM(g);
  const s = { type: d.type };
  if (d.type === 'equal') s.who = ms.filter((m) => d.who[m.id]).map((m) => m.id);
  if (d.type === 'exact') {
    s.exact = {};
    for (const m of ms) if (toPaise(d.exact[m.id]) > 0) s.exact[m.id] = toPaise(d.exact[m.id]);
  }
  if (d.type === 'pct') {
    s.pct = {};
    for (const m of ms) if (parseFloat(d.pct[m.id]) > 0) s.pct[m.id] = parseFloat(d.pct[m.id]);
  }
  if (d.type === 'shr') {
    s.shr = {};
    for (const m of ms) if (parseFloat(d.shr[m.id]) > 0) s.shr[m.id] = parseFloat(d.shr[m.id]);
  }
  if (d.type === 'items')
    s.items = d.items.map((i) => ({ name: i.name.trim() || '?', price: toPaise(i.price), who: ms.filter((m) => i.who[m.id]).map((m) => m.id) }));
  return s;
}

function totalOf(d) {
  const a = toPaise(d.amount);
  if (d.type === 'items' && !a) return d.items.reduce((x, i) => x + toPaise(i.price), 0);
  return a;
}

function hintText(g, d) {
  const cur = g.currency, total = toPaise(d.amount);
  if (d.type === 'exact') {
    const sum = liveM(g).reduce((a, m) => a + toPaise(d.exact[m.id]), 0);
    return `${t('total')}: ${fmt(sum, cur)} / ${fmt(total, cur)}  (${fmt(total - sum, cur)})`;
  }
  if (d.type === 'pct') return `${liveM(g).reduce((a, m) => a + (parseFloat(d.pct[m.id]) || 0), 0)}% / 100%`;
  if (d.type === 'items') {
    const sub = d.items.reduce((a, i) => a + toPaise(i.price), 0);
    return `${t('items')}: ${fmt(sub, cur)} · ${t('extras')}: ${fmt((total || sub) - sub, cur)}`;
  }
  return '';
}

function formView(g, eid) {
  if (eid) {
    const found = g.expenses.find((x) => x.id === eid && !x.del);
    if (!found || !canManageExpense(g, found)) {
      if (!found) return `<main class="card pad"><p class="empty">${t('empty_exp')}</p><a class="btn" href="#/g/${g.id}">←</a></main>`;
      const shares = Object.entries(found.shares).map(([id, v]) => `${esc(mname(g, id))}: ${fmt(v, g.currency)}`).join(' · ');
      return `<header class=\"top\"><a class=\"back\" href=\"#/g/${g.id}\">←</a><h1>${esc(found.desc)}</h1><div></div></header>
        <main><div class=\"card pad\"><div class=\"between\"><b>${fmt(found.amount, g.currency)}</b><span>${fmtDate(found.date, lang())}</span></div>
        <p class=\"muted\">${esc(mname(g, found.payer))} ${t('paid')}</p><p>${shares}</p>
        <p class=\"muted small\">${t('only_owner_admin')}</p></div></main>`;
    }
  }
  if (!ui.draft || ui.draft.gid !== g.id || (eid && ui.draft.id !== eid)) {
    const e = eid ? g.expenses.find((x) => x.id === eid && !x.del) : null;
    ui.draft = { ...newDraft(g, e), gid: g.id };
  }
  const d = ui.draft;
  const ms = liveM(g);
  const types = ['equal', 'exact', 'pct', 'shr', 'items'];
  const chk = (path, v, label, id) => `<label class="chk"><input type="checkbox" data-b="${path}" ${v ? 'checked' : ''}> ${label}</label>`;
  let part = '';
  if (d.type === 'equal') part = ms.map((m) => chk('who.' + m.id, d.who[m.id], esc(m.name))).join('');
  if (d.type === 'exact') part = ms.map((m) => `<div class="between mrow"><span>${esc(m.name)}</span><input class="num" inputmode="decimal" data-b="exact.${m.id}" value="${esc(d.exact[m.id] ?? '')}" placeholder="0"></div>`).join('');
  if (d.type === 'pct') part = ms.map((m) => `<div class="between mrow"><span>${esc(m.name)}</span><input class="num" inputmode="decimal" data-b="pct.${m.id}" value="${esc(d.pct[m.id] ?? '')}" placeholder="%"></div>`).join('');
  if (d.type === 'shr') part = ms.map((m) => `<div class="between mrow"><span>${esc(m.name)}</span><input class="num" inputmode="decimal" data-b="shr.${m.id}" value="${esc(d.shr[m.id] ?? '')}"></div>`).join('');
  if (d.type === 'items')
    part = `<label class="btn block scanbtn">📷 ${d.scanning ? t('scanning') + ' ' + Math.round(d.scanPct * 100) + '%' : t('scan')}<input type="file" accept="image/*" data-b="scan" hidden ${d.scanning ? 'disabled' : ''}></label>` +
      d.items.map((it, i) => `<div class="card pad item"><div class="row"><input data-b="items.${i}.name" value="${esc(it.name)}" placeholder="${t('item_name')}"><input class="num" inputmode="decimal" data-b="items.${i}.price" value="${esc(it.price)}" placeholder="${t('price')}"><button class="link" data-a="rmitem" data-v="${i}">✕</button></div>
        <div class="row wrap">${ms.map((m) => chk(`items.${i}.who.${m.id}`, it.who[m.id], esc(m.name))).join('')}</div></div>`).join('') +
      `<button class="btn" data-a="additem">＋ ${t('add_item')}</button>`;
  return `<header class="top"><a class="back" href="#/g/${g.id}">←</a><h1>${eid ? t('edit') : t('add_expense')}</h1><div></div></header>
  <main><form data-form="expense">
    <label>${t('desc')}<input data-b="desc" value="${esc(d.desc)}" maxlength="80" required></label>
    <label>${d.type === 'items' ? t('total_bill') : t('amount')} (${g.currency})<input class="big" inputmode="decimal" data-b="amount" value="${esc(d.amount)}" placeholder="0"></label>
    <div class="row"><label class="grow">${t('paid_by')}<select data-b="payer">${ms.map((m) => `<option value="${m.id}" ${m.id === d.payer ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select></label>
    <label class="grow">${t('date')}<input type="date" data-b="date" value="${esc(d.date)}"></label></div>
    <div class="row"><label class="grow">${t('category')}<select data-b="cat">${CATS.map((c) => `<option value="${c}" ${c === d.cat ? 'selected' : ''}>${CAT_ICON[c]} ${catName(c)}</option>`).join('')}</select></label>
    <label class="grow">${t('repeat')}<select data-b="recur">${[['', t('no_repeat')], ['weekly', t('weekly')], ['monthly', t('monthly')]].map(([v, l]) => `<option value="${v}" ${v === d.recur ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>
    <div class="seg">${types.map((k) => `<button type="button" class="${d.type === k ? 'on' : ''}" data-a="stype" data-v="${k}">${t(k)}</button>`).join('')}</div>
    <div class="card pad">${part}<p id="hint" class="muted small">${hintText(g, d)}</p></div>
    <label>${t('note')}<input data-b="note" value="${esc(d.note)}" maxlength="200"></label>
    <div class="row"><button class="btn primary grow">${t('save')}</button>${eid ? `<button type="button" class="btn danger" data-a="delexp" data-v="${eid}">${t('delete')}</button>` : ''}</div>
  </form></main>`;
}

// ---------- events ----------
function setPath(obj, path, val) {
  const k = path.split('.');
  let o = obj;
  for (let i = 0; i < k.length - 1; i++) o = o[k[i]];
  o[k[k.length - 1]] = val;
}

function curGroup() {
  const r = route();
  return r.page === 'g' ? G(r.a) : null;
}

document.addEventListener('click', async (ev) => {
  const el = ev.target.closest('[data-a]');
  if (!el) return;
  const a = el.dataset.a, v = el.dataset.v;
  const g = curGroup();
  switch (a) {
    case 'lang':
      state.profile.lang = lang() === 'hi' ? 'en' : 'hi';
      save();
      break;
    case 'install':
      installEvt?.prompt();
      installEvt = null;
      render();
      break;
    case 'modal':
      ui.modal = v || null;
      render();
      break;
    case 'tab':
      ui.tab = v;
      render();
      break;
    case 'add':
      ui.draft = null;
      nav(`g/${g.id}/add`);
      break;
    case 'stype':
      ui.draft.type = v;
      if (v === 'items' && !ui.draft.items.length) ui.draft.items.push({ name: '', price: '', who: { ...ui.draft.who } });
      render();
      break;
    case 'additem':
      ui.draft.items.push({ name: '', price: '', who: Object.fromEntries(liveM(g).map((m) => [m.id, true])) });
      render();
      break;
    case 'rmitem':
      ui.draft.items.splice(+v, 1);
      render();
      break;
    case 'delexp':
      if (!canManageExpense(g, g.expenses.find((x) => x.id === v))) return toast(t('permission_denied'));
      if (confirm(t('del_confirm'))) {
        deleteItem(g, 'expenses', v);
        ui.draft = null;
        nav('g/' + g.id);
      }
      break;
    case 'settle':
      if (!canRecordPayment(g, el.dataset.f, el.dataset.to)) return toast(t('permission_denied'));
      if (confirm(`${mname(g, el.dataset.f)} → ${mname(g, el.dataset.to)}: ${fmt(+v, g.currency)}?`)) addSettlement(g, el.dataset.f, el.dataset.to, +v);
      break;
    case 'delset':
      if (canManageSettlement(g, g.settlements.find((x) => x.id === v))) deleteItem(g, 'settlements', v);
      else toast(t('permission_denied'));
      break;
    case 'rmmember': {
      if (!isAdmin(g)) return toast(t('permission_denied'));
      const m = M(g, v);
      m.del = true;
      m.u = Date.now();
      touch(g);
      save();
      break;
    }
    case 'copy':
      try {
        await navigator.clipboard.writeText(v);
        toast(t('copied'));
      } catch {
        toast(v);
      }
      break;
    case 'share': {
      const text = `${g.name} – ${t('app')}`;
      if (navigator.share) navigator.share({ title: text, text, url: inviteLink(g) }).catch(() => {});
      else window.open('https://wa.me/?text=' + encodeURIComponent(text + ' ' + inviteLink(g)), '_blank', 'noopener');
      break;
    }
    case 'sync':
      try {
        const result = await syncGroup(g.id);
        if (result === 'deleted' || result === 'removed') {
          forgetLocalGroup(g.id);
          nav('');
          toast(t(result === 'removed' ? 'removed_elsewhere' : 'group_deleted_elsewhere'));
        } else toast(t('synced'));
      } catch {
        toast('Sync failed');
      }
      break;
    case 'csv':
      exportCsv(g);
      break;
    case 'leavegroup': {
      if (Object.values(netBalances(g)).some((n) => n !== 0) && netBalances(g)[me(g)] !== 0) return toast(t('settle_before_leave'));
      if (!confirm(t('leave_group_confirm'))) break;
      const ok = await leaveRemoteGroup(g.id).catch(() => false);
      if (ok) {
        forgetLocalGroup(g.id);
        nav('');
      } else toast(t('offline_action'));
      break;
    }
    case 'deletecloud':
      if (!isAdmin(g) || !confirm(t('delete_everywhere_confirm'))) break;
      if (await deleteRemoteGroup(g.id).catch(() => false)) {
        forgetLocalGroup(g.id);
        nav('');
      } else {
        toast(t('offline_action'));
      }
      break;
    case 'joinas':
      joinAs(v);
      break;
  }
});

document.addEventListener('input', (ev) => onBind(ev, false));
document.addEventListener('change', (ev) => onBind(ev, true));

function onBind(ev, isChange) {
  const el = ev.target.closest('[data-b]');
  if (!el) return;
  const b = el.dataset.b;
  const g = curGroup();
  if (b === 'q') {
    if (isChange) return;
    ui.q = el.value;
    ui.refocus = 'q';
    render();
    return;
  }
  if (b === 'simplify') {
    ui.simplify = el.checked;
    render();
    return;
  }
  if (b === 'upi') {
    if (!isChange) return;
    const m = M(g, el.dataset.id);
    if (!canManageMember(g, m)) return toast(t('permission_denied'));
    const val = el.value.trim();
    if (val && !validUpi(val)) {
      toast(t('err_upi'));
      return;
    }
    m.upi = val;
    m.u = Date.now();
    touch(g);
    save(true);
    return;
  }
  const d = ui.draft;
  if (!d) return;
  if (b === 'scan') {
    if (isChange && el.files[0]) runScan(g, el.files[0]);
    return;
  }
  const checkbox = el.type === 'checkbox';
  if (checkbox && !isChange) return;
  setPath(d, b, checkbox ? el.checked : el.value);
  if (checkbox || b === 'payer') return;
  const h = $('hint');
  if (h) h.textContent = hintText(g, d);
}

async function runScan(g, file) {
  const d = ui.draft;
  d.scanning = true;
  d.scanPct = 0;
  render();
  try {
    const r = await scanReceipt(file, (p) => {
      d.scanPct = p;
      const b = document.querySelector('.scanbtn');
      if (b && b.firstChild) b.firstChild.textContent = `📷 ${t('scanning')} ${Math.round(p * 100)}%`;
    });
    if (!r.items.length) toast(t('ocr_none'));
    const all = Object.fromEntries(liveM(g).map((m) => [m.id, true]));
    if (r.items.length) {
      d.items = r.items.map((i) => ({ name: i.name, price: toRupeeStr(i.price), who: { ...all } }));
      if (r.total) d.amount = toRupeeStr(r.total);
    }
  } catch {
    toast(t('ocr_fail'));
  }
  d.scanning = false;
  render();
}

document.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = ev.target.closest('[data-form]');
  if (!f) return;
  const fd = new FormData(f);
  const g = curGroup();
  switch (f.dataset.form) {
    case 'welcome':
      state.profile.name = String(fd.get('name')).trim();
      save();
      break;
    case 'newgroup': {
      const names = String(fd.get('members') || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 30);
      const ng = newGroup(String(fd.get('name')).trim(), String(fd.get('cur')), names, state.profile.name);
      ui.modal = null;
      ui.tab = 'exp';
      nav('g/' + ng.id);
      syncGroup(ng.id).catch(() => {});
      break;
    }
    case 'joincode': {
      const raw = String(fd.get('code')).trim().toLowerCase();
      const m = raw.match(/#\/join\/([a-z2-9]{16,64})/) || raw.match(/^([a-z2-9]{16,64})$/);
      ui.modal = null;
      if (m) nav('join/' + m[1]);
      else toast(t('join_fail'));
      render();
      break;
    }
    case 'addmember':
      if (isAdmin(g)) addMember(g, String(fd.get('name')).trim());
      else toast(t('permission_denied'));
      break;
    case 'expense':
      saveExpense(g);
      break;
  }
});

function saveExpense(g) {
  const d = ui.draft;
  const old = g.expenses.find((x) => x.id === d.id);
  if (old && !canManageExpense(g, old)) return toast(t('permission_denied'));
  if (!d.desc.trim()) return toast(t('err_desc'));
  const total = totalOf(d);
  const split = buildSplit(g, d);
  const err = validateSplit(total, split);
  if (err) return toast(t(err));
  const e = { id: d.id, desc: d.desc.trim(), amount: total, payer: d.payer, date: d.date || today(), cat: d.cat, split, shares: computeShares(total, split), recur: d.recur || null, note: d.note.trim(), createdBy: old?.createdBy || actorId(g) };
  if (old?.from) e.from = old.from;
  upsertExpense(g, e);
  runRecurring(g);
  save(true);
  ui.draft = null;
  nav('g/' + g.id);
}

function exportCsv(g) {
  const ms = g.members;
  const head = ['Date', 'Description', 'Category', 'Amount', 'Paid by', ...ms.map((m) => 'Share: ' + m.name)];
  const rows = g.expenses
    .filter((e) => !e.del)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((e) => [e.date, e.desc, e.cat, (e.amount / 100).toFixed(2), mname(g, e.payer), ...ms.map((m) => ((e.shares[m.id] || 0) / 100).toFixed(2))]);
  const pay = g.settlements.filter((s) => !s.del).map((s) => [s.date, 'Payment', 'settlement', (s.amount / 100).toFixed(2), mname(g, s.from), ...ms.map((m) => (m.id === s.to ? (-s.amount / 100).toFixed(2) : '0.00'))]);
  download(`${g.name.replace(/[^\w\-]+/g, '_')}.csv`, '\ufeff' + [head, ...rows, ...pay].map((r) => r.map(csvCell).join(',')).join('\n'));
}

function joinAs(v) {
  const j = ui.join;
  if (!j || j.status !== 'pick') return;
  const g = j.group;
  g.id = j.code;
  let id = v;
  if (v === '__new') {
    id = uid(6);
    g.members.push({ id, name: state.profile.name, upi: '', u: Date.now() });
    g.u = Date.now();
  }
  state.groups[g.id] = g;
  state.me[g.id] = id;
  save(true);
  ui.join = null;
  syncGroup(g.id).catch(() => {});
  nav('g/' + g.id);
}

// ---------- sync loop & lifecycle ----------
let syncTimer;
async function autoSync() {
  const g = curGroup();
  if (!g || !syncEnabled()) return;
  const before = JSON.stringify(g);
  try {
    const result = await syncGroup(g.id);
    if (result === 'deleted' || result === 'removed') {
      forgetLocalGroup(g.id);
      nav('');
      toast(t(result === 'removed' ? 'removed_elsewhere' : 'group_deleted_elsewhere'));
      return;
    }
  } catch {
    return;
  }
  if (route().b !== 'add' && route().b !== 'e' && JSON.stringify(G(g.id)) !== before) render();
}
onChange(() => {
  render();
  clearTimeout(syncTimer);
  syncTimer = setTimeout(autoSync, 1500);
});
window.addEventListener('hashchange', () => {
  if (route().b !== 'add' && route().b !== 'e') ui.draft = null;
  render();
  window.scrollTo(0, 0);
  autoSync();
});
window.addEventListener('online', () => {
  render();
  autoSync();
});
window.addEventListener('offline', render);
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && autoSync());
setInterval(() => document.visibilityState === 'visible' && autoSync(), 20000);

for (const g of Object.values(state.groups)) if (isValidGroup(g) && runRecurring(g)) save(true);
render();
autoSync();

if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('./sw.js').catch(() => {});
