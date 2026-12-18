-- Товарка: таблица вещей. Каждый человек видит и меняет только свои строки.
create table if not exists public.items (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name        text not null,
  brand       text not null default '',
  cat         text not null default 'Другое',
  lot         boolean not null default false,
  buy_price   numeric,
  delivery    numeric,
  buy_date    date,
  arrive_date date,
  plan_min    numeric,
  plan_max    numeric,
  sell_price  numeric,
  sell_date   date,
  created_at  timestamptz not null default now()
);

create index if not exists items_user_id_idx on public.items(user_id);

alter table public.items enable row level security;

drop policy if exists "own items: select" on public.items;
drop policy if exists "own items: insert" on public.items;
drop policy if exists "own items: update" on public.items;
drop policy if exists "own items: delete" on public.items;

create policy "own items: select" on public.items for select to authenticated using (user_id = auth.uid());
create policy "own items: insert" on public.items for insert to authenticated with check (user_id = auth.uid());
create policy "own items: update" on public.items for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "own items: delete" on public.items for delete to authenticated using (user_id = auth.uid());

-- Права для вошедших пользователей. Новые проекты Supabase не выдают их сами.
-- Правила выше всё равно не дают видеть чужие строки.
grant select, insert, update, delete on public.items to authenticated;
