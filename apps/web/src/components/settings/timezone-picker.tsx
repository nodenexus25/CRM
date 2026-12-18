'use client';

import { Check, ChevronsUpDown, LocateFixed } from 'lucide-react';
import { useMemo, useState } from 'react';

import { cn } from '@talentflow/ui';

import { Button } from '@/components/ui/button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

/** Every IANA zone the browser knows, with `UTC` first. */
function allTimezones(): string[] {
  const supported =
    typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  return ['UTC', ...supported.filter((zone) => zone !== 'UTC')];
}

/** `GMT+05:30` for `zone` right now; empty when the runtime cannot say. */
function currentOffset(zone: string): string {
  try {
    return (
      new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' })
        .formatToParts(new Date())
        .find((part) => part.type === 'timeZoneName')?.value ?? ''
    );
  } catch {
    return '';
  }
}

export function browserTimezone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone ?? null;
  } catch {
    return null;
  }
}

interface TimezonePickerProps {
  id?: string;
  value: string;
  onChange: (zone: string) => void;
  disabled?: boolean;
  /** Offer a one-click "use my browser's zone" when it differs from `value`. */
  suggestBrowser?: boolean;
  /**
   * When set, `value` may be `''` (no zone): the trigger shows this label and the
   * list starts with an entry that clears the value.
   */
  emptyLabel?: string;
}

/**
 * Searchable IANA timezone picker. Free text is never accepted, so the API's
 * zone validation only ever sees values the runtime understands.
 */
export function TimezonePicker({
  id,
  value,
  onChange,
  disabled,
  suggestBrowser = true,
  emptyLabel,
}: TimezonePickerProps) {
  const [open, setOpen] = useState(false);
  const zones = useMemo(
    () => allTimezones().map((zone) => ({ zone, offset: currentOffset(zone) })),
    [],
  );
  const browser = suggestBrowser ? browserTimezone() : null;

  return (
    <div className="space-y-1.5">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            disabled={disabled}
            className="w-full justify-between font-normal"
          >
            {value ? (
              <span className="truncate">
                {value}
                <span className="ml-2 text-xs text-muted-foreground">{currentOffset(value)}</span>
              </span>
            ) : (
              <span className="truncate text-muted-foreground">{emptyLabel ?? 'Choose a timezone'}</span>
            )}
            <ChevronsUpDown className="size-4 shrink-0 opacity-50" aria-hidden="true" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-[--radix-popover-trigger-width] min-w-72 p-0" align="start">
          <Command>
            <CommandInput placeholder="Search timezones…" />
            <CommandList className="max-h-72">
              <CommandEmpty>No timezone matches.</CommandEmpty>
              <CommandGroup>
                {emptyLabel ? (
                  <CommandItem
                    value={`__none__ ${emptyLabel}`}
                    onSelect={() => {
                      onChange('');
                      setOpen(false);
                    }}
                  >
                    <Check className={cn('size-4', value === '' ? 'opacity-100' : 'opacity-0')} aria-hidden="true" />
                    <span className="flex-1 truncate text-muted-foreground">{emptyLabel}</span>
                  </CommandItem>
                ) : null}
                {zones.map(({ zone, offset }) => (
                  <CommandItem
                    key={zone}
                    value={`${zone} ${offset}`}
                    onSelect={() => {
                      onChange(zone);
                      setOpen(false);
                    }}
                  >
                    <Check
                      className={cn('size-4', zone === value ? 'opacity-100' : 'opacity-0')}
                      aria-hidden="true"
                    />
                    <span className="flex-1 truncate">{zone.replaceAll('_', ' ')}</span>
                    <span className="text-xs text-muted-foreground">{offset}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>

      {browser && browser !== value ? (
        <button
          type="button"
          disabled={disabled}
          onClick={() => onChange(browser)}
          className="inline-flex items-center gap-1 text-xs text-primary hover:underline disabled:opacity-50"
        >
          <LocateFixed className="size-3" aria-hidden="true" />
          Your browser is on {browser} — use that
        </button>
      ) : null}
    </div>
  );
}
