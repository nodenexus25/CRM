// Public-surface smoke: status endpoint, the web app's login page and the edge.
//   k6 run -e BASE_URL=https://app.staging.talentflow.app perf/k6/smoke-public.js
import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE = (__ENV.BASE_URL || 'http://localhost:4000').replace(/\/$/, '');
const WEB = (__ENV.WEB_URL || BASE.replace(':4000', ':3000')).replace(/\/$/, '');

export const options = {
  vus: 20,
  duration: '1m',
  thresholds: { http_req_failed: ['rate<0.01'], http_req_duration: ['p(95)<400'] },
};

export default function () {
  check(http.get(`${BASE}/${__ENV.API_PREFIX || 'api/v1'}/status`), { 'status 200': (r) => r.status === 200 });
  check(http.get(`${WEB}/login`), { 'login page 200': (r) => r.status === 200 });
  sleep(1);
}
