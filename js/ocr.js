// Free, on-device receipt OCR (Tesseract.js from CDN, cached by the service worker after first use).
const CDN = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';

function loadScript() {
  if (window.Tesseract) return Promise.resolve();
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = CDN;
    s.onload = res;
    s.onerror = () => rej(new Error('ocr_load'));
    document.head.appendChild(s);
  });
}

export async function scanReceipt(file, onProgress) {
  await loadScript();
  const { data } = await window.Tesseract.recognize(file, 'eng', {
    logger: (m) => m.status === 'recognizing text' && onProgress && onProgress(m.progress),
  });
  return parseReceipt(data.text);
}

const SKIP = /\b(sub\s*-?total|total|tax|gst|cgst|sgst|igst|vat|change|cash|card|upi|paid|round|discount|balance|amount|qty|invoice|bill\s*no|phone|tel|date|time|table|thank)\b/i;
const TOTAL = /\b(grand\s*total|net\s*(amount|payable)|total\s*(amount|payable|due)?|amount\s*(payable|due))\b/i;
const PRICE = /^(.*?)[\s.:\-_]*(?:rs\.?|inr|₹)?\s*(\d{1,6}(?:[.,]\d{1,2})?)\s*$/i;

// -> { items:[{name, price(paise)}], total(paise)|0 }
export function parseReceipt(text) {
  const items = [];
  let total = 0;
  const toP = (s) => Math.round(parseFloat(s.replace(',', '.')) * 100);
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (line.length < 3) continue;
    const m = line.match(PRICE);
    if (!m) continue;
    const name = m[1].replace(/^[\d\s.x×*-]+(?=[A-Za-z])/, '').replace(/[|_]+/g, ' ').trim();
    const price = toP(m[2]);
    if (!(price > 0)) continue;
    if (TOTAL.test(line) && !/sub/i.test(line)) {
      total = Math.max(total, price);
      continue;
    }
    if (SKIP.test(line)) continue;
    if (name.length < 2 || !/[A-Za-z]/.test(name)) continue;
    items.push({ name: name.slice(0, 60), price });
  }
  return { items, total };
}
