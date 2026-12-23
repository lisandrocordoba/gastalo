#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { GastiApiClient } from './client.js';
import { createGastiMcpServer } from './server.js';

function parseBoolEnv(raw: string | undefined): boolean {
  if (!raw) return false;
  const norm = raw.trim().toLowerCase();
  return norm === '1' || norm === 'true' || norm === 'yes';
}

async function main(): Promise<void> {
  const baseUrl = process.env.GASTI_API_URL ?? '';
  const token = process.env.GASTI_TOKEN ?? '';
  const readOnly = parseBoolEnv(process.env.GASTI_READ_ONLY);

  if (!baseUrl.trim() || !token.trim()) {
    console.error(
      '[gasti-mcp] Faltan variables de entorno obligatorias: GASTI_API_URL y GASTI_TOKEN.'
    );
    process.exit(1);
  }

  const client = new GastiApiClient({
    baseUrl,
    token,
    readOnly,
  });

  const server = createGastiMcpServer(client);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(
    `[gasti-mcp] Conectado por stdio -> ${client.baseUrl} (${readOnly ? 'solo lectura' : 'lectura/escritura'})`
  );
}

main().catch((err) => {
  console.error('[gasti-mcp] Error fatal:', err instanceof Error ? err.message : err);
  process.exit(1);
});
