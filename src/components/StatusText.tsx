import React from 'react';
import { AlertCircle, CheckCircle2, Clock, HelpCircle, XCircle } from 'lucide-react';

export type SemanticTone = 'success' | 'warning' | 'danger' | 'neutral';

interface StatusTextProps {
  tone: SemanticTone;
  label: string;
}

const TONE_CONFIG: Record<
  SemanticTone,
  { textClass: string; Icon: React.ComponentType<{ className?: string }> }
> = {
  success: { textClass: 'text-emerald-700', Icon: CheckCircle2 },
  warning: { textClass: 'text-amber-700', Icon: AlertCircle },
  danger: { textClass: 'text-red-700', Icon: XCircle },
  neutral: { textClass: 'text-slate-600', Icon: Clock },
};

/**
 * Displays semantic operational status using both icon + explicit text label
 * (never color alone, avoiding pill clutter).
 */
export const StatusText: React.FC<StatusTextProps> = ({ tone, label }) => {
  const cfg = TONE_CONFIG[tone] ?? { textClass: 'text-slate-600', Icon: HelpCircle };
  const Icon = cfg.Icon;

  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${cfg.textClass}`}>
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
};
