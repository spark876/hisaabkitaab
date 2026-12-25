// Free, on-device receipt OCR (Tesseract.js from CDN, cached by SW after first use)
// Includes offscreen canvas downscaling + grayscale/contrast preprocessing for mobile photos.
const CDN = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
const MAX_DIM = 1400;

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

async function decodeImage(file) {
  if (window.createImageBitmap) return createImageBitmap(file);
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      res(img);
    };
    img.onerror = (e) => {
      URL.revokeObjectURL(url);
      rej(e);
    };
    img.src = url;
  });
}

async function preprocessReceipt(file) {
  try {
    const src = await decodeImage(file);
    const sw = src.width || src.naturalWidth;
    const sh = src.height || src.naturalHeight;
    if (!sw || !sh) return file;
    const scale = Math.min(1, MAX_DIM / Math.max(sw, sh));
    const w = Math.max(1, Math.round(sw * scale));
    const h = Math.max(1, Math.round(sh * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(src, 0, 0, w, h);
    src.close?.();

    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;
    for (let i = 0; i < d.length; i += 4) {
      const lum = (77 * d[i] + 150 * d[i + 1] + 29 * d[i + 2]) >> 8;
      // Mild contrast stretch around midpoint 140 for faded thermal paper
      const c = Math.max(0, Math.min(255, ((lum - 140) * 1.35 + 140) | 0));
      d[i] = d[i + 1] = d[i + 2] = c;
    }
    ctx.putImageData(imgData, 0, 0);

    const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.85));
    canvas.width = canvas.height = 0;
    return blob || file;
  } catch {
    return file;
  }
}

export async function scanReceipt(file, onProgress) {
  const [, prepared] = await Promise.all([loadScript(), preprocessReceipt(file)]);
  const { data } = await window.Tesseract.recognize(prepared, 'eng', {
    logger: (m) => m.status === 'recognizing text' && onProgress && onProgress(m.progress),
  });
  return parseReceipt(data.text);
}

const SKIP = /\b(sub\s*-?total|total|tax|gst|cgst|sgst|igst|vat|change|cash|card|upi|paid|round|discount|balance|amount|qty|invoice|bill\s*no|phone|tel|date|time|table|thank)\b/i;
const TOTAL = /\b(grand\s*total|net\s*(amount|payable)|total\s*(amount|payable|due)?|amount\s*(payable|due))\b/i;
const PRICE = /^(.*?)[\s.:\-_]*(?:rs\.?|inr|₹)?\s*(\d{1,6}(?:[.,]\d{1,2})?)\s*$/i;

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