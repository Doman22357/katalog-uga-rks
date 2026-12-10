-- Підсумкова перевірка безпеки (тільки читає). Виводить лише проблеми, кошики і наявність пошти власника.
select 'table without RLS' as issue, c.relname as obj, '' as detail
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r','p') and not c.relrowsecurity
union all
select 'anon has access', c.relname, c.relkind::text
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r','p','v','m','f')
    and (has_table_privilege('anon', c.oid, 'SELECT') or has_table_privilege('anon', c.oid, 'INSERT,UPDATE,DELETE'))
union all
select 'view without security_invoker', c.relname, coalesce(c.reloptions::text, '')
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'v' and coalesce(c.reloptions::text, '') not like '%security_invoker=true%'
union all
select 'policy for anon/public', p.tablename, p.policyname || ' [' || p.cmd || '] ' || coalesce(p.qual, '')
  from pg_policies p where p.schemaname = 'public' and p.roles && array['anon','public']::name[]
union all
select 'security definer fn callable by anon', p.proname, ''
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prosecdef and has_function_privilege('anon', p.oid, 'EXECUTE')
union all
select 'bucket', b.id, case when b.public then 'PUBLIC' else 'private' end from storage.buckets b
union all
select 'storage policy', p.policyname, p.cmd || ' → ' || array_to_string(p.roles, ',') || ' ' || coalesce(p.qual, '') || ' ' || coalesce(p.with_check, '')
  from pg_policies p where p.schemaname = 'storage'
union all
select 'owner email in auth.users', 'doman22357@gmail.com',
  (select count(*)::text from auth.users where email = 'doman22357@gmail.com')
order by 1, 2;
