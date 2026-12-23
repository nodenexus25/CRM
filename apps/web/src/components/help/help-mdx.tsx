import { Lightbulb } from 'lucide-react';
import Link from 'next/link';
import { MDXRemote } from 'next-mdx-remote/rsc';
import type { AnchorHTMLAttributes, ComponentProps, ReactNode } from 'react';
import remarkGfm from 'remark-gfm';

const SUPPORT_EMAIL = process.env.NEXT_PUBLIC_SUPPORT_EMAIL || 'support@talentflow.app';

/** `/help/x/` (the shared, marketing-style link) → `/help/x` inside the app. */
function HelpLink({ href = '', ...props }: AnchorHTMLAttributes<HTMLAnchorElement>) {
  if (href.startsWith('/')) return <Link href={href.replace(/(.)\/$/, '$1')} {...props} />;
  return <a href={href} target="_blank" rel="noopener noreferrer" {...props} />;
}

function Tip({ children }: { children: ReactNode }) {
  return (
    <div role="note" className="my-6 flex items-start gap-3 rounded-lg border border-primary/20 bg-primary/5 px-4 py-3 text-sm">
      <Lightbulb className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
      <div>{children}</div>
    </div>
  );
}

const components: ComponentProps<typeof MDXRemote>['components'] = {
  a: HelpLink,
  Company: () => <>TalentFlow</>,
  SupportEmail: () => <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>,
  Note: Tip,
};

/**
 * A help article, rendered on the server at build time from
 * `packages/help/content`. The same MDX is published on the marketing site.
 */
export function HelpMdx({ source }: { source: string }) {
  return (
    <div className="prose-tf">
      <MDXRemote source={source} components={components} options={{ mdxOptions: { remarkPlugins: [remarkGfm] } }} />
    </div>
  );
}
