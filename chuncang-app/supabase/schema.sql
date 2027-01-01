-- 醇藏 · Supabase 后端结构
-- 用法：Supabase 控制台 → SQL Editor → 粘贴本文件全文 → Run（可重复执行）
-- 前提：Authentication → Providers → Email 打开；Authentication → Sign In / Up 关闭 "Allow new users to sign up"，
--       员工账号由你在控制台 Authentication → Users 里手工创建，创建后再用下面的 SQL 指定门店与角色。

-- ===== 1. 门店 =====
create table if not exists public.stores (
  id text primary key,
  name text not null,
  created_at timestamptz not null default now()
);

insert into public.stores (id, name) values ('main', '默认门店')
on conflict (id) do nothing;

-- ===== 2. 员工档案：id 与 auth.users.id 一致 =====
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  store_id text not null references public.stores (id),
  role text not null default 'sales' check (role in ('boss', 'sales', 'warehouse', 'finance')),
  display_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ===== 3. 门店业务数据：整包 JSON + version 乐观锁 =====
create table if not exists public.app_state (
  store_id text primary key references public.stores (id),
  version bigint not null default 0,
  state jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id)
);

-- ===== 4. 同步审计日志 =====
create table if not exists public.audit_logs (
  id bigserial primary key,
  store_id text not null references public.stores (id),
  actor uuid references auth.users (id),
  action text not null,
  detail text,
  created_at timestamptz not null default now()
);

create index if not exists audit_logs_store_time_idx on public.audit_logs (store_id, created_at desc);

-- ===== 5. 取值函数（security definer 绕过 RLS，避免 profiles 策略自引用死循环）=====
create or replace function public.cz_my_store()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select store_id from public.profiles where id = auth.uid();
$$;

create or replace function public.cz_my_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select role from public.profiles where id = auth.uid();
$$;

-- ===== 6. 新账号自动建档案（默认 sales，角色请用后台 SQL 调整）=====
create or replace function public.cz_handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  target_store text := coalesce(nullif(new.raw_user_meta_data ->> 'store_id', ''), 'main');
begin
  insert into public.stores (id, name) values (target_store, target_store)
  on conflict (id) do nothing;
  insert into public.profiles (id, store_id, role, display_name)
  values (
    new.id,
    target_store,
    'sales',
    coalesce(nullif(new.raw_user_meta_data ->> 'display_name', ''), split_part(coalesce(new.email, ''), '@', 1))
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists cz_on_auth_user_created on auth.users;
create trigger cz_on_auth_user_created
  after insert on auth.users
  for each row execute function public.cz_handle_new_user();

-- ===== 7. 防止越权改角色 / 门店 =====
create or replace function public.cz_protect_profile()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if (new.role <> old.role or new.store_id <> old.store_id)
     and coalesce(public.cz_my_role(), '') <> 'boss' then
    raise exception 'PROFILE_LOCKED: 只有老板可以修改角色或门店';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists cz_protect_profile on public.profiles;
create trigger cz_protect_profile
  before update on public.profiles
  for each row execute function public.cz_protect_profile();

-- ===== 8. 行级权限 =====
alter table public.stores enable row level security;
alter table public.profiles enable row level security;
alter table public.app_state enable row level security;
alter table public.audit_logs enable row level security;

drop policy if exists cz_stores_read on public.stores;
create policy cz_stores_read on public.stores
  for select to authenticated
  using (id = public.cz_my_store());

drop policy if exists cz_profiles_read on public.profiles;
create policy cz_profiles_read on public.profiles
  for select to authenticated
  using (id = auth.uid() or store_id = public.cz_my_store());

drop policy if exists cz_profiles_update on public.profiles;
create policy cz_profiles_update on public.profiles
  for update to authenticated
  using (id = auth.uid() or (public.cz_my_role() = 'boss' and store_id = public.cz_my_store()))
  with check (store_id = public.cz_my_store());

-- 读：本店所有人；写：老板 / 仓管 / 销售（财务只读）
drop policy if exists cz_state_read on public.app_state;
create policy cz_state_read on public.app_state
  for select to authenticated
  using (store_id = public.cz_my_store());

drop policy if exists cz_state_insert on public.app_state;
create policy cz_state_insert on public.app_state
  for insert to authenticated
  with check (
    store_id = public.cz_my_store()
    and public.cz_my_role() in ('boss', 'warehouse', 'sales')
  );

drop policy if exists cz_state_update on public.app_state;
create policy cz_state_update on public.app_state
  for update to authenticated
  using (
    store_id = public.cz_my_store()
    and public.cz_my_role() in ('boss', 'warehouse', 'sales')
  )
  with check (store_id = public.cz_my_store());

drop policy if exists cz_audit_read on public.audit_logs;
create policy cz_audit_read on public.audit_logs
  for select to authenticated
  using (store_id = public.cz_my_store() and public.cz_my_role() in ('boss', 'finance'));

drop policy if exists cz_audit_insert on public.audit_logs;
create policy cz_audit_insert on public.audit_logs
  for insert to authenticated
  with check (store_id = public.cz_my_store() and actor = auth.uid());

-- ===== 9. 表权限（RLS 之上再显式授予）=====
grant usage on schema public to authenticated;
grant select, insert, update on public.stores to authenticated;
grant select, insert, update on public.profiles to authenticated;
grant select, insert, update on public.app_state to authenticated;
grant select, insert on public.audit_logs to authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- ===== 10. 常用运维 SQL（按需执行，注释掉不自动跑）=====
-- 把某个账号设为老板：
--   update public.profiles set role = 'boss' where id = (select id from auth.users where email = 'boss@example.com');
-- 把账号挂到另一家店：
--   update public.profiles set store_id = 'store-2' where id = (select id from auth.users where email = 'staff@example.com');
-- 查看云端版本：
--   select store_id, version, updated_at, jsonb_array_length(state -> 'products') as products from public.app_state;
