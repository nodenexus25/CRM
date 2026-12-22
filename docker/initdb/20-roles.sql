-- =============================================================================
-- TalentFlow — database roles for a brand-new local volume (Phase 5, Module 0).
--
--   talentflow_migrator   owns the schema; runs migrations, rls.sql and the seed
--   talentflow_app        API + worker; bound by the tenant_isolation policies
--   talentflow_system     prisma.asSystem() only; sees all tenants through the
--                         explicit system_access policy (no BYPASSRLS)
--
-- `*_test` variants serve the e2e database. Passwords are throwaway local values.
-- Existing volumes are brought up to date by `pnpm db:roles` (prisma/setup-roles.ts).
-- =============================================================================

-- CREATEDB locally only: `prisma migrate dev` needs a shadow database.
CREATE ROLE talentflow_migrator LOGIN NOSUPERUSER NOBYPASSRLS CREATEDB NOCREATEROLE PASSWORD 'talentflow_migrator';
CREATE ROLE talentflow_app      LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD 'talentflow_app';
CREATE ROLE talentflow_system   LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD 'talentflow_system';
CREATE ROLE talentflow_system_test LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD 'talentflow_system_test_pw';
-- The system role is the audited one: Postgres logs every write it makes.
ALTER ROLE talentflow_system SET log_statement = 'mod';
ALTER ROLE talentflow_system_test SET log_statement = 'mod';

ALTER DATABASE talentflow      OWNER TO talentflow_migrator;
ALTER DATABASE talentflow_test OWNER TO talentflow_migrator;

\connect talentflow
CREATE EXTENSION IF NOT EXISTS vector;
ALTER SCHEMA public OWNER TO talentflow_migrator;
GRANT USAGE ON SCHEMA public TO talentflow_app, talentflow_system;
ALTER DEFAULT PRIVILEGES FOR ROLE talentflow_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO talentflow_app, talentflow_system;
ALTER DEFAULT PRIVILEGES FOR ROLE talentflow_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO talentflow_app, talentflow_system;

\connect talentflow_test
CREATE EXTENSION IF NOT EXISTS vector;
ALTER SCHEMA public OWNER TO talentflow_migrator;
GRANT CONNECT ON DATABASE talentflow_test TO talentflow_system_test;
GRANT USAGE ON SCHEMA public TO talentflow_app_test, talentflow_system_test;
ALTER DEFAULT PRIVILEGES FOR ROLE talentflow_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO talentflow_app_test, talentflow_system_test;
ALTER DEFAULT PRIVILEGES FOR ROLE talentflow_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO talentflow_app_test, talentflow_system_test;
