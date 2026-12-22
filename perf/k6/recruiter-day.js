// k6 load scenario: a recruiter's working day against the API (Phase 5 / Module 6).
//
//   k6 run -e BASE_URL=https://app.staging.talentflow.app -e EMAIL=… -e PASSWORD=… perf/k6/recruiter-day.js
//   k6 run -e PROFILE=smoke perf/k6/recruiter-day.js           # 1 VU, 30 s (local stack)
//
// Signs in once in setup() (the login route is rate-limited per IP, as it
// should be) and shares the session cookie with every virtual user. Reads
// dominate a recruiter's day: lists, search, pipeline boards, dashboards.
// Writes are a small share (notes on a candidate), sent with the CSRF token.
import http from 'k6/http';
import { check, group, sleep } from 'k6';
import { Rate, Trend } from 'k6/metrics';

const BASE = (__ENV.BASE_URL || 'http://localhost:4000').replace(/\/$/, '');
const API = `${BASE}/${__ENV.API_PREFIX || 'api/v1'}`;
const PROFILE = __ENV.PROFILE || 'load';

const profiles = {
  smoke: { executor: 'constant-vus', vus: 1, duration: '30s' },
  // ~100 concurrent recruiters, the launch sizing target (docs/DEPLOYMENT.md).
  load: {
    executor: 'ramping-vus',
    startVUs: 0,
    stages: [
      { duration: '2m', target: 50 },
      { duration: '5m', target: 100 },
      { duration: '2m', target: 0 },
    ],
  },
  stress: {
    executor: 'ramping-vus',
    startVUs: 0,
    stages: [
      { duration: '2m', target: 100 },
      { duration: '3m', target: 300 },
      { duration: '2m', target: 0 },
    ],
  },
};

export const options = {
  scenarios: { recruiter: profiles[PROFILE] },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{kind:read}': ['p(95)<500', 'p(99)<1500'],
    'http_req_duration{kind:search}': ['p(95)<800'],
    'http_req_duration{kind:write}': ['p(95)<800'],
    checks: ['rate>0.99'],
  },
};

const businessErrors = new Rate('business_errors');
const listTime = new Trend('candidate_list_ms', true);

export function setup() {
  const email = __ENV.EMAIL || 'admin@acme-demo.test';
  const password = __ENV.PASSWORD || 'Passw0rd!23';
  const response = http.post(`${API}/auth/login`, JSON.stringify({ email, password }), {
    headers: { 'Content-Type': 'application/json' },
  });
  if (response.status !== 200 && response.status !== 201) {
    throw new Error(`login failed (${response.status}): ${response.body}`);
  }
  const jar = response.cookies;
  const access = jar.tf_at && jar.tf_at[0] && jar.tf_at[0].value;
  const csrf = jar.tf_csrf && jar.tf_csrf[0] && jar.tf_csrf[0].value;
  if (!access) throw new Error('login did not set the access cookie (2FA enforced for this user?)');

  const session = { cookie: `tf_at=${access}; tf_csrf=${csrf || ''}`, csrf: csrf || '' };
  const candidates = http.get(`${API}/candidates?pageSize=50`, { headers: { Cookie: session.cookie } }).json('data.items') || [];
  const jobs = http.get(`${API}/jobs?pageSize=20`, { headers: { Cookie: session.cookie } }).json('data.items') || [];
  return { ...session, candidateIds: candidates.map((c) => c.id), jobIds: jobs.map((j) => j.id) };
}

function pick(list) {
  return list.length ? list[Math.floor(Math.random() * list.length)] : null;
}

const TERMS = ['java', 'react', 'sales', 'python', 'nurse', 'accountant', 'bangalore', 'pune', 'senior', 'manager'];

export default function (data) {
  const read = { headers: { Cookie: data.cookie }, tags: { kind: 'read' } };

  group('home', () => {
    const response = http.get(`${API}/dashboards/home`, read);
    check(response, { 'home 200': (r) => r.status === 200 });
  });
  sleep(1);

  group('candidates', () => {
    const response = http.get(`${API}/candidates?pageSize=25&sortBy=updatedAt&sortDir=desc`, read);
    listTime.add(response.timings.duration);
    check(response, { 'list 200': (r) => r.status === 200 });
    const id = pick(data.candidateIds);
    if (id) check(http.get(`${API}/candidates/${id}`, read), { 'profile 200': (r) => r.status === 200 });
  });
  sleep(2);

  group('search', () => {
    const term = pick(TERMS);
    const response = http.get(`${API}/search?q=${term}`, { headers: { Cookie: data.cookie }, tags: { kind: 'search' } });
    check(response, { 'search 200': (r) => r.status === 200 });
  });
  sleep(1);

  group('pipeline', () => {
    const id = pick(data.jobIds);
    if (!id) return;
    check(http.get(`${API}/jobs/${id}`, read), { 'job 200': (r) => r.status === 200 });
    check(http.get(`${API}/jobs/${id}/pipeline`, read), { 'pipeline 200': (r) => r.status === 200 });
  });
  sleep(2);

  // One write in ten iterations: a note on a candidate.
  if (Math.random() < 0.1 && data.candidateIds.length) {
    group('note', () => {
      const response = http.post(
        `${API}/notes`,
        JSON.stringify({ entityType: 'CANDIDATE', entityId: pick(data.candidateIds), body: `k6 load test note ${Date.now()}` }),
        {
          headers: { Cookie: data.cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': data.csrf },
          tags: { kind: 'write' },
        },
      );
      const ok = check(response, { 'note created': (r) => r.status === 201 || r.status === 200 });
      businessErrors.add(!ok);
    });
  }
  sleep(1);
}
