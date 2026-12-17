-- Run AFTER 03_table_auth.sql. Creates the first person who can add everyone else. Edit the three values first.
-- Use a TEMPORARY password of your own (10+ characters): Flowdesk makes you change it at the first login.
-- Do not send the password in chat or email; the SQL editor history keeps what you type here, so it is temporary on purpose.

with u as (
  insert into flowdesk.users (email, name, password_hash)
  values (lower('PUT-YOUR-EMAIL-HERE'), 'PUT-YOUR-FULL-NAME-HERE',
          extensions.crypt('PUT-A-TEMPORARY-PASSWORD-HERE', extensions.gen_salt('bf', 10)))
  returning id
)
insert into flowdesk.access (user_id, workspace_id, role)
select u.id, w.id, 'admin' from u cross join flowdesk.workspaces w;

select u.email, u.name, a.workspace_id, a.role
  from flowdesk.users u join flowdesk.access a on a.user_id = u.id
 order by a.workspace_id;
