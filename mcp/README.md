# Gasti Personal — Servidor MCP (`mcp/`)

Servidor **Model Context Protocol (MCP)** local sobre `stdio` que permite a agentes de IA (T3 Code, Claude Desktop, Cursor, etc.) consultar y operar una instancia de **Gasti Personal** a través de su API REST autenticada (`/api/*`), sin tocar el bundle del Worker de Cloudflare ni exponer tokens al LLM.

## Instalación y compilación

```bash
npm --prefix mcp install
npm run build:mcp
npm run test:mcp
```

## Variables de entorno

| Variable | Obligatoria | Descripción |
| :--- | :---: | :--- |
| `GASTI_API_URL` | Sí | URL base del Worker (ej. `https://<tu-worker-staging>.workers.dev`). |
| `GASTI_TOKEN` | Sí | `DASHBOARD_TOKEN` (Bearer) de la instancia objetivo. |
| `GASTI_READ_ONLY` | No | `true` o `1` para exponer **únicamente** las 5 tools de lectura y bloquear cualquier escritura o envío real de alertas (recomendado si se conecta a producción). |

## Capacidades expuestas

### Tools de lectura (siempre activas)
- `gasti_get_overview`: resumen del período, saldos de cuentas, resúmenes de tarjetas, alertas vencidas, FX y `plannerSettings`.
- `gasti_list_catalog`: cuentas, categorías, etiquetas, fijos y planes (con pagos agendados).
- `gasti_list_transactions`: listado filtrable por fecha, cuenta, categoría, etiqueta, tipo o búsqueda (acepta ID o nombre).
- `gasti_simulate_liquidity`: simula el flujo de caja de `Futuro` (`1 | 3 | 6` meses, preset `savings_only`, modo conservador y gastos diarios).
- `gasti_preview_card_alerts`: previsualiza (`dryRun`) alertas de vencimiento para cualquier fecha (permite `send: true` solo fuera de `GASTI_READ_ONLY`).

### Tools de escritura (deshabilitadas si `GASTI_READ_ONLY=true`)
- `gasti_create_transaction` *(soporta compras compartidas, cuotas, transferencias multimoneda y vinculación a planes)*
- `gasti_update_transaction` / `gasti_delete_transaction`
- `gasti_pay_card_statement`
- `gasti_reconcile_account`
- `gasti_manage_planned` *(planes + pagos agendados)*
- `gasti_manage_recurring` *(gastos/ingresos fijos y suscripciones)*
- `gasti_update_planner_settings` *(activa/ajusta gastos diarios estimados en `Futuro`)*

### Resources y Prompts
- Resources: `gasti://overview/current`, `gasti://catalog`
- Prompt: `audit_monthly_finances`

## Ejemplo de configuración en un cliente MCP (`stdio`)

```json
{
  "mcpServers": {
    "gasti-staging": {
      "command": "node",
      "args": ["/ruta/absoluta/al/repo/mcp/dist/index.js"],
      "env": {
        "GASTI_API_URL": "https://<tu-worker-staging>.workers.dev",
        "GASTI_TOKEN": "<tu-dashboard-token-de-staging>",
        "GASTI_READ_ONLY": "false"
      }
    }
  }
}
```
