import type {
  ActivityQuery,
  ApplicationQuery,
  BoardQuery,
  BulkOperationQuery,
  CandidateListQuery,
  CandidateQuery,
  ClientQuery,
  DealQuery,
  DuplicateCheckRequest,
  EmailMessageQuery,
  EmailTemplateQuery,
  ImportJobQuery,
  InterviewCalendarQuery,
  InterviewQuery,
  JobQuery,
  NoteQuery,
  NotificationQuery,
  OfferQuery,
  PlacementQuery,
  RejectionReasonQuery,
  ResumeQuery,
  RoleQuery,
  SavedViewQuery,
  SubmissionQuery,
  TaskQuery,
  UserQuery,
} from '@talentflow/types';

/**
 * Centralised cache keys.
 *
 * Every key is a plain array so it can be serialised into the devtools, and
 * every list key is namespaced by its query object so changing a filter or page
 * produces a distinct cache entry instead of clobbering another view.
 */
export const queryKeys = {
  session: ['session'] as const,

  notifications: {
    all: ['notifications'] as const,
    summary: ['notifications', 'summary'] as const,
    list: (query: Partial<NotificationQuery>) => ['notifications', 'list', query] as const,
  },

  users: {
    all: ['users'] as const,
    list: (query: Partial<UserQuery>) => ['users', 'list', query] as const,
    detail: (id: string) => ['users', 'detail', id] as const,
    permissions: (id: string) => ['users', 'permissions', id] as const,
  },

  roles: {
    all: ['roles'] as const,
    list: (query: Partial<RoleQuery>) => ['roles', 'list', query] as const,
    detail: (id: string) => ['roles', 'detail', id] as const,
    catalogue: ['roles', 'catalogue'] as const,
  },

  teams: {
    all: ['teams'] as const,
    list: ['teams', 'list'] as const,
  },

  workspace: {
    detail: ['workspace', 'detail'] as const,
  },

  ai: {
    all: ['ai'] as const,
    status: ['ai', 'status'] as const,
    requests: (feature: string) => ['ai', 'requests', feature] as const,
    candidateSummary: (id: string) => ['ai', 'candidate-summary', id] as const,
  },

  careers: {
    all: ['careers'] as const,
    settings: ['careers', 'settings'] as const,
    publishing: (jobId: string) => ['careers', 'publishing', jobId] as const,
  },

  portal: {
    candidate: (candidateId: string) => ['portal', 'candidate', candidateId] as const,
    client: (clientId: string) => ['portal', 'client', clientId] as const,
    clientFeedback: (clientId: string) => ['portal', 'client-feedback', clientId] as const,
  },
  integrations: {
    all: ['integrations'] as const,
    overview: ['integrations', 'overview'] as const,
  },
  openApi: {
    all: ['open-api'] as const,
    keys: (all: boolean) => ['open-api', 'keys', all] as const,
    webhooks: ['open-api', 'webhooks'] as const,
    deliveries: (endpointId: string) => ['open-api', 'deliveries', endpointId] as const,
  },

  matching: {
    all: ['matching'] as const,
    job: (id: string) => ['matching', 'job', id] as const,
    candidate: (id: string) => ['matching', 'candidate', id] as const,
    search: (q: string) => ['matching', 'search', q] as const,
    coverage: ['matching', 'coverage'] as const,
  },

  pipeline: {
    all: ['pipeline'] as const,
    stages: ['pipeline', 'stages'] as const,
    /** A single job's own stage set — keyed by job so each editor caches apart. */
    jobStages: (jobId: string) => ['pipeline', 'job', jobId] as const,
    rejectionReasons: (query: Partial<RejectionReasonQuery>) =>
      ['pipeline', 'rejection-reasons', query] as const,
  },

  search: {
    all: ['search'] as const,
    global: (term: string) => ['search', 'global', term] as const,
  },

  jobs: {
    all: ['jobs'] as const,
    list: (query: Partial<JobQuery>) => ['jobs', 'list', query] as const,
    detail: (id: string) => ['jobs', 'detail', id] as const,
    stats: (id: string) => ['jobs', 'stats', id] as const,
    pipeline: (id: string) => ['jobs', 'pipeline', id] as const,
  },

  clients: {
    all: ['clients'] as const,
    list: (query: Partial<ClientQuery>) => ['clients', 'list', query] as const,
    detail: (id: string) => ['clients', 'detail', id] as const,
    contacts: (clientId: string) => ['clients', 'contacts', clientId] as const,
    stats: ['clients', 'stats'] as const,
  },

  applications: {
    all: ['applications'] as const,
    list: (query: Partial<ApplicationQuery>) => ['applications', 'list', query] as const,
    board: (jobId: string, query: Partial<BoardQuery>) =>
      ['applications', 'board', jobId, query] as const,
    detail: (id: string) => ['applications', 'detail', id] as const,
  },

  submissions: {
    all: ['submissions'] as const,
    list: (query: Partial<SubmissionQuery>) => ['submissions', 'list', query] as const,
    /** A submission is addressed by its application id. */
    detail: (applicationId: string) => ['submissions', 'detail', applicationId] as const,
  },

  interviews: {
    all: ['interviews'] as const,
    list: (query: Partial<InterviewQuery>) => ['interviews', 'list', query] as const,
    detail: (id: string) => ['interviews', 'detail', id] as const,
    calendar: (query: Partial<InterviewCalendarQuery>) => ['interviews', 'calendar', query] as const,
  },

  offers: {
    all: ['offers'] as const,
    list: (query: Partial<OfferQuery>) => ['offers', 'list', query] as const,
    detail: (id: string) => ['offers', 'detail', id] as const,
  },

  placements: {
    all: ['placements'] as const,
    list: (query: Partial<PlacementQuery>) => ['placements', 'list', query] as const,
    stats: (query: Partial<PlacementQuery>) => ['placements', 'stats', query] as const,
    detail: (id: string) => ['placements', 'detail', id] as const,
    commissions: (id: string) => ['placements', 'commissions', id] as const,
  },

  deals: {
    all: ['deals'] as const,
    list: (query: Partial<DealQuery>) => ['deals', 'list', query] as const,
    summary: (query: Partial<DealQuery>) => ['deals', 'summary', query] as const,
  },

  entitlements: {
    all: ['entitlements'] as const,
    view: () => ['entitlements', 'view'] as const,
    history: (key: string, months: number) => ['entitlements', 'history', key, months] as const,
    plans: (currency?: string) => ['plans', currency ?? 'all'] as const,
  },
  billing: {
    all: ['billing'] as const,
    summary: () => ['billing', 'summary'] as const,
    invoices: () => ['billing', 'invoices'] as const,
    fakeSession: (sessionId: string) => ['billing', 'fake-session', sessionId] as const,
  },

  exchangeRates: {
    all: ['exchange-rates'] as const,
    list: (query: Record<string, unknown>) => ['exchange-rates', 'list', query] as const,
  },

  emailOptOuts: {
    all: ['email-opt-outs'] as const,
    list: (query: Record<string, unknown>) => ['email-opt-outs', 'list', query] as const,
  },

  dashboards: {
    all: ['dashboards'] as const,
    list: ['dashboards', 'list'] as const,
    home: ['dashboards', 'home'] as const,
    detail: (id: string) => ['dashboards', 'detail', id] as const,
  },

  metrics: {
    all: ['metrics'] as const,
    catalogue: ['metrics', 'catalogue'] as const,
    query: (query: Record<string, unknown>) => ['metrics', 'query', query] as const,
    records: (metricId: string, query: Record<string, unknown>) =>
      ['metrics', 'records', metricId, query] as const,
  },

  goals: {
    all: ['goals'] as const,
    list: (query: Record<string, unknown>) => ['goals', 'list', query] as const,
    metrics: ['goals', 'metrics'] as const,
  },

  savedReports: {
    all: ['saved-reports'] as const,
    list: ['saved-reports', 'list'] as const,
    detail: (id: string) => ['saved-reports', 'detail', id] as const,
    run: (id: string) => ['saved-reports', 'run', id] as const,
  },

  builder: {
    catalogue: ['report-builder', 'catalogue'] as const,
  },

  admin: {
    deadLetters: (status: string, page: number) => ['admin', 'dead-letters', status, page] as const,
    deadLettersAll: ['admin', 'dead-letters'] as const,
    metrics: ['admin', 'metrics'] as const,
    tenants: (params: Record<string, unknown>) => ['admin', 'tenants', params] as const,
    tenantsAll: ['admin', 'tenants'] as const,
    tenant: (id: string) => ['admin', 'tenant', id] as const,
    flags: ['admin', 'flags'] as const,
    queues: ['admin', 'queues'] as const,
    queueJobs: (name: string, state: string) => ['admin', 'queues', name, state] as const,
    webhooks: (params: Record<string, unknown>) => ['admin', 'webhooks', params] as const,
    drift: (open: boolean) => ['admin', 'drift', open] as const,
    deliverability: (days: number) => ['admin', 'deliverability', days] as const,
    maintenance: ['admin', 'maintenance'] as const,
    announcements: ['admin', 'announcements'] as const,
    audit: (params: Record<string, unknown>) => ['admin', 'audit', params] as const,
    leads: (params: Record<string, unknown>) => ['admin', 'leads', params] as const,
    leadsAll: ['admin', 'leads'] as const,
    supportTickets: (params: Record<string, unknown>) => ['admin', 'support', 'list', params] as const,
    supportTicket: (id: string) => ['admin', 'support', 'detail', id] as const,
    supportAll: ['admin', 'support'] as const,
    emails: ['admin', 'emails'] as const,
    email: (template: string) => ['admin', 'emails', template] as const,
  },

  platform: {
    status: ['platform', 'status'] as const,
    features: ['platform', 'features'] as const,
    announcements: ['platform', 'announcements'] as const,
  },

  exports: {
    all: ['exports'] as const,
    list: ['exports', 'list'] as const,
  },

  reportSchedules: {
    all: ['report-schedules'] as const,
    list: ['report-schedules', 'list'] as const,
    deliveries: (id: string) => ['report-schedules', 'deliveries', id] as const,
  },

  reports: {
    all: ['reports'] as const,
    list: ['reports', 'list'] as const,
    run: (key: string, query: Record<string, unknown>) => ['reports', 'run', key, query] as const,
  },

  candidates: {
    all: ['candidates'] as const,
    list: (query: Partial<CandidateQuery>) => ['candidates', 'list', query] as const,
    detail: (id: string) => ['candidates', 'detail', id] as const,
    duplicates: (query: Partial<DuplicateCheckRequest>) => ['candidates', 'duplicates', query] as const,
  },

  resumes: {
    all: ['resumes'] as const,
    list: (query: Partial<ResumeQuery>) => ['resumes', 'list', query] as const,
    detail: (id: string) => ['resumes', 'detail', id] as const,
  },

  candidateLists: {
    all: ['candidate-lists'] as const,
    list: (query: Partial<CandidateListQuery>) => ['candidate-lists', 'list', query] as const,
    detail: (id: string) => ['candidate-lists', 'detail', id] as const,
  },

  bulkOperations: {
    all: ['bulk-operations'] as const,
    list: (query: Partial<BulkOperationQuery>) => ['bulk-operations', 'list', query] as const,
    detail: (id: string) => ['bulk-operations', 'detail', id] as const,
  },

  imports: {
    all: ['imports'] as const,
    list: (query: Partial<ImportJobQuery>) => ['imports', 'list', query] as const,
    detail: (id: string) => ['imports', 'detail', id] as const,
    templates: (entity?: string) => ['imports', 'templates', entity ?? 'all'] as const,
  },

  savedViews: {
    all: ['saved-views'] as const,
    list: (query: Partial<SavedViewQuery>) => ['saved-views', 'list', query] as const,
  },

  activities: {
    all: ['activities'] as const,
    list: (query: Partial<ActivityQuery>) => ['activities', 'list', query] as const,
  },

  tasks: {
    all: ['tasks'] as const,
    list: (query: Partial<TaskQuery>) => ['tasks', 'list', query] as const,
    myDay: ['tasks', 'my-day'] as const,
  },

  notes: {
    all: ['notes'] as const,
    list: (query: Partial<NoteQuery>) => ['notes', 'list', query] as const,
  },

  emailTemplates: {
    all: ['email-templates'] as const,
    list: (query: Partial<EmailTemplateQuery>) => ['email-templates', 'list', query] as const,
  },

  emailMessages: {
    all: ['email-messages'] as const,
    list: (query: Partial<EmailMessageQuery>) => ['email-messages', 'list', query] as const,
    detail: (id: string) => ['email-messages', 'detail', id] as const,
  },

  onboarding: {
    all: ['onboarding'] as const,
    state: ['onboarding', 'state'] as const,
    uiState: ['onboarding', 'ui-state'] as const,
  },

  support: {
    all: ['support'] as const,
    tickets: ['support', 'tickets'] as const,
    ticket: (id: string) => ['support', 'tickets', id] as const,
  },
  security: {
    all: ['security'] as const,
    twoFactor: ['security', '2fa'] as const,
    sessions: ['security', 'sessions'] as const,
    trustedDevices: ['security', 'trusted-devices'] as const,
    policy: ['security', 'policy'] as const,
  },
  compliance: {
    all: ['compliance'] as const,
    exports: ['compliance', 'exports'] as const,
    erasures: ['compliance', 'erasures'] as const,
    deletion: ['compliance', 'deletion'] as const,
  },
} as const;
