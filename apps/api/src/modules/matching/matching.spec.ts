import { embeddingTokens } from '@/modules/ai/embedding-provider';

import {
  candidateDocument,
  contentHash,
  jobDocument,
  matchedTerms,
  scoreMatch,
  semanticScore,
  type ScoreCandidate,
  type ScoreJob,
} from './match-scoring';

const job: ScoreJob = {
  remoteType: 'ONSITE',
  locationCity: 'Pune',
  locationState: 'Maharashtra',
  locationCountry: 'India',
  minExperienceYears: 4,
  maxExperienceYears: 8,
  workAuthorizations: [],
  skills: [
    { name: 'React', required: true, minYears: 3 },
    { name: 'TypeScript', required: true, minYears: null },
    { name: 'GraphQL', required: false, minYears: null },
  ],
};

const strong: ScoreCandidate = {
  locationCity: 'Pune',
  locationState: 'Maharashtra',
  locationCountry: 'India',
  willingToRelocate: false,
  totalExperienceMonths: 72,
  workAuthorization: 'CITIZEN',
  skills: [
    { name: 'React', years: 5 },
    { name: 'TypeScript', years: 4 },
  ],
};

describe('embedding documents', () => {
  it('describes a candidate without contact details', () => {
    const document = candidateDocument({
      headline: 'Frontend engineer',
      summary: 'Builds design systems.',
      currentTitle: 'Senior Engineer',
      currentCompany: 'Acme',
      locationCity: 'Pune',
      locationState: null,
      locationCountry: 'India',
      totalExperienceMonths: 74,
      skills: [{ name: 'React', years: 5 }, { name: 'CSS', years: null }],
      experiences: [{ title: 'Engineer', company: 'Globex', description: 'Shipped the checkout.' }],
      educations: [{ degree: 'B.Tech', fieldOfStudy: 'Computer Science', institution: 'COEP' }],
      resumeText: 'Reach me at priya@example.com or +91 98765 43210, https://linkedin.com/in/priya. React lead.',
    });
    expect(document).toContain('Senior Engineer, at Acme');
    expect(document).toContain('6 years of experience');
    expect(document).toContain('Skills: React (5y), CSS');
    expect(document).toContain('Engineer at Globex, Shipped the checkout.');
    expect(document).toContain('React lead.');
    expect(document).not.toMatch(/priya@example\.com|98765|linkedin\.com/);
  });

  it('describes a job and hashes per model', () => {
    const document = jobDocument({
      title: 'Frontend Engineer',
      description: 'Own the web app.',
      requirements: null,
      responsibilities: 'Ship features.',
      jobType: 'FULL_TIME',
      remoteType: 'HYBRID',
      locationCity: 'Pune',
      locationState: null,
      locationCountry: 'India',
      minExperienceYears: 4,
      maxExperienceYears: null,
      skills: [{ name: 'React', required: true }, { name: 'GraphQL', required: false }],
    });
    expect(document.split('\n')).toEqual([
      'Frontend Engineer',
      'full time, hybrid, Pune, India',
      '4+ years of experience',
      'Required skills: React',
      'Nice to have: GraphQL',
      'Own the web app.',
      'Ship features.',
    ]);
    expect(contentHash(document, 'local-hash-v1')).not.toBe(contentHash(document, 'text-embedding-3-small'));
  });
});

describe('scoreMatch', () => {
  it('scores a strong candidate high and explains every factor', () => {
    const result = scoreMatch(job, strong, { similarity: 0.4, provider: 'local' });
    expect(result.score).toBeGreaterThanOrEqual(80);
    expect(result.matchedSkills).toEqual(['React', 'TypeScript']);
    expect(result.missingSkills).toEqual(['GraphQL']);
    expect(result.flags).toEqual([]);
    expect(result.factors.map((factor) => factor.key)).toEqual(['semantic', 'skills', 'experience', 'location']);
    expect(result.factors.find((factor) => factor.key === 'skills')?.detail).toBe('Has 2 of 3 skills (2 of 2 required)');
    expect(result.factors.find((factor) => factor.key === 'experience')?.detail).toBe('6 years (job asks 4–8)');
    expect(result.factors.find((factor) => factor.key === 'location')?.detail).toBe('Same city (Pune)');
    // Weights of the factors used are rescaled to add up to 1.
    expect(result.factors.reduce((sum, factor) => sum + factor.weight, 0)).toBeCloseTo(1, 1);
  });

  it('ranks by fit and caps hard gaps', () => {
    const junior = scoreMatch(job, { ...strong, totalExperienceMonths: 18, skills: [{ name: 'React', years: 1 }] }, null);
    const strongScore = scoreMatch(job, strong, null).score;
    expect(junior.score).toBeLessThan(strongScore);

    const noRequired = scoreMatch(job, { ...strong, skills: [{ name: 'GraphQL', years: 2 }] }, null);
    expect(noRequired.score).toBeLessThanOrEqual(39);

    const visa = scoreMatch({ ...job, workAuthorizations: ['CITIZEN', 'PERMANENT_RESIDENT'] }, { ...strong, workAuthorization: 'REQUIRES_SPONSORSHIP' }, null);
    expect(visa.score).toBeLessThanOrEqual(49);
    expect(visa.flags).toEqual(['Work authorisation not accepted: requires sponsorship']);
  });

  it('judges location and leaves out what it cannot judge', () => {
    expect(scoreMatch({ ...job, remoteType: 'REMOTE' }, { ...strong, locationCity: 'Delhi' }, null).factors.find((f) => f.key === 'location')?.score).toBe(1);
    const relocate = scoreMatch(job, { ...strong, locationCity: 'Delhi', locationState: 'Delhi', willingToRelocate: true }, null);
    expect(relocate.factors.find((f) => f.key === 'location')?.detail).toBe('Willing to relocate from Delhi, India');
    const bare = scoreMatch({ ...job, skills: [], minExperienceYears: null, maxExperienceYears: null, locationCity: null, locationCountry: null }, strong, null);
    expect(bare.factors).toEqual([]);
    expect(bare.score).toBe(0);
  });

  it('maps similarity onto each provider’s scale', () => {
    expect(semanticScore(0.45, 'local')).toBe(1);
    expect(semanticScore(0.02, 'local')).toBe(0);
    expect(semanticScore(0.425, 'openai')).toBeCloseTo(0.5, 2);
  });
});

describe('matchedTerms', () => {
  it('names the query terms a profile contains, skills by their proper name', () => {
    const profile = new Set(embeddingTokens('Senior React developer, Node.js, Pune'));
    expect(matchedTerms('reactjs nodejs developer in Pune', profile)).toEqual(['React', 'Node.js', 'developer', 'pune']);
  });
});
