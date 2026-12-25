-- Run once in Supabase SQL Editor after the original schema.sql.
-- Replaces unrestricted whole-document writes with per-member permissions.

create extension if not exists pgcrypto with schema extensions;

drop function if exists public.put_group(text, jsonb, int);

-- Reading an invite performs a final lazy expiry check. The scheduled job below
-- handles all dormant rows, while this prevents an expired link from reviving.
create or replace function public.get_group(gid text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare r public.groups%rowtype;
begin
  select g.* into r from public.groups g where g.id = gid for update;
  if not found then return null; end if;
  if r.updated_at < now() - interval '90 days'
     or not exists (
       select 1 from jsonb_array_elements(r.data -> 'members') as m(value)
       where not coalesce((value ->> 'del')::boolean, false)
     ) then
    delete from public.groups where id = gid;
    return null;
  end if;
  return jsonb_build_object('data', r.data, 'ver', r.ver);
end;
$$;

revoke all on function public.get_group(text) from public, anon, authenticated;
grant execute on function public.get_group(text) to anon;

create or replace function public.put_group(
  gid text,
  payload jsonb,
  expected_ver int,
  actor_id text,
  proof text
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  cur_data jsonb;
  cur_ver int;
  old_actor jsonb;
  new_actor jsonb;
  old_item jsonb;
  new_item jsonb;
  rec record;
  expected_cred text;
  is_admin boolean := false;
  any_admin boolean := false;
  group_exists boolean := false;
begin
  if length(gid) < 16 or length(gid) > 64 or length(actor_id) < 3 then
    return false;
  end if;
  if length(coalesce(proof, '')) < 20 or length(proof) > 128 then
    return false;
  end if;
  if pg_column_size(payload) > 1000000
     or jsonb_typeof(payload) <> 'object'
     or jsonb_typeof(payload -> 'members') <> 'array'
     or jsonb_typeof(payload -> 'expenses') <> 'array'
     or jsonb_typeof(payload -> 'settlements') <> 'array' then
    return false;
  end if;

  expected_cred := encode(digest(convert_to(proof, 'UTF8'), 'sha256'), 'hex');
  if (payload ->> 'id') is distinct from gid
     or jsonb_array_length(payload -> 'members') <>
        (select count(distinct value ->> 'id') from jsonb_array_elements(payload -> 'members') as m(value))
     or jsonb_array_length(payload -> 'expenses') <>
        (select count(distinct value ->> 'id') from jsonb_array_elements(payload -> 'expenses') as e(value))
     or jsonb_array_length(payload -> 'settlements') <>
        (select count(distinct value ->> 'id') from jsonb_array_elements(payload -> 'settlements') as s(value)) then
    return false;
  end if;
  select g.data, g.ver into cur_data, cur_ver
  from public.groups g
  where g.id = gid
  for update;
  group_exists := found;

  select value into new_actor
  from jsonb_array_elements(payload -> 'members') as m(value)
  where value ->> 'id' = actor_id;

  -- New group: exactly one claimed admin is created; invited members have no credential.
  if not group_exists then
    if expected_ver <> 0
       or new_actor is null
       or new_actor ->> 'cred' is distinct from expected_cred
       or coalesce((new_actor ->> 'admin')::boolean, false) is not true
       or jsonb_array_length(payload -> 'members') < 1
       or jsonb_array_length(payload -> 'expenses') <> 0
       or jsonb_array_length(payload -> 'settlements') <> 0
       or payload ->> 'id' is distinct from gid then
      return false;
    end if;
    for rec in
      select value from jsonb_array_elements(payload -> 'members') as m(value)
    loop
      if rec.value ->> 'id' <> actor_id
         and (rec.value ? 'cred' or coalesce((rec.value ->> 'admin')::boolean, false)) then
        return false;
      end if;
    end loop;
    insert into public.groups(id, data, ver) values (gid, payload, 1);
    return true;
  end if;

  if cur_ver <> expected_ver or new_actor is null then
    return false;
  end if;

  select value into old_actor
  from jsonb_array_elements(cur_data -> 'members') as m(value)
  where value ->> 'id' = actor_id;

  -- Claim an existing invited member. Everything except this member and the
  -- group timestamp must remain byte-for-byte equal.
  if old_actor is null then
    if (payload -> 'expenses') is distinct from (cur_data -> 'expenses')
       or (payload -> 'settlements') is distinct from (cur_data -> 'settlements')
       or (payload - array['members', 'u']::text[]) is distinct from (cur_data - array['members', 'u']::text[])
       or jsonb_array_length(payload -> 'members') <> jsonb_array_length(cur_data -> 'members') + 1
       or new_actor ->> 'cred' is distinct from expected_cred
       or coalesce((new_actor ->> 'admin')::boolean, false) then
      return false;
    end if;
    for rec in select value from jsonb_array_elements(cur_data -> 'members') as m(value)
    loop
      select value into new_item from jsonb_array_elements(payload -> 'members') as m(value)
      where value ->> 'id' = rec.value ->> 'id';
      if new_item is distinct from rec.value then return false; end if;
    end loop;
    update public.groups set data = payload, ver = cur_ver + 1, updated_at = now() where id = gid;
    return true;
  end if;

  if old_actor ->> 'cred' is null then
    select exists(
      select 1 from jsonb_array_elements(cur_data -> 'members') as m(value)
      where coalesce((value ->> 'admin')::boolean, false)
    ) into any_admin;
    if new_actor ->> 'cred' is distinct from expected_cred
       or coalesce((new_actor ->> 'admin')::boolean, false) is distinct from not any_admin
       or (new_actor - array['cred', 'admin', 'u']::text[])
            is distinct from (old_actor - array['cred', 'admin', 'u']::text[])
       or (payload -> 'expenses') is distinct from (cur_data -> 'expenses')
       or (payload -> 'settlements') is distinct from (cur_data -> 'settlements')
       or (payload - array['members', 'u']::text[]) is distinct from (cur_data - array['members', 'u']::text[]) then
      return false;
    end if;
    for rec in select value from jsonb_array_elements(cur_data -> 'members') as m(value)
    loop
      if rec.value ->> 'id' <> actor_id then
        select value into new_item from jsonb_array_elements(payload -> 'members') as m(value)
        where value ->> 'id' = rec.value ->> 'id';
        if new_item is distinct from rec.value then return false; end if;
      end if;
    end loop;
    update public.groups set data = payload, ver = cur_ver + 1, updated_at = now() where id = gid;
    return true;
  end if;

  if old_actor ->> 'cred' is distinct from expected_cred then
    return false;
  end if;
  is_admin := coalesce((old_actor ->> 'admin')::boolean, false);

  if not is_admin and
     (payload - array['members', 'expenses', 'settlements', 'u']::text[])
       is distinct from (cur_data - array['members', 'expenses', 'settlements', 'u']::text[]) then
    return false;
  end if;

  -- Credentials and roles are immutable. Non-admins may only update themselves.
  for rec in select value from jsonb_array_elements(payload -> 'members') as m(value)
  loop
    select value into old_item from jsonb_array_elements(cur_data -> 'members') as m(value)
    where value ->> 'id' = rec.value ->> 'id';
    if old_item is null then
      if not is_admin or rec.value ? 'cred'
         or coalesce((rec.value ->> 'admin')::boolean, false) then
        return false;
      end if;
    elsif old_item is distinct from rec.value then
      if rec.value ->> 'cred' is distinct from old_item ->> 'cred'
         or rec.value ->> 'admin' is distinct from old_item ->> 'admin' then
        return false;
      end if;
      if not is_admin then
        if rec.value ->> 'id' <> actor_id
           or coalesce((rec.value ->> 'del')::boolean, false)
           or (rec.value - array['name', 'upi', 'u']::text[])
                is distinct from (old_item - array['name', 'upi', 'u']::text[]) then
          return false;
        end if;
      end if;
    end if;
  end loop;
  for rec in select value from jsonb_array_elements(cur_data -> 'members') as m(value)
  loop
    select value into new_item from jsonb_array_elements(payload -> 'members') as m(value)
    where value ->> 'id' = rec.value ->> 'id';
    if new_item is null and not is_admin then return false; end if;
  end loop;

  -- New/edited/deleted expenses and settlements must belong to the caller
  -- unless the caller is the group admin.
  for rec in select value from jsonb_array_elements(payload -> 'expenses') as e(value)
  loop
    select value into old_item from jsonb_array_elements(cur_data -> 'expenses') as e(value)
    where value ->> 'id' = rec.value ->> 'id';
    if old_item is null then
      if rec.value ->> 'createdBy' is null or (not is_admin and rec.value ->> 'createdBy' <> actor_id) then
        return false;
      end if;
      if coalesce((rec.value ->> 'u')::bigint, 0)
           <= coalesce((cur_data ->> 'expenseTombstoneFloor')::bigint, 0) then
        return false;
      end if;
    elsif old_item is distinct from rec.value then
      if rec.value ->> 'createdBy' is distinct from old_item ->> 'createdBy'
         or (not is_admin and coalesce(old_item ->> 'createdBy', '') <> actor_id) then
        return false;
      end if;
    end if;
  end loop;
  for rec in select value from jsonb_array_elements(cur_data -> 'expenses') as e(value)
  loop
    if not exists (
      select 1 from jsonb_array_elements(payload -> 'expenses') as e(value)
      where value ->> 'id' = rec.value ->> 'id'
    ) then return false; end if;
  end loop;

  for rec in select value from jsonb_array_elements(payload -> 'settlements') as s(value)
  loop
    select value into old_item from jsonb_array_elements(cur_data -> 'settlements') as s(value)
    where value ->> 'id' = rec.value ->> 'id';
    if old_item is null then
      if rec.value ->> 'createdBy' is null or (not is_admin and rec.value ->> 'createdBy' <> actor_id) then
        return false;
      end if;
      if coalesce((rec.value ->> 'u')::bigint, 0)
           <= coalesce((cur_data ->> 'settlementTombstoneFloor')::bigint, 0) then
        return false;
      end if;
    elsif old_item is distinct from rec.value then
      if rec.value ->> 'createdBy' is distinct from old_item ->> 'createdBy'
         or (not is_admin and coalesce(old_item ->> 'createdBy', '') <> actor_id) then
        return false;
      end if;
    end if;
    if not is_admin
       and rec.value ->> 'from' is distinct from actor_id
       and rec.value ->> 'to' is distinct from actor_id then
      return false;
    end if;
  end loop;
  for rec in select value from jsonb_array_elements(cur_data -> 'settlements') as s(value)
  loop
    if not exists (
      select 1 from jsonb_array_elements(payload -> 'settlements') as s(value)
      where value ->> 'id' = rec.value ->> 'id'
    ) then return false; end if;
  end loop;

  update public.groups set data = payload, ver = cur_ver + 1, updated_at = now() where id = gid;
  return true;
end;
$$;

revoke all on function public.put_group(text, jsonb, int, text, text) from public;
grant execute on function public.put_group(text, jsonb, int, text, text) to anon;

create or replace function public.delete_group(gid text, actor_id text, proof text)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare actor jsonb;
begin
  select value into actor
  from public.groups g,
       lateral jsonb_array_elements(g.data -> 'members') as m(value)
  where g.id = gid and value ->> 'id' = actor_id
  for update of g;
  if actor is null
     or actor ->> 'cred' is distinct from
        encode(digest(convert_to(coalesce(proof, ''), 'UTF8'), 'sha256'), 'hex')
     or coalesce((actor ->> 'admin')::boolean, false) is not true then
    return false;
  end if;
  delete from public.groups where id = gid;
  return true;
end;
$$;

revoke all on function public.delete_group(text, text, text) from public;
grant execute on function public.delete_group(text, text, text) to anon;

-- A normal member can leave only after their balance is zero. The admin uses
-- delete_group; if this is the final active member, the cloud row is deleted.
create or replace function public.leave_group(gid text, actor_id text, proof text)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  row_data jsonb;
  actor jsonb;
  balance bigint := 0;
  balance_part bigint;
  e jsonb;
  active_count int;
begin
  select g.data into row_data from public.groups g where g.id = gid for update;
  if row_data is null then return false; end if;
  select value into actor from jsonb_array_elements(row_data -> 'members') as m(value)
  where value ->> 'id' = actor_id and not coalesce((value ->> 'del')::boolean, false);
  if actor is null
     or actor ->> 'cred' is distinct from
        encode(digest(convert_to(coalesce(proof, ''), 'UTF8'), 'sha256'), 'hex')
     or coalesce((actor ->> 'admin')::boolean, false) then
    return false;
  end if;

  for e in select value from jsonb_array_elements(row_data -> 'expenses') as x(value)
  loop
    if not coalesce((e ->> 'del')::boolean, false) then
      if e ->> 'payer' = actor_id then
        balance := balance + coalesce((e ->> 'amount')::bigint, 0);
      end if;
      select coalesce((e -> 'shares' ->> actor_id)::bigint, 0) into balance_part;
      balance := balance - balance_part;
    end if;
  end loop;
  for e in select value from jsonb_array_elements(row_data -> 'settlements') as x(value)
  loop
    if not coalesce((e ->> 'del')::boolean, false) then
      if e ->> 'from' = actor_id then balance := balance + coalesce((e ->> 'amount')::bigint, 0); end if;
      if e ->> 'to' = actor_id then balance := balance - coalesce((e ->> 'amount')::bigint, 0); end if;
    end if;
  end loop;
  if balance <> 0 then return false; end if;

  row_data := jsonb_set(
    row_data,
    '{members}',
    (
      select jsonb_agg(
        case when value ->> 'id' = actor_id then
          value || jsonb_build_object('del', true, 'leftAt', extract(epoch from now())::bigint * 1000, 'u', extract(epoch from now())::bigint * 1000, 'upi', '')
        else value end
        order by ord
      )
      from jsonb_array_elements(row_data -> 'members') with ordinality as m(value, ord)
    )
  );
  select count(*) into active_count
  from jsonb_array_elements(row_data -> 'members') as m(value)
  where not coalesce((value ->> 'del')::boolean, false);
  if active_count = 0 then
    delete from public.groups where id = gid;
  else
    row_data := jsonb_set(row_data, '{u}', to_jsonb(extract(epoch from now())::bigint * 1000));
    update public.groups
    set data = row_data, ver = ver + 1, updated_at = now()
    where id = gid;
  end if;
  return true;
end;
$$;

revoke all on function public.leave_group(text, text, text) from public;
grant execute on function public.leave_group(text, text, text) to anon;

-- Deletes expired/all-left groups and compacts 30-day-old tombstones. Activity
-- uses updated_at, which only normal writes update. Maintenance does not.
create or replace function public.cleanup_groups(batch_limit int default 500)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  rec record;
  next_expenses jsonb;
  next_settlements jsonb;
  next_data jsonb;
  active_count int;
  changed int := 0;
  cutoff bigint := extract(epoch from now() - interval '30 days')::bigint * 1000;
begin
  for rec in
    select id, data
    from public.groups
    where updated_at < now() - interval '90 days'
       or not exists (
         select 1
         from jsonb_array_elements(data -> 'members') as m(value)
         where not coalesce((value ->> 'del')::boolean, false)
       )
    order by updated_at
    limit greatest(1, least(coalesce(batch_limit, 500), 1000))
    for update skip locked
  loop
    delete from public.groups where id = rec.id;
    changed := changed + 1;
  end loop;

  for rec in
    select id, data
    from public.groups
    where updated_at >= now() - interval '90 days'
      and (
        exists (
          select 1 from jsonb_array_elements(data -> 'expenses') as e(value)
          where coalesce((value ->> 'del')::boolean, false)
            and coalesce((value ->> 'u')::bigint, 0) < cutoff
        )
        or exists (
          select 1 from jsonb_array_elements(data -> 'settlements') as s(value)
          where coalesce((value ->> 'del')::boolean, false)
            and coalesce((value ->> 'u')::bigint, 0) < cutoff
        )
      )
    order by updated_at
    limit greatest(1, least(coalesce(batch_limit, 500), 1000))
    for update skip locked
  loop
    select coalesce(jsonb_agg(value order by ord), '[]'::jsonb) into next_expenses
    from jsonb_array_elements(rec.data -> 'expenses') with ordinality as e(value, ord)
    where not coalesce((value ->> 'del')::boolean, false)
       or coalesce((value ->> 'u')::bigint, 0) >= cutoff;
    select coalesce(jsonb_agg(value order by ord), '[]'::jsonb) into next_settlements
    from jsonb_array_elements(rec.data -> 'settlements') with ordinality as s(value, ord)
    where not coalesce((value ->> 'del')::boolean, false)
       or coalesce((value ->> 'u')::bigint, 0) >= cutoff;
    next_data := jsonb_set(jsonb_set(rec.data, '{expenses}', next_expenses), '{settlements}', next_settlements);
    next_data := jsonb_set(next_data, '{expenseTombstoneFloor}', to_jsonb(greatest(coalesce((rec.data ->> 'expenseTombstoneFloor')::bigint, 0), cutoff)));
    next_data := jsonb_set(next_data, '{settlementTombstoneFloor}', to_jsonb(greatest(coalesce((rec.data ->> 'settlementTombstoneFloor')::bigint, 0), cutoff)));
    update public.groups set data = next_data, ver = ver + 1 where id = rec.id;
    changed := changed + 1;
  end loop;
  return changed;
end;
$$;

revoke all on function public.cleanup_groups(int) from public, anon, authenticated;
