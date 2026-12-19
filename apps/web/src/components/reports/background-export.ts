'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';

import type { CreateExportInput, ExportJobItem } from '@talentflow/types';

import { api } from '@/lib/api-client';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';

/** Queues a background export and points the user at the exports page. */
export function useBackgroundExport() {
  const queryClient = useQueryClient();
  const router = useRouter();
  return useMutation({
    mutationFn: (input: CreateExportInput) => api.post<ExportJobItem>('/exports', input),
    onSuccess: (job) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.exports.all });
      toast.success(`Exporting ${job.name} in the background`, {
        description: 'You will be notified when the file is ready.',
        action: { label: 'View exports', onClick: () => router.push('/reports/exports') },
      });
    },
    onError: (error: unknown) => toast.error(describeApiError(error, 'Could not start the export')),
  });
}
