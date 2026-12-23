import type { ReactNode } from 'react';

export function PageHeader({ eyebrow, title, intro, children }: { eyebrow?: string; title: ReactNode; intro?: ReactNode; children?: ReactNode }) {
  return (
    <section className="relative overflow-hidden border-b border-border">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(50rem_24rem_at_50%_-20%,hsl(var(--primary)/0.12),transparent)]"
      />
      <div className="container relative max-w-4xl py-16 text-center md:py-20">
        {eyebrow ? <p className="text-sm font-medium text-primary">{eyebrow}</p> : null}
        <h1 className="mt-2 text-balance text-3xl font-semibold tracking-tight sm:text-4xl md:text-5xl">{title}</h1>
        {intro ? <p className="mx-auto mt-4 max-w-2xl text-pretty text-lg text-muted-foreground">{intro}</p> : null}
        {children ? <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">{children}</div> : null}
      </div>
    </section>
  );
}

export function CtaBand({ title, body, children }: { title: string; body: string; children: ReactNode }) {
  return (
    <section className="container py-20">
      <div className="flex flex-col items-center gap-5 rounded-2xl border border-border bg-card px-6 py-14 text-center shadow-card">
        <h2 className="max-w-2xl text-balance text-3xl font-semibold tracking-tight">{title}</h2>
        <p className="max-w-xl text-muted-foreground">{body}</p>
        <div className="flex flex-col gap-3 sm:flex-row">{children}</div>
      </div>
    </section>
  );
}
