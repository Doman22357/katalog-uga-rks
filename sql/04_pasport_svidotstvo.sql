-- Паспорт і свідоцтво з однієї пари сторінок каталогу (напр. «П22-С22») розводимо по своїх сторінках:
-- П — сторінка паспорта, С — сторінка свідоцтва (свідоцтво у каталозі надруковане боком, тому одразу повертаємо його на 90°).
-- Змінює лише таблицю каталогу katalog_items, CRM не чіпає. Позиція змінюється, лише якщо в неї досі обидві спільні сторінки.
-- Виняток: у П32/С32 свідоцтво — права частина сторінки 129, а сторінка 130 — продовження паспорта.
begin;

update public.katalog_items i
   set pages = v.new_pages,
       rot = case when i.rot = 0 then v.rot else i.rot end
from (values
  ('П23', array[11,12], array[11], 0),
  ('С23', array[11,12], array[12], 90),
  ('П13', array[19,20], array[19], 0),
  ('С13', array[19,20], array[20], 90),
  ('П24', array[23,24], array[23], 0),
  ('С24', array[23,24], array[24], 90),
  ('П3', array[27,28], array[27], 0),
  ('С3', array[27,28], array[28], 90),
  ('П25', array[35,36], array[35], 0),
  ('С25', array[35,36], array[36], 90),
  ('П4', array[39,40], array[39], 0),
  ('С4', array[39,40], array[40], 90),
  ('П15', array[43,44], array[43], 0),
  ('С15', array[43,44], array[44], 90),
  ('П26', array[47,48], array[47], 0),
  ('С26', array[47,48], array[48], 90),
  ('П16', array[55,60], array[55], 0),
  ('С16', array[55,60], array[60], 90),
  ('П27', array[63,64], array[63], 0),
  ('С27', array[63,64], array[64], 90),
  ('П6', array[67,68], array[67], 0),
  ('С6', array[67,68], array[68], 90),
  ('П17', array[71,72], array[71], 0),
  ('С17', array[71,72], array[72], 90),
  ('П28', array[75,76], array[75], 0),
  ('С28', array[75,76], array[76], 90),
  ('П7', array[79,80], array[79], 0),
  ('С7', array[79,80], array[80], 90),
  ('П18', array[83,84], array[83], 0),
  ('С18', array[83,84], array[84], 90),
  ('П29', array[87,88], array[87], 0),
  ('С29', array[87,88], array[88], 90),
  ('П31', array[117,118], array[117], 0),
  ('С31', array[117,118], array[118], 90),
  ('П22', array[137,138], array[137], 0),
  ('С22', array[137,138], array[138], 90),
  ('П33', array[141,142], array[141], 0),
  ('С33', array[141,142], array[142], 90),
  ('С32', array[129,130], array[129], 0)
) as v(code, old_pages, new_pages, rot)
where i.code = v.code and i.pages = v.old_pages;

commit;

select code, type, pages, rot from public.katalog_items
where code ~ '^[ПС](3|4|6|7|13|15|16|17|18|22|23|24|25|26|27|28|29|31|32|33)$'
order by substring(code from 2)::numeric, code;
