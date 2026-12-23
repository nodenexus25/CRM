/**
 * The marketing site (talentflow.app) is a static export: `next build` writes
 * plain HTML/CSS/JS to `out/`, served by Caddy on the VPS or any CDN / bucket.
 * Pricing is read from the public plan API at build time and refreshed in the
 * browser; the demo form posts to the API. Nothing here needs a Node server.
 */
/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'export',
  trailingSlash: true,
  reactStrictMode: true,
  poweredByHeader: false,
  images: { unoptimized: true },
  transpilePackages: ['@talentflow/ui', '@talentflow/help'],
  eslint: { ignoreDuringBuilds: true },
};

export default nextConfig;
