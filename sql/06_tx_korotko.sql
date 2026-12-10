-- Коротша назва типу ТХ: «Етикетка (тех. характеристика)».
-- Позиції оновлюються самі (on update cascade). Лише таблиці каталогу, CRM не чіпає. Повторний запуск безпечний.
update public.katalog_types set name = 'Етикетка (тех. характеристика)'
where prefix = 'ТХ' and name = 'Етикетка (технічна характеристика)';

select t.prefix, t.name, count(i.id) as pozytsii
from public.katalog_types t left join public.katalog_items i on i.type = t.name
group by t.prefix, t.name, t.sort order by t.sort;
