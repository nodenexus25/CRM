'use client';

import { CURRENT_SYSTEMS, TEAM_SIZES, type CurrentSystem, type DemoRequest, type LeadKind } from '@talentflow/types';
import { CheckCircle2, Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';

import { readUtm } from '@/lib/utm';
import { site } from '@/lib/site';

import { Button } from './button';
import { track } from './consent';
import { Turnstile, type TurnstileHandle } from './turnstile';

const SYSTEM_OPTIONS: Record<CurrentSystem, string> = {
  spreadsheets: 'Spreadsheets / email',
  'zoho-recruit': 'Zoho Recruit',
  ceipal: 'Ceipal',
  manatal: 'Manatal',
  jobdiva: 'JobDiva',
  bullhorn: 'Bullhorn',
  other: 'Another ATS',
  none: 'Nothing yet',
};

type Errors = Partial<Record<keyof DemoRequest | 'form', string>>;

/** Both error shapes the API returns: zod's `fieldErrors` and domain `[{ path, message }]`. */
function parseErrors(body: unknown): Errors {
  const errors: Errors = {};
  const root = (body ?? {}) as { message?: string; details?: unknown };
  const details = root.details as { fieldErrors?: Record<string, string[]> } | { path: string; message: string }[] | undefined;
  if (Array.isArray(details)) {
    for (const issue of details) errors[issue.path as keyof DemoRequest] = issue.message;
  } else if (details?.fieldErrors) {
    for (const [path, messages] of Object.entries(details.fieldErrors)) errors[path as keyof DemoRequest] = messages[0];
  }
  if (!Object.keys(errors).length) errors.form = root.message ?? 'Something went wrong. Please try again.';
  return errors;
}

const inputClass =
  'mt-1.5 block h-10 w-full rounded-md border border-input bg-background px-3 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-[invalid=true]:border-destructive';

export function DemoForm({ defaultKind = 'DEMO' }: { defaultKind?: LeadKind }) {
  const id = useId();
  const [kind, setKind] = useState<LeadKind>(defaultKind);
  const [system, setSystem] = useState<CurrentSystem | ''>('');
  const [errors, setErrors] = useState<Errors>({});
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState(false);
  const turnstile = useRef<TurnstileHandle>(null);

  // /demo/?kind=MIGRATION&from=bullhorn (switch pages) pre-fills the form.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const fromParam = params.get('from');
    if (fromParam && (CURRENT_SYSTEMS as readonly string[]).includes(fromParam)) setSystem(fromParam as CurrentSystem);
    const kindParam = params.get('kind');
    if (kindParam === 'MIGRATION' || kindParam === 'SALES' || kindParam === 'DEMO') setKind(kindParam);
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (name: string) => String(form.get(name) ?? '').trim();
    const body: Record<string, unknown> = {
      kind,
      name: text('name'),
      email: text('email'),
      company: text('company'),
      phone: text('phone'),
      teamSize: text('teamSize'),
      currentSystem: system || undefined,
      message: text('message'),
      marketingConsent: form.get('marketingConsent') === 'on',
      website: text('website') || undefined,
      utm: readUtm(),
      page: window.location.pathname,
    };
    setSending(true);
    setErrors({});
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const token = turnstile.current?.token();
      if (token) headers['X-Turnstile-Token'] = token;
      const response = await fetch(`${site.apiUrl}/public/demo-requests`, { method: 'POST', headers, body: JSON.stringify(body) });
      if (response.ok) {
        setDone(true);
        track(kind === 'DEMO' ? 'Demo request' : 'Sales enquiry', { teamSize: String(body.teamSize) });
        return;
      }
      const payload: unknown = await response.json().catch(() => null);
      if (response.status === 429) setErrors({ form: 'Too many attempts from this network. Please wait a few minutes and try again.' });
      else if (response.status === 403) setErrors({ form: 'The security check failed. Please try again.' });
      else setErrors(parseErrors(payload));
      turnstile.current?.reset();
    } catch {
      setErrors({ form: `We could not reach our server. Email ${site.salesEmail} and we will reply the same way.` });
    } finally {
      setSending(false);
    }
  }

  if (done) {
    return (
      <div role="status" className="rounded-2xl border border-success/30 bg-success-subtle p-8 text-center" data-testid="demo-success">
        <CheckCircle2 className="mx-auto size-10 text-success" aria-hidden="true" />
        <h2 className="mt-4 text-xl font-semibold">Thanks, we have your request</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          {kind === 'DEMO'
            ? 'Someone from our team will email you within one business day to find a time. A confirmation is on its way to your inbox.'
            : 'We read every message and usually reply within one business day. A confirmation is on its way to your inbox.'}
        </p>
      </div>
    );
  }

  const field = (name: keyof DemoRequest) => ({
    id: `${id}-${name}`,
    name,
    'aria-invalid': errors[name] ? true : undefined,
    'aria-describedby': errors[name] ? `${id}-${name}-error` : undefined,
  });
  const error = (name: keyof DemoRequest) =>
    errors[name] ? (
      <p id={`${id}-${name}-error`} className="mt-1 text-xs text-destructive">
        {errors[name]}
      </p>
    ) : null;

  return (
    <form onSubmit={submit} noValidate className="space-y-5 rounded-2xl border border-border bg-card p-6 shadow-card md:p-8" data-testid="demo-form">
      {defaultKind !== 'DEMO' ? (
        <fieldset>
          <legend className="text-sm font-medium">What can we help with?</legend>
          <div className="mt-2 flex flex-wrap gap-4 text-sm">
            {(
              [
                ['SALES', 'Plans and pricing'],
                ['MIGRATION', 'Moving our data'],
                ['DEMO', 'A demo'],
              ] as const
            ).map(([value, label]) => (
              <label key={value} className="flex items-center gap-2">
                <input type="radio" name="kind" value={value} checked={kind === value} onChange={() => setKind(value)} />
                {label}
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}

      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label htmlFor={`${id}-name`} className="text-sm font-medium">
            Your name
          </label>
          <input {...field('name')} autoComplete="name" required className={inputClass} />
          {error('name')}
        </div>
        <div>
          <label htmlFor={`${id}-email`} className="text-sm font-medium">
            Work email
          </label>
          <input {...field('email')} type="email" autoComplete="email" required className={inputClass} />
          {error('email')}
        </div>
        <div>
          <label htmlFor={`${id}-company`} className="text-sm font-medium">
            Agency name
          </label>
          <input {...field('company')} autoComplete="organization" required className={inputClass} />
          {error('company')}
        </div>
        <div>
          <label htmlFor={`${id}-phone`} className="text-sm font-medium">
            Phone <span className="font-normal text-muted-foreground">(optional)</span>
          </label>
          <input {...field('phone')} type="tel" autoComplete="tel" className={inputClass} />
          {error('phone')}
        </div>
        <div>
          <label htmlFor={`${id}-teamSize`} className="text-sm font-medium">
            Recruiters on the team
          </label>
          <select {...field('teamSize')} required defaultValue="" className={inputClass}>
            <option value="" disabled>
              Choose…
            </option>
            {TEAM_SIZES.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
          {error('teamSize')}
        </div>
        <div>
          <label htmlFor={`${id}-currentSystem`} className="text-sm font-medium">
            What do you use today?
          </label>
          <select
            {...field('currentSystem')}
            value={system}
            onChange={(event) => setSystem(event.target.value as CurrentSystem | '')}
            className={inputClass}
          >
            <option value="">Choose…</option>
            {CURRENT_SYSTEMS.map((value) => (
              <option key={value} value={value}>
                {SYSTEM_OPTIONS[value]}
              </option>
            ))}
          </select>
          {error('currentSystem')}
        </div>
      </div>

      <div>
        <label htmlFor={`${id}-message`} className="text-sm font-medium">
          Anything we should know? <span className="font-normal text-muted-foreground">(optional)</span>
        </label>
        <textarea {...field('message')} rows={4} maxLength={2000} className={`${inputClass} h-auto py-2`} />
        {error('message')}
      </div>

      {/* Honeypot: hidden from people and screen readers; bots fill it in. */}
      <div aria-hidden="true" className="absolute -left-[10000px] top-auto h-px w-px overflow-hidden">
        <label htmlFor={`${id}-website`}>Website</label>
        <input id={`${id}-website`} name="website" tabIndex={-1} autoComplete="off" />
      </div>

      <label className="flex items-start gap-2.5 text-sm">
        <input type="checkbox" name="marketingConsent" className="mt-1" />
        <span className="text-muted-foreground">Send me occasional product news. You can unsubscribe from any email.</span>
      </label>

      <Turnstile ref={turnstile} />

      {errors.form ? (
        <p role="alert" className="rounded-md bg-destructive-subtle px-3 py-2 text-sm text-destructive">
          {errors.form}
        </p>
      ) : null}

      <Button type="submit" size="lg" className="w-full" disabled={sending}>
        {sending ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
        {kind === 'DEMO' ? 'Request a demo' : 'Send'}
      </Button>
      <p className="text-xs text-muted-foreground">
        We use these details only to answer you. See our{' '}
        <Link href="/legal/privacy/" className="underline underline-offset-4">
          privacy policy
        </Link>
        .
      </p>
    </form>
  );
}
