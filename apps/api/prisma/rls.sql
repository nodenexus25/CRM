-- =============================================================================
-- TalentFlow — Row Level Security (layer 3 of tenant isolation)
--
-- Kept as a single `DO` block on purpose: Prisma's `$executeRawUnsafe` sends the
-- statement through the extended query protocol, which accepts exactly one
-- statement, so a multi-statement script would not run.
--
-- Tokens substituted by `prisma/apply-rls.ts` before execution:
--   __APP_ROLE__       the runtime role of the API and worker (`talentflow_app`)
--   __SYSTEM_ROLE__    the role behind `prisma.asSystem()` (`talentflow_system`)
--   __FORCE_CLAUSE__   `FORCE` or `NO FORCE`
--
-- Two permissive policies per tenant table (Postgres ORs permissive policies):
--   tenant_isolation  every role: `"tenantId" = current_setting('app.tenant_id', true)`.
--                     `current_setting(..., true)` is NULL when the GUC is unset and a
--                     NULL comparison never matches, so the policy fails *closed*.
--   system_access     only __SYSTEM_ROLE__: every row. This replaces BYPASSRLS, which
--                     managed Postgres restricts, with something visible in this file.
--
-- Roles are created by `prisma/setup-roles.ts` (it needs CREATEROLE); this script
-- only references them and fails loudly if they are missing.
-- =============================================================================

DO $talentflow_rls$
DECLARE
  target          text;
  app_role        text := '__APP_ROLE__';
  system_role     text := '__SYSTEM_ROLE__';
  tenant_tables   text[] := ARRAY[
    'subscriptions', 'invoices',
    'users', 'roles', 'role_permissions', 'user_roles', 'teams', 'team_members',
    'refresh_tokens', 'auth_tokens',
    'clients', 'client_contacts',
    'skills', 'jobs', 'job_pipeline_stages', 'job_assignments', 'job_skills',
    'candidates', 'candidate_resumes', 'candidate_emails', 'candidate_phones',
    'candidate_experiences', 'candidate_educations',
    'candidate_skills', 'candidate_certifications', 'candidate_languages',
    'candidate_lists', 'candidate_list_members',
    'rejection_reasons', 'tenant_sequences',
    'applications', 'stage_history', 'interviews', 'interview_interviewers',
    'offers', 'placements', 'commission_splits',
    'activities', 'tasks', 'notes', 'attachments', 'tags', 'tag_links',
    'email_templates', 'email_messages', 'notifications',
    'custom_fields', 'custom_field_values', 'saved_searches', 'import_jobs',
    'import_templates', 'bulk_operations',
    'deals', 'exchange_rates', 'email_opt_outs', 'metric_daily', 'metric_rollup_state',
    'dashboards', 'dashboard_role_defaults', 'goals', 'saved_reports',
    'export_jobs', 'report_schedules', 'report_deliveries',
    -- Phase 5: entitlements & usage
    'tenant_entitlement_overrides', 'tenant_add_ons', 'usage_events', 'usage_counters', 'usage_alerts',
    -- Phase 5: billing
    'billing_details', 'coupon_redemptions', 'cancellation_feedback',
    -- Phase 5: onboarding & support
    'sample_records', 'support_tickets', 'support_ticket_messages',
    -- Phase 5: account security & compliance
    'user_two_factors', 'trusted_devices', 'tenant_security_policies', 'data_export_jobs',
    'erasure_records', 'tenant_deletion_requests',
    -- Phase 6: AI & integrations
    'ai_requests', 'match_runs', 'ai_summaries', 'careers_settings', 'job_postings',
    'api_keys', 'webhook_endpoints', 'webhook_deliveries', 'mailbox_connections', 'calendar_event_links',
    'portal_access_tokens', 'client_feedback',
    'audit_logs', 'candidate_embeddings'
  ];
  policy_predicate text := '"tenantId" IS NOT NULL AND "tenantId" = current_setting(''app.tenant_id'', true)';
  enabled_count   int := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app_role) THEN
    RAISE EXCEPTION 'RLS: role % does not exist — run `pnpm db:roles` first', app_role;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = system_role) THEN
    RAISE EXCEPTION 'RLS: role % does not exist — run `pnpm db:roles` first', system_role;
  END IF;

  FOREACH target IN ARRAY tenant_tables LOOP
    IF to_regclass(format('public.%I', target)) IS NULL THEN
      RAISE EXCEPTION 'RLS: table public.% does not exist — run `prisma migrate deploy` first', target;
    END IF;

    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', target);
    EXECUTE format('ALTER TABLE public.%I __FORCE_CLAUSE__ ROW LEVEL SECURITY', target);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', target);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON public.%I USING (%s) WITH CHECK (%s)',
      target, policy_predicate, policy_predicate
    );
    EXECUTE format('DROP POLICY IF EXISTS system_access ON public.%I', target);
    EXECUTE format(
      'CREATE POLICY system_access ON public.%I TO %I USING (true) WITH CHECK (true)',
      target, system_role
    );

    enabled_count := enabled_count + 1;
  END LOOP;

  RAISE NOTICE 'RLS applied to % tenant-owned tables', enabled_count;

  -- DML only for both runtime roles (the owner runs this script, so it may grant).
  -- `setup-roles.ts` also sets default privileges for tables created later.
  EXECUTE format('GRANT USAGE ON SCHEMA public TO %I, %I', app_role, system_role);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO %I, %I', app_role, system_role);
  EXECUTE format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO %I, %I', app_role, system_role);
END
$talentflow_rls$;
