import { Cpu, Sparkles } from 'lucide-react';

import type { AiProvenance } from '@talentflow/types';

import { Badge } from '@/components/ui/badge';

const PROVIDER_LABELS: Record<string, string> = { anthropic: 'Claude', openai: 'OpenAI', heuristic: 'Offline' };

/** Says where an AI answer came from, and why a model did not answer when one should have. */
export function AiProvenanceBadge({ provenance }: { provenance: AiProvenance }) {
  if (provenance.mode === 'ai') {
    return (
      <Badge variant="secondary" className="gap-1" title={provenance.model ?? undefined} data-testid="ai-provenance">
        <Sparkles className="h-3 w-3" aria-hidden />
        {PROVIDER_LABELS[provenance.provider] ?? provenance.provider}
        {provenance.credits > 0 ? ` · ${provenance.credits} credit${provenance.credits === 1 ? '' : 's'}` : ''}
      </Badge>
    );
  }
  const reason =
    provenance.notice === 'credits_exhausted'
      ? 'AI credits are used up for this month, so this is the offline result.'
      : provenance.notice === 'model_failed'
        ? 'The AI model did not answer, so this is the offline result.'
        : 'No AI model is connected, so this comes from built-in rules.';
  return (
    <Badge variant="outline" className="gap-1" title={reason} data-testid="ai-provenance">
      <Cpu className="h-3 w-3" aria-hidden />
      Offline{provenance.notice ? ' (fallback)' : ''}
    </Badge>
  );
}

export function aiNoticeText(provenance: AiProvenance): string | null {
  if (provenance.notice === 'credits_exhausted') return 'AI credits are used up for this month, so this is the offline result.';
  if (provenance.notice === 'model_failed') return 'The AI model did not answer, so this is the offline result.';
  return null;
}
