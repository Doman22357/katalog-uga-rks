-- Типи документів за літерою коду:
--   П — Паспорт, С — Свідоцтво, Е — Етикетка (наклейка),
--   ЕЛ — Етикетка (лицьова сторона), ТХ — Етикетка (технічна характеристика), И — Інструкція.
-- Позиції оновлюються самі: тип у них посилається на назву типу з «on update cascade».
-- Змінює лише таблиці каталогу, CRM не чіпає. Повторний запуск нічого не зламає.
begin;

update public.katalog_types set name = 'Етикетка (лицьова сторона)'         where prefix = 'ЕЛ' and name = 'Етикетка';
update public.katalog_types set name = 'Етикетка'                           where prefix = 'Е'  and name = 'Наклейка';
update public.katalog_types set name = 'Етикетка (технічна характеристика)' where prefix = 'ТХ' and name = 'Тех. характеристики';

update public.katalog_types t set sort = v.sort
from (values ('П', 10), ('С', 20), ('Е', 30), ('ЕЛ', 40), ('ТХ', 50), ('И', 60)) as v(prefix, sort)
where t.prefix = v.prefix;

commit;

select t.prefix, t.name, t.sort, count(i.id) as pozytsii
from public.katalog_types t left join public.katalog_items i on i.type = t.name
group by t.prefix, t.name, t.sort order by t.sort;
