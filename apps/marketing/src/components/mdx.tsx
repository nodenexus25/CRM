import { Lightbulb } from 'lucide-react';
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

/** A tip inside a help article (help articles use `<Note>` for tips, not warnings). */
function HelpTip({ children }: { children: React.ReactNode }) {
  return (
    <div role="note" className="not-prose my-6 flex items-start gap-3 rounded-lg border border-primary/20 bg-primary/5 px-4 py-3 text-sm">
      <Lightbulb className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
      <div>{children}</div>
    </div>
  );
}

const helpComponents: ComponentProps<typeof MDXRemote>['components'] = { ...components, Note: HelpTip };

/**
 * Renders MDX at build time (React Server Component). Content is ours and
 * committed to the repo, never user input. `variant="help"` renders `<Note>`
 * as a tip rather than the draft/legal warning.
 */
export function Mdx({ source, variant = 'default' }: { source: string; variant?: 'default' | 'help' }) {
  return (
    <div className="prose-tf">
      <MDXRemote
        source={source}
        components={variant === 'help' ? helpComponents : components}
        options={{ mdxOptions: { remarkPlugins: [remarkGfm] } }}
      />
    </div>
  );
}
