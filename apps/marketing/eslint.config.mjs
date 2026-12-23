import nextConfig from '@talentflow/config/eslint/next';

export default [
  ...nextConfig,
  {
    ignores: ['.next/**', 'out/**', 'node_modules/**', 'playwright-report/**', 'test-results/**', 'next-env.d.ts'],
  },
];
