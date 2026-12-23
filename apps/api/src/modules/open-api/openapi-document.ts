import {
  API_SCOPE_LABELS,
  API_SCOPES,
  WEBHOOK_DELIVERY_HEADER,
  WEBHOOK_EVENT_HEADER,
  WEBHOOK_EVENTS,
  WEBHOOK_SIGNATURE_HEADER,
  WEBHOOK_TOLERANCE_SECONDS,
} from '@talentflow/types';

/**
 * The public API's OpenAPI 3.1 description (Phase 6 / Module 4), written by
 * hand so it documents only the public surface and the public shapes. Served
 * unauthenticated at `GET /api/v1/open/openapi.json`; `open-api.spec.ts`
 * checks that every route of `OpenApiController` appears here.
 */

type Schema = Record<string, unknown>;

const str = (extra: Schema = {}): Schema => ({ type: 'string', ...extra });
const nullable = (schema: Schema): Schema => ({ ...schema, type: [schema.type as string, 'null'] });
const nstr = (extra: Schema = {}): Schema => nullable(str(extra));
const int = (extra: Schema = {}): Schema => ({ type: 'integer', ...extra });
const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });
const obj = (properties: Record<string, Schema>, required: string[] = Object.keys(properties)): Schema => ({
  type: 'object',
  properties,
  required,
});
const dateTime = str({ format: 'date-time' });
const nDateTime = nstr({ format: 'date-time' });
const personRef = nullable(obj({ id: str(), name: str() }));

const schemas: Record<string, Schema> = {
  Error: obj({
    error: obj({ code: str(), message: str(), details: {}, requestId: str() }, ['code', 'message']),
  }),
  PaginationMeta: obj({
    page: int(),
    pageSize: int(),
    total: int(),
    pageCount: int(),
    hasNext: { type: 'boolean' },
    hasPrevious: { type: 'boolean' },
  }),
  User: obj({
    id: str(),
    name: str(),
    email: str({ format: 'email' }),
    workspace: obj({ id: str() }),
    scopes: { type: 'array', items: str({ enum: [...API_SCOPES] }) },
    appUrl: str({ format: 'uri', description: 'The web app, for links to records' }),
  }),
  Candidate: obj({
    id: str(),
    firstName: str(),
    lastName: str(),
    email: nstr({ description: "Null unless the key's owner may see contact details." }),
    phone: nstr(),
    currentTitle: nstr(),
    currentCompany: nstr(),
    location: nstr(),
    totalExperienceMonths: nullable(int()),
    status: str(),
    source: str(),
    tags: { type: 'array', items: str() },
    skills: { type: 'array', items: str() },
    owner: personRef,
    createdAt: dateTime,
    updatedAt: dateTime,
  }),
  CandidateDetail: {
    allOf: [
      ref('Candidate'),
      obj({
        headline: nstr(),
        summary: nstr(),
        locationCity: nstr(),
        locationState: nstr(),
        locationCountry: nstr(),
        sourceDetail: nstr(),
        links: obj({ linkedin: nstr(), github: nstr(), portfolio: nstr(), website: nstr() }),
      }),
    ],
  },
  CandidateInput: obj(
    {
      firstName: str({ maxLength: 80 }),
      lastName: str({ maxLength: 80 }),
      email: nstr({ format: 'email' }),
      phone: nstr(),
      headline: nstr({ maxLength: 200 }),
      summary: nstr({ maxLength: 8000 }),
      currentTitle: nstr({ maxLength: 160 }),
      currentCompany: nstr({ maxLength: 160 }),
      locationCity: nstr(),
      locationState: nstr(),
      locationCountry: nstr(),
      totalExperienceMonths: nullable(int({ minimum: 0 })),
      linkedinUrl: nstr({ format: 'uri' }),
      githubUrl: nstr({ format: 'uri' }),
      portfolioUrl: nstr({ format: 'uri' }),
      websiteUrl: nstr({ format: 'uri' }),
      source: str({ description: 'LINKEDIN, INDEED, JOB_BOARD, REFERRAL, WEBSITE, AGENCY, CAMPUS, MANUAL, IMPORT or OTHER.' }),
      sourceDetail: nstr({ maxLength: 160 }),
      tags: { type: 'array', items: str({ maxLength: 60 }), maxItems: 50 },
      allowDuplicate: { type: 'boolean', description: 'Create even when the email, phone or LinkedIn URL matches a candidate.' },
    },
    ['firstName', 'lastName'],
  ),
  Job: obj({
    id: str(),
    referenceCode: str(),
    title: str(),
    status: str(),
    priority: str(),
    jobType: str(),
    remoteType: str(),
    client: nullable(obj({ id: str(), name: str() })),
    location: nstr(),
    openings: int(),
    filled: int(),
    skills: { type: 'array', items: obj({ name: str(), required: { type: 'boolean' } }) },
    owner: personRef,
    openedAt: nDateTime,
    closedAt: nDateTime,
    createdAt: dateTime,
    updatedAt: dateTime,
  }),
  JobDetail: {
    allOf: [
      ref('Job'),
      obj({
        description: nstr(),
        requirements: nstr(),
        responsibilities: nstr(),
        locationCity: nstr(),
        locationState: nstr(),
        locationCountry: nstr(),
        stages: { type: 'array', items: obj({ id: str(), name: str(), category: str(), order: { type: 'number' } }) },
      }),
    ],
  },
  Application: obj({
    id: str(),
    job: obj({ id: str(), title: str() }),
    candidate: obj({ id: str(), name: str() }),
    stage: obj({ id: str(), name: str(), category: str() }),
    status: str(),
    appliedAt: dateTime,
    stageEnteredAt: dateTime,
  }),
  Client: obj({
    id: str(),
    name: str(),
    status: str(),
    industry: nstr(),
    website: nstr(),
    city: nstr(),
    country: nstr(),
    openJobs: int(),
    createdAt: dateTime,
    updatedAt: dateTime,
  }),
  WebhookPayload: obj({
    id: str({ description: `Delivery id, also sent as ${WEBHOOK_DELIVERY_HEADER}. Use it to ignore repeats.` }),
    event: str({ enum: [...WEBHOOK_EVENTS, 'ping'] }),
    createdAt: dateTime,
    workspace: obj({ id: str() }),
    data: { type: 'object', description: 'Ids and a few non-sensitive fields; fetch the record through the API for more.' },
  }),
};

const errors = {
  '401': { description: 'Missing, invalid, revoked or expired API key.', content: { 'application/json': { schema: ref('Error') } } },
  '402': { description: "The workspace's plan does not include (more) API calls.", content: { 'application/json': { schema: ref('Error') } } },
  '403': { description: "The key's scopes, or its owner's role, do not allow this.", content: { 'application/json': { schema: ref('Error') } } },
  '429': { description: 'Rate limit reached. See Retry-After.', content: { 'application/json': { schema: ref('Error') } } },
};

const ok = (schema: Schema, description = 'OK'): Schema => ({
  description,
  content: { 'application/json': { schema: obj({ data: schema }) } },
});
const list = (item: string): Schema => ({
  description: 'OK',
  content: { 'application/json': { schema: obj({ data: { type: 'array', items: ref(item) }, meta: ref('PaginationMeta') }) } },
});
const query = (name: string, schema: Schema, description?: string): Schema => ({ name, in: 'query', required: false, schema, description });
const pageParams = [query('page', int({ minimum: 1, default: 1 })), query('pageSize', int({ minimum: 1, maximum: 100, default: 25 }))];
const idParam = { name: 'id', in: 'path', required: true, schema: str() };
const body = (schema: Schema): Schema => ({ required: true, content: { 'application/json': { schema } } });

function op(scope: string, summary: string, extra: Schema): Schema {
  return { summary, description: `Scope: \`${scope}\`.`, security: [{ apiKey: [] }], ...extra, responses: { ...(extra.responses as object), ...errors } };
}

export function buildOpenApiDocument(serverUrl: string): Schema {
  return {
    openapi: '3.1.0',
    info: {
      title: 'TalentFlow API',
      version: '1.0.0',
      description: [
        'The TalentFlow public REST API. Create a personal API key in **Settings → API & webhooks** and send it as',
        '`Authorization: Bearer tf_live_…` (or `X-Api-Key`). A key acts as you, limited to the scopes you gave it.',
        '',
        `Scopes: ${API_SCOPES.map((scope) => `\`${scope}\` (${API_SCOPE_LABELS[scope].label.toLowerCase()})`).join(', ')}.`,
        '',
        'Responses wrap the result in `data`; lists add `meta`. Every response carries `X-RateLimit-Limit`,',
        '`X-RateLimit-Remaining` and `X-RateLimit-Reset`. Calls count towards the plan\'s monthly API calls.',
        '',
        `**Webhooks** POST a \`WebhookPayload\` with headers \`${WEBHOOK_EVENT_HEADER}\`, \`${WEBHOOK_DELIVERY_HEADER}\` and`,
        `\`${WEBHOOK_SIGNATURE_HEADER}: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>" with the endpoint secret>\`.`,
        `Reject signatures older than ${WEBHOOK_TOLERANCE_SECONDS} seconds. Answer 2xx within 10 seconds; anything else is retried`,
        'with backoff for about two hours.',
      ].join('\n'),
    },
    servers: [{ url: serverUrl }],
    components: {
      securitySchemes: {
        apiKey: { type: 'http', scheme: 'bearer', bearerFormat: 'tf_live_…' },
      },
      schemas,
    },
    paths: {
      '/me': { get: op('any', 'The user and workspace this key acts for', { responses: { '200': ok(ref('User')) } }) },
      '/candidates': {
        get: op('candidates:read', 'List candidates', {
          parameters: [...pageParams, query('q', str(), 'Search text'), query('status', str()), query('jobId', str(), 'Only candidates in this job')],
          responses: { '200': list('Candidate') },
        }),
        post: op('candidates:write', 'Create a candidate', {
          requestBody: body(ref('CandidateInput')),
          responses: { '201': ok(ref('CandidateDetail'), 'Created'), '409': { description: 'A candidate with the same email, phone or LinkedIn URL exists.' } },
        }),
      },
      '/candidates/duplicates': {
        post: op('candidates:read', 'Check for likely duplicates before creating a candidate', {
          requestBody: body(obj({ email: nstr(), phone: nstr(), linkedinUrl: nstr(), firstName: str(), lastName: str(), currentCompany: str() }, [])),
          responses: {
            '200': ok({
              type: 'array',
              items: obj({ id: str(), name: str(), currentCompany: nstr(), matchType: str({ enum: ['EMAIL', 'PHONE', 'LINKEDIN', 'FUZZY'] }), score: { type: 'number' } }, ['id', 'name', 'matchType', 'score']),
            }),
          },
        }),
      },
      '/candidates/{id}': {
        get: op('candidates:read', 'Get a candidate', { parameters: [idParam], responses: { '200': ok(ref('CandidateDetail')), '404': { description: 'Not found' } } }),
        patch: op('candidates:write', 'Update a candidate', {
          parameters: [idParam],
          requestBody: body({ ...ref('CandidateInput') }),
          responses: { '200': ok(ref('CandidateDetail')), '404': { description: 'Not found' } },
        }),
      },
      '/jobs': {
        get: op('jobs:read', 'List jobs', {
          parameters: [...pageParams, query('q', str()), query('status', str()), query('clientId', str())],
          responses: { '200': list('Job') },
        }),
      },
      '/jobs/{id}': {
        get: op('jobs:read', 'Get a job with its pipeline stages', { parameters: [idParam], responses: { '200': ok(ref('JobDetail')), '404': { description: 'Not found' } } }),
      },
      '/applications': {
        get: op('applications:read', 'List applications', {
          parameters: [...pageParams, query('jobId', str()), query('candidateId', str()), query('stageId', str())],
          responses: { '200': list('Application') },
        }),
        post: op('applications:write', 'Add a candidate to a job', {
          requestBody: body(obj({ jobId: str(), candidateId: str(), stageId: str({ description: "Defaults to the job's first stage." }), note: nstr() }, ['jobId', 'candidateId'])),
          responses: { '201': ok(ref('Application'), 'Created'), '409': { description: 'Already in this job.' } },
        }),
      },
      '/applications/{id}': {
        get: op('applications:read', 'Get an application', { parameters: [idParam], responses: { '200': ok(ref('Application')), '404': { description: 'Not found' } } }),
      },
      '/applications/{id}/move': {
        post: op('applications:write', 'Move an application to another stage', {
          parameters: [idParam],
          requestBody: body(obj({ stageId: str(), note: nstr(), rejectionReasonId: nstr({ description: 'Required for a rejection stage.' }) }, ['stageId'])),
          responses: { '200': ok(ref('Application')) },
        }),
      },
      '/clients': {
        get: op('clients:read', 'List clients', { parameters: [...pageParams, query('q', str())], responses: { '200': list('Client') } }),
      },
      '/clients/{id}': {
        get: op('clients:read', 'Get a client', { parameters: [idParam], responses: { '200': ok(ref('Client')), '404': { description: 'Not found' } } }),
      },
    },
    webhooks: Object.fromEntries(
      WEBHOOK_EVENTS.map((event) => [
        event,
        {
          post: {
            summary: event,
            requestBody: body(ref('WebhookPayload')),
            responses: { '200': { description: 'Any 2xx acknowledges the delivery.' } },
          },
        },
      ]),
    ),
  };
}
