'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Check, Database, FileSpreadsheet, LifeBuoy, Sparkles, UserPlus } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import {
  COUNTRY_PRESETS,
  HIRING_MODEL_LABELS,
  MIGRATION_SOURCE_LABELS,
  MIGRATION_SOURCES,
  countryPreset,
  type CompanySize,
  type DateFormat,
  type HiringModel,
  type OnboardingProfileRequest,
  type OnboardingState,
  type OnboardingStep,
} from '@talentflow/types';
import { cn } from '@talentflow/ui';

import { MigrationRequestDialog } from '@/components/onboarding/migration-request-dialog';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { LoadingState } from '@/components/ui/spinner';
import { InviteUserDialog } from '@/components/users/invite-user-dialog';
import { api } from '@/lib/api-client';
import { ApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';
import { useSession } from '@/providers/session-provider';

const STEPS: { key: Exclude<OnboardingStep, 'done'>; label: string }[] = [
  { key: 'profile', label: 'Your workspace' },
  { key: 'team', label: 'Your team' },
  { key: 'data', label: 'Your data' },
];

const COMPANY_SIZES: CompanySize[] = ['1', '2-5', '6-20', '21-50', '51-200', '200+'];
const DATE_FORMATS: DateFormat[] = ['DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD', 'DD MMM YYYY'];

export function useOnboardingState(enabled = true) {
  return useQuery({
    queryKey: queryKeys.onboarding.state,
    queryFn: () => api.get<OnboardingState>('/onboarding'),
    enabled,
    staleTime: 30_000,
  });
}

/**
 * First-run wizard (Phase 5 / Module 3): three short steps, each skippable.
 * Signup lands here; "Skip for now" or finishing goes to the dashboard, where
 * the getting-started checklist carries on.
 */
export function OnboardingWizard() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { has, tenant } = useSession();
  const canEdit = has('tenant:update');
  const state = useOnboardingState();
  const [step, setStep] = useState<Exclude<OnboardingStep, 'done'>>('profile');

  useEffect(() => {
    const saved = state.data?.wizard.step;
    if (saved && saved !== 'done') setStep(saved);
  }, [state.data?.wizard.step]);

  const setCache = (next: OnboardingState) => queryClient.setQueryData(queryKeys.onboarding.state, next);

  const moveTo = useMutation({
    mutationFn: (next: OnboardingStep) => api.patch<OnboardingState>('/onboarding/step', { step: next }),
    onSuccess: (next, target) => {
      setCache(next);
      if (target === 'done') {
        toast.success('You are all set');
        router.push('/dashboard');
      } else {
        setStep(target);
      }
    },
    onError: (error) => toast.error(error instanceof ApiError ? error.message : 'Could not save your progress'),
  });

  const skip = useMutation({
    mutationFn: () => api.post<OnboardingState>('/onboarding/skip'),
    onSuccess: (next) => {
      setCache(next);
      router.push('/dashboard');
    },
    onError: () => router.push('/dashboard'),
  });

  if (state.isPending) return <LoadingState label="Loading your setup…" />;
  if (!state.data) {
    return (
      <Card className="mx-auto max-w-xl">
        <CardHeader>
          <CardTitle>Setup is unavailable right now</CardTitle>
          <CardDescription>You can finish it later from the dashboard checklist.</CardDescription>
        </CardHeader>
        <CardContent>
          <Button asChild>
            <Link href="/dashboard">Go to the dashboard</Link>
          </Button>
        </CardContent>
      </Card>
    );
  }
  const data = state.data;

  if (!canEdit) {
    return (
      <Card className="mx-auto max-w-xl">
        <CardHeader>
          <CardTitle>Welcome to {tenant?.name ?? 'your workspace'}</CardTitle>
          <CardDescription>Your administrator has set this workspace up. Head to the dashboard to start.</CardDescription>
        </CardHeader>
        <CardContent>
          <Button asChild>
            <Link href="/dashboard">Go to the dashboard</Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  const index = STEPS.findIndex((item) => item.key === step);

  return (
    <div className="mx-auto max-w-3xl space-y-6" data-testid="onboarding-wizard">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <p className="text-sm font-medium text-primary">Step {index + 1} of {STEPS.length}</p>
          <h1 className="text-2xl font-semibold tracking-tight">Set up {tenant?.name ?? 'your workspace'}</h1>
        </div>
        <Button variant="ghost" onClick={() => skip.mutate()} disabled={skip.isPending}>
          Skip for now
        </Button>
      </header>

      <ol className="grid grid-cols-3 gap-2" aria-label="Setup steps">
        {STEPS.map((item, position) => (
          <li
            key={item.key}
            aria-current={item.key === step ? 'step' : undefined}
            className={cn(
              'flex items-center gap-2 rounded-md border px-3 py-2 text-sm',
              item.key === step ? 'border-primary bg-primary/5 font-medium' : 'text-muted-foreground',
            )}
          >
            <span
              className={cn(
                'flex size-5 shrink-0 items-center justify-center rounded-full text-xs',
                position < index ? 'bg-primary text-primary-foreground' : 'border',
              )}
            >
              {position < index ? <Check className="size-3" aria-hidden="true" /> : position + 1}
            </span>
            {item.label}
          </li>
        ))}
      </ol>

      {step === 'profile' ? (
        <ProfileStep state={data} onSaved={(next) => { setCache(next); setStep('team'); }} />
      ) : null}
      {step === 'team' ? (
        <TeamStep onBack={() => setStep('profile')} onNext={() => moveTo.mutate('data')} pending={moveTo.isPending} />
      ) : null}
      {step === 'data' ? (
        <DataStep
          state={data}
          onBack={() => setStep('team')}
          onFinish={() => moveTo.mutate('done')}
          pending={moveTo.isPending}
        />
      ) : null}
    </div>
  );
}

// -----------------------------------------------------------------------------
// Step 1 — profile
// -----------------------------------------------------------------------------

function ProfileStep({ state, onSaved }: { state: OnboardingState; onSaved: (next: OnboardingState) => void }) {
  const initialCountry = state.profile.country ?? guessCountry();
  const initialPreset = countryPreset(initialCountry) ?? COUNTRY_PRESETS[0]!;
  const [values, setValues] = useState<OnboardingProfileRequest>({
    country: initialPreset.code,
    companySize: state.profile.companySize ?? '2-5',
    hiringModel: state.profile.hiringModel ?? 'AGENCY',
    timezone: initialPreset.timezone,
    currency: initialPreset.currency,
    dateFormat: initialPreset.dateFormat,
  });

  // The browser's own zone beats the country default when they agree on a country.
  useEffect(() => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (zone && countryPreset(values.country)?.code === initialPreset.code) {
      setValues((current) => ({ ...current, timezone: zone }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on mount
  }, []);

  const save = useMutation({
    mutationFn: (body: OnboardingProfileRequest) => api.put<OnboardingState>('/onboarding/profile', body),
    onSuccess: onSaved,
    onError: (error) => toast.error(error instanceof ApiError ? error.message : 'Could not save'),
  });

  const pickCountry = (code: string) => {
    const preset = countryPreset(code);
    if (!preset) return;
    setValues((current) => ({
      ...current,
      country: preset.code,
      timezone: preset.timezone,
      currency: preset.currency,
      dateFormat: preset.dateFormat,
    }));
  };

  const preset = countryPreset(values.country);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Where do you recruit from?</CardTitle>
        <CardDescription>
          Sets your time zone, currency and date format. You can change any of them later in Settings → Workspace.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="grid gap-4 sm:grid-cols-2"
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate(values);
          }}
        >
          <div className="space-y-2">
            <Label htmlFor="onboarding-country">Country</Label>
            <Select value={values.country} onValueChange={pickCountry}>
              <SelectTrigger id="onboarding-country">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {COUNTRY_PRESETS.map((country) => (
                  <SelectItem key={country.code} value={country.code}>
                    {country.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {preset ? (
              <p className="text-xs text-muted-foreground">
                Billed in {preset.billingCurrency}
                {preset.code === 'IN' ? ' with GST invoices' : ''}.
              </p>
            ) : null}
          </div>

          <div className="space-y-2">
            <Label htmlFor="onboarding-model">What kind of hiring?</Label>
            <Select
              value={values.hiringModel}
              onValueChange={(value) => setValues((current) => ({ ...current, hiringModel: value as HiringModel }))}
            >
              <SelectTrigger id="onboarding-model">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(HIRING_MODEL_LABELS) as HiringModel[]).map((model) => (
                  <SelectItem key={model} value={model}>
                    {HIRING_MODEL_LABELS[model]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label htmlFor="onboarding-size">Team size</Label>
            <Select
              value={values.companySize}
              onValueChange={(value) => setValues((current) => ({ ...current, companySize: value as CompanySize }))}
            >
              <SelectTrigger id="onboarding-size">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {COMPANY_SIZES.map((size) => (
                  <SelectItem key={size} value={size}>
                    {size === '1' ? 'Just me' : `${size} people`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label htmlFor="onboarding-timezone">Time zone</Label>
            <Input
              id="onboarding-timezone"
              value={values.timezone}
              onChange={(event) => setValues((current) => ({ ...current, timezone: event.target.value }))}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="onboarding-currency">Currency for fees and salaries</Label>
            <Input
              id="onboarding-currency"
              value={values.currency}
              maxLength={3}
              onChange={(event) =>
                setValues((current) => ({ ...current, currency: event.target.value.toUpperCase() }))
              }
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="onboarding-date-format">Date format</Label>
            <Select
              value={values.dateFormat}
              onValueChange={(value) => setValues((current) => ({ ...current, dateFormat: value as DateFormat }))}
            >
              <SelectTrigger id="onboarding-date-format">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {DATE_FORMATS.map((format) => (
                  <SelectItem key={format} value={format}>
                    {format}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex justify-end sm:col-span-2">
            <Button type="submit" disabled={save.isPending}>
              Continue <ArrowRight className="size-4" aria-hidden="true" />
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

// -----------------------------------------------------------------------------
// Step 2 — team
// -----------------------------------------------------------------------------

function TeamStep({ onBack, onNext, pending }: { onBack: () => void; onNext: () => void; pending: boolean }) {
  const { has } = useSession();
  return (
    <Card>
      <CardHeader>
        <CardTitle>Who else works the desk?</CardTitle>
        <CardDescription>
          Invite recruiters and account managers now, or later from Users. Each invite takes a seat on your plan.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {has('user:invite') ? (
          <InviteUserDialog
            trigger={
              <Button variant="outline">
                <UserPlus className="size-4" aria-hidden="true" /> Invite a teammate
              </Button>
            }
          />
        ) : (
          <p className="text-sm text-muted-foreground">Your role cannot invite users; an administrator can.</p>
        )}
        <div className="flex justify-between">
          <Button variant="ghost" onClick={onBack}>
            Back
          </Button>
          <Button onClick={onNext} disabled={pending}>
            Continue <ArrowRight className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

// -----------------------------------------------------------------------------
// Step 3 — data
// -----------------------------------------------------------------------------

function DataStep({
  state,
  onBack,
  onFinish,
  pending,
}: {
  state: OnboardingState;
  onBack: () => void;
  onFinish: () => void;
  pending: boolean;
}) {
  const queryClient = useQueryClient();
  const loaded = Boolean(state.sampleData.loadedAt);

  const loadSample = useMutation({
    mutationFn: () => api.post<OnboardingState>('/onboarding/sample-data'),
    onSuccess: (next) => {
      queryClient.setQueryData(queryKeys.onboarding.state, next);
      void queryClient.invalidateQueries({ queryKey: ['candidates'] });
      void queryClient.invalidateQueries({ queryKey: ['jobs'] });
      toast.success('Sample data loaded — remove it any time from the checklist');
    },
    onError: (error) => toast.error(error instanceof ApiError ? error.message : 'Could not load sample data'),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Bring your data in</CardTitle>
        <CardDescription>Pick what suits you. Nothing here is final.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <OptionCard
            icon={<Sparkles className="size-5" aria-hidden="true" />}
            title="Explore with sample data"
            description="Two clients, three jobs and ten candidates across the pipeline. One click removes them."
          >
            <Button
              size="sm"
              variant={loaded ? 'outline' : 'default'}
              disabled={loaded || loadSample.isPending}
              onClick={() => loadSample.mutate()}
            >
              {loaded ? (
                <>
                  <Check className="size-4" aria-hidden="true" /> Sample data loaded
                </>
              ) : (
                'Load sample data'
              )}
            </Button>
          </OptionCard>

          <OptionCard
            icon={<FileSpreadsheet className="size-5" aria-hidden="true" />}
            title="Import a spreadsheet"
            description="CSV or Excel. Columns from these systems are matched automatically:"
          >
            <div className="flex flex-wrap gap-1.5">
              {MIGRATION_SOURCES.map((source) => (
                <Button key={source} asChild size="sm" variant="outline">
                  <Link href={`/settings/imports?preset=${source}`}>{MIGRATION_SOURCE_LABELS[source]}</Link>
                </Button>
              ))}
            </div>
          </OptionCard>

          <OptionCard
            icon={<LifeBuoy className="size-5" aria-hidden="true" />}
            title="Have us move it for you"
            description="Coming from another ATS with years of data? A specialist plans and runs the migration."
          >
            <MigrationRequestDialog trigger={<Button size="sm" variant="outline">Request assisted migration</Button>} />
          </OptionCard>

          <OptionCard
            icon={<Database className="size-5" aria-hidden="true" />}
            title="Start fresh"
            description="Add your first client, job and candidate by hand. The checklist on your dashboard guides you."
          />
        </div>

        <div className="flex justify-between">
          <Button variant="ghost" onClick={onBack}>
            Back
          </Button>
          <Button onClick={onFinish} disabled={pending}>
            Finish setup
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function OptionCard({
  icon,
  title,
  description,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 rounded-lg border p-4">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 text-primary">{icon}</span>
        <div className="space-y-1">
          <p className="font-medium">{title}</p>
          <p className="text-sm text-muted-foreground">{description}</p>
        </div>
      </div>
      {children ? <div className="mt-auto">{children}</div> : null}
    </div>
  );
}

/** The browser's region, from its locale (`en-IN` → `IN`). */
function guessCountry(): string {
  if (typeof navigator === 'undefined') return 'US';
  const region = navigator.language.split('-')[1]?.toUpperCase();
  return region && countryPreset(region) ? region : 'US';
}
