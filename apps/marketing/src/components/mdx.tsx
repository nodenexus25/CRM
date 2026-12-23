import Link from 'next/link';
import { MDXRemote } from 'next-mdx-remote/rsc';
import type { AnchorHTMLAttributes, ComponentProps } from 'react';
import remarkGfm from 'remark-gfm';

import { site } from '@/lib/site';

import { DraftBanner } from './draft-banner';

/** Internal links stay client-side; everything else opens as a normal anchor. */
function MdxLink({ href = '', ...props }: AnchorHTMLAttributes<HTMLAnchorElement>) {
  if (href.startsWith('/')) return <Link href={href} {...props} />;
  return <a href={href} rel={href.startsWith('http') ? 'noopener' : undefined} {...props} />;
}

/** `{site.name}`-style values available inside MDX as `<Company />`, `<SupportEmail />`. */
const components: ComponentProps<typeof MDXRemote>['components'] = {
  a: MdxLink,
  Company: () => <>{site.name}</>,
  SupportEmail: () => <a href={`mailto:${site.supportEmail}`}>{site.supportEmail}</a>,
  Note: ({ children }: { children: React.ReactNode }) => <DraftBanner>{children}</DraftBanner>,
};

/**
 * Renders MDX at build time (React Server Component). Content is ours and
 * committed to the repo, never user input.
 */
export function Mdx({ source }: { source: string }) {
  return (
    <div className="prose-tf">
      <MDXRemote source={source} components={components} options={{ mdxOptions: { remarkPlugins: [remarkGfm] } }} />
    </div>
  );
}
