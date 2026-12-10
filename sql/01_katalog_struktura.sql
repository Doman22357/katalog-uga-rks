-- =====================================================================
-- Каталог макетів ЮГА-Сервіс / РКС-ПРОМ — структура, права, сховище.
-- Створює ТІЛЬКИ нові об'єкти з префіксом katalog_ і кошик Storage "katalog".
-- Таблиці, функції й кошики CRM не змінює.
-- Скрипт можна запускати повторно: він нічого не видаляє з даних.
-- =====================================================================
begin;

-- ---------- Хто може редагувати ----------
create table if not exists public.katalog_editors (
  email text primary key check (email = lower(email))
);
alter table public.katalog_editors enable row level security;   -- правил немає: з сайту таблицю не видно
revoke all on public.katalog_editors from anon, authenticated;
insert into public.katalog_editors (email) values ('doman22357@gmail.com') on conflict do nothing;

create or replace function public.katalog_is_editor()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.katalog_editors e
    where e.email = lower(coalesce(auth.jwt() ->> 'email', ''))
  )
$$;
revoke execute on function public.katalog_is_editor() from public, anon;
grant  execute on function public.katalog_is_editor() to authenticated;

-- ---------- Нормалізація коду (як на сайті) ----------
-- Верхній регістр, без пробілів, латиниця → кирилиця, без нулів на початку числа (Е01 → Е1).
create or replace function public.katalog_norm(c text)
returns text
language plpgsql immutable set search_path = ''
as $$
declare s text; m text[];
begin
  s := translate(upper(regexp_replace(coalesce(c, ''), '[\s ]+', '', 'g')),
                 'ABCEHIKMOPTXY', 'АВСЕНІКМОРТХУ');
  m := regexp_match(s, '^(\D*)0*(\d.*)$');
  if m is null then return s; end if;
  return m[1] || m[2];
end
$$;

-- ---------- Типи документів ----------
create table if not exists public.katalog_types (
  name   text primary key check (btrim(name) <> ''),
  prefix text not null unique check (prefix ~ '^[А-ЯІЇЄҐ]{1,3}$'),
  sort   int  not null default 100
);

-- ---------- Позиції ----------
create table if not exists public.katalog_items (
  id         text primary key default ('k' || replace(gen_random_uuid()::text, '-', '')),
  firm       text not null check (firm in ('РКС-ПРОМ', 'ЮГА-Сервіс')),
  type       text not null references public.katalog_types (name) on update cascade,
  lang       text not null default '',
  name       text not null check (btrim(name) <> ''),
  code       text not null default '',
  code_n     text not null default '',
  size       text not null default '',
  note       text not null default '',
  pages      int[] not null default '{}',
  rot        smallint not null default 0 check (rot in (0, 90, 180, 270)),
  legacy_dup boolean not null default false,   -- старі повтори кодів, які база пропускає
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Однакові коди блокує база. Старі повтори (legacy_dup) і старі позиції без коду пропускаються.
create unique index if not exists katalog_items_code_n_uniq
  on public.katalog_items (code_n) where code_n <> '' and not legacy_dup;
create index if not exists katalog_items_firm_type_idx on public.katalog_items (firm, type);

create or replace function public.katalog_items_guard()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.code   := btrim(new.code);
  new.code_n := public.katalog_norm(new.code);
  new.updated_at := now();
  -- Правила для запитів із сайту (адмін у SQL Editor може імпортувати старі дані як є).
  if current_user in ('anon', 'authenticated') then
    if tg_op = 'INSERT' then
      new.legacy_dup := false;
      new.created_at := now();
      if new.code = '' then raise exception 'Код обов''язковий' using errcode = '23514'; end if;
    else
      new.created_at := old.created_at;
      if new.code_n is distinct from old.code_n then
        new.legacy_dup := false;               -- змінений код перевіряється на повтор
        if new.code = '' then raise exception 'Код обов''язковий' using errcode = '23514'; end if;
      else
        new.legacy_dup := old.legacy_dup;
      end if;
    end if;
  end if;
  return new;
end
$$;
drop trigger if exists katalog_items_guard on public.katalog_items;
create trigger katalog_items_guard before insert or update on public.katalog_items
  for each row execute function public.katalog_items_guard();

-- ---------- Прикріплені файли ----------
create table if not exists public.katalog_files (
  id         uuid primary key default gen_random_uuid(),
  item_id    text not null references public.katalog_items (id) on delete cascade,
  path       text not null unique,          -- шлях у кошику "katalog"
  name       text not null default '',
  mime       text not null default '',
  size_bytes bigint,
  created_at timestamptz not null default now()
);
create index if not exists katalog_files_item_idx on public.katalog_files (item_id);

-- ---------- Права: читають усі, змінює тільки редактор ----------
alter table public.katalog_types enable row level security;
alter table public.katalog_items enable row level security;
alter table public.katalog_files enable row level security;

revoke all on public.katalog_types, public.katalog_items, public.katalog_files from anon, authenticated;
grant select on public.katalog_types, public.katalog_items, public.katalog_files to anon, authenticated;
grant insert, update, delete on public.katalog_types, public.katalog_items, public.katalog_files to authenticated;

do $$
declare t text;
begin
  foreach t in array array['katalog_types', 'katalog_items', 'katalog_files'] loop
    execute format('drop policy if exists %I on public.%I', t || '_read',   t);
    execute format('drop policy if exists %I on public.%I', t || '_insert', t);
    execute format('drop policy if exists %I on public.%I', t || '_update', t);
    execute format('drop policy if exists %I on public.%I', t || '_delete', t);
    execute format('create policy %I on public.%I for select to anon, authenticated using (true)', t || '_read', t);
    execute format('create policy %I on public.%I for insert to authenticated with check ((select public.katalog_is_editor()))', t || '_insert', t);
    execute format('create policy %I on public.%I for update to authenticated using ((select public.katalog_is_editor())) with check ((select public.katalog_is_editor()))', t || '_update', t);
    execute format('create policy %I on public.%I for delete to authenticated using ((select public.katalog_is_editor()))', t || '_delete', t);
  end loop;
end
$$;

-- ---------- Сховище: кошик "katalog" ----------
-- Публічний на читання за посиланням (картинки бачать усі), список і зміни — тільки редактор.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('katalog', 'katalog', true, 20971520,
        array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists katalog_obj_select on storage.objects;
drop policy if exists katalog_obj_insert on storage.objects;
drop policy if exists katalog_obj_update on storage.objects;
drop policy if exists katalog_obj_delete on storage.objects;
create policy katalog_obj_select on storage.objects for select to authenticated
  using (bucket_id = 'katalog' and (select public.katalog_is_editor()));
create policy katalog_obj_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'katalog' and (select public.katalog_is_editor()));
create policy katalog_obj_update on storage.objects for update to authenticated
  using (bucket_id = 'katalog' and (select public.katalog_is_editor()))
  with check (bucket_id = 'katalog' and (select public.katalog_is_editor()));
create policy katalog_obj_delete on storage.objects for delete to authenticated
  using (bucket_id = 'katalog' and (select public.katalog_is_editor()));

commit;

-- Перевірка: має повернути 4 рядки katalog_* з rls_on = true
select c.relname, c.relrowsecurity as rls_on
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname like 'katalog\_%' and c.relkind = 'r'
order by 1;
