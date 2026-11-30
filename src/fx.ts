import { ValidationError } from './db';
import type {
  Account,
  FxQuoteOption,
  FxQuoteSource,
  FxRatesInput,
  FxSettingsPatch,
  FxSnapshot,
  Transaction,
} from './types';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

const FX_CONFIG_KEY = 'fx_config';
const FX_CACHE_KEY = 'fx_cache';
const FX_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const FX_FETCH_TIMEOUT_MS = 3500;

const DOLAR_API_USD_URL = 'https://dolarapi.com/v1/dolares';
const DOLAR_API_BRL_URL = 'https://dolarapi.com/v1/cotizaciones/brl';

export type AutoFxUsdSource = 'mep' | 'oficial' | 'tarjeta' | 'blue';

export const VALID_FX_SOURCES = new Set<FxQuoteSource>([
  'mep',
  'oficial',
  'tarjeta',
  'blue',
  'manual',
]);

export const FX_SOURCE_LABELS: Record<FxQuoteSource, string> = {
  mep: 'MEP',
  oficial: 'Oficial',
  tarjeta: 'Tarjeta',
  blue: 'Blue',
  manual: 'Manual',
};

const CASA_TO_SOURCE: Record<string, AutoFxUsdSource> = {
  bolsa: 'mep',
  mep: 'mep',
  oficial: 'oficial',
  tarjeta: 'tarjeta',
  blue: 'blue',
};

const AUTO_FALLBACK_ORDER: AutoFxUsdSource[] = ['mep', 'oficial', 'tarjeta', 'blue'];

export interface StoredFxConfig {
  usd_source: FxQuoteSource;
  usd_manual_rate: number | null;
  brl_manual_rate: number | null;
}

export interface StoredFxCache {
  fetched_at: string;
  usd_rates: Partial<Record<AutoFxUsdSource, FxQuoteOption>>;
  brl_rate: FxQuoteOption | null;
}

const DEFAULT_FX_CONFIG: StoredFxConfig = {
  usd_source: 'mep',
  usd_manual_rate: null,
  brl_manual_rate: null,
};

function isVitestRuntime(): boolean {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return Boolean(proc?.env?.VITEST);
}

function normalizePositiveRate(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  return round2(value);
}

function parseStoredConfig(raw: string | null | undefined): StoredFxConfig {
  if (!raw) return { ...DEFAULT_FX_CONFIG };
  try {
    const parsed = JSON.parse(raw) as Partial<StoredFxConfig>;
    const usdSource =
      parsed.usd_source && VALID_FX_SOURCES.has(parsed.usd_source)
        ? parsed.usd_source
        : DEFAULT_FX_CONFIG.usd_source;
    return {
      usd_source: usdSource,
      usd_manual_rate: normalizePositiveRate(parsed.usd_manual_rate),
      brl_manual_rate: normalizePositiveRate(parsed.brl_manual_rate),
    };
  } catch {
    return { ...DEFAULT_FX_CONFIG };
  }
}

function parseQuoteOption(raw: unknown): FxQuoteOption | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const venta = normalizePositiveRate(obj.venta);
  if (venta === null) return null;
  const compra = normalizePositiveRate(obj.compra);
  const updatedAt =
    typeof obj.updated_at === 'string' && obj.updated_at.trim()
      ? obj.updated_at.trim()
      : typeof obj.fechaActualizacion === 'string' && obj.fechaActualizacion.trim()
        ? obj.fechaActualizacion.trim()
        : null;
  return { compra, venta, updated_at: updatedAt };
}

function parseStoredCache(raw: string | null | undefined): StoredFxCache | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredFxCache>;
    if (typeof parsed.fetched_at !== 'string' || !parsed.fetched_at.trim()) {
      return null;
    }
    const usdRates: Partial<Record<AutoFxUsdSource, FxQuoteOption>> = {};
    if (parsed.usd_rates && typeof parsed.usd_rates === 'object') {
      for (const key of AUTO_FALLBACK_ORDER) {
        const opt = parseQuoteOption(parsed.usd_rates[key]);
        if (opt) usdRates[key] = opt;
      }
    }
    const brlRate = parseQuoteOption(parsed.brl_rate);
    if (Object.keys(usdRates).length === 0 && !brlRate) {
      return null;
    }
    return {
      fetched_at: parsed.fetched_at,
      usd_rates: usdRates,
      brl_rate: brlRate,
    };
  } catch {
    return null;
  }
}

function isMissingSettingsTableError(err: unknown): boolean {
  return err instanceof Error && /no such table:\s*app_settings/i.test(err.message);
}

async function readAppSettings(
  db: D1Database,
  keys: string[]
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (keys.length === 0) return result;
  try {
    const placeholders = keys.map(() => '?').join(', ');
    const rows = await db
      .prepare(`SELECT key, value FROM app_settings WHERE key IN (${placeholders})`)
      .bind(...keys)
      .all<{ key: string; value: string }>();
    for (const row of rows.results ?? []) {
      result.set(row.key, row.value);
    }
  } catch (err) {
    if (!isMissingSettingsTableError(err)) {
      console.warn('Error reading app_settings:', err);
    }
  }
  return result;
}

async function writeAppSetting(db: D1Database, key: string, value: string): Promise<void> {
  const now = new Date().toISOString();
  try {
    await db
      .prepare(
        `INSERT INTO app_settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
      .bind(key, value, now)
      .run();
  } catch (err) {
    if (!isMissingSettingsTableError(err)) {
      throw err;
    }
  }
}

export async function getFxConfig(db: D1Database): Promise<StoredFxConfig> {
  const map = await readAppSettings(db, [FX_CONFIG_KEY]);
  return parseStoredConfig(map.get(FX_CONFIG_KEY));
}

export async function saveFxConfig(
  db: D1Database,
  patch: FxSettingsPatch
): Promise<StoredFxConfig> {
  const current = await getFxConfig(db);

  let nextSource = current.usd_source;
  if (patch.usd_source !== undefined) {
    if (!VALID_FX_SOURCES.has(patch.usd_source)) {
      throw new ValidationError(
        'Fuente de cotización inválida. Opciones: mep, oficial, tarjeta, blue, manual'
      );
    }
    nextSource = patch.usd_source;
  }

  let nextUsdManual = current.usd_manual_rate;
  if (patch.usd_manual_rate !== undefined) {
    if (patch.usd_manual_rate === null) {
      nextUsdManual = null;
    } else if (
      typeof patch.usd_manual_rate !== 'number' ||
      !Number.isFinite(patch.usd_manual_rate) ||
      patch.usd_manual_rate <= 0 ||
      patch.usd_manual_rate >= 1_000_000_000
    ) {
      throw new ValidationError('La cotización manual de USD debe ser un número mayor a 0');
    } else {
      nextUsdManual = round2(patch.usd_manual_rate);
    }
  }

  let nextBrlManual = current.brl_manual_rate;
  if (patch.brl_manual_rate !== undefined) {
    if (patch.brl_manual_rate === null) {
      nextBrlManual = null;
    } else if (
      typeof patch.brl_manual_rate !== 'number' ||
      !Number.isFinite(patch.brl_manual_rate) ||
      patch.brl_manual_rate <= 0 ||
      patch.brl_manual_rate >= 1_000_000_000
    ) {
      throw new ValidationError('La cotización manual de BRL debe ser un número mayor a 0');
    } else {
      nextBrlManual = round2(patch.brl_manual_rate);
    }
  }

  if (nextSource === 'manual' && nextUsdManual === null) {
    throw new ValidationError(
      'Ingresá una cotización manual válida mayor a 0 al elegir modo Manual'
    );
  }

  const nextConfig: StoredFxConfig = {
    usd_source: nextSource,
    usd_manual_rate: nextUsdManual,
    brl_manual_rate: nextBrlManual,
  };

  await writeAppSetting(db, FX_CONFIG_KEY, JSON.stringify(nextConfig));
  return nextConfig;
}

export async function fetchLiveDolarApiQuotes(
  fetcher: typeof fetch = fetch,
  nowMs = Date.now()
): Promise<StoredFxCache | null> {
  const makeInit = (): RequestInit => {
    const signal =
      typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(FX_FETCH_TIMEOUT_MS)
        : undefined;
    return {
      headers: { Accept: 'application/json' },
      ...(signal ? { signal } : {}),
    };
  };

  const [usdResult, brlResult] = await Promise.allSettled([
    fetcher(DOLAR_API_USD_URL, makeInit()),
    fetcher(DOLAR_API_BRL_URL, makeInit()),
  ]);

  const usdRates: Partial<Record<AutoFxUsdSource, FxQuoteOption>> = {};
  if (usdResult.status === 'fulfilled' && usdResult.value.ok) {
    try {
      const payload = (await usdResult.value.json()) as unknown;
      if (Array.isArray(payload)) {
        for (const row of payload) {
          if (!row || typeof row !== 'object') continue;
          const obj = row as Record<string, unknown>;
          const casa = typeof obj.casa === 'string' ? obj.casa.trim().toLowerCase() : '';
          const mappedKey = CASA_TO_SOURCE[casa];
          if (!mappedKey) continue;
          const opt = parseQuoteOption(obj);
          if (opt) {
            usdRates[mappedKey] = opt;
          }
        }
      }
    } catch {
      // Ignore malformed JSON from external quote provider
    }
  }

  let brlRate: FxQuoteOption | null = null;
  if (brlResult.status === 'fulfilled' && brlResult.value.ok) {
    try {
      const payload = (await brlResult.value.json()) as unknown;
      brlRate = parseQuoteOption(payload);
    } catch {
      // Ignore malformed JSON from external quote provider
    }
  }

  if (Object.keys(usdRates).length === 0 && !brlRate) {
    return null;
  }

  return {
    fetched_at: new Date(nowMs).toISOString(),
    usd_rates: usdRates,
    brl_rate: brlRate,
  };
}

export function deriveImpliedFxRates(
  transactions: Pick<
    Transaction,
    'type' | 'amount' | 'currency' | 'account_id' | 'to_account_id' | 'to_amount' | 'occurred_at' | 'created_at'
  >[],
  accounts: Pick<Account, 'id' | 'currency'>[]
): FxRatesInput {
  const accCurrencyMap = new Map(accounts.map((a) => [a.id, a.currency]));
  const sorted = [...transactions]
    .filter(
      (tx) =>
        tx.type === 'transfer' &&
        tx.to_account_id !== null &&
        tx.to_amount !== null &&
        tx.to_amount !== undefined &&
        tx.to_amount > 0 &&
        tx.amount > 0
    )
    .sort(
      (a, b) =>
        b.occurred_at.localeCompare(a.occurred_at) || b.created_at.localeCompare(a.created_at)
    );

  let usdToArs: number | null = null;
  let brlToArs: number | null = null;

  for (const tx of sorted) {
    const dstCurrency = tx.to_account_id ? accCurrencyMap.get(tx.to_account_id) : undefined;
    if (!dstCurrency || dstCurrency === tx.currency) continue;

    if (usdToArs === null) {
      if (tx.currency === 'ARS' && dstCurrency === 'USD') {
        usdToArs = round2(tx.amount / tx.to_amount!);
      } else if (tx.currency === 'USD' && dstCurrency === 'ARS') {
        usdToArs = round2(tx.to_amount! / tx.amount);
      }
    }
    if (brlToArs === null) {
      if (tx.currency === 'ARS' && dstCurrency === 'BRL') {
        brlToArs = round2(tx.amount / tx.to_amount!);
      } else if (tx.currency === 'BRL' && dstCurrency === 'ARS') {
        brlToArs = round2(tx.to_amount! / tx.amount);
      }
    }
    if (usdToArs !== null && brlToArs !== null) break;
  }

  return { usd_to_ars: usdToArs, brl_to_ars: brlToArs };
}

export function fxSnapshotToRates(snapshot: FxSnapshot | null | undefined): FxRatesInput | undefined {
  if (!snapshot) return undefined;
  const usd = normalizePositiveRate(snapshot.usd_to_ars);
  const brl = normalizePositiveRate(snapshot.brl_to_ars);
  if (usd === null && brl === null) return undefined;
  return { usd_to_ars: usd, brl_to_ars: brl };
}

export async function resolveFxSnapshot(
  db: D1Database,
  options: {
    forceRefresh?: boolean;
    allowNetwork?: boolean;
    fetcher?: typeof fetch;
    nowMs?: number;
    fallbackTransactions?: Pick<
      Transaction,
      'type' | 'amount' | 'currency' | 'account_id' | 'to_account_id' | 'to_amount' | 'occurred_at' | 'created_at'
    >[];
    accounts?: Pick<Account, 'id' | 'currency'>[];
  } = {}
): Promise<FxSnapshot> {
  const settings = await readAppSettings(db, [FX_CONFIG_KEY, FX_CACHE_KEY]);
  const config = parseStoredConfig(settings.get(FX_CONFIG_KEY));
  let cache = parseStoredCache(settings.get(FX_CACHE_KEY));

  const nowMs = options.nowMs ?? Date.now();
  const cacheAgeMs = cache ? nowMs - Date.parse(cache.fetched_at) : Number.POSITIVE_INFINITY;
  const isCacheFresh = Number.isFinite(cacheAgeMs) && cacheAgeMs >= 0 && cacheAgeMs < FX_CACHE_TTL_MS;
  const allowNetwork =
    options.allowNetwork !== undefined
      ? options.allowNetwork
      : options.fetcher !== undefined || !isVitestRuntime();

  let fetchFailed = false;
  if (allowNetwork && (options.forceRefresh || !cache || !isCacheFresh)) {
    const live = await fetchLiveDolarApiQuotes(options.fetcher ?? fetch, nowMs);
    if (live) {
      // Preserve any currency from previous cache if one endpoint had a transient hiccup
      const merged: StoredFxCache = {
        fetched_at: live.fetched_at,
        usd_rates:
          Object.keys(live.usd_rates).length > 0 ? live.usd_rates : (cache?.usd_rates ?? {}),
        brl_rate: live.brl_rate ?? cache?.brl_rate ?? null,
      };
      cache = merged;
      try {
        await writeAppSetting(db, FX_CACHE_KEY, JSON.stringify(merged));
      } catch (err) {
        console.warn('Error persisting fx_cache:', err);
      }
    } else {
      fetchFailed = true;
    }
  }

  const implied =
    allowNetwork && options.fallbackTransactions && options.accounts
      ? deriveImpliedFxRates(options.fallbackTransactions, options.accounts)
      : { usd_to_ars: null, brl_to_ars: null };

  const availableUsdRates = cache?.usd_rates ?? {};
  const availableBrlRate = cache?.brl_rate ?? null;

  let usdToArs: number | null = null;
  let isManual = false;
  let sourceLabel = FX_SOURCE_LABELS[config.usd_source];

  if (config.usd_source === 'manual' && config.usd_manual_rate !== null) {
    usdToArs = config.usd_manual_rate;
    isManual = true;
    sourceLabel = 'Manual';
  } else {
    const preferred: AutoFxUsdSource =
      config.usd_source === 'manual' ? 'mep' : config.usd_source;
    const direct = availableUsdRates[preferred];
    if (direct) {
      usdToArs = direct.venta;
      sourceLabel = FX_SOURCE_LABELS[preferred];
    } else {
      let picked: AutoFxUsdSource | null = null;
      for (const fallbackKey of AUTO_FALLBACK_ORDER) {
        if (availableUsdRates[fallbackKey]) {
          usdToArs = availableUsdRates[fallbackKey]!.venta;
          picked = fallbackKey;
          break;
        }
      }
      if (picked) {
        sourceLabel = FX_SOURCE_LABELS[picked];
      } else if (implied.usd_to_ars !== null && implied.usd_to_ars !== undefined) {
        usdToArs = implied.usd_to_ars;
        sourceLabel = 'Último pago';
      } else {
        usdToArs = null;
        sourceLabel = 'Sin cotización';
      }
    }
  }

  const brlToArs =
    config.brl_manual_rate ??
    availableBrlRate?.venta ??
    (implied.brl_to_ars !== undefined ? implied.brl_to_ars : null);

  const finalAgeMs = cache ? nowMs - Date.parse(cache.fetched_at) : Number.POSITIVE_INFINITY;
  const isStale =
    !isManual &&
    (fetchFailed || (cache !== null && (!Number.isFinite(finalAgeMs) || finalAgeMs >= FX_CACHE_TTL_MS)));

  return {
    usd_source: config.usd_source,
    usd_to_ars: usdToArs,
    brl_to_ars: brlToArs,
    usd_manual_rate: config.usd_manual_rate,
    brl_manual_rate: config.brl_manual_rate,
    available_usd_rates: availableUsdRates,
    available_brl_rate: availableBrlRate,
    fetched_at: cache?.fetched_at ?? null,
    is_manual: isManual,
    is_stale: isStale,
    source_label: sourceLabel,
  };
}
