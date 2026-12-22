'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertOctagon, Info, Megaphone, X } from 'lucide-react';

import type { AnnouncementItem } from '@talentflow/types';

import { cn } from '@talentflow/ui';

import { api } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

const STYLES: Record<AnnouncementItem['level'], { className: string; icon: typeof Info }> = {
  info: { className: 'border-info/30 bg-info/8', icon: Megaphone },
  warning: { className: 'border-warning/35 bg-warning/10', icon: Info },
  critical: { className: 'border-destructive/35 bg-destructive/10', icon: AlertOctagon },
};

/** Announcements from TalentFlow, under the top bar. Closing one hides it for this member only. */
export function AnnouncementBar() {
  const queryClient = useQueryClient();
  const announcements = useQuery({
    queryKey: queryKeys.platform.announcements,
    queryFn: () => api.get<AnnouncementItem[]>('/announcements'),
    staleTime: 5 * 60_000,
    refetchInterval: 15 * 60_000,
    retry: false,
  });
  const dismiss = useMutation({
    mutationFn: (id: string) => api.post(`/announcements/${id}/dismiss`),
    onMutate: (id) => {
      queryClient.setQueryData<AnnouncementItem[]>(queryKeys.platform.announcements, (items) => items?.filter((item) => item.id !== id));
    },
  });

  if (!announcements.data?.length) return null;

  return (
    <div data-testid="announcements">
      {announcements.data.map((item) => {
        const style = STYLES[item.level] ?? STYLES.info;
        const Icon = style.icon;
        return (
          <div key={item.id} role="status" className={cn('flex flex-wrap items-center gap-2 border-b px-4 py-2 text-sm sm:px-6 lg:px-8', style.className)}>
            <Icon className="size-4 shrink-0" aria-hidden="true" />
            <span className="font-medium">{item.title}</span>
            <span className="text-muted-foreground">{item.body}</span>
            {item.linkUrl ? (
              <a href={item.linkUrl} target="_blank" rel="noopener noreferrer" className="font-medium text-primary underline-offset-4 hover:underline">
                {item.linkLabel || 'Learn more'}
              </a>
            ) : null}
            {item.dismissible ? (
              <button
                type="button"
                className="ml-auto rounded p-1 text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
                aria-label={`Dismiss: ${item.title}`}
                onClick={() => dismiss.mutate(item.id)}
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
