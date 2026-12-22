'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { AlertCircle } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';

import { adminLoginSchema, type AdminLoginRequest, type AuthSessionResponse, type LoginChallenge } from '@talentflow/types';

import { PasswordInput } from '@/components/auth/password-input';
import { TwoFactorStep } from '@/components/auth/two-factor-step';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api-client';
import { applyApiError } from '@/lib/form-errors';
import { queryKeys } from '@/lib/query-keys';

/** Platform staff sign-in: password, then always a second factor. */
export function AdminLoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const [challenge, setChallenge] = useState<LoginChallenge | null>(null);

  const form = useForm<AdminLoginRequest>({
    resolver: zodResolver(adminLoginSchema),
    defaultValues: { email: '', password: '' },
  });

  const requested = searchParams.get('next');
  const destination = requested?.startsWith('/admin') && !requested.startsWith('/admin/login') ? requested : '/admin';

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      setChallenge(await api.post<LoginChallenge>('/auth/admin/login', values, { skipAuthRetry: true }));
    } catch (error) {
      form.setError('root', { type: 'server', message: applyApiError(error, form.setError) });
    }
  });

  if (challenge) {
    return (
      <TwoFactorStep
        challenge={challenge}
        allowRemember={false}
        onSignedIn={(session: AuthSessionResponse) => {
          queryClient.setQueryData(queryKeys.session, session);
          void queryClient.invalidateQueries({ queryKey: ['admin'] });
          toast.success('Signed in to the platform console');
          router.replace(destination);
        }}
        onCancel={() => {
          setChallenge(null);
          form.setValue('password', '');
        }}
      />
    );
  }

  const error = form.formState.errors.root?.message;

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-5" aria-label="Platform sign-in">
      {error ? (
        <Alert variant="destructive">
          <AlertCircle aria-hidden="true" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <div className="space-y-2">
        <Label htmlFor="admin-email">Staff email</Label>
        <Input id="admin-email" type="email" autoComplete="email" aria-invalid={Boolean(form.formState.errors.email)} {...form.register('email')} />
        {form.formState.errors.email ? <p className="text-xs text-destructive">{form.formState.errors.email.message}</p> : null}
      </div>

      <div className="space-y-2">
        <Label htmlFor="admin-password">Password</Label>
        <PasswordInput id="admin-password" autoComplete="current-password" aria-invalid={Boolean(form.formState.errors.password)} {...form.register('password')} />
        {form.formState.errors.password ? <p className="text-xs text-destructive">{form.formState.errors.password.message}</p> : null}
      </div>

      <Button type="submit" className="w-full" loading={form.formState.isSubmitting}>
        Continue
      </Button>
    </form>
  );
}
