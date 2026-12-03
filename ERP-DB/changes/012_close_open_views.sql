-- ERP-DB change 012 · CLOSE THE OPEN VIEWS AND TABLES (no row security)            written 3 Dec 2026 · run on live: ____
--
-- WHAT IT DOES
--   A read-only check found 26 views/tables that browsers (roles anon, authenticated) can read and that have NO row
--   security. The public key is in every web page, so anyone could read them. This change:
--     1. takes ALL rights on them away from public, anon and authenticated,
--     2. gives flowmerce.my_access back to authenticated only (signed-in Flowmerce users read their own access after
--        login, Flowmerce-Sync/sql/README.md:13 and 11_supabase_auth_invites.sql:133),
--     3. sets security_invoker = true on every one that is a VIEW, so the underlying tables' rules apply,
--     4. makes sure service_role (server keys) keeps select on all of them.
--   Code search on 3 Dec found NO browser page that reads any of these directly (/rest/v1/<name>, .from(), .schema()).
--   Objects that do not exist are skipped, so the file never fails on a missing name.
--
-- UNDO (gives every right and view option back exactly as before; paste and run):
--   select core.e1_undo();      -- uses the copy saved in core.e1_saved_grants by this file
--
-- RUN: test project first. Then live OUTSIDE work hours, with Ravi's yes. Supabase -> SQL editor -> paste all -> Run.
-- The last lines print PASS or FAIL. After running: open the ERP, Sellora and Flowmerce, sign in, check each page loads.

begin;

-- 0 · the list -----------------------------------------------------------------------------------------------------------
create temp table e1_list (obj text primary key, keep_authd boolean not null default false) on commit drop;
insert into e1_list (obj) values
  ('core.access_now'), ('core.archive_status'), ('core.checker_last'), ('core.fb_capture_status'),
  ('core.fb_pushback_status'), ('core.full_check_last'), ('core.skus_with_extras'),
  ('flowmerce.ads_on_low_stock'), ('flowmerce.ads_vs_store_daily'), ('flowmerce.carrier_calls_today'),
  ('flowmerce.carrier_performance'), ('flowmerce.carriers'), ('flowmerce.diagnostics_list'),
  ('flowmerce.diagnostics_summary'), ('flowmerce.events'), ('flowmerce.feed_freshness'), ('flowmerce.my_access'),
  ('flowmerce.shipment_diagnostics'), ('flowmerce.shipment_list'), ('flowmerce.shipping_exceptions'),
  ('flowmerce.shipping_summary'), ('flowmerce.store_overview'), ('flowmerce.sync_runs'), ('flowmerce.tracking_due'),
  ('flowmerce.tracking_scans'), ('sellora.day_totals');
update e1_list set keep_authd = true where obj = 'flowmerce.my_access';

-- 1 · keep a copy of today's rights and view options so the undo is exact -----------------------------------------------
create table if not exists core.e1_saved_grants (
  obj        text    not null,           -- schema.name
  grantee    text    not null,           -- 'public', 'anon', 'authenticated'
  privilege  text    not null,           -- SELECT, INSERT, ...
  saved_at   timestamptz not null default now(),
  primary key (obj, grantee, privilege)
);
create table if not exists core.e1_saved_options (
  obj        text primary key,
  invoker    text,                       -- the old security_invoker value, null = not set
  saved_at   timestamptz not null default now()
);
revoke all on core.e1_saved_grants, core.e1_saved_options from public, anon, authenticated;

insert into core.e1_saved_grants (obj, grantee, privilege)
select l.obj, case when a.grantee = 0 then 'public' else r.rolname end, a.privilege_type
  from e1_list l
  join pg_class c on c.oid = to_regclass(l.obj)
  cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
  left join pg_roles r on r.oid = a.grantee
 where a.grantee = 0 or r.rolname in ('anon', 'authenticated')
on conflict do nothing;                  -- a second run never overwrites the first (true) copy

insert into core.e1_saved_options (obj, invoker)
select l.obj, (select split_part(o, '=', 2) from unnest(c.reloptions) o where o like 'security_invoker=%')
  from e1_list l join pg_class c on c.oid = to_regclass(l.obj)
 where c.relkind = 'v'
on conflict do nothing;

create or replace function core.e1_undo() returns text language plpgsql security definer set search_path = core, public as $$
declare g record; n int := 0;
begin
  for g in select * from core.e1_saved_grants where to_regclass(obj) is not null loop
    execute format('grant %s on %s to %s', g.privilege, g.obj, g.grantee);
    n := n + 1;
  end loop;
  for g in select * from core.e1_saved_options where to_regclass(obj) is not null loop
    if g.invoker is null then execute format('alter view %s reset (security_invoker)', g.obj);
    else execute format('alter view %s set (security_invoker = %s)', g.obj, g.invoker); end if;
  end loop;
  return 'rights given back: ' || n;
end $$;
revoke all on function core.e1_undo() from public, anon, authenticated;

-- 2 · close ---------------------------------------------------------------------------------------------------------------
do $$
declare l record; c record; closed int := 0; missing int := 0;
begin
  for l in select * from e1_list loop
    select cl.oid, cl.relkind into c from pg_class cl where cl.oid = to_regclass(l.obj);
    if c.oid is null then missing := missing + 1; raise notice 'E1: % not found, skipped', l.obj; continue; end if;
    execute format('revoke all on %s from public, anon, authenticated', l.obj);
    if l.keep_authd then execute format('grant select on %s to authenticated', l.obj); end if;
    execute format('grant select on %s to service_role', l.obj);
    if c.relkind = 'v' then execute format('alter view %s set (security_invoker = true)', l.obj); end if;
    closed := closed + 1;
  end loop;
  raise notice 'E1: % closed, % missing', closed, missing;
end $$;

commit;

-- 3 · self-check (reads only) -------------------------------------------------------------------------------------------
with l(obj) as (values
  ('core.access_now'), ('core.archive_status'), ('core.checker_last'), ('core.fb_capture_status'),
  ('core.fb_pushback_status'), ('core.full_check_last'), ('core.skus_with_extras'),
  ('flowmerce.ads_on_low_stock'), ('flowmerce.ads_vs_store_daily'), ('flowmerce.carrier_calls_today'),
  ('flowmerce.carrier_performance'), ('flowmerce.carriers'), ('flowmerce.diagnostics_list'),
  ('flowmerce.diagnostics_summary'), ('flowmerce.events'), ('flowmerce.feed_freshness'), ('flowmerce.my_access'),
  ('flowmerce.shipment_diagnostics'), ('flowmerce.shipment_list'), ('flowmerce.shipping_exceptions'),
  ('flowmerce.shipping_summary'), ('flowmerce.store_overview'), ('flowmerce.sync_runs'), ('flowmerce.tracking_due'),
  ('flowmerce.tracking_scans'), ('sellora.day_totals')),
x as (
  select l.obj, c.relkind,
         has_table_privilege('anon', c.oid, 'select') as anon_read,
         has_table_privilege('authenticated', c.oid, 'select') as authd_read,
         has_table_privilege('service_role', c.oid, 'select') as server_ok,
         coalesce(c.reloptions @> array['security_invoker=true'], false) as invoker
    from l join pg_class c on c.oid = to_regclass(l.obj))
select case
  when not exists (select 1 from x where anon_read)
   and not exists (select 1 from x where authd_read and obj <> 'flowmerce.my_access')
   and not exists (select 1 from x where not server_ok)
   and not exists (select 1 from x where relkind = 'v' and not invoker)
  then 'PASS · ' || (select count(*) from x) || ' of 26 found and closed'
  else 'FAIL · tell Claude (undo: select core.e1_undo();)' end as result;
