import { BookOpen, Compass, Keyboard, MessageSquareText } from 'lucide-react';
import { Modal } from './Modal';

interface Props {
  open: boolean;
  onClose: () => void;
}

const SHORTCUTS: { key: string; desc: string }[] = [
  { key: 'N', desc: 'Registrar un nuevo movimiento' },
  { key: 'P', desc: 'Planificar un ítem nuevo (estando en Futuro)' },
  { key: 'Ctrl+V', desc: 'Pegar capturas dentro de Nuevo para sumar con IA' },
  { key: '/', desc: 'Ir a Movimientos y enfocar el buscador' },
  { key: '1 – 4', desc: 'Cambiar entre Panorama, Movimientos, Análisis y Futuro' },
  { key: '?', desc: 'Abrir esta guía rápida de ayuda y atajos' },
  { key: 'Esc', desc: 'Cerrar el diálogo o selector activo' },
];

export function HelpModal({ open, onClose }: Props) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Ayuda rápida y atajos"
      subtitle="Referencia del panel web y del bot de Telegram"
      maxWidthClass="max-w-lg"
    >
      <div className="space-y-4 text-xs">
        <section className="rounded-xl border border-white/10 bg-[var(--bg-surface-subtle)] p-3.5">
          <div className="mb-2 flex items-center gap-2 font-semibold text-[var(--text-primary)]">
            <Keyboard className="h-4 w-4 text-[var(--text-secondary)]" aria-hidden="true" />
            <h4>Atajos de teclado</h4>
          </div>
          <dl className="space-y-1.5">
            {SHORTCUTS.map((item) => (
              <div key={item.key} className="flex items-center justify-between gap-3">
                <dt className="text-[var(--text-secondary)]">{item.desc}</dt>
                <dd className="shrink-0">
                  <kbd className="rounded-md border border-white/15 bg-[var(--bg-surface-elevated)] px-2 py-0.5 font-mono text-xs font-semibold text-[var(--text-primary)]">
                    {item.key}
                  </kbd>
                </dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="rounded-xl border border-white/10 bg-[var(--bg-surface-subtle)] p-3.5">
          <div className="mb-2 flex items-center gap-2 font-semibold text-[var(--text-primary)]">
            <BookOpen className="h-4 w-4 text-[var(--positive)]" aria-hidden="true" />
            <h4>Cómo se calculan tarjetas y flujo real</h4>
          </div>
          <ul className="space-y-1.5 leading-relaxed text-[var(--text-secondary)]">
            <li>
              <strong className="text-[var(--text-primary)]">Compras con tarjeta:</strong> suman
              deuda en la tarjeta al instante, pero impactan en{' '}
              <strong className="text-[var(--text-primary)]">Gastos consumo</strong> recién cuando
              pagás el resumen.
            </li>
            <li>
              <strong className="text-[var(--text-primary)]">Terceros y compras compartidas:</strong>{' '}
              la parte de otra persona nunca ensucia tu consumo propio ni tus ingresos.
            </li>
            <li>
              <strong className="text-[var(--text-primary)]">Mes de presupuesto:</strong> te permite
              imputar un sueldo de fin de mes al mes siguiente en gráficos sin tocar saldos reales.
            </li>
          </ul>
        </section>

        <section className="rounded-xl border border-white/10 bg-[var(--bg-surface-subtle)] p-3.5">
          <div className="mb-2 flex items-center gap-2 font-semibold text-[var(--text-primary)]">
            <Compass className="h-4 w-4 text-[var(--filter-ink)]" aria-hidden="true" />
            <h4>Planificador y Futuro</h4>
          </div>
          <ul className="space-y-1.5 leading-relaxed text-[var(--text-secondary)]">
            <li>
              <strong className="text-[var(--text-primary)]">Planes y pagos agendados:</strong>{' '}
              creá presupuestos (ej. vacaciones) o ingresos esperados. Cada gasto asociado se
              descuenta del remanente sin doble conteo, y podés agendar pagos puntuales con fecha
              dentro del mismo plan.
            </li>
            <li>
              <strong className="text-[var(--text-primary)]">Flujo por mes:</strong> muestra tu
              saldo acumulado día a día. Tocá cualquier{' '}
              <strong className="text-[var(--text-primary)]">Resumen TC</strong> para desplegar sus
              compras en 1 pago, cuotas y fijos incluidos.
            </li>
            <li>
              <strong className="text-[var(--text-primary)]">Ajustar supuestos:</strong> cambiá
              cuentas base (ej. Solo reservas), modo conservador sin ingresos o activá un estimado
              mensual de gastos diarios.
            </li>
          </ul>
        </section>

        <section className="rounded-xl border border-white/10 bg-[var(--bg-surface-subtle)] p-3.5">
          <div className="mb-2 flex items-center gap-2 font-semibold text-[var(--text-primary)]">
            <MessageSquareText className="h-4 w-4 text-[var(--text-secondary)]" aria-hidden="true" />
            <h4>Bot de Telegram</h4>
          </div>
          <p className="leading-relaxed text-[var(--text-secondary)]">
            Enviá texto libre, nota de voz o foto de ticket para registrar al paso (ej.{' '}
            <span className="text-[var(--text-primary)]">“Café 3500 #hormiga”</span> o{' '}
            <span className="text-[var(--text-primary)]">“Zapatillas 120k en 3 cuotas”</span>).
          </p>
          <p className="mt-2 text-[var(--text-muted)]">
            Comandos: <code className="text-[var(--text-subtle)]">/lote</code>,{' '}
            <code className="text-[var(--text-subtle)]">/resumen</code>,{' '}
            <code className="text-[var(--text-subtle)]">/vencimientos</code>,{' '}
            <code className="text-[var(--text-subtle)]">/saldos</code>,{' '}
            <code className="text-[var(--text-subtle)]">/cuentas</code>,{' '}
            <code className="text-[var(--text-subtle)]">/fijos</code>,{' '}
            <code className="text-[var(--text-subtle)]">/futuro</code>,{' '}
            <code className="text-[var(--text-subtle)]">/ultimos</code>,{' '}
            <code className="text-[var(--text-subtle)]">/ayuda</code>.
          </p>
        </section>
      </div>
    </Modal>
  );
}
