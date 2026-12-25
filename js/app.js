import {
  state, save, onChange, newGroup, ensurePersonalWallet, addMember, upsertExpense, deleteItem,
  addSettlement, runRecurring, touch, isValidGroup, actorId, isAdmin, canManageExpense,
  canManageSettlement, canManageMember, canRecordPayment, forgetLocalGroup,
} from './store.js';
import { syncEnabled, onSyncStatus, getSyncStatus, syncGroup, fetchRemote, deleteRemoteGroup, leaveRemoteGroup } from './sync.js';
import { scanReceipt } from './ocr.js';
import { qrSvg } from './qr.js';
import { t, lang, catName, CATS, CAT_ICON } from './i18n.js';
import {
  computeShares, validateSplit, expensePayers, validatePayers, netBalances, simplify,
  pairwise, categoryTotals, monthTotals, paidAndOwed,
} from './split.js';
import {
  uid, sha256Hex, esc, toPaise, toRupeeStr, fmt, today, fmtDate, fmtDateTime,
  initials, colorFor, download, csvCell, upiLink, validUpi, CURRENCIES,
} from './util.js';

const app = document.getElementById('app');
const printSheet = document.getElementById('print-sheet');

const ui = {
  tab: 'exp',
  simplify: false,
  q: '',
  catFilter: 'all',
  sort: 'newest',
  draft: null,
  modal: null,
  modalBusy: false,
  toast: '',
  join: null,
  swWaiting: null,
};

let installEvt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installEvt = e;
  render();
});

// ---------- Theme ----------
function applyTheme() {
  const th = state.profile.theme || 'system';
  if (th === 'dark' || th === 'light') document.documentElement.dataset.theme = th;
  else delete document.documentElement.dataset.theme;
}
applyTheme();

function themeBtn() {
  const th = state.profile.theme || 'system';
  const icon = th === 'dark' ? '🌙' : th === 'light' ? '☀️' : '◐';
  const label = th === 'dark' ? t('theme_dark') : th === 'light' ? t('theme_light') : t('theme_system');
  return `<button class="chip" data-a="theme" title="${esc(label)}" aria-label="${esc(label)}">${icon}</button>`;
}

// ---------- Helpers ----------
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
  let el = document.querySelector('.toast');
  if (!el) {
    el = document.createElement('div');
    el.className = 'toast';
    el.setAttribute('role', 'status');
    app.appendChild(el);
  }
  el.textContent = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    ui.toast = '';
    el.remove();
  }, 2600);
}

const avatar = (g, id) => {
  const n = mname(g, id);
  return `<span class="av" style="background:${colorFor(id)}">${esc(initials(n))}</span>`;
};

function payerLabel(g, e) {
  const p = Object.keys(expensePayers(e));
  if (p.length <= 1) return esc(mname(g, p[0] || e.payer));
  return `${esc(mname(g, p[0]))} +${p.length - 1}`;
}

// ---------- Routing & Scroll-Preserving Render ----------
function route() {
  const h = location.hash.replace(/^#\/?/, '');
  const p = h.split('/');
  return { page: p[0] || 'home', a: p[1], b: p[2], c: p[3] };
}

let lastRouteKey = '';
function render() {
  const r = route();
  const routeKey = `${r.page}/${r.a || ''}/${r.b || ''}/${ui.tab}`;
  const sameView = routeKey === lastRouteKey;
  const winY = sameView ? window.scrollY : 0;
  const tabsLeft = sameView ? document.querySelector('.tabs')?.scrollLeft || 0 : 0;
  const segLeft = sameView ? document.querySelector('.seg')?.scrollLeft || 0 : 0;
  lastRouteKey = routeKey;

  let html;
  if (!state.profile.name) html = welcomeView();
  else if (r.page === 'join') html = joinView(r.a);
  else if (r.page === 'g' && G(r.a)) {
    const g = G(r.a);
    if (g.personal && (ui.tab === 'bal' || ui.tab === 'mem')) ui.tab = 'exp';
    if (r.b === 'add' || r.b === 'e') html = formView(g, r.c);
    else html = groupView(g);
  } else html = homeView();

  const swBar = ui.swWaiting
      ? `<div class="sw-bar"><span>✨ ${esc(t('sw_update'))}</span><button class="chip" data-a="swrefresh">${esc(t('sw_refresh'))}</button></div>`
      : '';

  app.innerHTML =
      swBar +
      html +
      (ui.modal ? modalView() : '') +
      (ui.toast ? `<div class="toast" role="status">${esc(ui.toast)}</div>` : '');

  if (sameView) {
    if (tabsLeft) {
      const tb = document.querySelector('.tabs');
      if (tb) tb.scrollLeft = tabsLeft;
    }
    if (segLeft) {
      const sg = document.querySelector('.seg');
      if (sg) sg.scrollLeft = segLeft;
    }
    window.scrollTo(0, winY);
  }
}

// ---------- Sync Indicator (Targeted DOM patch) ----------
function syncPillHtml(g) {
  const st = getSyncStatus(g);
  if (st === 'off') return '';
  if (st === 'local') {
    return `<span id="sync-pill" class="sync-pill" title="${esc(t('personal_notice'))}"><i class="dot local"></i>${esc(t('st_local'))}</span>`;
  }
  const labelMap = {
    synced: t('st_synced'),
    syncing: t('st_syncing'),
    dirty: t('st_dirty'),
    offline: t('st_offline'),
    error: t('st_error'),
  };
  return `<button id="sync-pill" class="sync-pill" data-a="sync" title="${esc(t('sync_now'))}"><i class="dot ${st}"></i><span>${esc(labelMap[st] || t('st_synced'))}</span></button>`;
}

onSyncStatus((gid) => {
  const g = curGroup();
  if (!g || g.id !== gid) return;
  const el = $('sync-pill');
  if (el) {
    const wrap = document.createElement('div');
    wrap.innerHTML = syncPillHtml(g);
    if (wrap.firstElementChild) el.replaceWith(wrap.firstElementChild);
  }
});

// ---------- Views ----------
function langBtn() {
  return `<button class="chip" data-a="lang">${lang() === 'hi' ? 'EN' : 'हिंदी'}</button>`;
}

function welcomeView() {
  return `<main class="center card pad">
    <h1>💸 ${t('app')}</h1><p class="muted">${t('tagline')}</p>
    <form data-form="welcome">
      <label>${t('your_name')}<input name="name" required maxlength="40" autofocus autocomplete="name"></label>
      <label>${t('default_upi')}<input name="upi" maxlength="100" placeholder="name@bank"></label>
      <button class="btn primary block">${t('continue')}</button>
    </form>
    <div class="row center-row">${themeBtn()}${langBtn()}</div>
  </main>`;
}

function homeView() {
  const all = Object.values(state.groups).sort((a, b) => (b.u || 0) - (a.u || 0));
  const personal = all.find((g) => g.personal);
  const splitGroups = all.filter((g) => !g.personal);

  const pTotal = personal ? personal.expenses.filter((e) => !e.del).reduce((a, e) => a + e.amount, 0) : 0;
  const personalCard = personal
      ? `<a class="card pcard pad gcard" href="#/g/${personal.id}"><div><b>👛 ${esc(personal.name)}</b><div class="muted small">${esc(t('personal_sub'))}</div></div><div><b>${fmt(pTotal, personal.currency)}</b></div></a>`
      : `<button class="card pad gcard btn block" data-a="openpersonal"><div><b>👛 ${esc(t('personal_wallet'))}</b><div class="muted small">${esc(t('personal_sub'))}</div></div><span class="pos">＋</span></button>`;

  const cards = splitGroups
      .map((g) => {
        const n = netBalances(g)[me(g)] || 0;
        const txt =
            n > 0
                ? `<span class="pos">${t('you_are_owed')} ${fmt(n, g.currency)}</span>`
                : n < 0
                    ? `<span class="neg">${t('you_owe')} ${fmt(-n, g.currency)}</span>`
                    : `<span class="muted">${t('settled')}</span>`;
        return `<a class="card pad gcard" href="#/g/${g.id}"><div><b>${esc(g.name)}</b><div class="muted small">${liveM(g).length} ${t('members').toLowerCase()}</div></div><div>${txt}</div></a>`;
      })
      .join('');

  return `<header class="top"><h1>💸 ${t('app')}</h1><div>${installEvt ? `<button class="chip" data-a="install">${t('install')}</button>` : ''}${themeBtn()}${langBtn()}</div></header>
  <main>
    <div class="between"><span class="muted">👤 <b>${esc(state.profile.name)}</b>${state.profile.upi ? ` · <span class="small">${esc(state.profile.upi)}</span>` : ''}</span><button class="link primary" data-a="openmodal" data-v="profile">${t('edit_profile')}</button></div>
    ${personalCard}
    ${cards || `<p class="muted empty">${t('no_groups')}</p>`}
    <div class="row"><button class="btn primary grow" data-a="openmodal" data-v="new">＋ ${t('new_group')}</button><button class="btn grow" data-a="openmodal" data-v="join">${t('join')}</button></div>
    ${syncEnabled() ? '' : `<p class="muted small">${t('sync_off')}</p>`}
  </main>`;
}

function modalView() {
  const m = ui.modal;
  if (!m) return '';
  if (m.type === 'new') {
    return `<div class="overlay"><form class="card pad modal" data-form="newgroup"><h2>${t('new_group')}</h2>
      <label>${t('group_name')}<input name="name" required maxlength="60" autofocus></label>
      <label>${t('members_hint')}<input name="members" placeholder="Rahul, Priya"></label>
      <label>${t('currency')}<select name="cur">${CURRENCIES.map((c) => `<option>${c}</option>`).join('')}</select></label>
      <div class="row"><button class="btn primary">${t('create')}</button><button type="button" class="btn" data-a="closemodal">${t('cancel')}</button></div></form></div>`;
  }
  if (m.type === 'join') {
    return `<div class="overlay"><form class="card pad modal" data-form="joincode"><h2>${t('join')}</h2>
      <label>${t('code')}<input name="code" required autofocus></label>
      <div class="row"><button class="btn primary">${t('join')}</button><button type="button" class="btn" data-a="closemodal">${t('cancel')}</button></div></form></div>`;
  }
  if (m.type === 'profile') {
    return `<div class="overlay"><form class="card pad modal" data-form="profile"><h2>${t('profile')}</h2>
      <label>${t('your_name')}<input name="name" required maxlength="40" value="${esc(state.profile.name)}"></label>
      <label>${t('default_upi')}<input name="upi" maxlength="100" placeholder="name@bank" value="${esc(state.profile.upi || '')}"></label>
      <div class="row"><button class="btn primary">${t('save')}</button><button type="button" class="btn" data-a="closemodal">${t('cancel')}</button></div></form></div>`;
  }
  if (m.type === 'settle') {
    const g = curGroup();
    if (!g) return '';
    return `<div class="overlay"><form class="card pad modal" data-form="settle"><h2>${t('record_payment')}</h2>
      <p class="muted small"><b>${esc(mname(g, m.from))} → ${esc(mname(g, m.to))}</b></p>
      <label>${t('amount')} (${g.currency})<input class="big" name="amount" inputmode="decimal" required value="${esc(m.amountStr)}"></label>
      <label>${t('date')}<input type="date" name="date" required value="${esc(m.date)}"></label>
      <label>${t('note')}<input name="note" maxlength="120" placeholder="UPI / Cash"></label>
      <div class="row"><button class="btn primary">${t('save')}</button><button type="button" class="btn" data-a="closemodal">${t('cancel')}</button></div></form></div>`;
  }
  if (m.type === 'qr') {
    let svg = '';
    try {
      svg = qrSvg(m.link);
    } catch {
      svg = `<p class="muted small">QR unavailable</p>`;
    }
    return `<div class="overlay"><div class="card pad modal" style="text-align:center"><h2>${t('qr_title')}</h2>
      <div><b>${esc(m.toName)}</b> · <b>${esc(m.amountFmt)}</b></div>
      <div class="muted small">${esc(m.upi)}</div>
      <div class="qr-box">${svg}</div>
      <div class="row center-row"><button type="button" class="btn sm" data-a="copy" data-v="${esc(m.upi)}">${t('copy_upi')}</button><button type="button" class="btn primary sm" data-a="closemodal">${t('close')}</button></div></div></div>`;
  }
  if (m.type === 'confirm') {
    return `<div class="overlay"><div class="card pad modal"><h2>${esc(m.title || t('confirm_btn'))}</h2>
      <p>${esc(m.msg)}</p>
      <div class="row"><button type="button" class="btn ${m.danger ? 'danger' : 'primary'}" data-a="confirmok" ${ui.modalBusy ? 'disabled' : ''}>${esc(m.okLabel || t('confirm_btn'))}</button><button type="button" class="btn" data-a="closemodal" ${ui.modalBusy ? 'disabled' : ''}>${t('cancel')}</button></div></div></div>`;
  }
  return '';
}

function joinView(code) {
  const local = G(code);
  if (local) {
    setTimeout(() => nav('g/' + code), 0);
    return '';
  }
  if (!ui.join || ui.join.code !== code) {
    ui.join = { code, status: 'loading', myCred: '' };
    (async () => {
      try {
        const [res, myCred] = await Promise.all([
          syncEnabled() ? fetchRemote(code) : Promise.resolve(null),
          sha256Hex(state.profile.secret),
        ]);
        ui.join = res ? { code, status: 'pick', group: res.data, myCred } : { code, status: 'fail', myCred };
      } catch {
        ui.join = { code, status: 'fail', myCred: '' };
      }
      render();
    })();
  }
  const j = ui.join;
  if (j.status === 'loading') return `<main class="center card pad"><p>${t('joining')}</p></main>`;
  if (j.status === 'fail') return `<main class="center card pad"><p>${t('join_fail')}</p><a class="btn" href="#/">${t('cancel')}</a></main>`;
  const g = j.group;
  const memberBtns = g.members
      .filter((m) => !m.del)
      .map((m) => {
        const claimedByOther = !!m.cred && m.cred !== j.myCred;
        const isMine = !!m.cred && m.cred === j.myCred;
        if (claimedByOther) {
          return `<button class="btn block" disabled>${esc(m.name)} <span class="badge">🔒 ${esc(t('already_joined'))}</span></button>`;
        }
        return `<button class="btn block" data-a="joinas" data-v="${esc(m.id)}">${esc(m.name)}${isMine ? ` <span class="badge">${esc(t('this_device'))}</span>` : ''}</button>`;
      })
      .join('');

  return `<main class="center card pad"><h2>${esc(g.name)}</h2><p>${t('who_are_you')}</p>
    ${memberBtns}
    <button class="btn primary block" data-a="joinas" data-v="__new">${t('none_add_me')}</button></main>`;
}

function groupView(g) {
  const tabs = g.personal
      ? [
        ['exp', t('expenses')],
        ['chart', t('charts')],
        ['act', t('activity')],
        ['bak', t('backup')],
      ]
      : [
        ['exp', t('expenses')],
        ['bal', t('balances')],
        ['chart', t('charts')],
        ['act', t('activity')],
        ['mem', t('members')],
      ];
  const fnMap = { exp: expTab, bal: balTab, chart: chartTab, act: actTab, mem: memTab, bak: backupTab };
  const body = (fnMap[ui.tab] || expTab)(g);
  const off = !g.personal && !navigator.onLine && syncEnabled() ? `<div class="banner">${t('offline')}</div>` : '';
  return `<header class="top"><a class="back" href="#/">←</a><h1>${g.personal ? '👛 ' : ''}${esc(g.name)}</h1><div>${syncPillHtml(g)}${themeBtn()}</div></header>${off}
  <nav class="tabs">${tabs.map(([k, l]) => `<button class="${ui.tab === k ? 'on' : ''}" data-a="tab" data-v="${k}">${l}</button>`).join('')}</nav>
  <main>${body}</main>
  <button class="fab" data-a="add" aria-label="${t('add_expense')}">＋</button>`;
}

function renderExpRows(g) {
  const q = ui.q.trim().toLowerCase();
  const cf = ui.catFilter;
  const list = g.expenses.filter((e) => {
    if (e.del) return false;
    if (cf === 'recur' && !e.recur) return false;
    if (cf !== 'all' && cf !== 'recur' && (e.cat || 'other') !== cf) return false;
    if (q) {
      const pNames = Object.keys(expensePayers(e)).map((id) => mname(g, id).toLowerCase()).join(' ');
      if (!e.desc.toLowerCase().includes(q) && !pNames.includes(q) && !(e.note || '').toLowerCase().includes(q)) return false;
    }
    return true;
  });

  if (ui.sort === 'oldest') list.sort((a, b) => a.date.localeCompare(b.date) || (a.u || 0) - (b.u || 0));
  else if (ui.sort === 'highest') list.sort((a, b) => b.amount - a.amount || b.date.localeCompare(a.date));
  else list.sort((a, b) => b.date.localeCompare(a.date) || (b.u || 0) - (a.u || 0));

  const mine = me(g);
  let last = '';
  const rows = list
      .map((e) => {
        const showDate = ui.sort !== 'highest';
        const head = showDate && e.date !== last ? `<div class="dateh">${fmtDate(e.date, lang())}</div>` : '';
        last = e.date;
        if (g.personal) {
          return `${head}<a class="card pad erow" href="#/g/${g.id}/e/${e.id}"><span class="ic">${CAT_ICON[e.cat] || '📦'}</span>
          <div class="grow"><b>${esc(e.desc)}</b>${e.recur ? ' 🔁' : ''}<div class="muted small">${esc(catName(e.cat || 'other'))}${!showDate ? ' · ' + fmtDate(e.date, lang()) : ''}</div></div><div class="right"><b>${fmt(e.amount, g.currency)}</b></div></a>`;
        }
        const payers = expensePayers(e);
        const myPaid = payers[mine] || 0;
        const myShare = e.shares[mine] || 0;
        const delta = myPaid - myShare;
        const side =
            delta > 0
                ? `<span class="pos">${t('you_are_owed')} ${fmt(delta, g.currency)}</span>`
                : delta < 0
                    ? `<span class="neg">${t('you_owe')} ${fmt(-delta, g.currency)}</span>`
                    : myPaid > 0 || myShare > 0
                        ? `<span class="muted">${t('settled')}</span>`
                        : `<span class="muted">${t('not_involved')}</span>`;
        return `${head}<a class="card pad erow" href="#/g/${g.id}/e/${e.id}"><span class="ic">${CAT_ICON[e.cat] || '📦'}</span>
        <div class="grow"><b>${esc(e.desc)}</b>${e.recur ? ' 🔁' : ''}<div class="muted small">${payerLabel(g, e)} ${t('paid')} ${fmt(e.amount, g.currency)}</div></div><div class="small right">${side}</div></a>`;
      })
      .join('');

  return rows || `<p class="muted empty">${t('empty_exp')}</p>`;
}

function expFilterChipsHtml() {
  const chips = [
    ['all', t('all_cats')],
    ['recur', '🔁 ' + t('recurring')],
    ...CATS.map((c) => [c, `${CAT_ICON[c]} ${catName(c)}`]),
  ];
  return chips
      .map(([k, label]) => `<button type="button" class="${ui.catFilter === k ? 'on' : ''}" data-a="catf" data-v="${k}">${esc(label)}</button>`)
      .join('');
}

function expTab(g) {
  return `<div class="row" style="margin-top:0"><input id="q" class="search grow" style="margin:0" data-b="q" placeholder="🔎 ${t('search')}" value="${esc(ui.q)}">
    <select class="compact" data-b="sort" aria-label="Sort">
      <option value="newest" ${ui.sort === 'newest' ? 'selected' : ''}>${t('sort_newest')}</option>
      <option value="highest" ${ui.sort === 'highest' ? 'selected' : ''}>${t('sort_highest')}</option>
      <option value="oldest" ${ui.sort === 'oldest' ? 'selected' : ''}>${t('sort_oldest')}</option>
    </select></div>
    <div id="exp-chips" class="seg">${expFilterChipsHtml()}</div>
    <div id="exp-list">${renderExpRows(g)}</div>`;
}

function txRow(g, x, mine) {
  const cur = g.currency;
  const from = M(g, x.from), to = M(g, x.to);
  const iPay = x.from === mine, iGet = x.to === mine;
  const label = `${iPay ? t('you') : esc(from?.name)} → ${iGet ? t('you') : esc(to?.name)}`;
  let acts = '';
  const hasValidUpi = g.currency === 'INR' && to?.upi && validUpi(to.upi);
  if (g.currency === 'INR' && iPay) {
    if (hasValidUpi) {
      acts += `<a class="btn primary sm" href="${esc(upiLink({ pa: to.upi, pn: to.name, am: x.amount, tn: g.name }))}">${t('pay_upi')}</a>`;
    } else {
      acts += `<span class="muted small">${t('upi_missing')}</span>`;
    }
  }
  if (hasValidUpi) {
    acts += `<button class="btn sm" data-a="showqr" data-to="${esc(x.to)}" data-v="${x.amount}">${t('show_qr')}</button>`;
  }
  if (iGet) {
    const myUpi = M(g, mine)?.upi;
    const msg = t('remind_msg')(from?.name, fmt(x.amount, cur), g.name, myUpi ? 'UPI ' + myUpi : '');
    acts += `<a class="btn sm" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(msg)}">${t('remind')}</a>`;
  }
  if (canRecordPayment(g, x.from, x.to)) {
    acts += `<button class="btn sm" data-a="settle" data-f="${esc(x.from)}" data-to="${esc(x.to)}" data-v="${x.amount}">${t('mark_paid')}</button>`;
  }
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
      .map((s) => `<div class="between mrow small"><span>${fmtDate(s.date, lang())} · ${esc(mname(g, s.from))} → ${esc(mname(g, s.to))}${s.note ? ` · <i>${esc(s.note)}</i>` : ''}</span><span>${fmt(s.amount, g.currency)} ${canManageSettlement(g, s) ? `<button class="link" data-a="delset" data-v="${s.id}">✕</button>` : ''}</span></div>`)
      .join('');
  return `<div class="between"><label class="switch"><input type="checkbox" data-b="simplify" ${ui.simplify ? 'checked' : ''}> ${t('simplify')}</label>
    <button class="btn sm" data-a="summary">📤 ${t('share_summary')}</button></div>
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
  const total = g.expenses.filter((e) => !e.del).reduce((a, e) => a + e.amount, 0);
  if (!total) return `<p class="muted empty">${t('empty_exp')}</p>`;
  let peopleSection = '';
  if (!g.personal) {
    const po = paidAndOwed(g);
    const max = Math.max(1, ...Object.values(po).flatMap((x) => [x.paid, x.owed]));
    const people = Object.entries(po)
        .map(([id, x]) => `<div class="bar2"><b>${esc(mname(g, id))}</b>
        <div class="track"><i style="width:${(x.paid / max) * 100}%;background:#16a34a"></i></div><small>${t('paid')} ${fmt(x.paid, g.currency)}</small>
        <div class="track"><i style="width:${(x.owed / max) * 100}%;background:#f97316"></i></div><small>${t('your_share')} ${fmt(x.owed, g.currency)}</small></div>`)
        .join('');
    peopleSection = `<h3>${t('paid_owed')}</h3><div class="card pad">${people}</div>`;
  }
  return `<div class="card pad"><div class="between"><span>${t('total')}</span><b>${fmt(total, g.currency)}</b></div></div>
    <h3>${t('spend_cat')}</h3><div class="card pad">${bars(cats, g.currency, '#6366f1')}</div>
    <h3>${t('spend_month')}</h3><div class="card pad">${bars(months, g.currency, '#0ea5e9')}</div>
    ${peopleSection}`;
}

// Derived Activity Feed (capped at 50 events, zero unbounded DB history)
function actTab(g) {
  const events = [];
  for (const e of g.expenses || []) {
    const who = mname(g, e.by || e.createdBy || e.payer);
    const amt = fmt(e.amount, g.currency);
    let text;
    let icon = CAT_ICON[e.cat] || '📦';
    if (e.del) {
      text = t('act_exp_del')(who, e.desc, amt);
      icon = '🗑️';
    } else if (e.from && !e.edited) {
      text = t('act_exp_rec')(e.desc, amt);
      icon = '🔁';
    } else if (e.edited) {
      text = t('act_exp_edit')(who, e.desc, amt);
      icon = '✏️';
    } else {
      text = t('act_exp_add')(who, e.desc, amt);
    }
    events.push({ u: e.u || 0, icon, text });
  }
  for (const s of g.settlements || []) {
    const f = mname(g, s.from), to = mname(g, s.to), amt = fmt(s.amount, g.currency);
    if (s.del) {
      events.push({ u: s.u || 0, icon: '🗑️', text: t('act_pay_del')(mname(g, s.by || s.createdBy || s.from), f, to, amt) });
    } else {
      events.push({ u: s.u || 0, icon: '💸', text: t('act_pay_add')(f, to, amt) + (s.note ? ` (${s.note})` : '') });
    }
  }
  if (!g.personal) {
    for (const m of g.members || []) {
      if (m.del) events.push({ u: m.leftAt || m.u || 0, icon: '👋', text: t('act_mem_left')(m.name) });
      else if (m.cred) events.push({ u: m.u || 0, icon: '👤', text: t('act_mem_join')(m.name) });
    }
  }
  events.sort((a, b) => b.u - a.u);
  const top = events.slice(0, 50);
  if (!top.length) return `<p class="muted empty">${t('act_empty')}</p>`;
  const rows = top
      .map((ev) => `<div class="act-row"><div class="between"><span>${ev.icon} ${esc(ev.text)}</span></div><div class="muted small">${esc(fmtDateTime(ev.u, lang()))}</div></div>`)
      .join('');
  return `<div class="card pad">${rows}</div><p class="muted small">${esc(t('act_note'))}</p>`;
}

function backupTab(g) {
  return `<div class="card pad"><p class="muted small">${esc(t('personal_notice'))}</p>
    <div class="row wrap">
      <button class="btn grow" data-a="csv">📄 ${t('export_csv')}</button>
      <button class="btn grow" data-a="print">🖨️ ${t('print_pdf')}</button>
    </div></div>
    <button class="btn danger block" data-a="delpersonal">${t('delete_wallet')}</button>`;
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
    <div class="row wrap">
      <button class="btn grow" data-a="csv">📄 ${t('export_csv')}</button>
      <button class="btn grow" data-a="print">🖨️ ${t('print_pdf')}</button>
      <button class="btn grow" data-a="summary">📤 ${t('share_summary')}</button>
    </div>
    <div class="row"><button class="btn danger block" data-a="${isAdmin(g) ? 'deletecloud' : 'leavegroup'}">${isAdmin(g) ? t('delete_everywhere') : t('leave_group')}</button></div>`;
}

// ---------- Expense Form ----------
function newDraft(g, e) {
  const ms = liveM(g);
  const existingPayers = e ? expensePayers(e) : null;
  const isMulti = existingPayers ? Object.keys(existingPayers).length > 1 : false;
  const d = {
    id: e?.id || uid(10),
    desc: e?.desc || '',
    amount: e ? toRupeeStr(e.amount) : '',
    payer: e?.payer || me(g),
    multiPayer: isMulti,
    payers: {},
    date: e?.date || today(),
    cat: e?.cat || 'food',
    type: e?.split?.type || 'equal',
    who: {},
    exact: {},
    pct: {},
    shr: {},
    items: [],
    recur: e?.recur || '',
    note: e?.note || '',
    scanning: false,
    scanPct: 0,
  };
  for (const m of ms) {
    d.who[m.id] = !e || (e.split.type === 'equal' ? e.split.who.includes(m.id) : true);
    d.shr[m.id] = '1';
    if (existingPayers && existingPayers[m.id]) d.payers[m.id] = toRupeeStr(existingPayers[m.id]);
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

function buildPayersMap(g, d) {
  if (g.personal || !d.multiPayer) return null;
  const out = {};
  for (const m of liveM(g)) {
    const p = toPaise(d.payers[m.id]);
    if (p > 0) out[m.id] = p;
  }
  return out;
}

function buildSplit(g, d) {
  if (g.personal) return { type: 'equal', who: [me(g)] };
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

function payersHintText(g, d) {
  if (!d.multiPayer) return '';
  const total = totalOf(d);
  const sum = liveM(g).reduce((a, m) => a + toPaise(d.payers[m.id]), 0);
  return `${t('paid_by')}: ${fmt(sum, g.currency)} / ${fmt(total, g.currency)} (${fmt(total - sum, g.currency)})`;
}

function hintText(g, d) {
  const cur = g.currency, total = totalOf(d);
  if (d.type === 'exact') {
    const sum = liveM(g).reduce((a, m) => a + toPaise(d.exact[m.id]), 0);
    return `${t('total')}: ${fmt(sum, cur)} / ${fmt(total, cur)} (${fmt(total - sum, cur)})`;
  }
  if (d.type === 'pct') return `${Math.round(liveM(g).reduce((a, m) => a + (parseFloat(d.pct[m.id]) || 0), 0) * 100) / 100}% / 100%`;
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
      const payers = Object.entries(expensePayers(found)).map(([id, v]) => `${esc(mname(g, id))} (${fmt(v, g.currency)})`).join(', ');
      const shares = Object.entries(found.shares).map(([id, v]) => `${esc(mname(g, id))}: ${fmt(v, g.currency)}`).join(' · ');
      const itemsHtml = found.split?.type === 'items' && found.split.items?.length
          ? `<div class="mrow small">${found.split.items.map((it) => `<div>• ${esc(it.name)} — ${fmt(it.price, g.currency)}</div>`).join('')}</div>`
          : '';
      return `<header class="top"><a class="back" href="#/g/${g.id}">←</a><h1>${esc(found.desc)}</h1><div></div></header>
        <main><div class="card pad"><div class="between"><b>${fmt(found.amount, g.currency)}</b><span>${fmtDate(found.date, lang())}</span></div>
        <p class="muted">${t('paid_by')}: ${payers}</p>${itemsHtml}<p>${shares}</p>
        ${found.note ? `<p class="muted small">📝 ${esc(found.note)}</p>` : ''}
        <p class="muted small">${t('only_owner_admin')}</p></div></main>`;
    }
  }
  if (!ui.draft || ui.draft.gid !== g.id || (eid && ui.draft.id !== eid)) {
    const e = eid ? g.expenses.find((x) => x.id === eid && !x.del) : null;
    ui.draft = { ...newDraft(g, e), gid: g.id };
  }
  const d = ui.draft;
  const ms = liveM(g);
  const scanBtn = `<label class="btn block scanbtn">📷 ${d.scanning ? t('scanning') + ' ' + Math.round(d.scanPct * 100) + '%' : t('scan')}<input type="file" accept="image/*" data-b="scan" hidden ${d.scanning ? 'disabled' : ''}></label>`;

  if (g.personal) {
    return `<header class="top"><a class="back" href="#/g/${g.id}">←</a><h1>${eid ? t('edit') : t('add_expense')}</h1><div></div></header>
    <main><form data-form="expense">
      ${scanBtn}
      <label>${t('desc')}<input data-b="desc" value="${esc(d.desc)}" maxlength="80" required></label>
      <label>${t('amount')} (${g.currency})<input class="big" inputmode="decimal" data-b="amount" value="${esc(d.amount)}" placeholder="0"></label>
      <div class="row">
        <label class="grow">${t('date')}<input type="date" data-b="date" value="${esc(d.date)}"></label>
        <label class="grow">${t('category')}<select data-b="cat">${CATS.map((c) => `<option value="${c}" ${c === d.cat ? 'selected' : ''}>${CAT_ICON[c]} ${catName(c)}</option>`).join('')}</select></label>
      </div>
      <label>${t('repeat')}<select data-b="recur">${[['', t('no_repeat')], ['weekly', t('weekly')], ['monthly', t('monthly')]].map(([v, l]) => `<option value="${v}" ${v === d.recur ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label>${t('note')}<input data-b="note" value="${esc(d.note)}" maxlength="200"></label>
      <div class="row"><button class="btn primary grow">${t('save')}</button>${eid ? `<button type="button" class="btn danger" data-a="delexp" data-v="${eid}">${t('delete')}</button>` : ''}</div>
    </form></main>`;
  }

  const types = ['equal', 'exact', 'pct', 'shr', 'items'];
  const chk = (path, v, label) => `<label class="chk"><input type="checkbox" data-b="${path}" ${v ? 'checked' : ''}> ${label}</label>`;
  let part = '';
  if (d.type === 'equal') part = ms.map((m) => chk('who.' + m.id, d.who[m.id], esc(m.name))).join('');
  if (d.type === 'exact') part = ms.map((m) => `<div class="between mrow"><span>${esc(m.name)}</span><input class="num" inputmode="decimal" data-b="exact.${m.id}" value="${esc(d.exact[m.id] ?? '')}" placeholder="0"></div>`).join('');
  if (d.type === 'pct') part = ms.map((m) => `<div class="between mrow"><span>${esc(m.name)}</span><input class="num" inputmode="decimal" data-b="pct.${m.id}" value="${esc(d.pct[m.id] ?? '')}" placeholder="%"></div>`).join('');
  if (d.type === 'shr') part = ms.map((m) => `<div class="between mrow"><span>${esc(m.name)}</span><input class="num" inputmode="decimal" data-b="shr.${m.id}" value="${esc(d.shr[m.id] ?? '')}"></div>`).join('');
  if (d.type === 'items')
    part = scanBtn +
        d.items.map((it, i) => `<div class="card pad item"><div class="row"><input data-b="items.${i}.name" value="${esc(it.name)}" placeholder="${t('item_name')}"><input class="num" inputmode="decimal" data-b="items.${i}.price" value="${esc(it.price)}" placeholder="${t('price')}"><button type="button" class="link" data-a="rmitem" data-v="${i}">✕</button></div>
        <div class="row wrap">${ms.map((m) => chk(`items.${i}.who.${m.id}`, it.who[m.id], esc(m.name))).join('')}</div></div>`).join('') +
        `<button type="button" class="btn" data-a="additem">＋ ${t('add_item')}</button>`;

  const payerBlock = d.multiPayer
      ? `<div class="card pad"><div class="between"><span class="muted small">${t('multi_payer')}</span><button type="button" class="link primary" data-a="multipayer">${t('single_payer')}</button></div>
        ${ms.map((m) => `<div class="between mrow"><span>${esc(m.name)}</span><input class="num" inputmode="decimal" data-b="payers.${m.id}" value="${esc(d.payers[m.id] ?? '')}" placeholder="0"></div>`).join('')}
        <p id="payers-hint" class="muted small">${esc(payersHintText(g, d))}</p></div>`
      : `<div class="row"><label class="grow">${t('paid_by')}${ms.length > 1 ? ` · <button type="button" class="link primary" data-a="multipayer">${t('multi_payer')}</button>` : ''}<select data-b="payer">${ms.map((m) => `<option value="${m.id}" ${m.id === d.payer ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select></label>
        <label class="grow">${t('date')}<input type="date" data-b="date" value="${esc(d.date)}"></label></div>`;

  return `<header class="top"><a class="back" href="#/g/${g.id}">←</a><h1>${eid ? t('edit') : t('add_expense')}</h1><div></div></header>
  <main><form data-form="expense">
    <label>${t('desc')}<input data-b="desc" value="${esc(d.desc)}" maxlength="80" required></label>
    <label>${d.type === 'items' ? t('total_bill') : t('amount')} (${g.currency})<input class="big" inputmode="decimal" data-b="amount" value="${esc(d.amount)}" placeholder="0"></label>
    ${payerBlock}
    ${d.multiPayer ? `<label>${t('date')}<input type="date" data-b="date" value="${esc(d.date)}"></label>` : ''}
    <div class="row"><label class="grow">${t('category')}<select data-b="cat">${CATS.map((c) => `<option value="${c}" ${c === d.cat ? 'selected' : ''}>${CAT_ICON[c]} ${catName(c)}</option>`).join('')}</select></label>
    <label class="grow">${t('repeat')}<select data-b="recur">${[['', t('no_repeat')], ['weekly', t('weekly')], ['monthly', t('monthly')]].map(([v, l]) => `<option value="${v}" ${v === d.recur ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>
    <div class="seg">${types.map((k) => `<button type="button" class="${d.type === k ? 'on' : ''}" data-a="stype" data-v="${k}">${t(k)}</button>`).join('')}</div>
    <div class="card pad">${part}<p id="hint" class="muted small">${esc(hintText(g, d))}</p></div>
    <label>${t('note')}<input data-b="note" value="${esc(d.note)}" maxlength="200"></label>
    <div class="row"><button class="btn primary grow">${t('save')}</button>${eid ? `<button type="button" class="btn danger" data-a="delexp" data-v="${eid}">${t('delete')}</button>` : ''}</div>
  </form></main>`;
}

// ---------- Events & Custom Confirm Flows ----------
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

function askConfirm(opts) {
  ui.modalBusy = false;
  ui.modal = { type: 'confirm', ...opts };
  render();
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
    case 'theme': {
      const order = ['system', 'dark', 'light'];
      const cur = state.profile.theme || 'system';
      state.profile.theme = order[(order.indexOf(cur) + 1) % order.length];
      applyTheme();
      save();
      toast(
          state.profile.theme === 'dark' ? t('theme_dark') :
              state.profile.theme === 'light' ? t('theme_light') : t('theme_system')
      );
      break;
    }
    case 'swrefresh':
      if (ui.swWaiting) ui.swWaiting.postMessage({ type: 'SKIP_WAITING' });
      break;
    case 'install':
      installEvt?.prompt();
      installEvt = null;
      render();
      break;
    case 'openpersonal': {
      const pg = ensurePersonalWallet(t('personal_wallet'), 'INR');
      ui.tab = 'exp';
      nav('g/' + pg.id);
      break;
    }
    case 'openmodal':
      ui.modalBusy = false;
      ui.modal = v ? { type: v } : null;
      render();
      break;
    case 'closemodal':
      if (ui.modalBusy) return;
      ui.modal = null;
      render();
      break;
    case 'confirmok':
      if (ui.modal?.onOk && !ui.modalBusy) {
        ui.modalBusy = true;
        render();
        try {
          await ui.modal.onOk();
        } finally {
          ui.modalBusy = false;
          ui.modal = null;
          render();
        }
      }
      break;
    case 'tab':
      ui.tab = v;
      render();
      break;
    case 'catf': {
      ui.catFilter = v;
      const chips = $('exp-chips'), list = $('exp-list');
      if (chips && list && g) {
        chips.innerHTML = expFilterChipsHtml();
        list.innerHTML = renderExpRows(g);
      } else render();
      break;
    }
    case 'add':
      ui.draft = null;
      nav(`g/${g.id}/add`);
      break;
    case 'multipayer':
      if (ui.draft) {
        ui.draft.multiPayer = !ui.draft.multiPayer;
        if (ui.draft.multiPayer && !Object.values(ui.draft.payers).some((x) => toPaise(x) > 0) && ui.draft.amount) {
          ui.draft.payers[ui.draft.payer] = ui.draft.amount;
        }
        render();
      }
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
    case 'delexp': {
      const exp = g.expenses.find((x) => x.id === v);
      if (!canManageExpense(g, exp)) return toast(t('permission_denied'));
      askConfirm({
        title: t('delete'),
        msg: `${t('del_confirm')} (${exp.desc})`,
        danger: true,
        okLabel: t('delete'),
        onOk: () => {
          deleteItem(g, 'expenses', v);
          ui.draft = null;
          nav('g/' + g.id);
        },
      });
      break;
    }
    case 'settle':
      if (!canRecordPayment(g, el.dataset.f, el.dataset.to)) return toast(t('permission_denied'));
      ui.modal = {
        type: 'settle',
        from: el.dataset.f,
        to: el.dataset.to,
        amountStr: toRupeeStr(+v),
        date: today(),
      };
      render();
      break;
    case 'showqr': {
      const to = M(g, el.dataset.to);
      if (!to?.upi || !validUpi(to.upi)) return toast(t('upi_missing'));
      const amt = +v;
      ui.modal = {
        type: 'qr',
        toName: to.name,
        upi: to.upi,
        amountFmt: fmt(amt, g.currency),
        link: upiLink({ pa: to.upi, pn: to.name, am: amt, tn: g.name }),
      };
      render();
      break;
    }
    case 'delset': {
      const s = g.settlements.find((x) => x.id === v);
      if (!canManageSettlement(g, s)) return toast(t('permission_denied'));
      askConfirm({
        title: t('delete'),
        msg: t('del_confirm'),
        danger: true,
        okLabel: t('delete'),
        onOk: () => deleteItem(g, 'settlements', v),
      });
      break;
    }
    case 'rmmember': {
      if (!isAdmin(g)) return toast(t('permission_denied'));
      const m = M(g, v);
      askConfirm({
        title: t('remove'),
        msg: `${t('rm_member_confirm')} (${m?.name || ''})`,
        danger: true,
        okLabel: t('remove'),
        onOk: () => {
          m.del = true;
          m.u = Date.now();
          touch(g);
          save();
        },
      });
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
    case 'summary':
      shareGroupSummary(g);
      break;
    case 'sync':
      if (g.personal) break;
      try {
        const result = await syncGroup(g.id);
        if (result === 'deleted' || result === 'removed') {
          forgetLocalGroup(g.id);
          nav('');
          toast(t(result === 'removed' ? 'removed_elsewhere' : 'group_deleted_elsewhere'));
        } else if (result) {
          render();
          toast(t('synced'));
        }
      } catch {
        toast(t('st_error'));
      }
      break;
    case 'csv':
      exportCsv(g);
      break;
    case 'print':
      printStatement(g);
      break;
    case 'delpersonal':
      if (!g?.personal) break;
      askConfirm({
        title: t('delete_wallet'),
        msg: t('leave_confirm'),
        danger: true,
        okLabel: t('delete'),
        onOk: () => {
          forgetLocalGroup(g.id);
          nav('');
        },
      });
      break;
    case 'leavegroup': {
      if (netBalances(g)[me(g)] !== 0) return toast(t('settle_before_leave'));
      askConfirm({
        title: t('leave_group'),
        msg: t('leave_group_confirm'),
        danger: true,
        okLabel: t('leave_group'),
        onOk: async () => {
          const ok = await leaveRemoteGroup(g.id).catch(() => false);
          if (ok) {
            forgetLocalGroup(g.id);
            nav('');
          } else toast(t('offline_action'));
        },
      });
      break;
    }
    case 'deletecloud':
      if (!isAdmin(g)) break;
      askConfirm({
        title: t('delete_everywhere'),
        msg: t('delete_everywhere_confirm'),
        danger: true,
        okLabel: t('delete'),
        onOk: async () => {
          if (await deleteRemoteGroup(g.id).catch(() => false)) {
            forgetLocalGroup(g.id);
            nav('');
          } else toast(t('offline_action'));
        },
      });
      break;
    case 'joinas':
      joinAs(v);
      break;
  }
});

let searchTimer;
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
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      const list = $('exp-list');
      if (list && g) list.innerHTML = renderExpRows(g);
    }, 120);
    return;
  }
  if (b === 'sort') {
    if (!isChange) return;
    ui.sort = el.value;
    const list = $('exp-list');
    if (list && g) list.innerHTML = renderExpRows(g);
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
    if (m.id === me(g) && val && !state.profile.upi) state.profile.upi = val;
    touch(g);
    save(true);
    scheduleSync();
    const pill = $('sync-pill');
    if (pill) {
      const wrap = document.createElement('div');
      wrap.innerHTML = syncPillHtml(g);
      if (wrap.firstElementChild) pill.replaceWith(wrap.firstElementChild);
    }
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
  const h = $('hint');
  if (h) h.textContent = hintText(g, d);
  const ph = $('payers-hint');
  if (ph) ph.textContent = payersHintText(g, d);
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
    if (!r.items.length && !r.total) toast(t('ocr_none'));
    if (g.personal) {
      const sum = r.total || r.items.reduce((a, i) => a + i.price, 0);
      if (sum > 0) d.amount = toRupeeStr(sum);
      if (!d.desc && r.items.length) d.desc = r.items.slice(0, 3).map((i) => i.name).join(', ').slice(0, 80);
    } else {
      const all = Object.fromEntries(liveM(g).map((m) => [m.id, true]));
      if (r.items.length) {
        d.type = 'items';
        d.items = r.items.map((i) => ({ name: i.name, price: toRupeeStr(i.price), who: { ...all } }));
        if (r.total) d.amount = toRupeeStr(r.total);
      }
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
    case 'welcome': {
      const upi = String(fd.get('upi') || '').trim();
      if (upi && !validUpi(upi)) return toast(t('err_upi'));
      state.profile.name = String(fd.get('name')).trim();
      state.profile.upi = upi;
      save();
      break;
    }
    case 'profile': {
      const name = String(fd.get('name') || '').trim();
      const upi = String(fd.get('upi') || '').trim();
      if (!name) return;
      if (upi && !validUpi(upi)) return toast(t('err_upi'));
      state.profile.name = name;
      state.profile.upi = upi;
      for (const grp of Object.values(state.groups)) {
        const myM = M(grp, me(grp));
        if (myM && !myM.del && upi && !myM.upi) {
          myM.upi = upi;
          myM.u = Date.now();
          touch(grp);
        }
      }
      ui.modal = null;
      save();
      break;
    }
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
    case 'settle': {
      const m = ui.modal;
      if (!m || !g) break;
      const amt = toPaise(fd.get('amount'));
      if (!(amt > 0)) return toast(t('err_amount'));
      const date = String(fd.get('date') || today());
      const note = String(fd.get('note') || '').trim();
      ui.modal = null;
      addSettlement(g, m.from, m.to, amt, date, note);
      break;
    }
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

  const payersMap = buildPayersMap(g, d);
  if (payersMap) {
    const pErr = validatePayers(total, payersMap);
    if (pErr) return toast(t(pErr));
  }

  let primaryPayer = g.personal ? me(g) : d.payer;
  let finalPayers;
  if (payersMap) {
    const entries = Object.entries(payersMap).sort((a, b) => b[1] - a[1]);
    primaryPayer = entries[0][0];
    if (entries.length > 1) finalPayers = Object.fromEntries(entries);
  }

  const e = {
    id: d.id,
    desc: d.desc.trim(),
    amount: total,
    payer: primaryPayer,
    ...(finalPayers ? { payers: finalPayers } : {}),
    date: d.date || today(),
    cat: d.cat,
    split,
    shares: computeShares(total, split),
    recur: d.recur || null,
    note: d.note.trim(),
    createdBy: old?.createdBy || actorId(g),
  };
  if (old?.from) e.from = old.from;
  upsertExpense(g, e);
  runRecurring(g);
  save(true);
  ui.draft = null;
  nav('g/' + g.id);
}

// ---------- Export CSV, WhatsApp Summary & Print Statement ----------
function formatCsvPayers(g, e) {
  const entries = Object.entries(expensePayers(e));
  if (entries.length <= 1) return mname(g, entries[0]?.[0] || e.payer);
  return entries.map(([id, v]) => `${mname(g, id)} (${(v / 100).toFixed(2)})`).join(' + ');
}

function exportCsv(g) {
  const ms = g.members;
  const head = ['Date', 'Description', 'Category', 'Amount', 'Paid by', 'Note', ...ms.map((m) => 'Share: ' + m.name)];
  const rows = g.expenses
      .filter((e) => !e.del)
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((e) => [e.date, e.desc, e.cat, (e.amount / 100).toFixed(2), formatCsvPayers(g, e), e.note || '', ...ms.map((m) => ((e.shares[m.id] || 0) / 100).toFixed(2))]);
  const pay = g.settlements
      .filter((s) => !s.del)
      .map((s) => [s.date, 'Payment', 'settlement', (s.amount / 100).toFixed(2), mname(g, s.from), s.note || '', ...ms.map((m) => (m.id === s.to ? (-s.amount / 100).toFixed(2) : '0.00'))]);
  download(`${g.name.replace(/[^\w\-]+/g, '_')}.csv`, '\ufeff' + [head, ...rows, ...pay].map((r) => r.map(csvCell).join(',')).join('\n'));
}

function shareGroupSummary(g) {
  const total = g.expenses.filter((e) => !e.del).reduce((a, e) => a + e.amount, 0);
  const net = netBalances(g);
  const txs = ui.simplify ? simplify(net) : pairwise(g);
  const lines = [
    `📊 *${g.name}* — ${t('app')}`,
    `${t('total')}: ${fmt(total, g.currency)}`,
    '',
  ];
  if (!txs.length) {
    lines.push(t('all_settled'));
  } else {
    for (const x of txs) lines.push(`• ${mname(g, x.from)} → ${mname(g, x.to)}: ${fmt(x.amount, g.currency)}`);
  }
  if (!g.personal && syncEnabled()) {
    lines.push('', inviteLink(g));
  }
  const text = lines.join('\n');
  if (navigator.share) navigator.share({ title: g.name, text }).catch(() => {});
  else window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank', 'noopener');
}

function printStatement(g) {
  const exps = g.expenses.filter((e) => !e.del).sort((a, b) => a.date.localeCompare(b.date));
  const pays = g.settlements.filter((s) => !s.del).sort((a, b) => a.date.localeCompare(b.date));
  const total = exps.reduce((a, e) => a + e.amount, 0);
  const cats = categoryTotals(g);

  let summaryGrid = '';
  if (!g.personal) {
    const net = netBalances(g);
    const txs = ui.simplify ? simplify(net) : pairwise(g);
    const balHtml = liveM(g)
        .map((m) => `<div class="between"><span>${esc(m.name)}</span><b>${net[m.id] > 0 ? '+' : ''}${fmt(net[m.id] || 0, g.currency)}</b></div>`)
        .join('');
    const setHtml = txs.length
        ? txs.map((x) => `<div>• ${esc(mname(g, x.from))} → ${esc(mname(g, x.to))}: <b>${fmt(x.amount, g.currency)}</b></div>`).join('')
        : `<div>${esc(t('all_settled'))}</div>`;
    summaryGrid = `<div class="p-grid">
      <div class="p-box"><h3>${esc(t('balances'))}</h3>${balHtml}</div>
      <div class="p-box"><h3>${esc(t('pending_settlements'))}</h3>${setHtml}</div>
    </div>`;
  } else if (cats.length) {
    const catHtml = cats.map(([c, v]) => `<div class="between"><span>${esc(catName(c))}</span><b>${fmt(v, g.currency)}</b></div>`).join('');
    summaryGrid = `<div class="p-box" style="margin-bottom:14px"><h3>${esc(t('spend_cat'))}</h3>${catHtml}</div>`;
  }

  const ledgerRows = [
    ...exps.map((e) => ({
      date: e.date,
      desc: e.desc + (e.note ? ` (${e.note})` : ''),
      cat: catName(e.cat || 'other'),
      who: formatCsvPayers(g, e),
      amt: fmt(e.amount, g.currency),
    })),
    ...pays.map((s) => ({
      date: s.date,
      desc: `${t('settlement')}: ${mname(g, s.from)} → ${mname(g, s.to)}${s.note ? ` (${s.note})` : ''}`,
      cat: t('settlement'),
      who: mname(g, s.from),
      amt: fmt(s.amount, g.currency),
    })),
  ].sort((a, b) => a.date.localeCompare(b.date));

  printSheet.innerHTML = `<div class="p-head">
      <div><h1 style="font-size:16pt">${esc(g.name)} — ${esc(t('statement'))}</h1>
        <div style="font-size:9.5pt;color:#555">${esc(t('generated_on'))}: ${esc(fmtDate(today(), lang()))}</div></div>
      <div style="text-align:right"><div style="font-size:9.5pt;color:#555">${esc(t('total'))}</div><b style="font-size:14pt">${fmt(total, g.currency)}</b></div>
    </div>
    ${summaryGrid}
    <h3 style="margin:8px 0 4px">${esc(t('ledger'))} (${ledgerRows.length})</h3>
    <table class="p-tbl">
      <thead><tr><th>${esc(t('date'))}</th><th>${esc(t('desc'))}</th><th>${esc(t('category'))}</th>${g.personal ? '' : `<th>${esc(t('paid_by'))}</th>`}<th class="r">${esc(t('amount'))}</th></tr></thead>
      <tbody>${ledgerRows.map((r) => `<tr><td>${esc(fmtDate(r.date, lang()))}</td><td>${esc(r.desc)}</td><td>${esc(r.cat)}</td>${g.personal ? '' : `<td>${esc(r.who)}</td>`}<td class="r">${esc(r.amt)}</td></tr>`).join('')}</tbody>
    </table>`;

  window.print();
}

window.addEventListener('afterprint', () => {
  if (printSheet) printSheet.innerHTML = '';
});

// ---------- Secure Join Flow ----------
async function joinAs(v) {
  const j = ui.join;
  if (!j || j.status !== 'pick') return;
  const g = j.group;
  g.id = j.code;
  let id = v;
  if (v === '__new') {
    id = uid(6);
    g.members.push({ id, name: state.profile.name, upi: state.profile.upi || '', u: Date.now() });
    g.u = Date.now();
  } else {
    const chosen = M(g, v);
    if (!chosen || (chosen.cred && chosen.cred !== j.myCred)) {
      toast(t('already_joined'));
      return;
    }
  }
  state.groups[g.id] = g;
  state.me[g.id] = id;
  save(true);
  ui.join = null;
  nav('g/' + g.id);

  // Sync claim first, then apply default UPI if empty so both old & new permissions.sql accept it cleanly
  const ok = await syncGroup(g.id).catch(() => false);
  if (ok && v !== '__new' && state.profile.upi) {
    const cur = G(g.id);
    const m = cur && M(cur, id);
    if (m && !m.upi) {
      m.upi = state.profile.upi;
      m.u = Date.now();
      touch(cur);
      save();
    }
  }
}

// ---------- Sync Loop & Service Worker Update Banner ----------
let syncTimer;
function scheduleSync() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(autoSync, 1500);
}

async function autoSync() {
  const g = curGroup();
  if (!g || g.personal || !syncEnabled()) return;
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
  scheduleSync();
});

window.addEventListener('hashchange', () => {
  if (route().b !== 'add' && route().b !== 'e') ui.draft = null;
  ui.catFilter = 'all';
  ui.q = '';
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

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker
      .register('./sw.js')
      .then((reg) => {
        const promptUpdate = (worker) => {
          ui.swWaiting = worker;
          render();
        };
        if (reg.waiting) promptUpdate(reg.waiting);
        reg.addEventListener('updatefound', () => {
          const nw = reg.installing;
          if (!nw) return;
          nw.addEventListener('statechange', () => {
            if (nw.state === 'installed' && navigator.serviceWorker.controller) promptUpdate(nw);
          });
        });
      })
      .catch(() => {});

  let refreshing = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (refreshing) return;
    refreshing = true;
    location.reload();
  });
}