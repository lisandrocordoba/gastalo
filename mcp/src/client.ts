import type {
  AccountWithBalance,
  BootstrapResponse,
  CardAlertsRunResponse,
  Category,
  PlannedCommitment,
  PlannedItem,
  PlannerSettings,
  RecurringItem,
  Tag,
  Transaction,
} from './types.js';

export class GastiApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'GastiApiError';
    this.status = status;
  }
}

export interface GastiClientConfig {
  baseUrl: string;
  token: string;
  readOnly?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export function normalizeLookup(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function resolveNamedEntity<T extends { id: string; name: string }>(
  items: T[],
  query: string,
  entityLabel: string
): T {
  const trimmed = query.trim();
  if (!trimmed) {
    throw new Error(`${entityLabel} vacío`);
  }
  const exactId = items.find((i) => i.id === trimmed);
  if (exactId) return exactId;

  const norm = normalizeLookup(trimmed);
  const exactName = items.filter((i) => normalizeLookup(i.name) === norm);
  if (exactName.length === 1) return exactName[0];
  if (exactName.length > 1) {
    throw new Error(
      `Múltiples ${entityLabel} coinciden con "${query}": ${exactName
        .map((i) => `${i.name} (${i.id})`)
        .join(', ')}. Usá el ID exacto.`
    );
  }

  const partial = items.filter((i) => normalizeLookup(i.name).includes(norm));
  if (partial.length === 1) return partial[0];
  if (partial.length > 1) {
    throw new Error(
      `Búsqueda ambigua de ${entityLabel} para "${query}": ${partial
        .map((i) => `${i.name} (${i.id})`)
        .join(', ')}. Especificá el nombre exacto o ID.`
    );
  }

  const available = items
    .slice(0, 20)
    .map((i) => `${i.name} (${i.id})`)
    .join(', ');
  throw new Error(
    `No se encontró ${entityLabel} "${query}". Disponibles: ${available || 'ninguno'}.`
  );
}

export class GastiApiClient {
  readonly baseUrl: string;
  readonly readOnly: boolean;
  private readonly token: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(config: GastiClientConfig) {
    const cleanUrl = config.baseUrl.trim().replace(/\/+$/, '');
    if (!/^https?:\/\/.+/.test(cleanUrl)) {
      throw new Error('GASTI_API_URL debe ser una URL http(s) válida');
    }
    const cleanToken = config.token.trim();
    if (!cleanToken) {
      throw new Error('GASTI_TOKEN es obligatorio');
    }
    this.baseUrl = cleanUrl;
    this.token = cleanToken;
    this.readOnly = Boolean(config.readOnly);
    this.timeoutMs = config.timeoutMs ?? 20_000;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  private assertWritable(action: string): void {
    if (this.readOnly) {
      throw new GastiApiError(
        403,
        `Modo solo lectura activo (GASTI_READ_ONLY=true): no se permite "${action}".`
      );
    }
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${this.token}`,
        Accept: 'application/json',
      };
      const init: RequestInit = {
        method,
        headers,
        signal: controller.signal,
      };
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(body);
      }

      const res = await this.fetchImpl(`${this.baseUrl}${path}`, init);
      const text = await res.text();
      let data: unknown = null;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = text;
        }
      }

      if (!res.ok) {
        const msg =
          data && typeof data === 'object' && 'error' in data && typeof (data as { error: unknown }).error === 'string'
            ? (data as { error: string }).error
            : `HTTP ${res.status} en ${method} ${path}`;
        throw new GastiApiError(res.status, msg);
      }
      return data as T;
    } catch (err) {
      if (err instanceof GastiApiError) throw err;
      if (err instanceof Error && err.name === 'AbortError') {
        throw new GastiApiError(504, `Timeout (${this.timeoutMs}ms) consultando ${method} ${path}`);
      }
      throw new GastiApiError(
        502,
        err instanceof Error ? `Error de red: ${err.message}` : 'Error de red'
      );
    } finally {
      clearTimeout(timer);
    }
  }

  getHealth(): Promise<{ ok: boolean; env: string }> {
    return this.request('GET', '/api/health');
  }

  getBootstrap(params?: {
    month?: string;
    from?: string;
    to?: string;
    basis?: 'cash' | 'accrual';
    statementMonth?: string;
  }): Promise<BootstrapResponse> {
    const qs = new URLSearchParams();
    if (params?.month) qs.set('month', params.month);
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    if (params?.basis) qs.set('basis', params.basis);
    if (params?.statementMonth) qs.set('statementMonth', params.statementMonth);
    const query = qs.toString();
    return this.request('GET', `/api/bootstrap${query ? `?${query}` : ''}`);
  }

  async listAccounts(): Promise<AccountWithBalance[]> {
    const res = await this.request<{ accounts: AccountWithBalance[] }>('GET', '/api/accounts');
    return res.accounts;
  }

  async listCategories(): Promise<Category[]> {
    const res = await this.request<{ categories: Category[] }>('GET', '/api/categories');
    return res.categories;
  }

  async listTags(): Promise<Tag[]> {
    const res = await this.request<{ tags: Tag[] }>('GET', '/api/tags');
    return res.tags;
  }

  async listRecurring(): Promise<RecurringItem[]> {
    const res = await this.request<{ recurringItems: RecurringItem[] }>('GET', '/api/recurring');
    return res.recurringItems;
  }

  async listPlanned(): Promise<PlannedItem[]> {
    const res = await this.request<{ plannedItems: PlannedItem[] }>('GET', '/api/planned');
    return res.plannedItems;
  }

  async listPlannedTransactions(planId: string): Promise<Transaction[]> {
    const res = await this.request<{ transactions: Transaction[] }>(
      'GET',
      `/api/planned/${encodeURIComponent(planId)}/transactions`
    );
    return res.transactions;
  }

  async listPlannedCommitments(planId: string): Promise<PlannedCommitment[]> {
    const res = await this.request<{ commitments: PlannedCommitment[] }>(
      'GET',
      `/api/planned/${encodeURIComponent(planId)}/commitments`
    );
    return res.commitments;
  }

  async listTransactions(params?: {
    month?: string;
    from?: string;
    to?: string;
    accountId?: string;
    categoryId?: string;
    tagId?: string;
    type?: string;
    search?: string;
    limit?: number;
  }): Promise<Transaction[]> {
    const qs = new URLSearchParams();
    if (params?.month) qs.set('month', params.month);
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    if (params?.accountId) qs.set('accountId', params.accountId);
    if (params?.categoryId) qs.set('categoryId', params.categoryId);
    if (params?.tagId) qs.set('tagId', params.tagId);
    if (params?.type) qs.set('type', params.type);
    if (params?.search) qs.set('search', params.search);
    if (params?.limit !== undefined) qs.set('limit', String(params.limit));
    const query = qs.toString();
    const res = await this.request<{ transactions: Transaction[] }>(
      'GET',
      `/api/transactions${query ? `?${query}` : ''}`
    );
    return res.transactions;
  }

  async createTransaction(payload: Record<string, unknown>): Promise<Transaction> {
    this.assertWritable('createTransaction');
    const res = await this.request<{ transaction: Transaction }>('POST', '/api/transactions', payload);
    return res.transaction;
  }

  async createSharedPurchase(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    this.assertWritable('createSharedPurchase');
    return this.request('POST', '/api/transactions/shared', payload);
  }

  async updateTransaction(id: string, patch: Record<string, unknown>): Promise<Transaction> {
    this.assertWritable('updateTransaction');
    const res = await this.request<{ transaction: Transaction }>(
      'PATCH',
      `/api/transactions/${encodeURIComponent(id)}`,
      patch
    );
    return res.transaction;
  }

  async deleteTransaction(id: string): Promise<{ ok: boolean }> {
    this.assertWritable('deleteTransaction');
    return this.request('DELETE', `/api/transactions/${encodeURIComponent(id)}`);
  }

  async payCardStatement(cardId: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    this.assertWritable('payCardStatement');
    return this.request(
      'POST',
      `/api/cards/${encodeURIComponent(cardId)}/pay-statement`,
      payload
    );
  }

  async reconcileAccount(accountId: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    this.assertWritable('reconcileAccount');
    return this.request(
      'POST',
      `/api/accounts/${encodeURIComponent(accountId)}/reconcile`,
      payload
    );
  }

  async createPlannedItem(payload: Record<string, unknown>): Promise<PlannedItem> {
    this.assertWritable('createPlannedItem');
    const res = await this.request<{ plannedItem: PlannedItem }>('POST', '/api/planned', payload);
    return res.plannedItem;
  }

  async updatePlannedItem(id: string, patch: Record<string, unknown>): Promise<PlannedItem> {
    this.assertWritable('updatePlannedItem');
    const res = await this.request<{ plannedItem: PlannedItem }>(
      'PATCH',
      `/api/planned/${encodeURIComponent(id)}`,
      patch
    );
    return res.plannedItem;
  }

  async deletePlannedItem(id: string): Promise<{ ok: boolean }> {
    this.assertWritable('deletePlannedItem');
    return this.request('DELETE', `/api/planned/${encodeURIComponent(id)}`);
  }

  async createPlannedCommitment(
    planId: string,
    payload: Record<string, unknown>
  ): Promise<PlannedCommitment> {
    this.assertWritable('createPlannedCommitment');
    const res = await this.request<{ commitment: PlannedCommitment }>(
      'POST',
      `/api/planned/${encodeURIComponent(planId)}/commitments`,
      payload
    );
    return res.commitment;
  }

  async deletePlannedCommitment(planId: string, commitmentId: string): Promise<{ ok: boolean }> {
    this.assertWritable('deletePlannedCommitment');
    return this.request(
      'DELETE',
      `/api/planned/${encodeURIComponent(planId)}/commitments/${encodeURIComponent(commitmentId)}`
    );
  }

  async realizePlannedCommitment(
    planId: string,
    commitmentId: string,
    payload: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    this.assertWritable('realizePlannedCommitment');
    return this.request(
      'POST',
      `/api/planned/${encodeURIComponent(planId)}/commitments/${encodeURIComponent(commitmentId)}/realize`,
      payload
    );
  }

  async createRecurringItem(payload: Record<string, unknown>): Promise<RecurringItem> {
    this.assertWritable('createRecurringItem');
    const res = await this.request<{ recurringItem: RecurringItem }>(
      'POST',
      '/api/recurring',
      payload
    );
    return res.recurringItem;
  }

  async updateRecurringItem(id: string, patch: Record<string, unknown>): Promise<RecurringItem> {
    this.assertWritable('updateRecurringItem');
    const res = await this.request<{ recurringItem: RecurringItem }>(
      'PATCH',
      `/api/recurring/${encodeURIComponent(id)}`,
      patch
    );
    return res.recurringItem;
  }

  async deleteRecurringItem(id: string): Promise<{ ok: boolean }> {
    this.assertWritable('deleteRecurringItem');
    return this.request('DELETE', `/api/recurring/${encodeURIComponent(id)}`);
  }

  async savePlannerSettings(patch: Partial<PlannerSettings>): Promise<PlannerSettings> {
    this.assertWritable('savePlannerSettings');
    const res = await this.request<{ plannerSettings: PlannerSettings }>(
      'PUT',
      '/api/settings/planner',
      patch
    );
    return res.plannerSettings;
  }

  async runCardAlerts(payload: {
    dryRun?: boolean;
    force?: boolean;
    today?: string;
    leadDays?: number;
  }): Promise<CardAlertsRunResponse> {
    if (!payload.dryRun) {
      this.assertWritable('runCardAlerts (send=true)');
    }
    return this.request('POST', '/api/alerts/cards/run', payload);
  }
}
