/**
 * The "Load sample data" dataset (Phase 5 / Module 3): two clients, three
 * open requisitions and ten candidates spread over the pipeline, so a new
 * workspace can be explored before anything real is in it. Every name, email
 * and phone is fictional (`.example` addresses, 555 numbers) so nothing here
 * can reach a real person.
 */

export interface SampleClient {
  ref: string;
  name: string;
  industry: string;
  website: string;
  city: string;
  country: string;
  contact: { firstName: string; lastName: string; title: string; email: string };
}

export interface SampleJob {
  ref: string;
  client: string;
  title: string;
  description: string;
  locationCity: string;
  openings: number;
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
  remoteType: 'ONSITE' | 'REMOTE' | 'HYBRID';
}

export interface SampleCandidate {
  ref: string;
  firstName: string;
  lastName: string;
  currentTitle: string;
  currentCompany: string;
  locationCity: string;
  totalExperienceMonths: number;
  source: 'LINKEDIN' | 'REFERRAL' | 'JOB_BOARD';
  tags: string[];
  /** Job ref and the pipeline position (0 = first stage) of its application. */
  applications: { job: string; stageIndex: number; submitted?: boolean }[];
}

export const SAMPLE_TAG = 'sample-data';

export const SAMPLE_CLIENTS: SampleClient[] = [
  {
    ref: 'northwind',
    name: 'Northwind Technologies (sample)',
    industry: 'Software',
    website: 'https://northwind.example',
    city: 'Bengaluru',
    country: 'India',
    contact: { firstName: 'Priya', lastName: 'Raman', title: 'Head of Engineering', email: 'priya.raman@northwind.example' },
  },
  {
    ref: 'bluepeak',
    name: 'Bluepeak Healthcare (sample)',
    industry: 'Healthcare',
    website: 'https://bluepeak.example',
    city: 'Pune',
    country: 'India',
    contact: { firstName: 'Daniel', lastName: 'Okafor', title: 'HR Business Partner', email: 'daniel.okafor@bluepeak.example' },
  },
];

export const SAMPLE_JOBS: SampleJob[] = [
  {
    ref: 'backend',
    client: 'northwind',
    title: 'Senior Backend Engineer (Node.js)',
    description: 'Own the payments API: Node.js, PostgreSQL and queues. 5+ years building production services.',
    locationCity: 'Bengaluru',
    openings: 2,
    priority: 'HIGH',
    remoteType: 'HYBRID',
  },
  {
    ref: 'designer',
    client: 'northwind',
    title: 'Product Designer',
    description: 'End-to-end product design for the merchant dashboard. Strong portfolio and Figma required.',
    locationCity: 'Remote',
    openings: 1,
    priority: 'MEDIUM',
    remoteType: 'REMOTE',
  },
  {
    ref: 'nurse',
    client: 'bluepeak',
    title: 'Staff Nurse — ICU',
    description: 'Registered nurse for a 24-bed ICU. Rotating shifts, BLS/ACLS certification.',
    locationCity: 'Pune',
    openings: 4,
    priority: 'URGENT',
    remoteType: 'ONSITE',
  },
];

export const SAMPLE_CANDIDATES: SampleCandidate[] = [
  { ref: 'c1', firstName: 'Aarav', lastName: 'Mehta', currentTitle: 'Backend Engineer', currentCompany: 'Finlytics', locationCity: 'Bengaluru', totalExperienceMonths: 74, source: 'LINKEDIN', tags: ['node', 'postgres'], applications: [{ job: 'backend', stageIndex: 3, submitted: true }] },
  { ref: 'c2', firstName: 'Sara', lastName: 'Lindqvist', currentTitle: 'Senior Software Engineer', currentCompany: 'Cartwheel', locationCity: 'Hyderabad', totalExperienceMonths: 96, source: 'REFERRAL', tags: ['node', 'aws'], applications: [{ job: 'backend', stageIndex: 2, submitted: true }] },
  { ref: 'c3', firstName: 'Rohan', lastName: 'Iyer', currentTitle: 'Software Engineer II', currentCompany: 'Quickbasket', locationCity: 'Bengaluru', totalExperienceMonths: 48, source: 'JOB_BOARD', tags: ['typescript'], applications: [{ job: 'backend', stageIndex: 1 }] },
  { ref: 'c4', firstName: 'Meera', lastName: 'Kapoor', currentTitle: 'Platform Engineer', currentCompany: 'Ledgerly', locationCity: 'Chennai', totalExperienceMonths: 62, source: 'LINKEDIN', tags: ['kubernetes'], applications: [{ job: 'backend', stageIndex: 0 }] },
  { ref: 'c5', firstName: 'Lucas', lastName: 'Ferreira', currentTitle: 'Product Designer', currentCompany: 'Studio Nine', locationCity: 'Goa', totalExperienceMonths: 55, source: 'LINKEDIN', tags: ['figma', 'saas'], applications: [{ job: 'designer', stageIndex: 2, submitted: true }] },
  { ref: 'c6', firstName: 'Ananya', lastName: 'Bose', currentTitle: 'UX Designer', currentCompany: 'Pixelcraft', locationCity: 'Kolkata', totalExperienceMonths: 38, source: 'JOB_BOARD', tags: ['figma'], applications: [{ job: 'designer', stageIndex: 1 }] },
  { ref: 'c7', firstName: 'Grace', lastName: 'Thomas', currentTitle: 'ICU Staff Nurse', currentCompany: 'Sunrise Hospital', locationCity: 'Pune', totalExperienceMonths: 70, source: 'REFERRAL', tags: ['icu', 'acls'], applications: [{ job: 'nurse', stageIndex: 4, submitted: true }] },
  { ref: 'c8', firstName: 'Vikram', lastName: 'Singh', currentTitle: 'Registered Nurse', currentCompany: 'City Care Clinic', locationCity: 'Mumbai', totalExperienceMonths: 41, source: 'JOB_BOARD', tags: ['icu'], applications: [{ job: 'nurse', stageIndex: 2, submitted: true }] },
  { ref: 'c9', firstName: 'Fatima', lastName: 'Shaikh', currentTitle: 'Critical Care Nurse', currentCompany: 'Lotus Multispeciality', locationCity: 'Pune', totalExperienceMonths: 29, source: 'LINKEDIN', tags: ['bls'], applications: [{ job: 'nurse', stageIndex: 0 }] },
  { ref: 'c10', firstName: 'Kabir', lastName: 'Nair', currentTitle: 'Full-stack Developer', currentCompany: 'Brightlane', locationCity: 'Kochi', totalExperienceMonths: 52, source: 'LINKEDIN', tags: ['react', 'node'], applications: [{ job: 'backend', stageIndex: 0 }, { job: 'designer', stageIndex: 0 }] },
];

export const SAMPLE_TASKS: { title: string; dueInDays: number; priority: 'LOW' | 'MEDIUM' | 'HIGH'; candidate?: string; job?: string }[] = [
  { title: 'Call Aarav about the Northwind panel slot', dueInDays: 1, priority: 'HIGH', candidate: 'c1', job: 'backend' },
  { title: 'Send the ICU shortlist to Bluepeak', dueInDays: 2, priority: 'MEDIUM', job: 'nurse' },
  { title: 'Ask Lucas for an updated portfolio link', dueInDays: 3, priority: 'LOW', candidate: 'c5', job: 'designer' },
];

export const SAMPLE_NOTES: { candidate: string; body: string }[] = [
  { candidate: 'c1', body: 'Strong on queues and idempotency. Notice period 30 days; expects a 20% raise. (sample)' },
  { candidate: 'c7', body: 'Available for night shifts. ACLS renewed last month. (sample)' },
];

/** Models in the order they are removed (children first). */
export const SAMPLE_REMOVAL_ORDER = ['Note', 'Task', 'Application', 'Job', 'Candidate', 'ClientContact', 'Client'] as const;
export type SampleEntity = (typeof SAMPLE_REMOVAL_ORDER)[number];
