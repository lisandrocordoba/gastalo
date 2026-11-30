import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';

export interface ToastState {
  id: number;
  message: string;
  tone: 'success' | 'error' | 'info';
}

interface ToastProps {
  toast: ToastState | null;
  elevated?: boolean;
  onDismiss: () => void;
}

export function Toast({ toast, elevated = false, onDismiss }: ToastProps) {
  if (!toast) return null;

  const toneClasses =
    toast.tone === 'error'
      ? 'border-rose-400/40 bg-[#1c1014] text-rose-100'
      : toast.tone === 'info'
        ? 'border-white/18 bg-[var(--bg-surface-elevated)] text-[var(--text-primary)]'
        : 'border-emerald-400/35 bg-[#0e1b18] text-emerald-50';

  const Icon =
    toast.tone === 'error' ? AlertCircle : toast.tone === 'info' ? Info : CheckCircle2;
  const iconColor =
    toast.tone === 'error'
      ? 'text-[var(--negative)]'
      : toast.tone === 'info'
        ? 'text-[var(--text-secondary)]'
        : 'text-[var(--positive)]';

  const positionClass = elevated
    ? 'bottom-[calc(11.5rem+env(safe-area-inset-bottom))] sm:bottom-[5.25rem]'
    : 'bottom-[calc(4.75rem+env(safe-area-inset-bottom))] sm:bottom-5';

  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed right-4 z-[60] flex max-w-sm items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs font-medium shadow-2xl transition-all ${positionClass} ${toneClasses}`}
    >
      <Icon className={`h-4 w-4 shrink-0 ${iconColor}`} aria-hidden="true" />
      <span className="min-w-0 flex-1 leading-snug">{toast.message}</span>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Cerrar aviso"
        className="inline-flex min-h-[38px] min-w-[38px] shrink-0 items-center justify-center rounded-lg text-[var(--text-secondary)] transition hover:bg-white/10 hover:text-[var(--text-primary)] sm:min-h-[32px] sm:min-w-[32px]"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
