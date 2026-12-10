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
export function search(items, q, { firm = '', type = '' } = {}) {
  let list = items.filter(it => (!firm || it.firm === firm) && (!type || it.type === type));
  q = String(q ?? '').trim();
  if (!q) return { exact: [], rest: list };
  const keys = codeKeys(q);
  const words = fold(q).split(/\s+/).filter(Boolean);
  const exact = list.filter(it => it.code_n && keys.includes(it.code_n));
  const rest = list.filter(it => !exact.includes(it) && (
    (it.code_n && keys.some(k => k.length && it.code_n.startsWith(k))) ||
    words.every(w => fold([it.name, it.code, it.note, it.size, it.type, it.lang, it.firm].join(' ')).includes(w))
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

/** Кількість у штуках з рядка (без коду): перше число; «тис» → ×1000. */
export function parseQty(rest) {
  const m = String(rest).match(QTY_RE);
  if (!m) return null;
  let v = parseFloat(m[1].replace(/[  ]/g, '') + (m[2] ? '.' + m[2] : ''));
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
    for (const m of t.match(CODE_RE) || []) {
      const k = codeKeys(m).find(x => g.has(x));
      if (k) { code = m; key = k; break; }
    }
    if (!code) {
      for (const m of t.match(NUM_CODE_RE) || []) { if (g.has(norm(m))) { code = m; key = norm(m); break; } }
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
