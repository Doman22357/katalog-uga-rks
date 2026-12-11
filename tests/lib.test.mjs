// Тести логіки: node --test tests/  (дані — копія items.json у tests/items.json)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { norm, codeKeys, search, nextCode, parseBill, parseQty } from '../assets/lib.js';

const raw = JSON.parse(readFileSync(new URL('./items.json', import.meta.url), 'utf8'));
const items = raw.map(x => ({ ...x, code_n: x.codeN, note: x.note || '', size: x.size || '' }));

test('norm збігається з codeN з items.json для всіх позицій', () => {
  for (const x of raw) assert.equal(norm(x.code), x.codeN, x.id);
});

test('латиниця й транслітерація', () => {
  assert.ok(codeKeys('el 38').includes('ЕЛ38'));
  assert.ok(codeKeys('P34').includes('П34'));
  assert.ok(codeKeys('TX38').includes('ТХ38'));
  assert.equal(norm('Е01'), 'Е1');
});

test('пошук за кодом і назвою', () => {
  assert.equal(search(items, 'el38').exact.length, 1);
  assert.equal(search(items, 'П34').exact[0].code_n, 'П34');
  assert.ok(search(items, 'лукосажалка').rest.length + search(items, 'лукосажалка').exact.length >= 1);
  assert.ok(search(items, 'Кальмар', { firm: 'РКС-ПРОМ' }).rest.every(i => i.firm === 'РКС-ПРОМ'));
});

test('наступний код пропускає коди-дати', () => {
  const max = Math.max(...items.filter(i => /^П\d{1,4}(\D|$)/.test(i.code_n)).map(i => +i.code_n.match(/^П(\d+)/)[1]));
  assert.equal(nextCode('П', items), 'П' + (max + 1));
  assert.ok(!nextCode('Е', items).endsWith('12092026'));
  assert.equal(nextCode('Е', [{ code_n: 'Е12092025' }, { code_n: 'Е5' }, { code_n: 'ЕЛ90' }]), 'Е6');
});

test('кількість', () => {
  assert.equal(parseQty(' 0,53  тис.шт  17 250,00'), 530);
  assert.equal(parseQty(' 4 тис.шт 375,00'), 4000);
  assert.equal(parseQty(' 120 шт 3,50'), 120);
  assert.equal(parseQty('1 500 шт'), 1500);
});

test('зразок рахунку (покупець РКС-ПРОМ)', () => {
  const text = [
    '1\tЕтикетка Е 56.15\t4\tтис.шт\t375,00\t1 500,00',
    '2\tЕтикетка ЕЛ 38\t0,53\tтис.шт\t17 250,00\t9 142,50',
    '3 Етикетка ТХ 38 0,53 тис.шт 16 500,00 8 745,00',
    'Етикетка ЖЖ 99 10 шт',
  ].join('\n');
  const r = parseBill(text, items, 'РКС-ПРОМ');
  assert.equal(r.length, 4);
  assert.equal(r[0].key, 'Е56.15'); assert.equal(r[0].qty, 4000); assert.equal(r[0].otherFirm, false);
  assert.equal(r[0].hits[0].firm, 'РКС-ПРОМ');
  assert.equal(r[1].key, 'ЕЛ38'); assert.equal(r[1].qty, 530); assert.equal(r[1].otherFirm, true);
  assert.equal(r[2].key, 'ТХ38'); assert.equal(r[2].qty, 530); assert.equal(r[2].otherFirm, true);
  assert.equal(r[3].hits.length, 0); assert.equal(r[3].qty, 10);
});

test('покупець ЮГА-Сервіс: ЕЛ 38 своя', () => {
  const r = parseBill('Етикетка ЕЛ 38 0,53 тис.шт', items, 'ЮГА-Сервіс');
  assert.equal(r[0].otherFirm, false);
});

test('код латиницею у формі перетворюється на кирилицю', async () => {
  const { toCyr } = await import('../assets/lib.js');
  assert.equal(toCyr('el 38'), 'ЕЛ 38');
  assert.equal(norm(toCyr('P34')), 'П34');
  assert.equal(norm(toCyr('Е01')), 'Е1');
});

test('розбір тексту з розпізнавання фото (типові помилки)', async () => {
  const { parseBill, parseQty } = await import('../assets/lib.js');
  const ocr = [
    '1 Етикетка Е 56 15 | об б4тисиця |! 37500 й 1 500.09',
    '2 | "Етикетки ЕЛЗ8 | і  053тисшт  Ї 1725000: 914250',
    '3 (Етикетка ТХ 38 | й и Й .  053тисил | 16 500.00. М 8 745.00.',
  ].join('\n');
  const r = parseBill(ocr, items, 'РКС-ПРОМ');
  assert.deepEqual(r.map(x => x.key), ['Е56.15', 'ЕЛ38', 'ТХ38']);
  assert.deepEqual(r.map(x => x.qty), [4000, 530, 530]);
  assert.equal(parseQty(' 0,53 тис.шт 17 250,00'), 530);
  assert.equal(parseQty(' 120 шт 3,50'), 120);
});

test('«Е 56 15 шт» лишається кодом Е56 з кількістю 15', async () => {
  const { parseBill } = await import('../assets/lib.js');
  const r = parseBill('Наклейка Е 56 15 шт', items, 'РКС-ПРОМ')[0];
  assert.equal(r.key, 'Е56'); assert.equal(r.qty, 15);
});

test('ще кілька помилок розпізнавання', async () => {
  const { parseBill } = await import('../assets/lib.js');
  const r = parseBill([
    '2 |Єтикетка ЕЛ 38 І ; 0,53|гисшт | 1725000| 9 142,50',
    'Етикетка ЕЛ ЗВ ДН р рани "б о53тисил | 1725000',
    'Етикетка Є 56.15 і І 4фргисило І 375,00| 1 500,00',
  ].join('\n'), items, 'РКС-ПРОМ');
  assert.deepEqual(r.map(x => x.key), ['ЕЛ38', 'ЕЛ38', 'Е56.15']);
  assert.deepEqual(r.map(x => x.qty), [530, 530, 4000]);
});

test('усе, що імпортує app.js, є в lib.js', async () => {
  const lib = await import('../assets/lib.js');
  const src = readFileSync(new URL('../assets/app.js', import.meta.url), 'utf8');
  const names = src.match(/import \{([^}]+)\} from '\.\/lib\.js'/)[1].split(',').map(s => s.trim()).filter(Boolean);
  for (const n of names) assert.ok(n in lib, 'немає експорту ' + n);
});

test('кількість не вгадується з ціни, якщо біля «тис» немає числа', async () => {
  const { parseQty } = await import('../assets/lib.js');
  assert.equal(parseQty(' а| тис 7975,00| 1 500,00'), null);
});

test('клітинки таблиці: лінії знаходяться, штрих літери — ні', async () => {
  const { findTableCells } = await import('../assets/lib.js');
  const w = 300, h = 80, g = new Uint8ClampedArray(w * h).fill(230);
  const px = (x, y) => { g[y * w + x] = 20; };
  for (const y of [10, 30, 50, 70]) for (let x = 10; x < 290; x++) px(x, y);
  for (const x of [10, 60, 200, 289]) for (let y = 10; y <= 70; y++) px(x, y);
  for (let y = 33; y <= 48; y++) px(100, y); // високий штрих літери лише в одному рядку
  for (let x = 20; x < 40; x++) px(x, 20); // трохи «тексту», щоб був розкид яскравості
  const rows = findTableCells(g, w, h);
  assert.equal(rows.length, 3);
  for (const r of rows) assert.equal(r.cells.length, 3);
});

test('фільтр за мовою: позиція з кількома мовами знаходиться за кожною', async () => {
  const { search, itemLangs } = await import('../assets/lib.js');
  const items = [
    { id: 1, firm: 'РКС-ПРОМ', type: 'Етикетка', lang: 'бол/рум/молд', name: 'A', code: 'Е1', code_n: 'Е1' },
    { id: 2, firm: 'РКС-ПРОМ', type: 'Етикетка', lang: 'укр', name: 'B', code: 'Е2', code_n: 'Е2' },
    { id: 3, firm: 'РКС-ПРОМ', type: 'Етикетка', lang: '', name: 'C', code: 'Е3', code_n: 'Е3' },
  ];
  assert.deepEqual(itemLangs(items[0]), ['бол', 'рум', 'молд']);
  assert.deepEqual(search(items, '', { lang: 'рум' }).rest.map(i => i.id), [1]);
  assert.deepEqual(search(items, '', { lang: 'укр' }).rest.map(i => i.id), [2]);
  assert.equal(search(items, '', {}).rest.length, 3);
});
