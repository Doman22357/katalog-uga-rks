-- Перевірка функцій SECURITY DEFINER, які може викликати anon (тільки читає).
-- Показує лише ті, в тексті яких не видно перевірки користувача, плюс рядки, що не влізли в ліміт 100 минулого разу.
select 'NO CHECK' as issue, p.proname as obj,
  case when p.provolatile = 'v' then 'volatile (може змінювати)' else 'тільки читає' end as detail
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prokind = 'f' and p.prosecdef
    and has_function_privilege('anon', p.oid, 'EXECUTE')
    and pg_get_functiondef(p.oid) !~* '(auth\.uid|auth\.jwt|auth\.role|is_owner|is_active_user|perm\(|perm_flag|can_touch_row|can_see_row|my_employee)'
union all
select 'table without RLS', c.relname, ''
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r','p') and not c.relrowsecurity
union all
select 'view without security_invoker', c.relname, coalesce(c.reloptions::text, '')
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'v' and coalesce(c.reloptions::text, '') not like '%security_invoker=true%'
union all
select 'storage policy', p.policyname, p.cmd || ' → ' || array_to_string(p.roles, ',') || ' ' || coalesce(p.qual, '') || ' ' || coalesce(p.with_check, '')
  from pg_policies p where p.schemaname = 'storage'
order by 1, 2;
