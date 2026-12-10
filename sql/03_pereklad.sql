-- Переклад назви українською (окреме поле). Запускати один раз у Supabase → SQL Editor.
-- Змінює лише таблицю каталогу katalog_items; таблиці CRM не чіпає. Повторний запуск безпечний.
begin;

alter table public.katalog_items add column if not exists name_uk text not null default '';

-- Румунські назви, де український переклад дописано в кінці назви: переносимо його в нове поле.
-- Оновлюється лише позиція, назва якої досі точно така, як нижче.
update public.katalog_items set name = v.name, name_uk = v.name_uk
from (values
  ('П23',  'BUTOI Бочка',                                                                    'BUTOI',                                   'Бочка'),
  ('П23.5','BUTOI din inox Бочка нержавіюча сталь',                                          'BUTOI din inox',                          'Бочка нержавіюча сталь'),
  ('П24',  'RAZATOARE MANUALA Подрібнювач ручний',                                           'RAZATOARE MANUALA',                       'Подрібнювач ручний'),
  ('П25',  'RAZATOARE MANUALA cu inserție din inox Подрібнювач ручний з нерж. вставкою',     'RAZATOARE MANUALA cu inserție din inox',  'Подрібнювач ручний з нерж. вставкою'),
  ('П26',  'Răzătoare manuală cu inserție din inox Подрібнювач ручний з нержавіючої сталі',  'Răzătoare manuală cu inserție din inox',  'Подрібнювач ручний з нержавіючої сталі'),
  ('П27',  'RAZATOARE ELECRTICA Подрібнювач електричний',                                    'RAZATOARE ELECRTICA',                     'Подрібнювач електричний'),
  ('П28',  'RAZATOARE ELECRTICA cu inserție de inox Подрібнювач електричний з нерж. вставкою','RAZATOARE ELECRTICA cu inserție de inox', 'Подрібнювач електричний з нерж. вставкою'),
  ('П29',  'Răzătoare electrică cu inserție din inox Подрібнювач електричний з нержавіючої сталі','Răzătoare electrică cu inserție din inox','Подрібнювач електричний з нержавіючої сталі'),
  ('П31',  'MLINOK + STIULETE Млинок + качан',                                               'MLINOK + STIULETE',                       'Млинок + качан')
) as v(code, old_name, name, name_uk)
where katalog_items.code = v.code and katalog_items.name = v.old_name;

commit;

select code, name, name_uk from public.katalog_items where name_uk <> '' order by code;
