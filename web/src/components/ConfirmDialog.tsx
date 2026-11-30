import { AlertTriangle } from 'lucide-react';
import { Modal } from './Modal';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  error?: string;
  onCancel: () => void;
  onConfirm: () => void | Promise<void>;
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Confirmar',
  cancelLabel = 'Cancelar',
  danger = true,
  busy = false,
  error = '',
  onCancel,
  onConfirm,
}: ConfirmDialogProps) {
  return (
    <Modal
      open={open}
      onClose={() => {
        if (!busy) onCancel();
      }}
      title={title}
      maxWidthClass="max-w-sm"
    >
      <div className="space-y-4">
        <div className="flex items-start gap-3 rounded-xl border border-white/8 bg-[#0e1116] p-3">
          <AlertTriangle
            className={`mt-0.5 h-4 w-4 shrink-0 ${danger ? 'text-[#f87171]' : 'text-[#fbbf24]'}`}
            aria-hidden="true"
          />
          <p className="text-sm leading-relaxed text-[#d3dae6]">{message}</p>
        </div>

        {error && (
          <p
            role="alert"
            className="rounded-xl border border-rose-400/35 bg-rose-400/10 px-3 py-2 text-xs text-[#f87171]"
          >
            {error}
          </p>
        )}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="min-h-[40px] rounded-xl border border-white/12 px-4 py-2 text-xs font-medium text-[#d3dae6] transition hover:bg-white/6 disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void onConfirm()}
            className={`min-h-[40px] rounded-xl px-4 py-2 text-xs font-semibold transition disabled:opacity-50 ${
              danger
                ? 'bg-[#dc2626] text-white hover:bg-[#ef4444]'
                : 'bg-[var(--action-bg)] text-[var(--action-ink)] hover:bg-[var(--action-bg-hover)]'
            }`}
          >
            {busy ? 'Procesando...' : confirmLabel}
          </button>
        </div>
      </div>
    </Modal>
  );
}
