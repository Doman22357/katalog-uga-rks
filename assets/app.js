import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm';
import { SUPABASE_URL, SUPABASE_KEY, BUCKET } from './config.js';
import { FIRMS, norm, search, nextCode, groupByCode, parseBill, linesFromPdfItems, formatQty, toCyr, cleanForOcr, findTableCells, inkBox, darkThreshold } from './lib.js';

const sb = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
});

const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pageImg = p => 'img/p-' + String(p).padStart(3, '0') + '.jpg';
const fcls = f => f === 'РКС-ПРОМ' ? 'f-r' : 'f-u';
const pubUrl = path => sb.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
/** Зменшена копія картинки для карток і мініатюр (Supabase стискає на льоту, ~30 КБ замість кількох МБ). */
const thumbUrl = path => pubUrl(path).replace('/object/public/', '/render/image/public/') + '?width=500&quality=70&resize=contain';
const isImg = f => String(f.mime).startsWith('image/');

const S = {
  items: [], types: [], files: new Map(), groups: new Map(),
  loaded: false, editor: false, user: null,
  firm: '', type: '', lang: '', noLay: false, shown: 60, editId: null, buyer: FIRMS[0],
};

/* ---------------- службове ---------------- */
let toastT;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, msg.length > 60 ? 6500 : 3200);
}
function errText(e) {
  const m = e?.message || String(e);
  if (e?.code === '23505' || /duplicate key|katalog_items_code_n_uniq/.test(m)) return 'Такий код уже є в каталозі.';
  if (e?.code === '42501' || /row-level security|permission denied/i.test(m)) return 'Немає прав на зміну. Увійдіть як власник.';
  if (/Failed to fetch|NetworkError/i.test(m)) return 'Немає зв’язку з базою. Перевірте інтернет.';
  return m;
}
const conflict = it => { const g = S.groups.get(it.code_n); return g && g.length > 1; };
const conflictFirms = it => { const g = S.groups.get(it.code_n); return g && new Set(g.map(o => o.firm)).size > 1; };

/* ---------- Прев'ю PDF: сторінки малюються в браузері (pdf.js) і кешуються на час сеансу ---------- */
const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.4.168/build/';
let pdfjsP = null;
function loadPdfjs() {
  return pdfjsP ||= import(PDFJS + 'pdf.min.mjs').then(m => { m.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.mjs'; return m; });
}
const isPdf = f => /pdf/i.test(f.mime || '') || /\.pdf$/i.test(f.path);
const PDFPREV = new Map(); // шлях → { urls: [...] | null, failed }
let rerenderT;
function pdfPages(path) {
  let e = PDFPREV.get(path);
  if (!e) {
    e = { urls: null, failed: false }; PDFPREV.set(path, e);
    (async () => {
      const pdfjs = await loadPdfjs();
      const pdf = await pdfjs.getDocument({ url: pubUrl(path) }).promise;
      const urls = [];
      for (let i = 1; i <= Math.min(pdf.numPages, 40); i++) {
        const page = await pdf.getPage(i), v = page.getViewport({ scale: 1 });
        const vp = page.getViewport({ scale: Math.min(3, 1600 / Math.max(v.width, v.height)) });
        const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
        const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        urls.push(URL.createObjectURL(await new Promise(r => c.toBlob(r, 'image/jpeg', 0.88))));
      }
      e.urls = urls;
    })().catch(err => { e.failed = true; e.urls = []; console.warn('PDF preview', path, err); })
      .finally(() => { clearTimeout(rerenderT); rerenderT = setTimeout(afterPdfPreview, 50); });
  }
  return e;
}
/* Мініатюра PDF для картки: лише перша сторінка, невелика, і лише коли картка з'являється на екрані.
   Усі сторінки у великому розмірі малюються тільки у вікні позиції (pdfPages). */
const PDFTHUMB = new Map(); // шлях → { url, n, failed }
const thumbQueue = []; let thumbBusy = 0, thumbT;
function pdfThumb(path) {
  let e = PDFTHUMB.get(path);
  if (!e) { e = { url: null, n: 0, failed: false, queued: false }; PDFTHUMB.set(path, e); }
  return e;
}
function queuePdfThumb(path) {
  const e = pdfThumb(path); if (e.queued) return; e.queued = true; thumbQueue.push(path); pumpThumbs();
}
function pumpThumbs() {
  while (thumbBusy < 2 && thumbQueue.length) {
    const path = thumbQueue.shift(), e = PDFTHUMB.get(path); thumbBusy++;
    (async () => {
      const full = PDFPREV.get(path);
      if (full?.urls?.length) { e.url = full.urls[0]; e.n = full.urls.length; return; }
      const pdfjs = await loadPdfjs();
      const pdf = await pdfjs.getDocument({ url: pubUrl(path), disableAutoFetch: true, disableStream: true }).promise;
      const page = await pdf.getPage(1), v = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: Math.min(2, 520 / Math.max(v.width, v.height)) });
      const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
      const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      e.url = URL.createObjectURL(await new Promise(r => c.toBlob(r, 'image/jpeg', 0.8))); e.n = Math.min(pdf.numPages, 40);
      pdf.destroy();
    })().catch(err => { e.failed = true; console.warn('PDF thumb', path, err); })
      .finally(() => { thumbBusy--; pumpThumbs(); clearTimeout(thumbT); thumbT = setTimeout(() => { render(); if (!$('#t-order').hidden) renderOrder(); }, 80); });
  }
}
const pdfIO = 'IntersectionObserver' in window ? new IntersectionObserver(es => {
  for (const x of es) if (x.isIntersecting) { pdfIO.unobserve(x.target); queuePdfThumb(x.target.dataset.pdf); }
}, { rootMargin: '400px 0px' }) : null;
function watchPdfThumbs(root) {
  for (const el of root.querySelectorAll('[data-pdf]')) { if (pdfIO) pdfIO.observe(el); else queuePdfThumb(el.dataset.pdf); }
}
function afterPdfPreview() {
  render();
  if (!$('#t-order').hidden) renderOrder();
  const dlg = $('#dlg'); if (dlg.open && dlg.dataset.id) openItem(dlg.dataset.id, true);
}
/** Головна картинка позиції: перша картинка-файл, перша сторінка PDF або перша сторінка каталогу. */
function mainImage(it, full) {
  // Головна картинка — перший файл позиції (порядок задає «Зробити першим» у редагуванні).
  const f = (S.files.get(it.id) || []).find(x => isImg(x) || isPdf(x));
  if (f && isImg(f)) return full ? pubUrl(f.path) : thumbUrl(f.path);
  if (f) {
    const big = PDFPREV.get(f.path); if (big?.urls?.length) return big.urls[0];
    const t = PDFTHUMB.get(f.path); if (t?.url) return t.url;
    if (!t?.failed && !big?.failed) return null;
  }
  if (it.pages && it.pages.length) return pageImg(it.pages[0]);
  return null;
}
/** Велика картинка в картці позиції: без порожніх полів, якщо не повернута набік. */
function bigImgHtml(src, rot, alt = '') {
  if (rot === 90 || rot === 270) return `<div class="ph">${imgHtml(src, rot, alt)}</div>`;
  return `<img class="full" style="--rot:${rot || 0}deg" loading="lazy" src="${esc(src)}" alt="${esc(alt)}">`;
}
// якщо зменшена копія недоступна, показуємо оригінал
const fallback = src => src.includes('/render/image/public/') ? ` onerror="this.onerror=null;this.src='${esc(src.replace('/render/image/public/', '/object/public/').split('?')[0])}'"` : '';
function imgHtml(src, rot, alt = '') {
  const side = rot === 90 || rot === 270;
  return `<img class="rimg${side ? ' side' : ''}" style="--rot:${rot || 0}deg" loading="lazy" src="${esc(src)}" alt="${esc(alt)}"${fallback(src)}>`;
}

/* ---------------- завантаження ---------------- */
async function fetchAll(table, order) {
  const out = []; const step = 1000;
  for (let from = 0; ; from += step) {
    const { data, error } = await sb.from(table).select('*').order(order).range(from, from + step - 1);
    if (error) throw error;
    out.push(...data);
    if (data.length < step) return out;
  }
}
async function load() {
  try {
    const [types, items, files] = await Promise.all([
      fetchAll('katalog_types', 'sort'), fetchAll('katalog_items', 'id'), fetchAll('katalog_files', 'created_at'),
    ]);
    S.types = types; S.items = items;
    S.hasTr = items.some(i => 'name_uk' in i); renderLangChips();
    S.files = new Map();
    for (const f of files) { if (!S.files.has(f.item_id)) S.files.set(f.item_id, []); S.files.get(f.item_id).push(f); }
    S.groups = groupByCode(items);
    S.loaded = true;
    $('#loadMsg').hidden = true;
    renderFilters(); render(); updDup(); renderBill(); saveOrder();
    if (!$('#t-order').hidden) renderOrder();
    if (!$('#t-dup').hidden) renderDup();
    if (!$('#t-types').hidden) renderTypes();
    updObrTab();
  } catch (e) {
    $('#loadMsg').className = 'msg bad';
    $('#loadMsg').textContent = 'Не вдалося завантажити каталог: ' + errText(e);
  }
}

/* ---------------- вкладки ---------------- */
const TABS = ['search', 'bill', 'order', 'add', 'dup', 'types', 'obr', 'login'];
function show(t) {
  if ((t === 'add' || t === 'types' || t === 'obr') && !S.editor) t = 'search';
  document.querySelectorAll('[role=tab]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.t === t)));
  for (const s of TABS) $('#t-' + s).hidden = s !== t;
  if (t === 'dup') renderDup();
  if (t === 'order') renderOrder();
  if (t === 'types') renderTypes();
  if (t === 'obr') renderObr();
  updOrdBar();
  if (t === 'add' && !S.editId) suggest();
}
document.querySelectorAll('[role=tab]').forEach(b => b.onclick = () => show(b.dataset.t));

/* ---------------- пошук ---------------- */
function renderFilters() {
  $('#ff').innerHTML = [['', 'Усі фірми'], ...FIRMS.map(f => [f, f])]
    .map(([v, l]) => `<button class="chip" aria-pressed="${v === S.firm}" data-f="${esc(v)}">${esc(l)}</button>`).join('');
  $('#tf').innerHTML = [['', 'Усі типи'], ...S.types.map(t => [t.name, t.name])]
    .map(([v, l]) => `<button class="chip" aria-pressed="${v === S.type}" data-ty="${esc(v)}">${esc(l)}</button>`).join('');
  // Мови: усі відомі + ті, що трапляються в каталозі, у сталому порядку
  const langs = splitLangs([...LANG_ORDER, ...S.items.map(i => i.lang)].join('/'));
  $('#lf').innerHTML = `<button class="chip" aria-pressed="${!S.lang}" data-lg="">Усі мови</button>` + langs
    .map(l => `<button class="chip lang-f ${langCls(l)}" aria-pressed="${l === S.lang}" data-lg="${esc(l)}">${esc(l)}</button>`).join('');
  const cur = $('#fType').value;
  $('#fType').innerHTML = S.types.map(t => `<option value="${esc(t.name)}">${esc(t.name)} (${esc(t.prefix)})</option>`).join('');
  if (cur) $('#fType').value = cur;
}
$('#ff').onclick = e => { const b = e.target.closest('[data-f]'); if (b) { S.firm = b.dataset.f; S.shown = 60; renderFilters(); render(); } };
$('#tf').onclick = e => { const b = e.target.closest('[data-ty]'); if (b) { S.type = b.dataset.ty; S.shown = 60; renderFilters(); render(); } };
$('#lf').onclick = e => { const b = e.target.closest('[data-lg]'); if (b) { S.lang = b.dataset.lg; S.shown = 60; renderFilters(); render(); } };
$('#q').addEventListener('input', () => { S.shown = 60; if ($('#t-search').hidden) show('search'); render(); });

/** Скільки сторінок у PDF, з якого взято головну картинку (0 — якщо картинка не з PDF). */
function pdfPageCount(it) {
  const pdf = (S.files.get(it.id) || []).find(x => isImg(x) || isPdf(x));
  if (!pdf || !isPdf(pdf)) return 0;
  return PDFPREV.get(pdf.path)?.urls?.length || PDFTHUMB.get(pdf.path)?.n || 0;
}
const pagesWord = n => n % 10 === 1 && n % 100 !== 11 ? 'сторінка' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? 'сторінки' : 'сторінок';
/** Мова — кольорова плашка: у кожної мови свій колір. */
const LANG_CLS = { 'укр': 'l-uk', 'рос': 'l-ru', 'рум': 'l-ro', 'молд': 'l-md', 'бол': 'l-bl', 'англ': 'l-en' };
const langCls = l => LANG_CLS[String(l || '').trim().toLowerCase()] || 'l-x';
/** Кілька мов зберігаються в одному полі через «/»: «укр/рос/рум». Порядок завжди однаковий: укр, рос, рум, молд, бол, англ, далі інші. */
const LANG_ORDER = Object.keys(LANG_CLS);
const langRank = l => { const i = LANG_ORDER.indexOf(l); return i < 0 ? LANG_ORDER.length : i; };
const splitLangs = l => [...new Set(String(l || '').split(/[\/,;]+/).map(x => x.trim().toLowerCase()).filter(Boolean))]
  .sort((a, b) => langRank(a) - langRank(b) || a.localeCompare(b, 'uk'));
const langText = l => splitLangs(l).join('/');
const langTag = l => splitLangs(l).map(x => `<span class="tag lang ${langCls(x)}">${esc(x)}</span>`).join('');
/** Назва + переклад українською з нового рядка (для іноземних мов). */
const trHtml = it => it.name_uk ? `<span class="tr">${esc(it.name_uk)}</span>` : '';
/** Є макет: завантажений файл або сторінка каталогу дизайнерки. */
const hasLayout = it => (S.files.get(it.id) || []).length > 0 || (it.pages || []).length > 0;
/** Якщо головний файл — PDF без готової мініатюри, позначаємо картку, щоб домалювати мініатюру, коли вона з'явиться на екрані. */
function pdfWait(it) {
  const f = (S.files.get(it.id) || []).find(x => isImg(x) || isPdf(x));
  return f && isPdf(f) && !PDFTHUMB.get(f.path)?.failed ? ` data-pdf="${esc(f.path)}"` : '';
}
function card(it) {
  const src = mainImage(it), rot = it.rot || 0, np = pdfPageCount(it);
  return `<div class="card item${ORD.has(it.id) ? ' in-ord' : ''}" role="button" tabindex="0" data-id="${esc(it.id)}">
    <div class="ph">${src ? imgHtml(src, rot, 'Макет ' + (it.code || '')) : `<div class="noimg"${pdfWait(it)}>${esc(it.code || '—')}</div>`}${np > 1 ? `<span class="pg-badge">📄 ${np} ${pagesWord(np)}</span>` : ''}${ordCtl(it)}</div>
    <div class="bd">
      <span class="code${it.code ? '' : ' none'}">${esc(it.code || 'без коду')}</span>
      <span class="name">${esc(it.name)}${trHtml(it)}</span>
      <span class="tags flags">${conflict(it) ? `<span class="tag warn">код повторюється</span>` : ''}</span>
      <span class="tags t-type">${it.type ? `<span class="tag">${esc(it.type)}</span>` : ''}</span>
      <span class="tags t-lang">${langTag(it.lang)}</span>
      <div class="firm-wrap"><span class="firm ${fcls(it.firm)}">${esc(it.firm)}</span></div>
      <span class="tags t-size">${it.size ? `<span class="tag">${esc(it.size)}</span>` : ''}</span>
    </div></div>`;
}
function render() {
  if (!S.loaded) return;
  const q = $('#q').value.trim();
  const found = search(S.items, q, { firm: S.firm, type: S.type, lang: S.lang });
  const all = found.exact.length + found.rest.length;
  const noLayN = found.exact.filter(i => !hasLayout(i)).length + found.rest.filter(i => !hasLayout(i)).length;
  const keep = it => !S.noLay || !hasLayout(it);
  const exact = found.exact.filter(keep), rest = found.rest.filter(keep);
  const sorted = rest.slice().sort((a, b) => (a.code_n || '￿').localeCompare(b.code_n || '￿', 'uk', { numeric: true }));
  $('#stat').textContent = S.noLay
    ? `Без макета: ${exact.length + sorted.length} з ${all}.`
    : q
      ? (exact.length ? `Знайдено позицій: ${exact.length + sorted.length} (точний збіг коду — першим${sorted.length ? `, ще схожих: ${sorted.length}` : ''}).` : `Знайдено позицій: ${sorted.length}.`)
      : `Усього позицій: ${sorted.length}, з них без макета: ${noLayN}.`;
  $('#noLay').hidden = !noLayN && !S.noLay;
  $('#noLay').setAttribute('aria-pressed', String(S.noLay));
  $('#noLayN').textContent = noLayN;
  let h = '';
  // точний збіг — першим і з позначкою, а схожі коди (18306.7 до 18306) одразу поруч, без окремого розділу
  if (exact.length) h += exact.map(it => card(it).replace('<div class="card item', '<div class="card item exact')).join('');
  h += sorted.slice(0, S.shown).map(card).join('');
  $('#res').innerHTML = h || '<div class="empty">Нічого не знайдено. Перевірте код або спробуйте частину назви.</div>';
  watchPdfThumbs($('#res'));
  $('#more').hidden = sorted.length <= S.shown;
}
$('#more').onclick = () => { S.shown += 60; render(); };
$('#noLay').onclick = () => { S.noLay = !S.noLay; S.shown = 60; render(); };
$('#res').addEventListener('click', e => {
  if (e.target.closest('.ord-ctl')) { const a = e.target.closest('[data-ord]'); if (a) { e.stopPropagation(); addToOrder(a.dataset.ord, true); } return; }
  const c = e.target.closest('.item'); if (c) openItem(c.dataset.id);
});
$('#res').addEventListener('keydown', e => { if (e.target.closest('.ord-ctl')) { if (e.key === 'Enter' && e.target.matches('input')) e.target.blur(); return; } if (e.key === 'Enter') { const c = e.target.closest('.item'); if (c) openItem(c.dataset.id); } });

async function rotateItem(id) {
  const it = S.items.find(x => x.id === id); if (!it) return;
  const rot = ((it.rot || 0) + 90) % 360;
  const { error } = await sb.from('katalog_items').update({ rot }).eq('id', id);
  if (error) { toast('Не вдалося повернути: ' + errText(error)); return; }
  it.rot = rot; render();
  if ($('#dlg').open && $('#dlg').dataset.id === id) openItem(id);
}

/* ---------------- картка позиції ---------------- */
function openItem(id, keepScroll) {
  const it = S.items.find(x => x.id === id); if (!it) return;
  const dlg = $('#dlg'); dlg.dataset.id = id;
  $('#dCode').textContent = it.code || 'без коду';
  $('#dName').innerHTML = esc(it.name) + trHtml(it);
  const others = (S.groups.get(it.code_n) || []).filter(o => o.id !== it.id);
  const files = S.files.get(it.id) || [];
  let h = `<dl class="kv"><dt>Фірма</dt><dd><span class="firm ${fcls(it.firm)}">${esc(it.firm)}</span></dd>
    <dt>Тип</dt><dd>${esc(it.type)}</dd>${it.lang ? `<dt>Мова</dt><dd>${langTag(it.lang)}</dd>` : ''}
    ${it.size ? `<dt>Розмір</dt><dd>${esc(it.size)}</dd>` : ''}${it.note ? `<dt>Примітка</dt><dd>${esc(it.note)}</dd>` : ''}
    ${it.pages?.length ? `<dt>Сторінки каталогу</dt><dd>${it.pages.map(esc).join(', ')}</dd>` : ''}</dl>`;
  if (others.length) h += `<p class="msg ${others.some(o => o.firm !== it.firm) ? 'bad' : 'warn'}">Цей код має ще: ${others.map(o => `<button class="lnk" data-open="${esc(o.id)}">${esc(o.firm + ' — ' + o.name)}</button>`).join('; ')}</p>`;
  const pdfFiles = files.filter(isPdf).map(f => ({ f, e: pdfPages(f.path) }));
  const pdfPending = pdfFiles.some(x => !x.e.urls);
  const pics = files.some(f => isImg(f) || isPdf(f)) ? [] : (it.pages || []).map(p => ({ src: pageImg(p), t: 'Сторінка каталогу ' + p }));
  const picBtn = p => `<button class="pic" data-view="${esc(p.src)}" data-title="${esc((it.code || '') + ' — ' + p.t)}">${bigImgHtml(p.src, it.rot || 0, p.t)}</button>`;
  if (pics.length) h += `<div class="pics">${pics.map(picBtn).join('')}</div>`;
  // Файли — у їхньому порядку (перший файл зверху); картинки поспіль — в одному ряду.
  let imgRun = [];
  const flushImgs = () => { if (imgRun.length) { h += `<div class="pics">${imgRun.map(picBtn).join('')}</div>`; pics.push(...imgRun); imgRun = []; } };
  for (const f of files) {
    if (isImg(f)) { imgRun.push({ src: pubUrl(f.path), t: f.name }); continue; }
    flushImgs();
    if (!isPdf(f)) continue;
    const u = pdfPages(f.path).urls || []; if (!u.length) continue;
    h += `${u.length > 1 ? `<p class="muted pdf-h">${esc(f.name || 'PDF')}: ${u.length} ${pagesWord(u.length)}</p>` : ''}<div class="pics${u.length > 1 ? ' pdf-pages' : ''}">${u.map((src, i) => {
      const t = (f.name || 'PDF') + (u.length > 1 ? `, сторінка ${i + 1} з ${u.length}` : '');
      return `<figure class="pdf-pg"><button class="pic" data-view="${esc(src)}" data-title="${esc((it.code || '') + ' — ' + t)}">${bigImgHtml(src, it.rot || 0, t)}</button>${u.length > 1 ? `<figcaption>Сторінка ${i + 1} з ${u.length}</figcaption>` : ''}</figure>`;
    }).join('')}</div>`;
  }
  flushImgs();
  if (files.length) h += `<ul class="files">${files.map(f => `<li>${isImg(f) ? '🖼' : '📄'} <a href="${esc(pubUrl(f.path))}" target="_blank" rel="noopener">${esc(f.name || 'файл')}</a>${sizeTag(f)}</li>`).join('')}</ul>`;
  if (pdfPending) h += '<p class="muted">Показую сторінки PDF…</p>';
  if (!pics.length && !files.some(f => !isImg(f))) h += '<p class="muted">Картинки макета поки немає.</p>';
  // Дії — вгорі вікна, щоб не гортати вниз
  const acts = `<div class="row d-acts">${ORD.has(it.id)
    ? `<button class="btn btn-ok-soft" id="dOrd">${ordOkText(ORD.get(it.id) ?? '')} · змінити</button>`
    : '<button class="btn" id="dOrd">＋ До замовлення</button>'}${S.editor ? `<span class="d-sep"></span>
      <button class="btn btn-primary" id="dEdit">Редагувати</button>
      ${pics.length || pdfFiles.some(x => x.e.urls?.length) ? '<button class="btn" id="dRot">↻ Повернути</button>' : ''}
      <button class="btn" id="dDel">Видалити</button><span class="msg" id="dMsg"></span>` : ''}</div>`;
  h = acts + h;
  $('#dBody').innerHTML = h;
  if ($('#dOrd')) $('#dOrd').onclick = () => addToOrder(it.id, false, () => openItem(it.id));
  if (S.editor) {
    $('#dEdit').onclick = () => { dlg.close(); startEdit(it); };
    if ($('#dRot')) $('#dRot').onclick = () => rotateItem(it.id);
    $('#dDel').onclick = async e => {
      const b = e.currentTarget;
      if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.className = 'btn btn-danger'; b.textContent = 'Точно видалити?'; return; }
      b.disabled = true;
      try {
        if (files.length) { const { error } = await sb.storage.from(BUCKET).remove(files.map(f => f.path)); if (error) throw error; }
        const { error } = await sb.from('katalog_items').delete().eq('id', it.id); if (error) throw error;
        dlg.close(); toast('Позицію видалено'); await load();
      } catch (err) { $('#dMsg').className = 'msg bad'; $('#dMsg').textContent = 'Не вдалося видалити: ' + errText(err); b.disabled = false; }
    };
  }
  if (!dlg.open) dlg.showModal();
  if (!keepScroll) $('#dBody').scrollTop = 0;
}
$('#dBody').addEventListener('click', e => {
  const o = e.target.closest('[data-open]'); if (o) { openItem(o.dataset.open); return; }
  const v = e.target.closest('[data-view]');
  if (v) { const it = S.items.find(x => x.id === $('#dlg').dataset.id); openViewer(v.dataset.view, v.dataset.title, it?.rot || 0); }
});
$('#dClose').onclick = () => $('#dlg').close();
$('#dlg').addEventListener('click', e => { if (e.target === $('#dlg')) $('#dlg').close(); });

/* ---------------- перегляд з масштабуванням ---------------- */
const V = { scale: 1, rot: 0, w: 0, h: 0 };
function vApply() {
  const img = $('#vImg');
  img.style.width = V.w * V.scale + 'px';
  img.style.height = V.h * V.scale + 'px';
  img.style.transform = `rotate(${V.rot}deg)`;
  const side = V.rot % 180 !== 0;
  const W = (side ? V.h : V.w) * V.scale, H = (side ? V.w : V.h) * V.scale;
  img.style.margin = side ? `${(H - V.h * V.scale) / 2}px ${(W - V.w * V.scale) / 2}px` : '0';
}
function vFit() {
  const a = $('#vArea'); const side = V.rot % 180 !== 0;
  const w = side ? V.h : V.w, h = side ? V.w : V.h;
  if (!w || !h) return;
  V.scale = Math.min((a.clientWidth - 16) / w, (a.clientHeight - 16) / h, 3);
  vApply();
}
function vZoom(f) {
  const a = $('#vArea');
  const cx = (a.scrollLeft + a.clientWidth / 2) / a.scrollWidth, cy = (a.scrollTop + a.clientHeight / 2) / a.scrollHeight;
  V.scale = Math.max(0.05, Math.min(V.scale * f, 8)); vApply();
  a.scrollLeft = cx * a.scrollWidth - a.clientWidth / 2; a.scrollTop = cy * a.scrollHeight - a.clientHeight / 2;
}
function openViewer(src, title, rot) {
  const img = $('#vImg');
  V.rot = rot || 0; $('#vTitle').textContent = title || '';
  img.onload = () => { V.w = img.naturalWidth; V.h = img.naturalHeight; vFit(); };
  img.src = src;
  $('#viewer').showModal();
}
$('#vIn').onclick = () => vZoom(1.35);
$('#vOut').onclick = () => vZoom(1 / 1.35);
$('#vFit').onclick = vFit;
$('#vRot').onclick = () => { V.rot = (V.rot + 90) % 360; vFit(); };
$('#vClose').onclick = () => $('#viewer').close();
$('#vArea').addEventListener('wheel', e => { e.preventDefault(); vZoom(e.deltaY < 0 ? 1.15 : 1 / 1.15); }, { passive: false });
{
  let drag = null; const a = $('#vArea');
  a.addEventListener('pointerdown', e => { if (e.pointerType !== 'mouse') return; drag = { x: e.clientX, y: e.clientY, l: a.scrollLeft, t: a.scrollTop }; a.classList.add('drag'); });
  window.addEventListener('pointermove', e => { if (drag) { a.scrollLeft = drag.l - (e.clientX - drag.x); a.scrollTop = drag.t - (e.clientY - drag.y); } });
  window.addEventListener('pointerup', () => { drag = null; a.classList.remove('drag'); });
  a.addEventListener('dblclick', () => vZoom(2));
}

/* ---------------- рахунок ---------------- */
function renderBillFirms() {
  $('#billFirm').innerHTML = FIRMS.map(f => `<button class="chip" aria-pressed="${f === S.buyer}" data-buyer="${esc(f)}">${esc(f)}</button>`).join('');
}
$('#billFirm').onclick = e => { const b = e.target.closest('[data-buyer]'); if (b) { S.buyer = b.dataset.buyer; renderBillFirms(); renderBill(); } };
function renderBill() {
  if (!S.loaded) return;
  const rows = parseBill($('#billIn').value, S.items, S.buyer).filter(r => r.code || r.hits.length);
  if (!rows.length) { $('#billOut').innerHTML = '<p class="muted">Тут з’явиться розшифровка.</p>'; return; }
  let n = 0;
  const body = rows.map(r => {
    n++;
    if (!r.hits.length) return `<tr class="miss"><td>${n}</td><td><b>${esc(r.code || '?')}</b></td><td class="n">${esc(formatQty(r.qty))}</td><td></td>
      <td colspan="2">Код не знайдено в каталозі <span class="muted">(«${esc(r.line)}»)</span></td></tr>`;
    return r.hits.map((h, i) => {
      const src = mainImage(h), big = mainImage(h, true);
      const flag = r.otherFirm ? `<span class="tag bad">код ${esc(h.firm)}</span>` : (r.alsoOther && i === 0 ? '<span class="tag warn">код є й в іншої фірми</span>' : '');
      return `<tr><td>${i ? '' : n}</td><td><b>${i ? '' : esc(h.code)}</b></td><td class="n">${i ? '' : (r.qty == null ? '<span class="tag warn" title="Кількість не розпізнано — перевірте рахунок">?</span>' : esc(formatQty(r.qty)))}</td>
        <td>${src ? `<button class="thumb" data-view="${esc(big)}" data-title="${esc(h.code + ' — ' + h.name)}" data-r="${h.rot || 0}" aria-label="Збільшити макет">${imgHtml(src, h.rot || 0)}</button>` : ''}</td>
        <td><button class="lnk" data-open="${esc(h.id)}">${esc(h.name)}${trHtml(h)}</button> ${flag}${r.hits.length > 1 && i === 0 ? ' <span class="tag warn">кілька позицій з цим кодом</span>' : ''}</td>
        <td><span class="firm ${fcls(h.firm)}">${esc(h.firm)}</span> <span class="muted">${esc(h.type)}${h.lang ? ', ' + esc(langText(h.lang)) : ''}</span></td></tr>`;
    }).join('');
  }).join('');
  $('#billOut').innerHTML = (S.billOcr ? '<p class="msg warn">Розпізнано з фото — звірте кількість з рахунком.</p>' : '') +
    `<div class="tbl-wrap card"><table class="tbl"><thead><tr><th>№</th><th>Код</th><th>К-сть, шт</th><th>Макет</th><th>Позиція</th><th>Фірма, тип</th></tr></thead><tbody>${body}</tbody></table></div>`;
}
$('#billIn').addEventListener('input', renderBill);
$('#billIn').addEventListener('paste', () => { S.billOcr = false; });
$('#billOut').addEventListener('click', e => {
  const v = e.target.closest('[data-view]'); if (v) { openViewer(v.dataset.view, v.dataset.title, +v.dataset.r || 0); return; }
  const o = e.target.closest('[data-open]'); if (o) openItem(o.dataset.open);
});

// Розпізнавання фото / PDF прямо в браузері
const loadScript = src => new Promise((ok, bad) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => bad(new Error('Не вдалося завантажити ' + src)); document.head.append(s); });
function setOcr(text, pct) {
  $('#ocrMsg').textContent = text;
  $('#ocrBar').hidden = pct == null;
  if (pct != null) $('#ocrBar').firstElementChild.style.width = Math.round(pct * 100) + '%';
}
/** Лишає тільки рядки, схожі на рядки таблиці рахунку. */
function billLinesOnly(text) {
  return text.split(/\r?\n/).map(s => s.replace(/\s+/g, ' ').trim()).filter(s => s && (
    /шт|тис/i.test(s) || parseBill(s, S.items, S.buyer).some(r => r.hits.length)
  )).join('\n');
}
async function newWorker(logger) {
  if (!window.Tesseract) await loadScript('https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js');
  setOcr('Готую розпізнавання… (перший раз завантажується словник, до хвилини)', 0);
  return window.Tesseract.createWorker('ukr', 1, logger ? { logger } : {});
}
async function ocrCanvas(canvas) {
  const worker = await newWorker(m => { if (m.status === 'recognizing text') setOcr('Розпізнаю текст…', m.progress); });
  try {
    await worker.setParameters({ tessedit_pageseg_mode: '4', preserve_interword_spaces: '1' });
    const { data } = await worker.recognize(canvas);
    return data.text;
  } finally { await worker.terminate(); }
}
/** Сірий масив пікселів області картинки. */
function grayOf(src, r) {
  const c = document.createElement('canvas'); c.width = r.w; c.height = r.h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(src, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
  const d = ctx.getImageData(0, 0, r.w, r.h).data, g = new Uint8ClampedArray(r.w * r.h);
  for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;
  return g;
}
/** Збільшена й контрастна картинка однієї клітинки. */
function cellCanvas(gray, w, b, T) {
  const bw = b.x2 - b.x1 + 5, bh = b.y2 - b.y1 + 5, k = Math.max(1, Math.min(8, 48 / bh)), pad = 16;
  const c = document.createElement('canvas');
  c.width = Math.round(bw * k) + pad * 2; c.height = Math.round(bh * k) + pad * 2;
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  const t = document.createElement('canvas'); t.width = bw; t.height = bh;
  const tc = t.getContext('2d'), img = tc.createImageData(bw, bh);
  let lo = 255;
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) lo = Math.min(lo, gray[(b.y1 - 2 + y) * w + b.x1 - 2 + x] ?? 255);
  const span = Math.max(1, T * 1.6 - lo);
  for (let y = 0, i = 0; y < bh; y++) for (let x = 0; x < bw; x++, i += 4) {
    const v = Math.max(0, Math.min(255, ((gray[(b.y1 - 2 + y) * w + b.x1 - 2 + x] ?? 255) - lo) * 255 / span));
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v; img.data[i + 3] = 255;
  }
  tc.putImageData(img, 0, 0);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(t, pad, pad, c.width - pad * 2, c.height - pad * 2);
  return c;
}
/** Чорно-біла копія картинки. */
function binarized(src, th) {
  const c = document.createElement('canvas'); c.width = src.width; c.height = src.height;
  const ctx = c.getContext('2d'); ctx.drawImage(src, 0, 0);
  const img = ctx.getImageData(0, 0, c.width, c.height), d = img.data;
  for (let i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = d[i] > th ? 255 : 0;
  ctx.putImageData(img, 0, 0);
  return c;
}
/** Розпізнає таблицю по клітинках. Повертає текст або null, якщо таблицю не знайдено. */
async function ocrTable(src, r) {
  r = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) };
  const gray = grayOf(src, r), T = darkThreshold(gray);
  const rows = findTableCells(gray, r.w, r.h, T);
  const jobs = [];
  rows.forEach((row, i) => row.cells.forEach(([x1, x2], j) => {
    const b = inkBox(gray, r.w, x1 + 1, row.y1 + 1, x2 - 1, row.y2 - 1, T);
    if (b) jobs.push({ i, j, b });
  }));
  if (rows.length < 2 || jobs.length < 4) return null;
  const worker = await newWorker();
  const out = rows.map(row => row.cells.map(() => ''));
  try {
    await worker.setParameters({ tessedit_pageseg_mode: '7' });
    for (let n = 0; n < jobs.length; n++) {
      setOcr('Розпізнаю клітинки таблиці…', n / jobs.length);
      const { i, j, b } = jobs[n];
      const cv = cellCanvas(gray, r.w, b, T);
      let t = (await worker.recognize(cv)).data.text.replace(/\s+/g, ' ').trim();
      // одна-дві літери без змісту (часто це коротке число, напр. «4») — ще раз як число
      if (!/[0-9A-Za-zА-Яа-яІіЇїЄєҐґ]{2}|\d/.test(t) && (b.x2 - b.x1) < (b.y2 - b.y1) * 4) {
        const bw = binarized(cv, 160);
        for (const psm of ['7', '8', '10']) {
          await worker.setParameters({ tessedit_pageseg_mode: psm, tessedit_char_whitelist: '0123456789,.' });
          const n2 = (await worker.recognize(bw)).data.text.trim();
          if (/\d/.test(n2)) { t = n2; break; }
        }
        await worker.setParameters({ tessedit_pageseg_mode: '7', tessedit_char_whitelist: '' });
      }
      out[i][j] = t;
    }
  } finally { await worker.terminate(); }
  return out.map(cells => cells.filter(Boolean).join(' | ')).filter(Boolean).join('\n');
}
/** Вирізає область, збільшує й робить чорно-білою без ліній таблиці. */
function prepareForOcr(src, r) {
  const scale = Math.max(1, Math.min(4, 2500 / r.w));
  const c = document.createElement('canvas');
  c.width = Math.round(r.w * scale); c.height = Math.round(r.h * scale);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, r.x, r.y, r.w, r.h, 0, 0, c.width, c.height);
  const img = ctx.getImageData(0, 0, c.width, c.height), d = img.data;
  const gray = new Uint8ClampedArray(c.width * c.height);
  for (let i = 0, j = 0; j < gray.length; i += 4, j++) gray[j] = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;
  const bw = cleanForOcr(gray, c.width, c.height);
  for (let i = 0, j = 0; j < bw.length; i += 4, j++) { d[i] = d[i + 1] = d[i + 2] = bw[j]; d[i + 3] = 255; }
  ctx.putImageData(img, 0, 0);
  return c;
}
async function fileToCanvas(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error('Не вдалося відкрити картинку')); i.src = url; });
    const k = Math.min(1, 4000 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally { URL.revokeObjectURL(url); }
}
/** PDF: повертає текст, якщо він є в PDF, інакше картинку першої сторінки. */
async function readPdf(file) {
  const pdfjs = await loadPdfjs();
  const pdf = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  let text = '';
  for (let i = 1; i <= Math.min(pdf.numPages, 5); i++) {
    const page = await pdf.getPage(i);
    text += linesFromPdfItems((await page.getTextContent()).items) + '\n';
  }
  if (text.replace(/\s/g, '').length > 30) return { text };
  const page = await pdf.getPage(1);
  const vp = page.getViewport({ scale: 3 });
  const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
  await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
  return { canvas: c };
}
function putBillText(text, cropped, fromOcr = true) {
  const lines = billLinesOnly(text);
  $('#billIn').value = lines || text;
  S.billOcr = fromOcr;
  renderBill();
  if (!lines) $('#billText').open = true;
  setOcr(lines ? 'Готово.'
    : (cropped ? 'Рядків з кодами не знайдено — розпізнаний текст нижче, поправте його.'
      : 'Рядків з кодами не знайдено. Спробуйте ще раз і виділіть рамкою лише рядки товарів.'), null);
}

// Вибір області на фото
const CROP = { src: null, sel: null, start: null };
function openCrop(canvas) {
  CROP.src = canvas; CROP.sel = null;
  const view = $('#cropCanvas');
  const k = Math.min(1, 1600 / canvas.width);
  view.width = Math.round(canvas.width * k); view.height = Math.round(canvas.height * k);
  view.getContext('2d').drawImage(canvas, 0, 0, view.width, view.height);
  $('#cropSel').hidden = true; $('#cropGo').disabled = true;
  $('#cropDlg').showModal();
}
function cropPoint(e) {
  const r = $('#cropCanvas').getBoundingClientRect();
  return { x: Math.max(0, Math.min(r.width, e.clientX - r.left)), y: Math.max(0, Math.min(r.height, e.clientY - r.top)), W: r.width, H: r.height };
}
{
  const wrap = $('#cropWrap');
  wrap.addEventListener('pointerdown', e => { e.preventDefault(); wrap.setPointerCapture(e.pointerId); CROP.start = cropPoint(e); });
  wrap.addEventListener('pointermove', e => {
    if (!CROP.start) return;
    const p = cropPoint(e), a = CROP.start;
    const x = Math.min(a.x, p.x), y = Math.min(a.y, p.y), w = Math.abs(p.x - a.x), h = Math.abs(p.y - a.y);
    Object.assign($('#cropSel').style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' });
    $('#cropSel').hidden = false;
    CROP.sel = { x: x / p.W, y: y / p.H, w: w / p.W, h: h / p.H };
  });
  wrap.addEventListener('pointerup', () => { CROP.start = null; $('#cropGo').disabled = !(CROP.sel && CROP.sel.w > 0.03 && CROP.sel.h > 0.01); });
}
async function runCropOcr(useSel) {
  const src = CROP.src, s = useSel && CROP.sel;
  const r = s ? { x: s.x * src.width, y: s.y * src.height, w: s.w * src.width, h: s.h * src.height } : { x: 0, y: 0, w: src.width, h: src.height };
  $('#cropDlg').close();
  try {
    const table = await ocrTable(src, r);
    const text = table && billLinesOnly(table) ? table : await ocrCanvas(prepareForOcr(src, r));
    putBillText(text, !!s);
  }
  catch (err) { setOcr('Не вдалося розпізнати: ' + errText(err), null); }
}
/** Спершу пробує все фото саме; якщо таблиці з кодами не знайшлось — просить виділити рядки. */
async function autoOcr(canvas) {
  CROP.src = canvas;
  const table = await ocrTable(canvas, { x: 0, y: 0, w: canvas.width, h: canvas.height });
  const lines = table && billLinesOnly(table);
  if (lines && parseBill(lines, S.items, S.buyer).some(r => r.hits.length)) { putBillText(table, false); return; }
  setOcr('Таблицю на фото не знайдено — виділіть рамкою рядки товарів.', null);
  openCrop(canvas);
}
$('#cropGo').onclick = () => runCropOcr(true);
$('#cropAll').onclick = () => runCropOcr(false);
$('#cropClose').onclick = () => { $('#cropDlg').close(); setOcr('Розпізнавання скасовано.', null); };

$('#billFile').onchange = async e => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  try {
    setOcr('Читаю файл…', 0);
    if (file.type === 'application/pdf') {
      const r = await readPdf(file);
      if (r.text) { putBillText(r.text, true, false); return; }
      await autoOcr(r.canvas);
    } else {
      await autoOcr(await fileToCanvas(file));
    }
  } catch (err) { setOcr('Не вдалося прочитати файл: ' + errText(err), null); }
};

/* ---------------- додати / редагувати ---------------- */
const prefOf = name => (S.types.find(t => t.name === name) || {}).prefix || '';
function suggest() { if (S.loaded && !S.editId) { $('#fCode').value = nextCode(prefOf($('#fType').value), S.items); checkCode(); } }
function checkCode() {
  const n = norm(toCyr($('#fCode').value)), m = $('#codeMsg');
  if (!n) { m.className = 'msg'; m.textContent = ''; return true; }
  const taken = (S.groups.get(n) || []).filter(it => it.id !== S.editId);
  if (taken.length) { m.className = 'msg bad'; m.textContent = 'Код уже є: ' + taken.map(t => `${t.firm} — ${t.name}`).join('; '); return false; }
  const cyr = toCyr($('#fCode').value).trim();
  m.className = 'msg ok'; m.textContent = 'Код вільний.' + (cyr !== $('#fCode').value.trim() ? ` Буде збережено як «${cyr}».` : ''); return true;
}
$('#fCode').addEventListener('input', checkCode);
$('#fType').addEventListener('change', suggest);
$('#nextBtn').onclick = () => { $('#fCode').value = nextCode(prefOf($('#fType').value), S.items); checkCode(); };

function renderOldFiles() {
  const files = S.editId ? (S.files.get(S.editId) || []) : [];
  $('#fOldFiles').innerHTML = files.map((f, i) => `<li>${isImg(f) ? '🖼' : '📄'} <a href="${esc(pubUrl(f.path))}" target="_blank" rel="noopener">${esc(f.name || f.path)}</a>${sizeTag(f)}
    ${files.length > 1 ? (i === 0 ? '<span class="tag ok">★ перший</span>' : `<button type="button" class="btn btn-sm" data-firstfile="${esc(f.id)}">Зробити першим</button>`) : ''}
    <button type="button" class="btn btn-sm" data-delfile="${esc(f.id)}">Прибрати</button></li>`).join('');
}
/** Перший файл = найраніше доданий: ставимо вибраному час на секунду раніше за всіх. */
async function makeFirstFile(itemId, fileId) {
  const files = S.files.get(itemId) || []; const f = files.find(x => x.id === fileId); if (!f) return;
  const min = Math.min(...files.map(x => Date.parse(x.created_at) || Date.now()));
  const created_at = new Date(min - 1000).toISOString();
  const { error } = await sb.from('katalog_files').update({ created_at }).eq('id', fileId);
  if (error) { toast('Не вдалося змінити порядок: ' + errText(error)); return; }
  f.created_at = created_at;
  S.files.set(itemId, [f, ...files.filter(x => x.id !== fileId)]);
  renderOldFiles(); render(); toast('Файл тепер перший');
}
$('#fOldFiles').addEventListener('click', async e => {
  const ff = e.target.closest('[data-firstfile]'); if (ff) { ff.disabled = true; await makeFirstFile(S.editId, ff.dataset.firstfile); return; }
  const b = e.target.closest('[data-delfile]'); if (!b) return;
  if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Точно прибрати?'; b.className = 'btn btn-sm btn-danger'; return; }
  const f = (S.files.get(S.editId) || []).find(x => x.id === b.dataset.delfile); if (!f) return;
  b.disabled = true;
  const r1 = await sb.storage.from(BUCKET).remove([f.path]);
  const r2 = r1.error ? r1 : await sb.from('katalog_files').delete().eq('id', f.id);
  if (r2.error) { toast('Не вдалося прибрати файл: ' + errText(r2.error)); b.disabled = false; return; }
  S.files.set(S.editId, (S.files.get(S.editId) || []).filter(x => x.id !== f.id));
  renderOldFiles(); render();
});

function updTrField() {
  const ls = splitLangs($('#fLang').value);
  $('#fTrWrap').hidden = !S.hasTr || !ls.some(l => l !== 'укр');
}
/** Мови у формі: кнопки (можна натиснути кілька) + поле «Інша мова». */
function renderLangChips() {
  const cur = splitLangs($('#fLang').value);
  const all = [...new Set([...Object.keys(LANG_CLS), ...cur])];
  $('#fLangChips').innerHTML = all.map(l => `<button type="button" class="chip" data-lang="${esc(l)}" aria-pressed="${cur.includes(l)}">${esc(l)}</button>`).join('');
  updTrField();
}
function setLangs(ls) { $('#fLang').value = ls.join('/'); renderLangChips(); }
$('#fLangChips').addEventListener('click', e => {
  const b = e.target.closest('[data-lang]'); if (!b) return;
  const l = b.dataset.lang, cur = splitLangs($('#fLang').value);
  setLangs(cur.includes(l) ? cur.filter(x => x !== l) : [...cur, l]);
});
function addOtherLang() {
  const add = splitLangs($('#fLangOther').value); if (!add.length) return;
  setLangs([...new Set([...splitLangs($('#fLang').value), ...add])]); $('#fLangOther').value = '';
}
$('#fLangAdd').onclick = addOtherLang;
$('#fLangOther').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addOtherLang(); } });
function resetForm() {
  S.editId = null; $('#addF').reset();
  $('#formTitle').textContent = 'Нова позиція'; $('#cancelEdit').hidden = true; $('#saveBtn').textContent = 'Зберегти позицію';
  $('#saveMsg').textContent = ''; $('#fLang').value = ''; renderOldFiles(); suggest(); renderLangChips();
}
function startEdit(it) {
  S.editId = it.id;
  if (!S.types.some(t => t.name === it.type)) S.types.push({ name: it.type, prefix: '' });
  renderFilters();
  $('#fFirm').value = it.firm; $('#fType').value = it.type; $('#fLang').value = it.lang || '';
  $('#fName').value = it.name; $('#fTr').value = it.name_uk || ''; $('#fCode').value = it.code; $('#fSize').value = it.size || '';
  $('#fNote').value = it.note || ''; $('#fPages').value = (it.pages || []).join(', '); $('#fFiles').value = '';
  $('#formTitle').textContent = 'Редагування: ' + (it.code || it.name);
  $('#cancelEdit').hidden = false; $('#saveBtn').textContent = 'Зберегти зміни'; $('#saveMsg').textContent = '';
  renderOldFiles(); checkCode(); renderLangChips(); show('add'); window.scrollTo(0, 0);
}
$('#cancelEdit').onclick = () => { resetForm(); show('search'); };

/** Велику картинку (понад 2 МБ) перед завантаженням переводимо в JPG без зменшення роздільності.
    Беремо стиснутий файл, лише якщо він помітно менший; інакше (чи якщо браузер не впорався) — оригінал. */
const SHRINK_MIN = 2 * 1024 * 1024;
/** Розмір файлу: «850 КБ», «1,7 МБ»; понад 2 МБ — помаранчевим (такий файл варто стиснути). */
function sizeTag(f) {
  const n = +f.size_bytes; if (!n) return '';
  const t = n < 1048576 ? Math.max(1, Math.round(n / 1024)) + ' КБ' : mb(n);
  return ` <span class="fsize${n > 2 * 1048576 ? ' big' : ''}">${t}</span>`;
}
const mb = n => (n / 1048576).toLocaleString('uk-UA', { maximumFractionDigits: 1 }) + ' МБ';
async function shrinkImage(file) {
  if (file.size < SHRINK_MIN || !/^image\/(png|jpeg|webp|bmp)$/i.test(file.type)) return file;
  try {
    const bmp = await createImageBitmap(file);
    if (bmp.width * bmp.height > 16.7e6 && /iPhone|iPad|Macintosh.*Safari/.test(navigator.userAgent) && !/Chrome/.test(navigator.userAgent)) { bmp.close(); return file; } // межа полотна в Safari
    const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
    const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(bmp, 0, 0); bmp.close();
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9));
    c.width = c.height = 0;
    if (!blob || blob.size > file.size * 0.85) return file;
    const out = new File([blob], file.name.replace(/\.[A-Za-z0-9]{1,5}$/, '') + '.jpg', { type: 'image/jpeg' });
    out.shrunkFrom = file.size; return out;
  } catch (err) { console.warn('стиснення', file.name, err); return file; }
}
async function uploadFiles(itemId, fileList, onShrink) {
  const paths = [];
  for (const orig of fileList) {
    const file = await shrinkImage(orig);
    if (file.shrunkFrom && onShrink) onShrink(`${orig.name}: ${mb(file.shrunkFrom)} → ${mb(file.size)}`);
    const ext = (file.name.match(/\.([A-Za-z0-9]{1,5})$/) || [, file.type === 'application/pdf' ? 'pdf' : 'jpg'])[1].toLowerCase();
    const path = `${itemId}/${crypto.randomUUID()}.${ext}`;
    const up = await sb.storage.from(BUCKET).upload(path, file, { contentType: file.type || undefined, upsert: false });
    if (up.error) throw up.error;
    const { error } = await sb.from('katalog_files').insert({ item_id: itemId, path, name: file.name, mime: file.type || '', size_bytes: file.size });
    if (error) { await sb.storage.from(BUCKET).remove([path]); throw error; }
    paths.push(path);
  }
  return paths;
}
$('#addF').addEventListener('submit', async e => {
  e.preventDefault();
  const msg = $('#saveMsg'); msg.className = 'msg';
  const data = {
    firm: $('#fFirm').value, type: $('#fType').value, lang: splitLangs([$('#fLang').value, $('#fLangOther').value].join('/')).join('/'),
    name: $('#fName').value.trim(), ...(S.hasTr ? { name_uk: $('#fTr').value.trim() } : {}), code: toCyr($('#fCode').value).trim(), size: $('#fSize').value.trim(), note: $('#fNote').value.trim(),
    pages: [...new Set(($('#fPages').value.match(/\d+/g) || []).map(Number))],
  };
  if (!data.firm || !data.type || !data.name || !data.code) { msg.className = 'msg bad'; msg.textContent = 'Заповніть фірму, тип, назву й код.'; return; }
  if (!checkCode()) { msg.className = 'msg bad'; msg.textContent = 'Такий код уже є — змініть код.'; return; }
  const btn = $('#saveBtn'); btn.disabled = true; msg.textContent = 'Зберігаю…';
  try {
    let id = S.editId;
    if (id) {
      const { error } = await sb.from('katalog_items').update(data).eq('id', id); if (error) throw error;
    } else {
      const { data: row, error } = await sb.from('katalog_items').insert(data).select('id').single(); if (error) throw error;
      id = row.id;
    }
    const files = [...$('#fFiles').files], shrunk = [];
    if (files.length) {
      msg.textContent = files.some(f => f.size >= SHRINK_MIN && /^image\//.test(f.type)) ? 'Стискаю великі картинки й завантажую…' : 'Завантажую файли…';
      const old = S.editId ? (S.files.get(id) || []) : [];
      await uploadFiles(id, files, t => shrunk.push(t));
      // Нові файли замінюють старі: старі прибираємо зі сховища й з бази, поворот скидаємо.
      if (old.length) {
        msg.textContent = 'Прибираю старі файли…';
        const r1 = await sb.storage.from(BUCKET).remove(old.map(f => f.path)); if (r1.error) throw r1.error;
        const r2 = await sb.from('katalog_files').delete().in('id', old.map(f => f.id)); if (r2.error) throw r2.error;
      }
      if (S.editId) { const r3 = await sb.from('katalog_items').update({ rot: 0 }).eq('id', id); if (r3.error) throw r3.error; }
    }
    const wasEdit = !!S.editId;
    await load(); resetForm(); show('search');
    toast((wasEdit ? 'Зміни збережено' : 'Позицію додано') + (shrunk.length ? '. Стиснуто: ' + shrunk.join('; ') : ''));
    openItem(id);
  } catch (err) { msg.className = 'msg bad'; msg.textContent = 'Не збережено: ' + errText(err); }
  finally { btn.disabled = false; }
});

/* ---------------- повтори ---------------- */
function dupGroups() { return [...S.groups.entries()].filter(([, a]) => a.length > 1).sort((a, b) => a[0].localeCompare(b[0], 'uk', { numeric: true })); }
function updDup() { const n = dupGroups().length; $('#dupN').textContent = n ? `(${n})` : ''; }
function renderDup() {
  const g = dupGroups();
  $('#dupOut').innerHTML = g.length ? `<table class="tbl"><thead><tr><th>Код</th><th>Позиції</th></tr></thead><tbody>${g.map(([k, a]) =>
    `<tr><td><b>${esc(k)}</b>${new Set(a.map(i => i.firm)).size > 1 ? ' <span class="tag bad">різні фірми</span>' : ''}</td><td>${a.map(i =>
      `<div><button class="lnk" data-open="${esc(i.id)}">${esc(i.code)} — ${esc(i.name)}</button> <span class="firm ${fcls(i.firm)}">${esc(i.firm)}</span> <span class="muted">${esc(i.type)}${i.lang ? ', ' + esc(langText(i.lang)) : ''}</span></div>`).join('')}</td></tr>`).join('')}</tbody></table>`
    : '<p class="muted">Повторів немає.</p>';
}
$('#dupOut').addEventListener('click', e => { const o = e.target.closest('[data-open]'); if (o) openItem(o.dataset.open); });

/* ---------------- типи ---------------- */
function renderTypes() {
  const cnt = t => S.items.filter(i => i.type === t).length;
  $('#typesOut').innerHTML = `<table class="tbl"><thead><tr><th>Тип</th><th>Літери коду</th><th>Позицій</th></tr></thead><tbody>${S.types.filter(t => t.prefix).map(t =>
    `<tr><td>${esc(t.name)}</td><td><b>${esc(t.prefix)}</b></td><td class="n">${cnt(t.name)}</td></tr>`).join('')}</tbody></table>`;
}
$('#typeF').addEventListener('submit', async e => {
  e.preventDefault();
  const m = $('#typeMsg'), name = $('#ntName').value.trim(), pre = norm(toCyr($('#ntPre').value));
  m.className = 'msg bad';
  if (!name || !pre) { m.textContent = 'Вкажіть назву й літери.'; return; }
  if (!/^[А-ЯІЇЄҐ]{1,3}$/.test(pre)) { m.textContent = 'Літери коду — від 1 до 3 українських великих літер.'; return; }
  if (S.types.some(t => t.prefix && norm(t.prefix) === pre || t.name.toLowerCase() === name.toLowerCase())) { m.textContent = 'Такий тип або такі літери вже є.'; return; }
  if (S.items.some(it => it.code_n.startsWith(pre) && /^\d/.test(it.code_n.slice(pre.length)))) { m.textContent = 'Коди з такими літерами вже використовуються. Оберіть інші.'; return; }
  const { error } = await sb.from('katalog_types').insert({ name, prefix: pre, sort: 100 + S.types.length });
  if (error) { m.textContent = 'Не вдалося: ' + errText(error); return; }
  m.className = 'msg ok'; m.textContent = 'Тип додано.'; $('#typeF').reset();
  await load();
});

/* ---------------- замовлення ---------------- */
const ORD = new Map(); // id → кількість (число або '')
try { for (const [id, q] of JSON.parse(localStorage.getItem('order') || '[]')) ORD.set(id, q); } catch { /* порожньо */ }
function saveOrder() {
  try { localStorage.setItem('order', JSON.stringify([...ORD])); } catch { /* сховище недоступне */ }
  $('#ordN').textContent = ORD.size ? String(ORD.size) : '';
  updOrdBar();
}
const posWord = n => n % 10 === 1 && n % 100 !== 11 ? 'позиція' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? 'позиції' : 'позицій';
let ordFlashT;
/** Плашка внизу екрана: скільки позицій у замовленні; після додавання коротко показує, що саме додано. */
function updOrdBar(flash) {
  const bar = $('#ordBar'), onSearch = !$('#t-search').hidden;
  bar.hidden = !ORD.size || !onSearch;
  if (bar.hidden) return;
  const base = `🧾 У замовленні: ${ORD.size} ${posWord(ORD.size)}`;
  if (flash) {
    clearTimeout(ordFlashT); $('#ordBarT').textContent = flash;
    bar.classList.remove('flash'); void bar.offsetWidth; bar.classList.add('flash');
    const n = $('#ordN'); n.classList.remove('bump'); void n.offsetWidth; n.classList.add('bump');
    ordFlashT = setTimeout(() => { $('#ordBarT').textContent = `🧾 У замовленні: ${ORD.size} ${posWord(ORD.size)}`; bar.classList.remove('flash'); }, 2600);
  } else if (!bar.classList.contains('flash')) $('#ordBarT').textContent = base;
}
$('#ordBar').onclick = () => show('order');
const ordOkText = q => q === '' || q === 0 ? '✓ У замовленні — вкажіть к-сть' : `✓ ${formatQty(q)} шт`;
function ordCtl(it) {
  if (!ORD.has(it.id)) return `<div class="ord-ctl"><button class="ord-add" data-ord="${esc(it.id)}" title="Додати до замовлення" aria-label="Додати до замовлення"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></button></div>`;
  return `<div class="ord-ctl"><button class="ord-in" data-ord="${esc(it.id)}" title="Змінити кількість">${ordOkText(ORD.get(it.id) ?? '')}</button></div>`;
}
/** «+» відкриває віконце кількості вгорі екрана; позиція додається лише після «✓ Додати» з кількістю. */
let qtyId = null, qtyAfter = null;
function addToOrder(id, _focus, after) {
  const it = S.items.find(x => x.id === id); if (!it) return;
  qtyId = id; qtyAfter = after || null;
  const src = mainImage(it), had = ORD.has(id), q = ORD.get(id);
  $('#qtyPh').innerHTML = src ? imgHtml(src, it.rot || 0) : `<div class="noimg">${esc(it.code || '—')}</div>`;
  $('#qtyCode').textContent = it.code || 'без коду';
  $('#qtyName').textContent = it.name;
  $('#qtyIn').value = had && q !== '' && q !== 0 ? String(q) : '';
  $('#qtyMsg').textContent = '';
  $('#qtyOk').textContent = had ? '✓ Зберегти' : '✓ Додати';
  $('#qtyDel').hidden = !had;
  $('#qtyDlg').showModal();
  $('#qtyIn').focus(); $('#qtyIn').select();
}
function closeQty() { $('#qtyIn').blur(); $('#qtyDlg').close(); }
$('#qtyF').addEventListener('submit', e => {
  e.preventDefault();
  const raw = $('#qtyIn').value.replace(/[\s ]/g, '').replace(',', '.');
  const n = Math.round(+raw);
  if (!raw || !Number.isFinite(n) || n <= 0) { $('#qtyMsg').textContent = 'Введіть кількість, більшу за 0.'; $('#qtyIn').focus(); return; }
  const id = qtyId, it = S.items.find(x => x.id === id), had = ORD.has(id);
  ORD.set(id, n); saveOrder(); closeQty(); render();
  updOrdBar(`✓ ${it?.code || ''}: ${formatQty(n)} шт ${had ? 'збережено' : 'додано'}`);
  if (qtyAfter) qtyAfter();
});
$('#qtyCancel').onclick = closeQty;
$('#qtyDel').onclick = () => { const id = qtyId, it = S.items.find(x => x.id === id); ORD.delete(id); saveOrder(); closeQty(); render(); updOrdBar(); toast(`${it?.code || 'Позицію'} прибрано з замовлення`); if (qtyAfter) qtyAfter(); };
// натискання поза віконцем лише закриває його, нічого не відкриваючи під ним
$('#qtyDlg').addEventListener('click', e => { if (e.target === $('#qtyDlg')) closeQty(); });
// «Готово» на клавіатурі телефона = «✓ Додати»
$('#qtyIn').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('#qtyF').requestSubmit(); } });
function setQty(id, v) {
  const n = String(v).replace(/\s/g, '');
  ORD.set(id, n === '' ? '' : Math.max(0, Math.round(+n.replace(',', '.')) || 0));
  saveOrder();
}
$('#res').addEventListener('input', e => {
  const i = e.target.closest('[data-qty]'); if (!i) return;
  setQty(i.dataset.qty, i.value);
  const ok = i.closest('.ord-ctl')?.querySelector('.ord-ok'); if (ok) ok.textContent = ordOkText(ORD.get(i.dataset.qty));
});
$('#res').addEventListener('change', e => {
  const i = e.target.closest('[data-qty]'); if (!i) return;
  const it = S.items.find(x => x.id === i.dataset.qty), q = ORD.get(i.dataset.qty);
  if (q !== '' && q !== 0) updOrdBar(`✓ ${it?.code || ''}: ${formatQty(q)} шт у замовленні`);
});
function orderRows() {
  const rows = [];
  for (const [id, qty] of ORD) { const it = S.items.find(x => x.id === id); if (it) rows.push({ it, qty }); }
  return FIRMS.map(f => ({ firm: f, rows: rows.filter(r => r.it.firm === f) })).filter(g => g.rows.length);
}
function renderOrder() {
  saveOrder();
  const groups = orderRows();
  $('#ordActions').hidden = !groups.length; $('#ordMsg').textContent = '';
  if (!groups.length) { $('#ordOut').innerHTML = '<p class="muted">Замовлення порожнє. Знайдіть позицію в пошуку й натисніть <b>+</b>.</p>'; return; }
  $('#ordOut').innerHTML = groups.map(g => `<h3 class="ord-firm"><span class="firm ${fcls(g.firm)}">${esc(g.firm)}</span></h3>
    <div class="tbl-wrap card"><table class="tbl"><thead><tr><th>№</th><th>Код</th><th>К-сть, шт</th><th>Макет</th><th>Позиція</th><th>Тип</th><th></th></tr></thead><tbody>${
    g.rows.map(({ it, qty }, k) => { const src = mainImage(it), big = mainImage(it, true); return `<tr>
      <td class="c-n">${k + 1}</td><td class="c-code"><b>${esc(it.code)}</b></td>
      <td class="c-qty"><input class="input ord-qty${qty === '' ? ' empty' : ''}" type="text" inputmode="numeric" pattern="[0-9 ]*" enterkeyhint="done" placeholder="шт" aria-label="Кількість, шт" data-q="${esc(it.id)}" value="${esc(qty)}"></td>
      <td class="c-img">${src ? `<button class="thumb" data-view="${esc(big)}" data-title="${esc(it.code + ' — ' + it.name)}" data-r="${it.rot || 0}" aria-label="Збільшити макет">${imgHtml(src, it.rot || 0)}</button>` : `<span class="thumb nothumb"${pdfWait(it)}>${esc(it.code)}</span>`}</td>
      <td class="c-name"><button class="lnk" data-open="${esc(it.id)}">${esc(it.name)}${trHtml(it)}</button></td>
      <td class="muted c-type">${esc(it.type)} ${langTag(it.lang)}</td>
      <td class="c-del"><button class="btn btn-icon btn-sm" data-del="${esc(it.id)}" title="Прибрати з замовлення" aria-label="Прибрати">✕</button></td></tr>`; }).join('')
  }</tbody></table></div>`).join('');
  watchPdfThumbs($('#ordOut'));
}
$('#ordOut').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('[data-q]')) e.target.blur(); });
$('#ordOut').addEventListener('input', e => { const i = e.target.closest('[data-q]'); if (i) { setQty(i.dataset.q, i.value); i.classList.toggle('empty', i.value === ''); } });
$('#ordOut').addEventListener('click', e => {
  const d = e.target.closest('[data-del]'); if (d) { ORD.delete(d.dataset.del); renderOrder(); render(); return; }
  const v = e.target.closest('[data-view]'); if (v) { openViewer(v.dataset.view, v.dataset.title, +v.dataset.r || 0); return; }
  const o = e.target.closest('[data-open]'); if (o) openItem(o.dataset.open);
});
function orderText() {
  const groups = orderRows(), both = groups.length > 1;
  return groups.map(g => (both ? g.firm + '\n' : '') + g.rows.map(({ it, qty }) =>
    `${it.code} — ${qty === '' ? '?' : formatQty(qty)} шт`).join('\n')).join('\n\n');
}
function missingQty() { return orderRows().reduce((n, g) => n + g.rows.filter(r => r.qty === '' || r.qty === 0).length, 0); }
$('#ordCopy').onclick = async () => {
  const m = $('#ordMsg'), miss = missingQty(), text = orderText();
  try { await navigator.clipboard.writeText(text); }
  catch {
    const t = document.createElement('textarea'); t.value = text; document.body.append(t); t.select();
    try { document.execCommand('copy'); } finally { t.remove(); }
  }
  m.className = 'msg ' + (miss ? 'warn' : 'ok');
  m.textContent = 'Скопійовано — вставте в лист чи месенджер друкарні.' + (miss ? ` Без кількості: ${miss}.` : '');
};
let ordUndo = null;
$('#ordClear').onclick = () => {
  ordUndo = [...ORD]; ORD.clear(); renderOrder(); render();
  $('#ordOut').innerHTML = '<p class="muted">Замовлення очищено. <button class="lnk" id="ordUndo">Повернути</button></p>';
  $('#ordUndo').onclick = () => { for (const [id, q] of ordUndo || []) ORD.set(id, q); ordUndo = null; renderOrder(); render(); };
};

/* ---------------- вхід ---------------- */
$('#loginBtn').onclick = () => show('login');
$('#loginCancel').onclick = () => show('search');
$('#logoutBtn').onclick = async () => { await sb.auth.signOut(); toast('Ви вийшли'); };
$('#loginF').addEventListener('submit', async e => {
  e.preventDefault();
  const m = $('#loginMsg'), email = $('#lEmail').value.trim();
  m.className = 'msg'; m.textContent = 'Надсилаю…';
  const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: false, emailRedirectTo: location.origin + location.pathname } });
  if (error) {
    m.className = 'msg bad';
    m.textContent = /signups? not allowed|not found|Signups/i.test(error.message) ? 'Ця пошта не має доступу до редагування.'
      : /rate|seconds/i.test(error.message) ? 'Забагато спроб. Зачекайте кілька хвилин і спробуйте ще раз.' : 'Не вдалося: ' + error.message;
    return;
  }
  m.className = 'msg ok'; m.textContent = 'Посилання надіслано. Відкрийте лист і натисніть посилання в цьому ж браузері.';
});

async function applyAuth(session) {
  S.user = session?.user || null;
  S.editor = false;
  if (S.user) {
    const { data, error } = await sb.rpc('katalog_is_editor');
    S.editor = !error && data === true;
  }
  $('#who').textContent = S.user ? (S.user.email + (S.editor ? ' · редактор' : ' · лише перегляд')) : '';
  $('#loginBtn').hidden = !!S.user; $('#logoutBtn').hidden = !S.user;
  document.querySelectorAll('.needw').forEach(el => { el.hidden = !S.editor; });
  updObrTab();
  if (!S.editor && (!$('#t-add').hidden || !$('#t-types').hidden || !$('#t-obr').hidden)) show('search');
  if (S.user && !$('#t-login').hidden) show('search');
  render();
}
sb.auth.onAuthStateChange((_ev, session) => { setTimeout(() => applyAuth(session), 0); });

/* ---------------- обрізка макетів ---------------- */
// obrizka/manifest.json — підготовлені обрізані файли. Показуємо лише ті, чий старий файл ще на місці.
let OBR = null;
async function loadObr() {
  if (OBR) return OBR;
  try { const r = await fetch('obrizka/manifest.json', { cache: 'no-cache' }); OBR = r.ok ? await r.json() : []; } catch { OBR = []; }
  return OBR;
}
const obrPending = () => (OBR || []).filter(m => (S.files.get(m.item_id) || []).some(f => f.id === m.file_id && f.path === m.old_path));
async function updObrTab() {
  if (!S.editor || !S.loaded) { $('[data-t="obr"]').hidden = true; return; }
  await loadObr();
  const n = obrPending().length;
  $('[data-t="obr"]').hidden = !n; $('#obrN').textContent = n ? `(${n})` : '';
  if (!n && !$('#t-obr').hidden) show('search');
  else if (!$('#t-obr').hidden) renderObr();
}
function renderObr() {
  const list = obrPending();
  $('#obrAll').hidden = !list.length; $('#obrAll').textContent = `Замінити всі (${list.length})`;
  $('#obrOut').innerHTML = list.length ? list.map(m => {
    const it = S.items.find(i => i.id === m.item_id);
    return `<div class="obr-row" data-f="${esc(m.file_id)}">
      <div class="obr-h"><button class="lnk code" data-open="${esc(m.item_id)}">${esc(it?.code || m.code || '')}</button> <span class="muted">${esc(it?.name || '')}</span><br><span class="muted" style="font-size:.8rem">${esc(m.name)}</span></div>
      <figure><img src="${esc(m.do)}" alt="Зараз" loading="lazy"><figcaption>Зараз</figcaption></figure>
      <figure><img src="${esc(m.pislia)}" alt="Після" loading="lazy"><figcaption>${m.kind === 'stysk' ? `Після стиснення: ${(m.was / 1e6).toFixed(1)} → ${(m.now / 1e6).toFixed(1)} МБ` : 'Після обрізки'}</figcaption></figure>
      <div><button class="btn btn-sm" data-obr="${esc(m.file_id)}">Замінити</button></div></div>`;
  }).join('') : '<p class="muted">Усі файли вже замінено.</p>';
}
async function replaceObr(m) {
  const r = await fetch(m.file, { cache: 'no-cache' }); if (!r.ok) throw new Error('не знайдено обрізаний файл ' + m.file);
  const file = new File([await r.blob()], m.name, { type: m.mime });
  const old = (S.files.get(m.item_id) || []).find(f => f.id === m.file_id);
  const [path] = await uploadFiles(m.item_id, [file]);
  if (old?.created_at) await sb.from('katalog_files').update({ created_at: old.created_at }).eq('path', path);
  const r1 = await sb.storage.from(BUCKET).remove([m.old_path]); if (r1.error) throw r1.error;
  const r2 = await sb.from('katalog_files').delete().eq('id', m.file_id); if (r2.error) throw r2.error;
}
async function runObr(list) {
  const msg = $('#obrMsg'); msg.className = 'msg'; $('#obrAll').disabled = true;
  document.querySelectorAll('[data-obr]').forEach(b => { b.disabled = true; });
  let done = 0;
  try {
    for (const m of list) { msg.textContent = `Замінюю ${++done} з ${list.length}: ${m.code || m.name}…`; await replaceObr(m); }
    msg.className = 'msg ok'; msg.textContent = `Замінено файлів: ${done}.`;
  } catch (err) { msg.className = 'msg bad'; msg.textContent = `Зупинено на ${done} з ${list.length}: ` + errText(err); }
  finally { $('#obrAll').disabled = false; PDFPREV.clear(); await load(); renderObr(); }
}
$('#obrAll').onclick = () => runObr(obrPending());
$('#obrOut').addEventListener('click', e => {
  const b = e.target.closest('[data-obr]'); if (b) { const m = obrPending().find(x => x.file_id === b.dataset.obr); if (m) runObr([m]); return; }
  const o = e.target.closest('[data-open]'); if (o) openItem(o.dataset.open);
});

/* ---------------- кнопка «Нагору» ---------------- */
const toTop = $('#toTop');
const updToTop = () => { const on = window.scrollY >= 400; toTop.classList.toggle('show', on); toTop.tabIndex = on ? 0 : -1; };
window.addEventListener('scroll', updToTop, { passive: true });
toTop.onclick = () => window.scrollTo({ top: 0, behavior: 'smooth' });

/* ---------------- старт ---------------- */
(async () => {
  renderBillFirms(); renderBill();
  const url = new URL(location.href);
  if (url.searchParams.has('code') || url.hash.includes('access_token')) {
    // повернення з листа: сесію встановить supabase-js, адресу прибираємо
    setTimeout(() => history.replaceState(null, '', location.pathname), 1500);
  }
  if (url.searchParams.get('error_description')) toast('Вхід не вдався: ' + url.searchParams.get('error_description'));
  await load();
  const { data } = await sb.auth.getSession();
  await applyAuth(data.session);
})();
