import preset from '@talentflow/config/tailwind/preset';

/** @type {import('tailwindcss').Config} */
export default {
  presets: [preset],
  content: ['./src/**/*.{ts,tsx,mdx}', './content/**/*.mdx'],
};
