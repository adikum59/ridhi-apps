-- ERP-DB change 013 · KEEP core.people IN STEP WITH FIREBASE perms            written 4 Dec 2026 · run on live: 4 Dec 2026 (project xkpktnsdmpkwaingvdbd)
--
-- WHY
--   Database access (row security) is decided by core.people (core.me_id / core.access_now). The Access screen saves each
--   person's record to Firebase perms/<email>, which core.fs_docs mirrors (coll = 'perms'). Nothing copied the one into the
--   other after the one-off import of 14 Nov, so the owner, Pooja, Umesh, Laxmi, cottonprintclub and Talha had no row and
--   the database refused their data ("No access"). Ten existing people were also behind Firebase.
--
-- WHAT IT DOES
--   1. core.sync_person(...)               admin-only upsert of one person (not called by any app yet).
--   2. core.sync_people_from_perms(apply)  adds people who are in Firebase but missing here. Additive only. Dry run by default.
--   3. core.sync_people_changes(apply)     existing people: access changes, removed in Firebase -> active=false (never deleted),
--                                          switched off by this sync and back in Firebase -> active=true. Logged in core.people_sync_log.
--                                          Never demotes an admin, never strips someone to zero boxes, stops if the Firebase copy has
--                                          fewer than 30 people or more than 3 people look removed at once. The owner is exempt.
--   4. core.people_housekeeping()          keeps ravi@thefabricrush.com present/active/owneradmin, then runs 2 and 3.
--   5. cron job r1-people-from-perms       every 5 minutes.
--   Functions 2-4 are for service_role / cron only (not callable from a browser).
--
-- HOW TO CHECK            select core.sync_people_from_perms(false);  select core.sync_people_changes(false);   -- dry runs
-- HOW TO TURN OFF         select cron.unschedule('r1-people-from-perms');
-- NOT COVERED            admin demotions and strip-to-zero are reported as 'skipped', not applied; boxes that are not in core.access_items
--                        (board rights bd*, sellora:mis, erp:ptapp) are not copied.

-- ============================================================ 1 · one person, by an admin
create or replace function core.sync_person(
  p_email text, p_name text default null, p_role_code text default null,
  p_kind text default 'staff', p_active boolean default true)
returns bigint
language plpgsql security definer set search_path = core, public as $$
declare
  v_email text := nullif(lower(btrim(p_email)), '');
  v_role  bigint;
  v_id    bigint;
begin
  if not core.is_admin() then raise exception 'Only an admin may add or change people.'; end if;
  if v_email is null or position('@' in v_email) < 2 then raise exception 'A valid email is needed.'; end if;
  if p_kind not in ('staff','vendor') then raise exception 'kind must be staff or vendor.'; end if;
  select id into v_role from core.roles where code = nullif(btrim(p_role_code), '') and active;
  insert into core.people (email, name, kind, role_id, active)
  values (v_email, coalesce(nullif(btrim(p_name), ''), split_part(v_email, '@', 1)), p_kind, v_role, coalesce(p_active, true))
  on conflict (email) do update
     set name    = coalesce(nullif(btrim(p_name), ''), core.people.name),
         role_id = case when nullif(btrim(p_role_code), '') is null then core.people.role_id else v_role end,
         active  = coalesce(p_active, core.people.active)
  returning id into v_id;
  return v_id;
end $$;
revoke all on function core.sync_person(text, text, text, text, boolean) from public, anon;
grant execute on function core.sync_person(text, text, text, text, boolean) to authenticated, service_role;
comment on function core.sync_person is 'Admin only. Creates or updates one person (email, name, role code, kind, active) in core.people.';

-- ============================================================ 2 · people in Firebase but missing here
create or replace function core.sync_people_from_perms(p_apply boolean default false)
returns jsonb
language plpgsql security definer set search_path = core, public as $$
declare
  r record; v_role bigint; v_id bigint; v_keys text[];
  v_added jsonb := '[]'::jsonb; v_skipped jsonb := '[]'::jsonb; v_failed jsonb := '[]'::jsonb;
begin
  for r in
    select lower(btrim(f.doc_id)) as email, f.value as v
      from core.fs_docs f
     where f.coll = 'perms' and f.gone_at is null and f.doc_id like '%@%' and f.value is not null
       and not exists (select 1 from core.people p where p.email = lower(btrim(f.doc_id)))
  loop
    begin
      v_role := null;
      if r.v->>'admin' = 'true' then
        select id into v_role from core.roles where code = 'owneradmin' and active;
      elsif nullif(r.v->>'accessRole', '') is not null then
        select id into v_role from core.roles where code = r.v->>'accessRole' and active;
      end if;

      select coalesce(array_agg(distinct i.key), '{}') into v_keys
        from core.access_items i
       where i.active and i.key in (
         select 'erp:' || t from jsonb_array_elements_text(case when jsonb_typeof(r.v->'replTabs') = 'array' then r.v->'replTabs' else '[]'::jsonb end) t
         union
         select 'sellora:' || t from jsonb_array_elements_text(case when jsonb_typeof(r.v->'tabs') = 'array' then r.v->'tabs' else '[]'::jsonb end) t
         union
         select 'right:' || e.key from jsonb_each(r.v) e where e.value = 'true'::jsonb);

      if v_role is null and coalesce(array_length(v_keys, 1), 0) = 0 then
        v_skipped := v_skipped || jsonb_build_object('email', r.email, 'why', 'no role and no box that exists in the access list');
        continue;
      end if;

      if p_apply then
        insert into core.people (email, name, kind, role_id, active, legacy_key)
        values (r.email, split_part(r.email, '@', 1), 'staff', v_role, true, 'perms/' || r.email)
        returning id into v_id;
        if v_role is null then
          insert into core.person_access (person_id, item_key) select v_id, unnest(v_keys);
        end if;
      end if;
      v_added := v_added || jsonb_build_object('email', r.email, 'role_id', v_role, 'boxes', to_jsonb(case when v_role is null then v_keys else '{}'::text[] end));
    exception when others then
      v_failed := v_failed || jsonb_build_object('email', r.email, 'error', sqlerrm);
    end;
  end loop;
  return jsonb_build_object('applied', p_apply, 'added', v_added, 'skipped', v_skipped, 'failed', v_failed);
end $$;
revoke all on function core.sync_people_from_perms(boolean) from public, anon, authenticated;
grant execute on function core.sync_people_from_perms(boolean) to service_role;
comment on function core.sync_people_from_perms is 'Copies people who are in Firebase perms (core.fs_docs) but missing from core.people. Additive only. p_apply=false is a dry run.';

-- ============================================================ 3 · changes, removals, re-adds
create table if not exists core.people_sync_log (
  id bigint generated always as identity primary key,
  email text not null, action text not null, detail jsonb, at timestamptz not null default now());
alter table core.people_sync_log enable row level security;
comment on table core.people_sync_log is 'What core.sync_people_changes did to each person (changed / deactivated / reactivated). Written by the database only.';

create or replace function core.sync_people_changes(p_apply boolean default false)
returns jsonb
language plpgsql security definer set search_path = core, public as $$
declare
  r record; v_keys text[]; v_cur text[]; v_cur_admin boolean; v_want bigint; v_role_keys text[]; v_admin_role bigint;
  v_live int; v_gone int := 0;
  v_changed jsonb := '[]'::jsonb; v_removed jsonb := '[]'::jsonb; v_back jsonb := '[]'::jsonb;
  v_skipped jsonb := '[]'::jsonb; v_failed jsonb := '[]'::jsonb;
  c_owner constant text := 'ravi@thefabricrush.com';
begin
  select count(*) into v_live from core.fs_docs where coll = 'perms' and gone_at is null;
  if v_live < 30 then
    return jsonb_build_object('applied', false, 'stopped', 'Firebase copy has only ' || v_live || ' people — not trusting it');
  end if;
  select id into v_admin_role from core.roles where code = 'owneradmin' and active;

  -- 1 · access changes for active people
  for r in
    select pe.id, pe.email, pe.role_id, f.value as v
      from core.people pe
      join lateral (select value from core.fs_docs where coll = 'perms' and gone_at is null and lower(doc_id) = pe.email limit 1) f on true
     where pe.active and pe.email <> c_owner
  loop
    begin
      select coalesce(array_agg(distinct i.key order by i.key), '{}') into v_keys
        from core.access_items i
       where i.active and i.key in (
         select 'erp:' || t from jsonb_array_elements_text(case when jsonb_typeof(r.v->'replTabs') = 'array' then r.v->'replTabs' else '[]'::jsonb end) t
         union select 'sellora:' || t from jsonb_array_elements_text(case when jsonb_typeof(r.v->'tabs') = 'array' then r.v->'tabs' else '[]'::jsonb end) t
         union select 'right:' || e.key from jsonb_each(r.v) e where e.value = 'true'::jsonb);
      select coalesce(array_agg(distinct a.item_key order by a.item_key) filter (where a.item_key is not null), '{}'), coalesce(bool_or(a.via = 'admin'), false)
        into v_cur, v_cur_admin from core.access_now a where a.email = r.email;

      if r.v->>'admin' = 'true' then
        if v_cur_admin then continue; end if;
        if p_apply then
          update core.people set role_id = v_admin_role where id = r.id;
          delete from core.person_access where person_id = r.id;
          insert into core.people_sync_log (email, action, detail) values (r.email, 'changed', jsonb_build_object('to', 'admin'));
        end if;
        v_changed := v_changed || jsonb_build_object('email', r.email, 'to', 'admin');
        continue;
      end if;

      if v_cur_admin then
        v_skipped := v_skipped || jsonb_build_object('email', r.email, 'why', 'admin here but not in Firebase — not demoted automatically');
        continue;
      end if;
      if v_keys = v_cur then continue; end if;
      if coalesce(array_length(v_keys, 1), 0) = 0 then
        v_skipped := v_skipped || jsonb_build_object('email', r.email, 'why', 'Firebase lists no known boxes — not stripping automatically');
        continue;
      end if;

      v_want := null;
      if nullif(r.v->>'accessRole', '') is not null then
        select id into v_want from core.roles where code = r.v->>'accessRole' and active;
        if v_want is not null then
          select coalesce(array_agg(distinct ra.item_key order by ra.item_key), '{}') into v_role_keys from core.role_access ra where ra.role_id = v_want;
          if v_role_keys <> v_keys then v_want := null; end if;
        end if;
      end if;

      if p_apply then
        update core.people set role_id = v_want where id = r.id;
        delete from core.person_access where person_id = r.id;
        if v_want is null then insert into core.person_access (person_id, item_key) select r.id, unnest(v_keys); end if;
        insert into core.people_sync_log (email, action, detail)
        values (r.email, 'changed', jsonb_build_object('added', to_jsonb(array(select unnest(v_keys) except select unnest(v_cur))),
                                                      'removed', to_jsonb(array(select unnest(v_cur) except select unnest(v_keys)))));
      end if;
      v_changed := v_changed || jsonb_build_object('email', r.email,
        'added', to_jsonb(array(select unnest(v_keys) except select unnest(v_cur))),
        'removed', to_jsonb(array(select unnest(v_cur) except select unnest(v_keys))));
    exception when others then
      v_failed := v_failed || jsonb_build_object('email', r.email, 'error', sqlerrm);
    end;
  end loop;

  -- 2 · removed from Firebase -> switched off here (history kept, never deleted)
  select count(*) into v_gone from core.people pe
   where pe.active and pe.email <> c_owner
     and not exists (select 1 from core.fs_docs f where f.coll = 'perms' and f.gone_at is null and lower(f.doc_id) = pe.email);
  if v_gone > 3 then
    v_skipped := v_skipped || jsonb_build_object('email', '*', 'why', v_gone || ' people look removed at once — not switching anyone off automatically');
  else
    for r in select pe.id, pe.email from core.people pe
              where pe.active and pe.email <> c_owner
                and not exists (select 1 from core.fs_docs f where f.coll = 'perms' and f.gone_at is null and lower(f.doc_id) = pe.email)
    loop
      if p_apply then
        update core.people set active = false where id = r.id;
        insert into core.people_sync_log (email, action) values (r.email, 'deactivated');
      end if;
      v_removed := v_removed || to_jsonb(r.email);
    end loop;
  end if;

  -- 3 · switched off by this sync, and back in Firebase -> switched on again (people switched off by hand stay off)
  for r in select pe.id, pe.email from core.people pe
            where not pe.active
              and exists (select 1 from core.fs_docs f where f.coll = 'perms' and f.gone_at is null and lower(f.doc_id) = pe.email)
              and (select l.action from core.people_sync_log l where l.email = pe.email order by l.id desc limit 1) = 'deactivated'
  loop
    if p_apply then
      update core.people set active = true where id = r.id;
      insert into core.people_sync_log (email, action) values (r.email, 'reactivated');
    end if;
    v_back := v_back || to_jsonb(r.email);
  end loop;

  return jsonb_build_object('applied', p_apply, 'changed', v_changed, 'deactivated', v_removed, 'reactivated', v_back, 'skipped', v_skipped, 'failed', v_failed);
end $$;
revoke all on function core.sync_people_changes(boolean) from public, anon, authenticated;
grant execute on function core.sync_people_changes(boolean) to service_role;

-- ============================================================ 4 · owner safety + the two syncs, every 5 minutes
create or replace function core.people_housekeeping()
returns jsonb
language plpgsql security definer set search_path = core, public as $$
declare v_owner bigint; v_new jsonb; v_chg jsonb;
begin
  select id into v_owner from core.roles where code = 'owneradmin' and active;
  if v_owner is not null then
    insert into core.people (email, name, kind, role_id, active)
    values ('ravi@thefabricrush.com', 'Ravi', 'staff', v_owner, true)
    on conflict (email) do update set role_id = v_owner, active = true
      where core.people.role_id is distinct from v_owner or core.people.active is not true;
  end if;
  v_new := core.sync_people_from_perms(true);
  v_chg := core.sync_people_changes(true);
  return jsonb_build_object('new_people', v_new, 'changes', v_chg);
end $$;
revoke all on function core.people_housekeeping() from public, anon, authenticated;
grant execute on function core.people_housekeeping() to service_role;

select cron.unschedule('r1-people-from-perms') where exists (select 1 from cron.job where jobname = 'r1-people-from-perms');
select cron.schedule('r1-people-from-perms', '*/5 * * * *', 'select core.people_housekeeping()');
