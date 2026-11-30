# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Usuario principal:** el dueño de la instancia, que usa el producto a diario como su gestor personal de ingresos y gastos.
- **Audiencia secundaria:** usuarios técnicos que clonan el repositorio público para auto-hostear su propia instancia agnóstica a `$0/mes`.

## Product Purpose

Centralizar la gestión de finanzas personales (ingresos, gastos, cuentas líquidas, reservas, tarjetas de crédito, cuotas, compras compartidas de terceros, gastos fijos y proyección a 3 meses) sin costos mensuales de infraestructura.

El flujo combina captura rápida por Telegram con una interfaz web intuitiva donde la prioridad es encontrar con facilidad la métrica, saldo o vencimiento que se busca. El éxito del producto es poder registrar un movimiento en segundos al paso y consultar o conciliar el estado financiero real sin ambigüedades ni doble contabilización.

## Positioning

Sistema personal auto-hosteable a `$0/mes` sobre Cloudflare Workers + D1 que une dos piezas integradas:

- **Captura multimodal sin fricción por Telegram** (texto libre, notas de voz y fotos de tickets interpretados con Gemini `gemini-3.5-flash-lite`) con respuesta explícita `unsupported` cuando una operación exige edición fina en el Dashboard.
- **Contabilidad real de flujo de efectivo para tarjetas (Opción B):** las compras con tarjeta acumulan deuda al instante pero impactan el consumo `cash` recién al pagar el resumen (`statement_month`), soportando días de cierre (`closing_day`) y vencimiento (`due_day`), pagos parciales/múltiples (`pending` / `partial` / `paid`), liquidación entre monedas (`to_amount` / `source_amount`), gastos de terceros aislados del consumo propio, mes contable opcional (`budget_month`) y atribución de ítems pagados al filtrar (`paid_statement_items`).
- **Repositorio 100% agnóstico de arranque limpio (*zero-account*):** ninguna cuenta, banco, tarjeta ni persona real está hardcodeada en el código público.

## Operating Context

- **Bot de Telegram (chat privado):** canal principal para registrar gastos/ingresos/cuotas/compartidos/transferencias al paso, hacer ajustes rápidos inmediatos vía botones inline y realizar consultas breves (`/resumen`, `/mes`, `/saldos`, `/futuro`, `/fijos`, `/cuentas`, `/ultimos`).
- **Dashboard Web (PWA + Telegram Mini App):** usado tanto en celular como en escritorio para revisar saldos actuales, métricas del período, alertas de resúmenes vencidos, detalle y pago de tarjetas, gráficos y filtros cruzados (cuenta, categoría, etiqueta, compras con TC), conciliación manual de saldos, gestión de gastos fijos/proyección a 3 meses contra ahorros y exportación CSV.
- **Entornos de ejecución:** desarrollo local (`wrangler dev` + Vite en `web/`), ambiente `staging` opcional con bot y D1 aislados, y producción en Cloudflare Workers + D1.

## Capabilities and Constraints

- **Monedas soportadas:** estrictamente acotadas a `ARS` (`$`), `USD` (`US$`) y `BRL` (`R$`) en API, motor contable, Gemini y UI, incluyendo transferencias y pagos de resumen multimoneda con montos explícitos (sin inventar tipos de cambio).
- **Tipos de cuenta y arranque limpio:** `wallet`, `savings`, `cash` y `credit_card`; una instancia nueva inicia con `0` cuentas, `22` categorías base (`18` de gasto + `4` de ingreso) y `5` etiquetas base, todas editables.
- **Invariantes contables y de UI:**
  - `occurred_at` manda siempre en saldos reales; `budget_month` solo reasigna la atribución en KPIs, gráficos y listados.
  - `third_party` y `third_party_repayment` nunca suman a ingresos ni consumo personal.
  - Los modales principales (`AccountModal`, `RecurringModal`, `TransactionModal`) mantienen una fuente única de verdad en `web/src/App.tsx`.
  - Migraciones D1 numeradas e inmutables (`migrations/0001_...` en adelante).
- **Restricciones operativas y de seguridad:**
  - Operación `$0/mes` dentro del Free Tier de Cloudflare (Workers, D1 y Workers Static Assets), sin servicios pagos obligatorios.
  - Seguridad *fail-closed* por defecto (`TELEGRAM_WEBHOOK_SECRET`, `ALLOWED_TELEGRAM_USER_ID`, `DASHBOARD_TOKEN`, `auth_date` obligatorio en Telegram `initData`, validación de chat privado y comparación en tiempo constante vía SHA-256).
  - Higiene de repositorio público: `wrangler.toml`, `.dev.vars`, `.wrangler/` e `imports/` permanecen fuera de Git.
- **Decisiones explícitamente abiertas / no lanzadas:**
  - El nombre actual ("Gasti Personal") puede cambiar en el futuro.
  - Las líneas de `docs/ROADMAP.md` (Grupos/Personas, login por PIN/magic-link y alertas proactivas de vencimiento por Telegram) son planes futuros, no capacidades actuales.

## Brand Commitments

- **Nombre de trabajo:** **Gasti Personal** (nombre corto: **Gasti**), abierto a cambio futuro (no bloqueado).
- **Idioma y voz confirmados:** español argentino/rioplatense (`es-AR`, voseo como *"Creá"*, *"Ingresá"*, *"Empezá"*), tono claro, directo y práctico.

## Evidence on Hand

- **Código y especificaciones reales en el repositorio:** Worker/API y bot (`src/`), frontend React/Vite (`web/src/`, `web/public/manifest.webmanifest`), esquema D1 (`migrations/`), suite de tests (`test/core.test.ts`) y documentación técnica (`README.md`, `AGENTS.md`, `docs/ARQUITECTURA.md`, `docs/MODELO_DATOS.md`, `docs/TELEGRAM_BOT.md`, `docs/PLAN_V3_AGNOSTICO.md`, `docs/ROADMAP.md`).
- **Ausencias explícitas (no fabricar):** no existen testimonios de usuarios externos, casos de estudio, menciones de prensa, métricas comerciales ni guías gráficas externas; tampoco debe incluirse ningún dato financiero personal real en el repositorio.

## Product Principles

1. **Métricas encontrables al instante:** aunque la carga diaria apunte al bot de Telegram, la interfaz web debe ser intuitiva y permitir encontrar de inmediato el saldo, gasto, resumen o proyección que el usuario busca.
2. **Fidelidad al flujo real de caja:** cada cifra visible en tarjetas, gráficos y listados debe ser consistente con la contabilidad Opción B, sin doble contabilización ni mezcla de gastos propios con terceros.
3. **Captura ágil en chat, precisión en el Dashboard:** Telegram resuelve registro rápido y consultas al paso; las ediciones históricas, conciliaciones, pagos con cargos y análisis multi-período pertenecen al Dashboard.
4. **Cero costo, *fail-closed* y agnóstico por diseño:** preservar el despliegue `$0/mes` en Cloudflare Free Tier, la seguridad cerrada por defecto y un repositorio público 100% libre de datos personales.
5. **Consistencia de idioma y monedas:** mantener la comunicación en español rioplatense claro y respetar límites estrictos entre `ARS`, `USD` y `BRL` sin asumir cotizaciones implícitas.

## Accessibility & Inclusion

No hay un estándar formal de cumplimiento (como WCAG AA) exigido por el momento. La expectativa práctica es ofrecer lectura clara de cifras financieras y uso cómodo tanto en celular (PWA y Telegram Mini App) como en escritorio.
