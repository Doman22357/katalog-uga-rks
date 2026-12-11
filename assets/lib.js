// Чиста логіка каталогу: нормалізація кодів, пошук, наступний код, розбір рахунку.
// Без DOM і без мережі — перевіряється тестами (tests/lib.test.mjs).

export const FIRMS = ['РКС-ПРОМ', 'ЮГА-Сервіс'];

// Латинські літери, схожі на кириличні (як у базі: katalog_norm).
const LOOK = { A: 'А', B: 'В', C: 'С', E: 'Е', H: 'Н', I: 'І', K: 'К', M: 'М', O: 'О', P: 'Р', T: 'Т', X: 'Х', Y: 'У' };
// Транслітерація, якщо код набрали латиницею «на слух»: EL38 → ЕЛ38, P34 → П34, I5 → И5.
const TRANS = { A: 'А', B: 'Б', C: 'С', D: 'Д', E: 'Е', F: 'Ф', G: 'Г', H: 'Х', I: 'И', J: 'Й', K: 'К', L: 'Л', M: 'М', N: 'Н', O: 'О', P: 'П', R: 'Р', S: 'С', T: 'Т', U: 'У', V: 'В', W: 'В', X: 'Х', Y: 'У', Z: 'З' };

const squash = c => String(c ?? '').toUpperCase().replace(/[\s ]+/g, '');
const dropZeros = s => { const m = s.match(/^(\D*)0*(\d.*)$/); return m ? m[1] + m[2] : s; };

/** Нормалізований код — так само, як рахує база (public.katalog_norm). */
export const norm = c => dropZeros(squash(c).replace(/[A-Z]/g, ch => LOOK[ch] || ch));
/** Варіант коду, набраного латиницею як транслітерація. */
export const normTrans = c => dropZeros(squash(c).replace(/[A-Z]/g, ch => TRANS[ch] || ch));
/** Код для збереження: латинські літери → кириличні (EL 38 → ЕЛ 38, P34 → П34). */
export const toCyr = c => String(c ?? '').replace(/[A-Za-z]/g, ch => TRANS[ch.toUpperCase()] || ch);
/** Усі можливі нормалізовані варіанти введеного коду. */
export const codeKeys = c => [...new Set([norm(c), normTrans(c)])].filter(Boolean);

/** Текст для пошуку за назвою: малі літери, латиниця-двійник → кирилиця. */
export const fold = s => String(s ?? '').toLowerCase()
  .replace(/[a-z]/g, ch => (LOOK[ch.toUpperCase()] || ch.toUpperCase()).toLowerCase())
  .replace(/ё/g, 'е');

export function groupByCode(items) {
  const g = new Map();
  for (const it of items) {
    if (!it.code_n) continue;
    if (!g.has(it.code_n)) g.set(it.code_n, []);
    g.get(it.code_n).push(it);
  }
  return g;
}

/** Пошук: точний збіг коду окремо, далі — код, що починається з введеного, або всі слова в тексті позиції. */
/** Мови позиції: поле lang через «/» або кому → ['укр', 'рос', ...]. */
export const itemLangs = it => String(it?.lang || '').split(/[\/,;]+/).map(x => x.trim().toLowerCase()).filter(Boolean);
export function search(items, q, { firm = '', type = '', lang = '' } = {}) {
  let list = items.filter(it => (!firm || it.firm === firm) && (!type || it.type === type) && (!lang || itemLangs(it).includes(lang)));
  q = String(q ?? '').trim();
  if (!q) return { exact: [], rest: list };
  const keys = codeKeys(q);
  const words = fold(q).split(/\s+/).filter(Boolean);
  const exact = list.filter(it => it.code_n && keys.includes(it.code_n));
  const rest = list.filter(it => !exact.includes(it) && (
    (it.code_n && keys.some(k => k.length && it.code_n.startsWith(k))) ||
    words.every(w => fold([it.name, it.name_uk, it.code, it.note, it.size, it.type, it.lang, it.firm].join(' ')).includes(w))
  ));
  return { exact, rest };
}

/**
 * Наступний вільний номер для префікса серед обох фірм.
 * Коди-дати (П02102025 тощо, 5+ цифр у номері) пропускаються.
 */
export function nextCode(prefix, items) {
  const P = norm(prefix);
  if (!P) return '';
  let max = 0;
  for (const it of items) {
    const n = it.code_n;
    if (!n || !n.startsWith(P)) continue;
    const m = n.slice(P.length).match(/^(\d+)/);
    if (!m) continue;
    const v = +m[1];
    if (m[1].length <= 4 && v > max) max = v;
  }
  return prefix + (max + 1);
}

// Код у рядку: 1–3 літери на початку слова, можливо пробіл, число, можливо літера й «.число».
const L = 'A-Za-zА-ЯІЇЄҐа-яіїєґ';
const CODE_RE = new RegExp(`(?<![${L}\\d])[${L}]{1,3}[ \\u00a0]?\\d+[а-яa-z]?(?:\\.\\d+)?(?![\\d,])`, 'g');
const NUM_CODE_RE = /(?<![\d.,])\d{4,}(?:\.\d+)?(?![\d,])/g;
const QTY_RE = /(?<![\d.,])(\d{1,3}(?:[  ]\d{3})+|\d+)(?:[.,](\d+))?(?![\d])(\s*(?:тис|тыс))?/i;

// «Пухкий» код для тексту з розпізнавання: цифри можуть бути прочитані як З/О, крапка — як пробіл.
const LOOSE_RE = new RegExp(`(?<![${L}\\d])[${L}]{1,3}[ \\u00a0]?[\\dЗзОоВ]{1,4}(?:[ .,·][\\dЗзОоВ]{1,3})?(?![\\d])`, 'g');
const QTY_UNIT_RE = /(?<![\d.,])(\d{1,3}(?:[ \u00a0]\d{3})+|\d+)(?:[.,](\d+))?\s*\|?\s*[^\d\s|]{0,2}?(тис|тыс|[грї]?ис|шт)/i;

/** Варіанти коду з типовими помилками розпізнавання: Є→Е, З→3, О→0, В→8, «56 15» → 56.15. */
export function looseVariants(m) {
  const lm = m.match(/^([^\s\d]+?)([ \u00a0]?)([\dЗзОоВ].*)$/);
  let fixed = m;
  if (lm) {
    const letters = lm[1].replace(/[Єє]/g, 'Е');
    const digits = lm[3].replace(/[Зз]/g, '3').replace(/[Оо]/g, '0').replace(/В/g, '8');
    fixed = letters + lm[2] + digits;
  }
  const out = [fixed];
  // літери, що «з'їли» цифру: ЕЛЗ8 → ЕЛ38
  const glued = fixed.match(/^([^\s\d]*?)([ЗзОо])(\d.*)$/);
  if (glued) out.push(glued[1] + glued[2].replace(/[Зз]/, '3').replace(/[Оо]/, '0') + glued[3]);
  const two = fixed.match(/^(.*?\d+)[ .,·](\d+)$/);
  if (two) out.unshift(two[1] + '.' + two[2]), out.push(two[1]);
  return out;
}

function numValue(int, frac) {
  int = int.replace(/[ \u00a0]/g, '');
  // «053» з розпізнавання = 0,53 (кома загубилась)
  if (!frac && int.length > 1 && int[0] === '0') return parseFloat('0.' + int.slice(1));
  return parseFloat(int + (frac ? '.' + frac : ''));
}

/** Кількість у штуках з рядка (без коду): число перед «тис»/«шт», інакше перше число; «тис» → ×1000. */
export function parseQty(rest) {
  // «о53» з розпізнавання: літера О на місці нуля
  rest = String(rest).replace(/(?<![A-Za-zА-ЯІЇЄҐа-яіїєґ\d])[оО](?=\d)/g, '0');
  const u = rest.match(QTY_UNIT_RE);
  if (u) {
    let v = numValue(u[1], u[2]);
    if (/ис|ыс/i.test(u[3])) v *= 1000;
    return Math.round(v * 1000) / 1000;
  }
  // одиниця є, а числа біля неї немає (розпізналось погано) — краще «невідомо», ніж ціна замість кількості
  if (/тис|тыс|шт/i.test(rest)) return null;
  const m = rest.match(QTY_RE);
  if (!m) return null;
  let v = numValue(m[1], m[2]);
  if (m[3]) v *= 1000;
  return Math.round(v * 1000) / 1000;
}

/**
 * Розбір рядків рахунку.
 * buyer — фірма-покупець: її позиції йдуть першими; якщо код є лише в іншої фірми — otherFirm = true.
 */
export function parseBill(text, items, buyer) {
  const g = groupByCode(items);
  const rows = [];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    let t = raw.replace(/\t/g, '  ').trim();
    if (!t) continue;
    t = t.replace(/^\d{1,3}[.)]?\s+(?=\D)/, ''); // номер рядка «1 », «2.» перед назвою
    let code = null, key = null;
    for (const mm of t.matchAll(CODE_RE)) {
      const m = mm[0];
      const k = codeKeys(m).find(x => g.has(x));
      if (!k) continue;
      code = m; key = k;
      // «Е 56 15» з розпізнавання: крапка загубилась. Якщо є код Е56.15, а «15» — не кількість (без шт/тис), беремо його.
      const after = t.slice(mm.index + m.length).match(/^[ .,·](\d{1,3})(?!\d)(?![.,]?\d)(?!\s*(?:тис|тыс|шт))/i);
      if (after && !/\.\d+$/.test(m)) {
        const k2 = codeKeys(m + '.' + after[1]).find(x => g.has(x));
        if (k2) { code = m + after[0]; key = k2; }
      }
      break;
    }
    if (!code) {
      for (const m of t.match(NUM_CODE_RE) || []) { if (g.has(norm(m))) { code = m; key = norm(m); break; } }
    }
    if (!code) {
      for (const m of t.match(LOOSE_RE) || []) {
        const k = looseVariants(m).flatMap(codeKeys).find(x => g.has(x));
        if (k) { code = m; key = k; break; }
      }
    }
    if (!code) { const m = (t.match(CODE_RE) || [])[0]; if (m) { code = m; key = norm(m); } }
    const rest = code ? t.replace(code, ' ') : t;
    const qty = parseQty(rest);
    const all = key ? (g.get(key) || []) : [];
    const own = all.filter(it => it.firm === buyer);
    const hits = own.length ? own : all;
    rows.push({
      line: raw.trim(), code: code ? code.trim() : '', key: key || '', qty,
      hits, otherFirm: !own.length && all.length > 0,
      alsoOther: own.length > 0 && all.some(it => it.firm !== buyer),
    });
  }
  return rows;
}

/**
 * Підготовка фото до розпізнавання: контраст (з відсіканням 1% крайніх значень) і без довгих ліній таблиці.
 * gray — яскравість пікселів 0..255 (довжина w*h). Повертає новий масив яскравості.
 */
export function cleanForOcr(gray, w, h) {
  const hist = new Array(256).fill(0);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  const cut = gray.length * 0.01; let lo = 0, hi = 255, acc = 0;
  for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc > cut) { lo = i; break; } }
  acc = 0;
  for (let i = 255; i >= 0; i--) { acc += hist[i]; if (acc > cut) { hi = i; break; } }
  const span = Math.max(1, hi - lo);
  const out = new Uint8ClampedArray(gray.length);
  for (let i = 0; i < gray.length; i++) out[i] = (gray[i] - lo) * 255 / span;
  const T = 140, minH = Math.max(40, Math.floor(w / 6)), minV = Math.max(30, Math.floor(h / 3));
  const erase = new Uint8Array(gray.length);
  for (let y = 0; y < h; y++) {
    let x = 0;
    while (x < w) {
      if (out[y * w + x] < T) { const x0 = x; while (x < w && out[y * w + x] < T) x++; if (x - x0 >= minH) for (let k = x0; k < x; k++) erase[y * w + k] = 1; }
      else x++;
    }
  }
  for (let x = 0; x < w; x++) {
    let y = 0;
    while (y < h) {
      if (out[y * w + x] < T) { const y0 = y; while (y < h && out[y * w + x] < T) y++; if (y - y0 >= minV) for (let k = y0; k < y; k++) erase[k * w + x] = 1; }
      else y++;
    }
  }
  for (let i = 0; i < out.length; i++) if (erase[i]) out[i] = 255;
  return out;
}
/** Рядки з тексту PDF: групує шматки тексту за висотою. */
export function linesFromPdfItems(items) {
  const rows = [];
  for (const it of items) {
    if (!it.str || !it.str.trim()) continue;
    const y = Math.round(it.transform[5]), x = it.transform[4];
    let r = rows.find(r => Math.abs(r.y - y) <= 3);
    if (!r) rows.push(r = { y, parts: [] });
    r.parts.push({ x, s: it.str });
  }
  rows.sort((a, b) => b.y - a.y);
  return rows.map(r => r.parts.sort((a, b) => a.x - b.x).map(p => p.s).join('  ')).join('\n');
}

export const formatQty = v => v == null ? '' : v.toLocaleString('uk-UA', { maximumFractionDigits: 3 });

/** Поріг темного: середина між 1% найтемніших і 1% найсвітліших пікселів. */
export function darkThreshold(gray) {
  const hist = new Array(256).fill(0);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  const cut = gray.length * 0.01; let lo = 0, hi = 255, acc = 0;
  for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc > cut) { lo = i; break; } }
  acc = 0;
  for (let i = 255; i >= 0; i--) { acc += hist[i]; if (acc > cut) { hi = i; break; } }
  return (lo + hi) / 2;
}
function clusters(flags, minGap = 1) {
  const out = []; let s = -1;
  for (let i = 0; i <= flags.length; i++) {
    if (i < flags.length && flags[i]) { if (s < 0) s = i; }
    else if (s >= 0) {
      const last = out[out.length - 1];
      if (last && s - last[1] <= minGap) last[1] = i - 1; else out.push([s, i - 1]);
      s = -1;
    }
  }
  return out;
}
/**
 * Шукає клітинки таблиці за лініями. Повертає рядки таблиці:
 * [{ y1, y2, cells: [[x1, x2], …] }] — межі всередині ліній.
 */
export function findTableCells(gray, w, h, T = darkThreshold(gray)) {
  const dark = new Uint8Array(w * h);
  for (let i = 0; i < dark.length; i++) dark[i] = gray[i] < T ? 1 : 0;
  // горизонтальні лінії: довгий суцільний відрізок (з допуском на нахил ±2 рядки)
  const hFlag = new Uint8Array(h), minRun = Math.max(40, w * 0.25);
  for (let y = 0; y < h; y++) {
    let run = 0, best = 0, gapLeft = 0;
    for (let x = 0; x < w; x++) {
      let d = 0;
      for (let k = Math.max(0, y - 2); k <= Math.min(h - 1, y + 2) && !d; k++) d = dark[k * w + x];
      if (d) { run++; gapLeft = 3; if (run > best) best = run; }
      else if (gapLeft > 0) { gapLeft--; run++; } else run = 0;
    }
    hFlag[y] = best >= minRun ? 1 : 0;
  }
  // центральні рядки кожної групи (група розмита на ±2 через допуск)
  const hl = clusters(hFlag).map(([a, b]) => [Math.min(b, a + 2), Math.max(a, b - 2)]);
  const rows = [];
  for (let i = 0; i + 1 < hl.length; i++) {
    const y1 = hl[i][1] + 2, y2 = hl[i + 1][0] - 2, hb = y2 - y1 + 1;
    if (hb < 6 || hb > Math.max(60, h / 6)) continue;
    const vFlag = new Uint8Array(w);
    for (let x = 0; x < w; x++) {
      let n = 0;
      for (let y = y1; y <= y2; y++) {
        const r = y * w;
        if (dark[r + x] || (x > 0 && dark[r + x - 1]) || (x + 1 < w && dark[r + x + 1])) n++;
      }
      vFlag[x] = n >= hb * 0.85 ? 1 : 0;
    }
    const vl = clusters(vFlag, 2);
    if (vl.length >= 3) rows.push({ y1, y2, vl, li: i });
  }
  // таблиця — це рядки, що йдуть підряд (спільна лінія між ними)
  let g = 0;
  rows.forEach((r, k) => { if (k && r.li !== rows[k - 1].li + 1) g++; r.g = g; });
  // справжня вертикальна лінія є в більшості рядків; штрих літери (напр. «Е») — лише в одному
  const near = (a, b) => a[0] - 4 <= b[1] && b[0] - 4 <= a[1];
  return rows.map(({ y1, y2, vl, g }) => {
    const same = rows.filter(r => r.g === g), need = Math.ceil(same.length / 2);
    const keep = vl.filter(v => same.filter(r => r.vl.some(u => near(u, v))).length >= need);
    const cells = [];
    for (let k = 0; k + 1 < keep.length; k++) {
      const x1 = keep[k][1] + 3, x2 = keep[k + 1][0] - 3;
      if (x2 - x1 >= 4) cells.push([x1, x2]);
    }
    return { y1, y2, cells };
  }).filter(r => r.cells.length >= 2);
}
/** Рамка чорнила всередині області або null, якщо там порожньо. */
export function inkBox(gray, w, x1, y1, x2, y2, T) {
  let a = Infinity, b = -1, c = Infinity, d = -1, n = 0;
  for (let y = y1; y <= y2; y++) for (let x = x1; x <= x2; x++) {
    if (gray[y * w + x] < T) { n++; if (x < a) a = x; if (x > b) b = x; if (y < c) c = y; if (y > d) d = y; }
  }
  return n >= 4 ? { x1: a, x2: b, y1: c, y2: d } : null;
}
