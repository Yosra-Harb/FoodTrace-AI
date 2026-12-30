import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Archive, X } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext';

interface ReasonDialogProps {
  open: boolean;
  title: string;
  message: string;
  reasonLabel?: string;
  reasonPlaceholder?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'warning' | 'danger' | 'primary';
  minLength?: number;
  onConfirm: (reason: string) => void;
  onCancel: () => void;
}

export const ReasonDialog: React.FC<ReasonDialogProps> = ({
  open,
  title,
  message,
  reasonLabel,
  reasonPlaceholder,
  confirmLabel,
  cancelLabel,
  tone = 'warning',
  minLength = 3,
  onConfirm,
  onCancel,
}) => {
  const { t } = useI18n();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setReason('');
    setError(null);
    const timer = setTimeout(() => inputRef.current?.focus(), 0);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onCancel]);

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = reason.trim();
    if (trimmed.length < minLength) {
      setError(
        t(
          `يرجى إدخال سبب واضح (${minLength} أحرف على الأقل).`,
          `Please enter a clear reason (at least ${minLength} characters).`
        )
      );
      return;
    }
    try {
      setError(null);
      onConfirm(trimmed);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('تعذر تنفيذ العملية.', 'Unable to complete operation.')
      );
    }
  };

  const iconBgClass =
    tone === 'danger'
      ? 'bg-red-50 text-red-700'
      : tone === 'warning'
        ? 'bg-amber-50 text-amber-700'
        : 'bg-emerald-50 text-[#059669]';

  const confirmBtnClass =
    tone === 'danger'
      ? 'bg-red-700 hover:bg-red-800'
      : tone === 'warning'
        ? 'bg-amber-700 hover:bg-amber-800'
        : 'bg-[#064E3B] hover:bg-[#059669]';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="reason-dialog-title"
    >
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-lg">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${iconBgClass}`}>
              {tone === 'primary' ? (
                <Archive className="h-5 w-5" aria-hidden="true" />
              ) : (
                <AlertTriangle className="h-5 w-5" aria-hidden="true" />
              )}
            </div>
            <h2 id="reason-dialog-title" className="text-base font-semibold text-[#0F172A]">
              {title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label={t('إغلاق', 'Close')}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <p className="mt-3 text-xs leading-relaxed text-slate-600">{message}</p>

        <form onSubmit={handleSubmit} className="mt-4 space-y-3">
          {error && (
            <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-800">
              {error}
            </div>
          )}

          <div>
            <label htmlFor="reason-dialog-input" className="block text-xs font-medium text-slate-700 mb-1">
              {reasonLabel ?? t('السبب الموثق *', 'Documented Reason *')}
            </label>
            <input
              ref={inputRef}
              id="reason-dialog-input"
              required
              minLength={minLength}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={
                reasonPlaceholder ??
                t('مثال: إيقاف الصنف موسميًا أو تصحيح قراءة مدخلة...', 'e.g. Seasonal discontinuation or data correction...')
              }
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-[#0F172A]"
            />
          </div>

          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              {cancelLabel ?? t('إلغاء', 'Cancel')}
            </button>
            <button
              type="submit"
              className={`rounded-lg px-4 py-2 text-xs font-semibold text-white whitespace-nowrap ${confirmBtnClass}`}
            >
              {confirmLabel ?? t('تأكيد', 'Confirm')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
