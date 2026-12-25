export const uid = (n = 10) => {
  const a = crypto.getRandomValues(new Uint8Array(n));
  return Array.from(a, (b) => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join('');
};

export async function sha256Hex(value) {
  const bytes = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

export const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const toPaise = (s) => {
  const v = parseFloat(String(s ?? '').replace(/,/g, ''));
  return isFinite(v) ? Math.round(v * 100) : 0;
};

export const toRupeeStr = (p) => (p % 100 ? (p / 100).toFixed(2) : String(p / 100));

const SYM = { INR: '₹', USD: '$', EUR: '€', GBP: '£', AED: 'AED ' };
export const CURRENCIES = Object.keys(SYM);

export function fmt(p, cur = 'INR') {
  const neg = p < 0;
  const v = Math.abs(p) / 100;
  const s = v.toLocaleString('en-IN', { minimumFractionDigits: p % 100 ? 2 : 0, maximumFractionDigits: 2 });
  return (neg ? '-' : '') + (SYM[cur] ?? cur + ' ') + s;
}

export const today = () => {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 10);
};

export function fmtDate(s, lang) {
  if (!s) return '';
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(lang === 'hi' ? 'hi-IN' : 'en-IN', {
    day: 'numeric',
    month: 'short',
    year: y === new Date().getFullYear() ? undefined : 'numeric',
  });
}

export function fmtDateTime(ts, lang) {
  if (!ts) return '';
  return new Date(ts).toLocaleString(lang === 'hi' ? 'hi-IN' : 'en-IN', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const initials = (n) =>
    String(n || '?')
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((w) => w[0]?.toUpperCase())
        .join('');

export const colorFor = (id) => {
  let h = 0;
  for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `hsl(${h} 60% 45%)`;
};

export function download(name, text, type = 'text/csv') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const csvCell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};

export function upiLink({ pa, pn, am, tn }) {
  const q = new URLSearchParams({ pa, pn, am: (am / 100).toFixed(2), cu: 'INR', tn });
  return 'upi://pay?' + q.toString().replace(/\+/g, '%20');
}

export const validUpi = (s) => /^[\w.\-]{2,256}@[a-zA-Z]{2,64}$/.test(s || '');