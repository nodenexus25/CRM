import { cn } from '@/lib/cn';
import { site } from '@/lib/site';

/** Same mark as the app (`apps/web/src/components/shell/logo.tsx`). */
export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn('flex items-center gap-2.5', className)}>
      <svg viewBox="0 0 32 32" aria-hidden="true" className="size-7 shrink-0" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect width="32" height="32" rx="8" fill="currentColor" />
        <path d="M9 11.5h14M16 11.5V22M12.5 22h7" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="16" cy="8" r="1.8" fill="#fff" />
      </svg>
      <span className="text-[0.95rem] font-semibold tracking-tight text-foreground">{site.name}</span>
    </span>
  );
}
