-- 014 · PRINTER LEDGER RIGHTS (Supabase / ERP data only).        Prepared 4 Dec 2026.   DATE RUN: 4 Dec 2026, live (project xkpktnsdmpkwaingvdbd), PASS
--
-- WHAT IT DOES
--   Changes core.rt_can_read in exactly two places. core.rt_can_save is NOT touched.
--   a) pt_printerLedger had no branch of its own, so it fell to the catch-all (admin only). It now reads for:
--        admin / owner, or a sign-in holding any of  pled, pledadd, pledfix
--        + FLOW_RIGHTS (flppc fldem flacc flchl flcut flraw flwip) + GD_RIGHTS (gdesk gdled gdledit gdappr)
--      (lists copied from Pricing-App/rules/read-model.js, commit 569fbee0). Printer / vendor logins are refused.
--   b) pt_vendorChallans: every existing allowance stays (flchl, vlog, vord, vpview, and a printer reading its OWN
--      pt_vendorChallans/<its code>). The same 14 rights above are added to the staff read.
--   It does not regenerate the function from database.rules.json (that file is stale). It takes the LIVE definition,
--   inserts two pieces of text, and refuses to run if the result is anything but "live text + those two pieces".
--
-- HOW TO UNDO
--   The live definitions are first copied, exactly, into core.rt_rights_backup (name, def, def_md5).  To go back:
--     do $u$ declare d text; begin
--       select def into d from core.rt_rights_backup where name = 'rt_can_read' order by saved_at limit 1;  -- oldest = before 014
--       execute d; end $u$;
--   (core.rt_can_save is never changed, so only rt_can_read needs restoring.)
--
-- RUN: paste in ERP data -> SQL editor, outside work hours. The last result must say PASS.
-- It checks itself with real accounts (read-only calls) and rolls itself back (raises) if any answer is wrong.

create table if not exists core.rt_rights_backup (
  name text not null, saved_at timestamptz not null default now(), note text, def text not null, def_md5 text not null);

insert into core.rt_rights_backup (name, note, def, def_md5)
select 'rt_can_read', 'before 014 printer ledger', pg_get_functiondef('core.rt_can_read(text,text)'::regprocedure),
       md5(pg_get_functiondef('core.rt_can_read(text,text)'::regprocedure))
where not exists (select 1 from core.rt_rights_backup where name = 'rt_can_read' and note = 'before 014 printer ledger');

insert into core.rt_rights_backup (name, note, def, def_md5)
select 'rt_can_save', 'before 014 printer ledger (unchanged by it)', pg_get_functiondef('core.rt_can_save(text,text,jsonb)'::regprocedure),
       md5(pg_get_functiondef('core.rt_can_save(text,text,jsonb)'::regprocedure))
where not exists (select 1 from core.rt_rights_backup where name = 'rt_can_save' and note like 'before 014%');

do $patch$
declare
  old_def text := pg_get_functiondef('core.rt_can_read(text,text)'::regprocedure);
  save_md5 text := md5(pg_get_functiondef('core.rt_can_save(text,text,jsonb)'::regprocedure));
  new_def text; rights text[] := array['pled','pledadd','pledfix','flppc','fldem','flacc','flchl','flcut','flraw','flwip','gdesk','gdled','gdledit','gdappr'];
  r text; acc text; ins_vc text := ''; ins_pl text; a_vc int; vc text; vc_new text; anchor text; cnt int;
  nl text := E'\r\n';
  base text := 'coalesce((coalesce((not (em is null)), false) and coalesce((not coalesce((vend is not null), false)), false)), false)';
  em1 text; em2 text; em3 text; code1 text; code2 text; path text; ok boolean; nfail int := 0;
begin
  -- (b) text added to the pt_vendorChallans staff read: one more "or" term per right, inside the existing chain
  foreach r in array rights loop
    ins_vc := ins_vc || ' or coalesce(((perm #> array[''t'', ''' || r || ''']::text[]) = ''true''::jsonb), false)';
  end loop;
  a_vc := position('elsif s[1] = ''pt_vendorChallans'' then' in old_def);
  if a_vc = 0 then raise exception 'pt_vendorChallans branch not found'; end if;
  vc := substr(old_def, a_vc, position('elsif s[1] =' in substr(old_def, a_vc + 20)) + 19);
  anchor := '''vpview'']::text[]) = ''true''::jsonb), false)';
  cnt := (length(vc) - length(replace(vc, anchor, ''))) / length(anchor);
  if cnt <> 1 then raise exception 'vpview term not found exactly once in the pt_vendorChallans branch (%)', cnt; end if;
  vc_new := replace(vc, anchor, anchor || ins_vc);

  -- (a) the new pt_printerLedger branch, written like pt_gdTest: base AND (admin OR rights...)
  acc := 'coalesce((coalesce((eml = ''ravi@thefabricrush.com''), false) or coalesce(((perm #> array[''admin'']::text[]) = ''true''::jsonb), false)), false)';
  foreach r in array rights loop
    acc := 'coalesce((' || acc || ' or coalesce(((perm #> array[''t'', ''' || r || ''']::text[]) = ''true''::jsonb), false)), false)';
  end loop;
  ins_pl := 'elsif s[1] = ''pt_printerLedger'' then' || nl || '      if coalesce((' || base || ' and ' || acc || '), false) then return true; end if;' || nl || '    ';
  if position('elsif s[1] = ''pt_printerLedger''' in old_def) > 0 then raise exception 'pt_printerLedger already has a branch'; end if;

  new_def := replace(old_def, vc, ins_pl || vc_new);
  -- PROOF that only those two pieces were added: take them out again and the live text comes back exactly
  if replace(replace(new_def, ins_vc, ''), ins_pl, '') <> old_def then raise exception 'result differs from live text by more than the two pieces — nothing changed'; end if;
  if new_def = old_def then raise exception 'nothing to change'; end if;
  execute new_def;

  -- SELF-CHECK with real accounts (read-only calls of the new function)
  -- staff, not admin, holding fldem
  select replace(e.key, ',', '.') into em1 from jsonb_each(core.rt_value('pt_perms')) e
   where e.value #> '{t,fldem}' = 'true'::jsonb and coalesce(e.value #> '{admin}', 'false'::jsonb) <> 'true'::jsonb limit 1;
  -- staff, not admin, holding none of the 14 rights
  select replace(e.key, ',', '.') into em2 from jsonb_each(core.rt_value('pt_perms')) e
   where coalesce(e.value #> '{admin}', 'false'::jsonb) <> 'true'::jsonb
     and not exists (select 1 from unnest(rights) x where e.value #> array['t', x] = 'true'::jsonb)
     and not exists (select 1 from jsonb_each(core.rt_value('pt_vendorByEmail')) v where v.key = e.key) limit 1;
  -- two printer logins
  select replace(v.key, ',', '.'), v.value ->> 'code' into em3, code1 from jsonb_each(core.rt_value('pt_vendorByEmail')) v order by v.key limit 1;
  select v.value ->> 'code' into code2 from jsonb_each(core.rt_value('pt_vendorByEmail')) v where v.value ->> 'code' <> code1 limit 1;

  for path, em3, ok in
    select * from (values
      ('pt_printerLedger', 'ravi@thefabricrush.com', true),
      ('pt_printerLedger', coalesce(em1, 'none@none'), em1 is not null),
      ('pt_vendorChallans', coalesce(em1, 'none@none'), em1 is not null),
      ('pt_printerLedger', coalesce(em2, 'none@none'), false),
      ('pt_printerLedger', 'nobody@example.com', false),
      ('pt_vendorChallans', 'nobody@example.com', false)
    ) t(p, e, w)
  loop
    if core.rt_can_read(em3, path) is distinct from ok then nfail := nfail + 1; raise notice 'WRONG: % reading % expected %', em3, path, ok; end if;
  end loop;
  -- printers: refused the ledger, still read only their own branch of the challans
  select replace(v.key, ',', '.') into em3 from jsonb_each(core.rt_value('pt_vendorByEmail')) v where v.value ->> 'code' = code1 limit 1;
  if core.rt_can_read(em3, 'pt_printerLedger') then nfail := nfail + 1; raise notice 'WRONG: printer reads ledger'; end if;
  if core.rt_can_read(em3, 'pt_printerLedger/anything') then nfail := nfail + 1; raise notice 'WRONG: printer reads ledger child'; end if;
  if not core.rt_can_read(em3, 'pt_vendorChallans/' || code1) then nfail := nfail + 1; raise notice 'WRONG: printer cannot read its own challans'; end if;
  if code2 is not null and core.rt_can_read(em3, 'pt_vendorChallans/' || code2) then nfail := nfail + 1; raise notice 'WRONG: printer reads another printer'; end if;
  if core.rt_can_read(em3, 'pt_vendorChallans') then nfail := nfail + 1; raise notice 'WRONG: printer reads all challans'; end if;
  -- rt_can_save untouched
  if md5(pg_get_functiondef('core.rt_can_save(text,text,jsonb)'::regprocedure)) <> save_md5 then nfail := nfail + 1; raise notice 'WRONG: rt_can_save changed'; end if;

  if nfail > 0 then raise exception '014 self-check FAILED (% wrong) — rolled back, nothing changed', nfail; end if;
  raise notice '014 applied. fldem staff tested: %, no-rights staff tested: %, printer tested: %', em1, em2, em3;
end $patch$;

select 'PASS — rt_can_read changed in two branches only; backup in core.rt_rights_backup' as result;
