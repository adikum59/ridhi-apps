-- Run once in the Supabase SQL editor (Ridhi Apps) AFTER 03_table_auth.sql, if you ran the first version of 03.
-- Fix: the 5-wrong-tries lockout never worked, because the error raised after recording a wrong try rolled the record back.
-- Now a wrong login RETURNS {"error": "..."} so the try is kept. Grants stay as they are (create or replace keeps them).
-- (03_table_auth.sql in this folder already has this fix, so a fresh install does not need this file.)

create or replace function flowdesk.login(p_email text, p_password text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare u flowdesk.users; tok text; fails int; ok boolean := false;
begin
  p_email := lower(trim(coalesce(p_email, '')));
  delete from flowdesk.login_attempts where at < now() - interval '1 day';
  select count(*) into fails from flowdesk.login_attempts
   where lower(email) = p_email and at > now() - interval '15 minutes';
  if fails >= 5 then return jsonb_build_object('error', 'Too many wrong tries. Try again in 15 minutes.'); end if;

  select * into u from flowdesk.users where lower(email) = p_email and active;
  if found then
    ok := (u.password_hash = extensions.crypt(coalesce(p_password, ''), u.password_hash));
  else
    perform extensions.crypt(coalesce(p_password, ''), extensions.gen_salt('bf', 10));
  end if;

  if not ok then
    insert into flowdesk.login_attempts (email) values (p_email);
    return jsonb_build_object('error', 'Wrong email or password.');
  end if;

  delete from flowdesk.login_attempts where lower(email) = p_email;
  delete from flowdesk.sessions where user_id = u.id and expires_at < now();
  tok := encode(extensions.gen_random_bytes(32), 'hex');
  insert into flowdesk.sessions (token_hash, user_id, expires_at)
    values (extensions.digest(tok, 'sha256'), u.id, now() + interval '14 days');
  update flowdesk.users set last_login_at = now() where id = u.id;
  return jsonb_build_object('token', tok, 'name', u.name, 'email', u.email, 'must_change', u.must_change,
                            'workspaces', flowdesk._workspaces(u.id));
end $$;
