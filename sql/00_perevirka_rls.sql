-- Перевірка захисту таблиць CRM. Запит ТІЛЬКИ читає, нічого не змінює.

-- Запит 1: таблиці й подання схеми public
select c.relname as obj,
  case c.relkind when 'r' then 'table' when 'p' then 'table'
                 when 'v' then 'view' when 'm' then 'matview' when 'f' then 'foreign' end as kind,
  c.relrowsecurity as rls_on,
  coalesce(c.reloptions::text, '') as options,
  has_table_privilege('anon', c.oid, 'SELECT') as anon_select,
  has_table_privilege('anon', c.oid, 'INSERT,UPDATE,DELETE') as anon_write,
  (select string_agg(p.policyname || ' [' || p.cmd || ' → ' || array_to_string(p.roles, ',') ||
          '] using: ' || coalesce(p.qual, '-') || ' check: ' || coalesce(p.with_check, '-'), E'\n')
     from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as policies
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind in ('r','p','v','m','f')
order by 2, 1;

-- Запит 2: кошики Storage та їхні правила
select b.id as bucket, b.public,
  (select string_agg(p.policyname || ' [' || p.cmd || ' → ' || array_to_string(p.roles, ',') ||
          '] using: ' || coalesce(p.qual, '-') || ' check: ' || coalesce(p.with_check, '-'), E'\n')
     from pg_policies p where p.schemaname = 'storage' and p.tablename = 'objects') as storage_policies
from storage.buckets b
order by 1;
