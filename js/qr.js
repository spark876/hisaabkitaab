// Vendored ISO/IEC 18004 QR Code SVG encoder (Byte mode, ECC Level M, Versions 1..15).
// Based on Project Nayuki's audited QR architecture. Zero network calls, CSP-safe.

const ECC_PER_BLOCK = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24];
const NUM_BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10];

function rawDataModules(ver) {
    let res = (16 * ver + 128) * ver + 64;
    if (ver >= 2) {
        const na = Math.floor(ver / 7) + 2;
        res -= (25 * na - 10) * na - 55;
        if (ver >= 7) res -= 36;
    }
    return res;
}

function dataCodewords(ver) {
    return Math.floor(rawDataModules(ver) / 8) - ECC_PER_BLOCK[ver] * NUM_BLOCKS[ver];
}

function rsMul(x, y) {
    let z = 0;
    for (let i = 7; i >= 0; i--) {
        z = (z << 1) ^ ((z >>> 7) * 0x11d);
        z ^= ((y >>> i) & 1) * x;
    }
    return z;
}

function rsDivisor(deg) {
    const res = new Array(deg).fill(0);
    res[deg - 1] = 1;
    let root = 1;
    for (let i = 0; i < deg; i++) {
        for (let j = 0; j < deg; j++) {
            res[j] = rsMul(res[j], root);
            if (j + 1 < deg) res[j] ^= res[j + 1];
        }
        root = rsMul(root, 0x02);
    }
    return res;
}

function rsRemainder(data, div) {
    const res = new Array(div.length).fill(0);
    for (const b of data) {
        const factor = b ^ res.shift();
        res.push(0);
        for (let i = 0; i < div.length; i++) res[i] ^= rsMul(div[i], factor);
    }
    return res;
}

function alignPositions(ver) {
    if (ver === 1) return [];
    const na = Math.floor(ver / 7) + 2;
    const step = Math.floor((ver * 4 + na * 2 + 1) / (na * 2 - 2)) * 2;
    const res = [6];
    for (let pos = ver * 4 + 10, i = 0; i < na - 1; i++, pos -= step) res.splice(1, 0, pos);
    return res;
}

const bit = (x, i) => ((x >>> i) & 1) !== 0;

export function encodeQrMatrix(text) {
    const bytes = new TextEncoder().encode(String(text || ''));
    let ver = 0;
    for (let v = 1; v <= 15; v++) {
        const cc = v <= 9 ? 8 : 16;
        if (4 + cc + bytes.length * 8 <= dataCodewords(v) * 8) {
            ver = v;
            break;
        }
    }
    if (!ver) throw new Error('qr_overflow');

    const cc = ver <= 9 ? 8 : 16;
    const capBits = dataCodewords(ver) * 8;
    const bits = [];
    const pushBits = (val, len) => {
        for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    };

    pushBits(0b0100, 4);
    pushBits(bytes.length, cc);
    for (const b of bytes) pushBits(b, 8);
    pushBits(0, Math.min(4, capBits - bits.length));
    pushBits(0, (8 - (bits.length % 8)) % 8);
    for (let pad = 0xec; bits.length < capBits; pad ^= 0xec ^ 0x11) pushBits(pad, 8);

    const dataCw = [];
    for (let i = 0; i < bits.length; i += 8) {
        let v = 0;
        for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
        dataCw.push(v);
    }

    const numBlocks = NUM_BLOCKS[ver];
    const eccLen = ECC_PER_BLOCK[ver];
    const rawCw = Math.floor(rawDataModules(ver) / 8);
    const shortBlocks = numBlocks - (rawCw % numBlocks);
    const shortLen = Math.floor(rawCw / numBlocks);
    const div = rsDivisor(eccLen);

    const blocks = [];
    for (let i = 0, k = 0; i < numBlocks; i++) {
        const dLen = shortLen - eccLen + (i < shortBlocks ? 0 : 1);
        const dat = dataCw.slice(k, k + dLen);
        k += dLen;
        const ecc = rsRemainder(dat, div);
        if (i < shortBlocks) dat.push(null);
        blocks.push(dat.concat(ecc));
    }

    const allCw = [];
    for (let i = 0; i < blocks[0].length; i++) {
        for (let j = 0; j < blocks.length; j++) {
            if (blocks[j][i] !== null) allCw.push(blocks[j][i]);
        }
    }

    const size = ver * 4 + 17;
    const mod = Array.from({ length: size }, () => new Array(size).fill(false));
    const fn = Array.from({ length: size }, () => new Array(size).fill(false));
    const setFn = (x, y, dark) => {
        mod[y][x] = dark;
        fn[y][x] = true;
    };

    for (let i = 0; i < size; i++) {
        setFn(6, i, i % 2 === 0);
        setFn(i, 6, i % 2 === 0);
    }

    const finder = (cx, cy) => {
        for (let dy = -4; dy <= 4; dy++) {
            for (let dx = -4; dx <= 4; dx++) {
                const xx = cx + dx, yy = cy + dy;
                if (xx >= 0 && xx < size && yy >= 0 && yy < size) {
                    const d = Math.max(Math.abs(dx), Math.abs(dy));
                    setFn(xx, yy, d !== 2 && d !== 4);
                }
            }
        }
    };
    finder(3, 3);
    finder(size - 4, 3);
    finder(3, size - 4);

    const apos = alignPositions(ver);
    for (let i = 0; i < apos.length; i++) {
        for (let j = 0; j < apos.length; j++) {
            if ((i === 0 && j === 0) || (i === 0 && j === apos.length - 1) || (i === apos.length - 1 && j === 0)) continue;
            for (let dy = -2; dy <= 2; dy++) {
                for (let dx = -2; dx <= 2; dx++) setFn(apos[j] + dx, apos[i] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
            }
        }
    }

    const drawFormat = (grid, mask) => {
        const data = mask;
        let rem = data;
        for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
        const fb = ((data << 10) | rem) ^ 0x5412;
        const put = (x, y, dark) => {
            grid[y][x] = dark;
            fn[y][x] = true;
        };
        for (let i = 0; i <= 5; i++) put(8, i, bit(fb, i));
        put(8, 7, bit(fb, 6));
        put(8, 8, bit(fb, 7));
        put(7, 8, bit(fb, 8));
        for (let i = 9; i < 15; i++) put(14 - i, 8, bit(fb, i));
        for (let i = 0; i < 8; i++) put(size - 1 - i, 8, bit(fb, i));
        for (let i = 8; i < 15; i++) put(8, size - 15 + i, bit(fb, i));
        put(8, size - 8, true);
    };
    drawFormat(mod, 0);

    if (ver >= 7) {
        let rem = ver;
        for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
        const vb = (ver << 12) | rem;
        for (let i = 0; i < 18; i++) {
            const b = bit(vb, i);
            const x = size - 11 + (i % 3), y = Math.floor(i / 3);
            setFn(x, y, b);
            setFn(y, x, b);
        }
    }

    let bi = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
        if (right === 6) right = 5;
        for (let vert = 0; vert < size; vert++) {
            for (let j = 0; j < 2; j++) {
                const x = right - j;
                const up = ((right + 1) & 2) === 0;
                const y = up ? size - 1 - vert : vert;
                if (!fn[y][x] && bi < allCw.length * 8) {
                    mod[y][x] = bit(allCw[bi >>> 3], 7 - (bi & 7));
                    bi++;
                }
            }
        }
    }

    const penalty = (g) => {
        let sc = 0;
        const scanLine = (get) => {
            let col = get(0), run = 1;
            for (let i = 1; i < size; i++) {
                const c = get(i);
                if (c === col) {
                    run++;
                    if (run === 5) sc += 3;
                    else if (run > 5) sc += 1;
                } else {
                    col = c;
                    run = 1;
                }
            }
            const pad = (idx) => (idx < 0 || idx >= size ? false : get(idx));
            for (let i = -4; i <= size - 7; i++) {
                const p1 =
                    pad(i) && !pad(i + 1) && pad(i + 2) && pad(i + 3) && pad(i + 4) && !pad(i + 5) && pad(i + 6) &&
                    !pad(i + 7) && !pad(i + 8) && !pad(i + 9) && !pad(i + 10);
                const p2 =
                    !pad(i) && !pad(i + 1) && !pad(i + 2) && !pad(i + 3) &&
                    pad(i + 4) && !pad(i + 5) && pad(i + 6) && pad(i + 7) && pad(i + 8) && !pad(i + 9) && pad(i + 10);
                if (p1 || p2) sc += 40;
            }
        };
        for (let y = 0; y < size; y++) scanLine((x) => g[y][x]);
        for (let x = 0; x < size; x++) scanLine((y) => g[y][x]);
        for (let y = 0; y < size - 1; y++) {
            for (let x = 0; x < size - 1; x++) {
                const c = g[y][x];
                if (c === g[y][x + 1] && c === g[y + 1][x] && c === g[y + 1][x + 1]) sc += 3;
            }
        }
        let dark = 0;
        for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (g[y][x]) dark++;
        const tot = size * size;
        sc += Math.floor(Math.abs(dark * 20 - tot * 10) / tot) * 10;
        return sc;
    };

    let best = null;
    let bestScore = Infinity;
    for (let m = 0; m < 8; m++) {
        const cand = mod.map((r) => r.slice());
        for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
                if (fn[y][x]) continue;
                const inv =
                    m === 0 ? (x + y) % 2 === 0 :
                        m === 1 ? y % 2 === 0 :
                            m === 2 ? x % 3 === 0 :
                                m === 3 ? (x + y) % 3 === 0 :
                                    m === 4 ? (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0 :
                                        m === 5 ? ((x * y) % 2) + ((x * y) % 3) === 0 :
                                            m === 6 ? (((x * y) % 2) + ((x * y) % 3)) % 2 === 0 :
                                                (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
                if (inv) cand[y][x] = !cand[y][x];
            }
        }
        drawFormat(cand, m);
        const sc = penalty(cand);
        if (sc < bestScore) {
            bestScore = sc;
            best = cand;
        }
    }
    return best;
}

export function qrSvg(text, border = 3) {
    const grid = encodeQrMatrix(text);
    const n = grid.length;
    const dim = n + border * 2;
    const parts = [];
    for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
            if (grid[y][x]) parts.push(`M${x + border},${y + border}h1v1h-1z`);
        }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges" role="img" aria-label="UPI QR Code"><rect width="100%" height="100%" fill="#ffffff"/><path d="${parts.join('')}" fill="#111827"/></svg>`;
}