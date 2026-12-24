-- Run once in Supabase (free tier) -> SQL Editor.
-- Groups are stored as one JSON document, reachable only through the two RPCs below
-- via an unguessable 16-char group id (the invite code). No table access for anon.

create table if not exists public.groups (
  id text primary key check (length(id) >= 16 and length(id) <= 64),
  data jsonb not null,
  ver int not null default 1,
  updated_at timestamptz not null default now()
);

alter table public.groups enable row level security;
revoke all on public.groups from anon, authenticated;

create or replace function public.get_group(gid text)
returns jsonb
language sql
security definer
set search_path = public
as $$
  select jsonb_build_object('data', g.data, 'ver', g.ver) from public.groups g where g.id = gid;
$$;

-- Optimistic concurrency: returns false if someone else wrote since expected_ver.
create or replace function public.put_group(gid text, payload jsonb, expected_ver int)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare cur int;
begin
  if length(gid) < 16 or length(gid) > 64 then return false; end if;
  if pg_column_size(payload) > 1000000 then raise exception 'payload too large'; end if;
  select ver into cur from public.groups where id = gid for update;
  if not found then
    insert into public.groups(id, data, ver) values (gid, payload, 1);
    return true;
  end if;
  if cur <> expected_ver then return false; end if;
  update public.groups set data = payload, ver = cur + 1, updated_at = now() where id = gid;
  return true;
end;
$$;

revoke all on function public.get_group(text) from public;
revoke all on function public.put_group(text, jsonb, int) from public;
grant execute on function public.get_group(text) to anon;
grant execute on function public.put_group(text, jsonb, int) to anon;
