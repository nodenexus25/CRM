'use client';

import { CheckCircle2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';

import { RESUME_MAX_BYTES, SUPPORTED_RESUME_MIME_TYPES, isResumeFileAllowed, type PublicApplyInput, type PublicApplyResponse } from '@talentflow/types';

import { useTurnstile } from '@/components/auth/turnstile-widget';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';

const ACCEPT = '.pdf,.doc,.docx,.txt,.rtf';

/**
 * The careers-page application form (Phase 6 / Module 3). Sends the details,
 * then uploads the résumé straight to storage with the URL the API returns,
 * then confirms it. The hidden "website" field is a honeypot for bots.
 */
export function ApplyForm({
  tenantSlug,
  jobSlug,
  brandColor,
  privacyNotice,
  privacyPolicyUrl,
}: {
  tenantSlug: string;
  jobSlug: string;
  brandColor: string;
  privacyNotice: string;
  privacyPolicyUrl: string | null;
}) {
  const humanCheck = useTurnstile();
  const [values, setValues] = useState({ firstName: '', lastName: '', email: '', phone: '', linkedinUrl: '', coverNote: '', website: '' });
  const [consent, setConsent] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);

  const set = (key: keyof typeof values) => (event: { target: { value: string } }) => setValues({ ...values, [key]: event.target.value });

  const chooseFile = (chosen: File | null) => {
    setError(null);
    if (!chosen) return setFile(null);
    if (chosen.size > RESUME_MAX_BYTES) return setError('Résumés must be 10 MB or smaller.');
    const type = chosen.type || (chosen.name.toLowerCase().endsWith('.txt') ? 'text/plain' : '');
    if (!SUPPORTED_RESUME_MIME_TYPES.includes(type) || !isResumeFileAllowed(chosen.name, type)) return setError('Upload a PDF, Word, text or RTF file.');
    setFile(chosen);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (!consent) return setError('Please agree to the privacy notice so we can consider your application.');
    if (!humanCheck.ready) return setError('Please complete the security check first.');
    setSubmitting(true);
    try {
      const mimeType = file ? file.type || 'text/plain' : null;
      const body: PublicApplyInput = {
        firstName: values.firstName,
        lastName: values.lastName,
        email: values.email,
        phone: values.phone,
        linkedinUrl: values.linkedinUrl,
        coverNote: values.coverNote || undefined,
        consent: true,
        website: values.website || undefined,
        resume: file && mimeType ? { fileName: file.name, mimeType, sizeBytes: file.size } : undefined,
      };
      const response = await api.post<PublicApplyResponse>(`/public/careers/${tenantSlug}/jobs/${jobSlug}/apply`, body, {
        skipAuthRetry: true,
        headers: humanCheck.headers(),
      });
      humanCheck.reset();
      if (response.upload && file) {
        const put = await fetch(response.upload.url, { method: 'PUT', headers: response.upload.headers, body: file });
        if (!put.ok) throw new Error('Your details were sent, but the résumé upload failed. You can email it to the recruiter instead.');
        await api.post(`/public/careers/${tenantSlug}/uploads/complete`, { token: response.upload.token }, { skipAuthRetry: true });
      }
      setDone(true);
    } catch (caught) {
      humanCheck.reset();
      setError(describeApiError(caught));
    } finally {
      setSubmitting(false);
    }
  };

  if (done) {
    return (
      <div className="mt-4 flex items-start gap-3 rounded-md bg-muted/40 p-4" role="status" data-testid="apply-done">
        <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" style={{ color: brandColor }} aria-hidden />
        <div>
          <p className="font-medium">Thank you, we have your application.</p>
          <p className="text-sm text-muted-foreground">A recruiter will be in touch if your experience fits the role.</p>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={submit} noValidate className="mt-4 space-y-3">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="apply-first">First name</Label>
          <Input id="apply-first" autoComplete="given-name" required maxLength={100} value={values.firstName} onChange={set('firstName')} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="apply-last">Last name</Label>
          <Input id="apply-last" autoComplete="family-name" required maxLength={100} value={values.lastName} onChange={set('lastName')} />
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="apply-email">Email</Label>
        <Input id="apply-email" type="email" autoComplete="email" required value={values.email} onChange={set('email')} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="apply-phone">Phone (optional)</Label>
        <Input id="apply-phone" type="tel" autoComplete="tel" value={values.phone} onChange={set('phone')} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="apply-linkedin">LinkedIn profile (optional)</Label>
        <Input id="apply-linkedin" type="url" placeholder="https://www.linkedin.com/in/…" value={values.linkedinUrl} onChange={set('linkedinUrl')} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="apply-resume">Résumé (PDF, Word or text, up to 10 MB)</Label>
        <Input id="apply-resume" type="file" accept={ACCEPT} onChange={(event) => chooseFile(event.target.files?.[0] ?? null)} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="apply-note">Anything you would like to add (optional)</Label>
        <Textarea id="apply-note" rows={3} maxLength={4000} value={values.coverNote} onChange={set('coverNote')} />
      </div>
      {/* Honeypot: hidden from people and assistive technology. */}
      <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
        <label htmlFor="apply-website">Website</label>
        <input id="apply-website" name="website" tabIndex={-1} autoComplete="off" value={values.website} onChange={set('website')} />
      </div>

      <div className="rounded-md bg-muted/40 p-3 text-xs text-muted-foreground">
        <p className="whitespace-pre-line">{privacyNotice}</p>
        {privacyPolicyUrl ? (
          <a href={privacyPolicyUrl} target="_blank" rel="noreferrer" className="mt-1 inline-block underline">
            Privacy policy
          </a>
        ) : null}
      </div>
      <div className="flex items-start gap-2">
        <Checkbox id="apply-consent" checked={consent} onCheckedChange={(checked) => setConsent(checked === true)} />
        <Label htmlFor="apply-consent" className="text-sm font-normal leading-snug">
          I agree to my details being used as described above.
        </Label>
      </div>

      {humanCheck.widget}
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      <Button type="submit" className="w-full" loading={submitting} style={{ backgroundColor: brandColor }}>
        Send application
      </Button>
    </form>
  );
}
