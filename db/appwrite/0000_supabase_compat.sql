-- Appwrite Postgres only (applied by `npm run db:migrate`, never in Supabase).
-- Lets supabase/migrations/0001–0007 run unchanged on plain Postgres:
--   * 0001 and 0007 create policies that call Supabase's auth.jwt(). Here it returns an empty object, so
--     `auth.jwt() ->> 'org_id'` is null and those policies match nothing. 0008 drops them and this shim.
--   * 0004 and 0005 run `revoke ... from anon, authenticated`. Those Supabase roles are created here as
--     NOLOGIN roles with no privileges, so the revokes succeed and change nothing.

create schema if not exists auth;
create or replace function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;

do $$
begin
  if not exists (select from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
end
$$;
