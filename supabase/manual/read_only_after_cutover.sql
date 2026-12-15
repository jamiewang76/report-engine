-- Supabase only, applied by hand 2026-12-15. Kept OUT of supabase/migrations: npm run db:migrate applies that folder to Appwrite too.
-- A9 cutover to Appwrite (2026-12-15): make the Supabase project read-only. Nothing is deleted.
-- Every app role (anon, authenticated, service_role) keeps SELECT and loses INSERT/UPDATE/DELETE/TRUNCATE,
-- on every table, now and for tables created later. Run by hand in the Supabase SQL editor.
-- Undo: see the block at the end.

begin;

revoke insert, update, delete, truncate on all tables in schema public from anon, authenticated, service_role;
revoke usage, update on all sequences in schema public from anon, authenticated, service_role;

alter default privileges in schema public revoke insert, update, delete, truncate on tables from anon, authenticated, service_role;

comment on schema public is 'READ-ONLY since 2026-12-15: Report Engine moved to Appwrite (prototype.measuresquare.com/report-engine).';

commit;

-- Check (expect no rows): any write privilege left for an app role?
-- select grantee, table_name, privilege_type
-- from information_schema.role_table_grants
-- where table_schema = 'public' and grantee in ('anon','authenticated','service_role')
--   and privilege_type in ('INSERT','UPDATE','DELETE','TRUNCATE');

-- UNDO (only if we roll back to Vercel):
-- begin;
-- grant insert, update, delete on all tables in schema public to service_role;
-- grant usage, update on all sequences in schema public to service_role;
-- alter default privileges in schema public grant insert, update, delete on tables to service_role;
-- comment on schema public is null;
-- commit;
