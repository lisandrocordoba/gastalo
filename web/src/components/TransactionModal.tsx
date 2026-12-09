import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Plus, Sparkles, Trash2 } from 'lucide-react';
import {
  formatMoney,
  type CreateSharedPurchasePayload,
  type CreateTransactionPayload,
} from '../api';
import type {
  AccountWithBalance,
  Category,
  PlannedItem,
  Tag,
  Transaction,
  TransactionType,
} from '../types';
import {
  MAX_BATCH_CAPTURES,
  type LocalCaptureFile,
} from '../utils/batchCapture';
import { prepareCaptureFile } from '../utils/captureUpload';
import { defaultCardStatementMonth } from '../utils/cardDates';
import { formatMonthEs } from '../utils/format';
import { BatchCapturePanel, type BatchManualPrefill } from './BatchCapturePanel';
import { ConfirmDialog } from './ConfirmDialog';
import { Modal } from './Modal';

export type TransactionModalMode = 'manual' | 'capture';

export interface TransactionModalPrefill {
  type: 'expense' | 'income';
  amount: number;
  currency?: string;
  account_id?: string | null;
  category_id?: string | null;
  description: string;
  occurred_at?: string;
  tags?: string[];
  planned_item_id?: string | null;
  defaultClosePlan?: boolean;
  bannerText?: string;
}

interface Props {
  open: boolean;
  editing: Transaction | null;
  prefill?: TransactionModalPrefill | null;
  initialMode?: TransactionModalMode;
  accounts: AccountWithBalance[];
  categories: Category[];
  tags: Tag[];
  plannedItems?: PlannedItem[];
  knownThirdParties?: string[];
  defaultDate: string;
  onClose: () => void;
  onCreateTag: (name: string) => Promise<Tag>;
  onSubmit: (
    payload: CreateTransactionPayload & { id?: string; close_plan?: boolean }
  ) => Promise<void>;
  onSubmitShared: (
    payload: CreateSharedPurchasePayload & { close_plan?: boolean }
  ) => Promise<void>;
  onDelete?: (id: string) => Promise<void>;
}

const PRIMARY_MODAL_TYPES: { id: TransactionType; label: string }[] = [
  { id: 'expense', label: 'Gasto' },
  { id: 'income', label: 'Ingreso' },
  { id: 'transfer', label: 'Transferencia' },
];

const SECONDARY_MODAL_TYPES: { id: TransactionType; label: string }[] = [
  { id: 'investment', label: 'Inversión' },
  { id: 'third_party', label: 'Tercero' },
  { id: 'third_party_repayment', label: 'Reembolso' },
];

const ALL_MODAL_TYPES = [...PRIMARY_MODAL_TYPES, ...SECONDARY_MODAL_TYPES];

function nextMonthFromDate(dateStr: string): string {
  const match = /^(\d{4})-(\d{2})/.exec(dateStr.trim());
  if (match) {
    const y = Number(match[1]);
    const m = Number(match[2]);
    if (Number.isInteger(y) && Number.isInteger(m) && m >= 1 && m <= 12) {
      const d = new Date(Date.UTC(y, m, 1));
      return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    }
  }
  const now = new Date();
  const d = new Date(Date.UTC(now.getFullYear(), now.getMonth() + 1, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function formatImpliedFxHint(
  fromCurrency: string,
  fromAmount: number,
  toCurrency: string,
  toAmountValue: number
): string | null {
  if (
    !Number.isFinite(fromAmount) ||
    fromAmount <= 0 ||
    !Number.isFinite(toAmountValue) ||
    toAmountValue <= 0 ||
    fromCurrency === toCurrency
  ) {
    return null;
  }
  if (fromCurrency === 'ARS') {
    return `Cotización equivalente: 1 ${toCurrency} = ${formatMoney(fromAmount / toAmountValue, 'ARS')}`;
  }
  if (toCurrency === 'ARS') {
    return `Cotización equivalente: 1 ${fromCurrency} = ${formatMoney(toAmountValue / fromAmount, 'ARS')}`;
  }
  return `Cotización equivalente: 1 ${fromCurrency} = ${formatMoney(toAmountValue / fromAmount, toCurrency)}`;
}

function pickPreferredTransferTarget(
  accounts: AccountWithBalance[],
  sourceAccountId: string,
  sourceCurrency: string
): AccountWithBalance | undefined {
  const candidates = accounts.filter((a) => a.id !== sourceAccountId);
  return (
    candidates.find((a) => a.type === 'savings' && a.currency === sourceCurrency) ??
    candidates.find((a) => a.currency === sourceCurrency) ??
    candidates.find((a) => a.type === 'savings') ??
    candidates[0]
  );
}

export function TransactionModal({
  open,
  editing,
  prefill = null,
  initialMode = 'manual',
  accounts,
  categories,
  tags,
  plannedItems = [],
  knownThirdParties = [],
  defaultDate,
  onClose,
  onCreateTag,
  onSubmit,
  onSubmitShared,
  onDelete,
}: Props) {
  const [mode, setMode] = useState<TransactionModalMode>('manual');
  const [captures, setCaptures] = useState<LocalCaptureFile[]>([]);
  const [captureError, setCaptureError] = useState('');
  const [captureBusy, setCaptureBusy] = useState(false);
  const [hasCaptureExtraction, setHasCaptureExtraction] = useState(false);
  const capturesRef = useRef<LocalCaptureFile[]>([]);
  capturesRef.current = captures;

  const [type, setType] = useState<TransactionType>('expense');
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState('ARS');
  const [accountId, setAccountId] = useState('');
  const [toAccountId, setToAccountId] = useState('');
  const [toAmount, setToAmount] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [description, setDescription] = useState('');
  const [occurredAt, setOccurredAt] = useState(defaultDate);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [newTagInput, setNewTagInput] = useState('');
  const [installments, setInstallments] = useState('');
  const [firstInstallmentMonth, setFirstInstallmentMonth] = useState('');
  const [firstInstallmentTouched, setFirstInstallmentTouched] = useState(false);
  const [budgetMonth, setBudgetMonth] = useState('');
  const [thirdPartyName, setThirdPartyName] = useState('');
  const [plannedItemId, setPlannedItemId] = useState('');
  const [closePlan, setClosePlan] = useState(false);
  const [isShared, setIsShared] = useState(false);
  const [sharedAmount, setSharedAmount] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [creatingTag, setCreatingTag] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [error, setError] = useState('');
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const prevOpenRef = useRef(false);
  const prevEditingIdRef = useRef<string | null>(null);
  const initialDraftRef = useRef('');
  const keepEditingBtnRef = useRef<HTMLButtonElement>(null);
  const typeBtnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const formRef = useRef<HTMLFormElement>(null);

  const amountId = useId();
  const descId = useId();
  const accountFieldId = useId();
  const toAccountFieldId = useId();
  const categoryFieldId = useId();
  const dateFieldId = useId();
  const toAmountFieldId = useId();
  const thirdPartyFieldId = useId();
  const thirdPartyListId = useId();
  const installmentsFieldId = useId();
  const firstInstMonthFieldId = useId();
  const budgetMonthFieldId = useId();
  const plannedItemFieldId = useId();
  const sharedThirdPartyFieldId = useId();
  const sharedAmountFieldId = useId();
  const newTagFieldId = useId();
  const errorId = useId();

  const focusFirstInvalid = () => {
    window.requestAnimationFrame(() => {
      formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
    });
  };

  const serializeDraft = (fields: {
    type: TransactionType;
    amount: string;
    accountId: string;
    toAccountId: string;
    toAmount: string;
    categoryId: string;
    description: string;
    occurredAt: string;
    selectedTags: string[];
    installments: string;
    firstInstallmentMonth: string;
    budgetMonth: string;
    thirdPartyName: string;
    plannedItemId: string;
    closePlan: boolean;
    isShared: boolean;
    sharedAmount: string;
  }) => JSON.stringify(fields);

  useEffect(() => {
    const currentEditingId = editing?.id ?? null;
    const justOpened = open && !prevOpenRef.current;
    const editingChangedWhileOpen =
      open && prevOpenRef.current && currentEditingId !== prevEditingIdRef.current;
    prevOpenRef.current = open;
    prevEditingIdRef.current = currentEditingId;

    if (!open || (!justOpened && !editingChangedWhileOpen)) return;

    setError('');
    setDeleteError('');
    setConfirmDeleteOpen(false);
    setConfirmDiscard(false);
    setNewTagInput('');
    setCreatingTag(false);
    const defAcc =
      accounts.find((a) => a.is_default === 1 && a.type !== 'credit_card') ??
      accounts.find((a) => a.type !== 'credit_card') ??
      accounts[0];
    const defAccId = defAcc?.id ?? '';
    const defCurrency = defAcc?.currency ?? 'ARS';
    const defToAcc = pickPreferredTransferTarget(accounts, defAccId, defCurrency);
    const defExpenseCat = categories.find((c) => c.type === 'expense' || c.type === 'both')?.id ?? '';

    if (editing) {
      const editAcc = accounts.find((a) => a.id === editing.account_id);
      const editCurrency = editAcc?.currency ?? editing.currency;
      const validEditTargets = accounts.filter((a) => a.id !== editing.account_id);
      const preferredEditTo =
        (editing.to_account_id && validEditTargets.some((a) => a.id === editing.to_account_id)
          ? editing.to_account_id
          : null) ??
        pickPreferredTransferTarget(accounts, editing.account_id, editCurrency)?.id ??
        '';
      const nextInst =
        editing.installments_total && editing.installments_total > 1
          ? String(editing.installments_total)
          : '';
      const nextToAmount = editing.to_amount != null ? String(editing.to_amount) : '';
      const nextCategoryId = editing.category_id ?? '';
      const nextTags = editing.tags ?? [];
      const nextFirstMonth = editing.first_installment_month ?? '';
      const nextBudgetMonth = editing.budget_month ?? '';
      const nextThirdParty = editing.third_party_name ?? '';
      const nextPlannedItemId = editing.planned_item_id ?? '';
      setType(editing.type);
      setAmount(String(editing.amount));
      setCurrency(editCurrency);
      setAccountId(editing.account_id);
      setToAccountId(preferredEditTo);
      setToAmount(nextToAmount);
      setCategoryId(nextCategoryId);
      setDescription(editing.description);
      setOccurredAt(editing.occurred_at);
      setSelectedTags(nextTags);
      setInstallments(nextInst);
      setFirstInstallmentMonth(nextFirstMonth);
      setFirstInstallmentTouched(true);
      setBudgetMonth(nextBudgetMonth);
      setThirdPartyName(nextThirdParty);
      setPlannedItemId(nextPlannedItemId);
      setClosePlan(false);
      setIsShared(false);
      setSharedAmount('');
      setShowAdvanced(
        Boolean(editing.budget_month || (editing.tags && editing.tags.length > 0))
      );
      initialDraftRef.current = serializeDraft({
        type: editing.type,
        amount: String(editing.amount),
        accountId: editing.account_id,
        toAccountId: preferredEditTo,
        toAmount: nextToAmount,
        categoryId: nextCategoryId,
        description: editing.description,
        occurredAt: editing.occurred_at,
        selectedTags: nextTags,
        installments: nextInst,
        firstInstallmentMonth: nextFirstMonth,
        budgetMonth: nextBudgetMonth,
        thirdPartyName: nextThirdParty,
        plannedItemId: nextPlannedItemId,
        closePlan: false,
        isShared: false,
        sharedAmount: '',
      });
    } else if (prefill) {
      const prefillType = prefill.type;
      const candidateAccs =
        prefillType === 'income' ? accounts.filter((a) => a.type !== 'credit_card') : accounts;
      const chosenAcc =
        (prefill.account_id ? candidateAccs.find((a) => a.id === prefill.account_id) : undefined) ??
        (prefill.currency
          ? candidateAccs.find((a) => a.currency === prefill.currency && a.is_default === 1) ??
            candidateAccs.find((a) => a.currency === prefill.currency)
          : undefined) ??
        candidateAccs.find((a) => a.is_default === 1 && a.type !== 'credit_card') ??
        candidateAccs[0] ??
        defAcc;
      const nextAccId = chosenAcc?.id ?? defAccId;
      const nextCurrency = chosenAcc?.currency ?? prefill.currency ?? defCurrency;
      const nextToId = pickPreferredTransferTarget(accounts, nextAccId, nextCurrency)?.id ?? '';
      const validCats = categories.filter((c) =>
        prefillType === 'income'
          ? c.type === 'income' || c.type === 'both'
          : c.type === 'expense' || c.type === 'both'
      );
      const nextCatId =
        (prefill.category_id && validCats.some((c) => c.id === prefill.category_id)
          ? prefill.category_id
          : validCats[0]?.id) ?? '';
      const nextDate = prefill.occurred_at || defaultDate;
      const nextTags = prefill.tags ?? [];
      const currencyMismatch = Boolean(prefill.currency && nextCurrency !== prefill.currency);
      const nextAmountStr = !currencyMismatch && prefill.amount > 0 ? String(prefill.amount) : '';
      const nextFirstMonth = defaultCardStatementMonth(nextDate, chosenAcc?.closing_day);
      const nextPlannedItemId = prefill.planned_item_id ?? '';
      const nextClosePlan = Boolean(nextPlannedItemId && prefill.defaultClosePlan);
      setType(prefillType);
      setAmount(nextAmountStr);
      setCurrency(nextCurrency);
      setAccountId(nextAccId);
      setToAccountId(nextToId);
      setToAmount('');
      setCategoryId(nextCatId);
      setDescription(prefill.description);
      setOccurredAt(nextDate);
      setSelectedTags(nextTags);
      setInstallments('');
      setFirstInstallmentMonth(nextFirstMonth);
      setFirstInstallmentTouched(false);
      setBudgetMonth('');
      setThirdPartyName('');
      setPlannedItemId(nextPlannedItemId);
      setClosePlan(nextClosePlan);
      setIsShared(false);
      setSharedAmount('');
      setShowAdvanced(nextTags.length > 0);
      initialDraftRef.current = serializeDraft({
        type: prefillType,
        amount: nextAmountStr,
        accountId: nextAccId,
        toAccountId: nextToId,
        toAmount: '',
        categoryId: nextCatId,
        description: prefill.description,
        occurredAt: nextDate,
        selectedTags: nextTags,
        installments: '',
        firstInstallmentMonth: nextFirstMonth,
        budgetMonth: '',
        thirdPartyName: '',
        plannedItemId: nextPlannedItemId,
        closePlan: nextClosePlan,
        isShared: false,
        sharedAmount: '',
      });
    } else {
      const nextToId = defToAcc?.id ?? '';
      const nextFirstMonth = defaultCardStatementMonth(defaultDate, defAcc?.closing_day);
      setType('expense');
      setAmount('');
      setCurrency(defCurrency);
      setAccountId(defAccId);
      setToAccountId(nextToId);
      setToAmount('');
      setCategoryId(defExpenseCat);
      setDescription('');
      setOccurredAt(defaultDate);
      setSelectedTags([]);
      setInstallments('');
      setFirstInstallmentMonth(nextFirstMonth);
      setFirstInstallmentTouched(false);
      setBudgetMonth('');
      setThirdPartyName('');
      setPlannedItemId('');
      setClosePlan(false);
      setIsShared(false);
      setSharedAmount('');
      setShowAdvanced(false);
      initialDraftRef.current = serializeDraft({
        type: 'expense',
        amount: '',
        accountId: defAccId,
        toAccountId: nextToId,
        toAmount: '',
        categoryId: defExpenseCat,
        description: '',
        occurredAt: defaultDate,
        selectedTags: [],
        installments: '',
        firstInstallmentMonth: nextFirstMonth,
        budgetMonth: '',
        thirdPartyName: '',
        plannedItemId: '',
        closePlan: false,
        isShared: false,
        sharedAmount: '',
      });
    }
    setMode(editing || prefill ? 'manual' : initialMode);
    setCaptureError('');
    setCaptureBusy(false);
    setHasCaptureExtraction(false);
    setCaptures((prev) => {
      prev.forEach((c) => URL.revokeObjectURL(c.previewUrl));
      return [];
    });
  }, [open, editing, prefill, initialMode, accounts, categories, defaultDate]);

  useEffect(() => {
    return () => {
      capturesRef.current.forEach((c) => URL.revokeObjectURL(c.previewUrl));
    };
  }, []);

  const handleAddCaptureFiles = useCallback(async (files: File[] | Blob[]) => {
    if (files.length === 0) return;
    setCaptureError('');
    const remaining = MAX_BATCH_CAPTURES - capturesRef.current.length;
    if (remaining <= 0) {
      setCaptureError(`Ya cargaste el máximo de ${MAX_BATCH_CAPTURES} capturas.`);
      return;
    }
    const slice = files.slice(0, remaining);
    const prepared: LocalCaptureFile[] = [];
    for (const file of slice) {
      try {
        prepared.push(await prepareCaptureFile(file));
      } catch (err) {
        setCaptureError(err instanceof Error ? err.message : 'No se pudo cargar una captura.');
      }
    }
    if (prepared.length > 0) {
      setCaptures((prev) => [...prev, ...prepared].slice(0, MAX_BATCH_CAPTURES));
    }
    if (files.length > remaining) {
      setCaptureError(`Se agregaron ${slice.length} capturas (límite máximo: ${MAX_BATCH_CAPTURES}).`);
    }
  }, []);

  const handleRemoveCapture = useCallback((id: string) => {
    setCaptureError('');
    setCaptures((prev) => {
      const target = prev.find((c) => c.id === id);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((c) => c.id !== id);
    });
  }, []);

  const handleClearCaptures = useCallback(() => {
    setCaptureError('');
    setCaptures((prev) => {
      prev.forEach((c) => URL.revokeObjectURL(c.previewUrl));
      return [];
    });
  }, []);

  useEffect(() => {
    if (!open || editing) return;
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const imageBlobs: File[] = [];
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (it.kind === 'file' && it.type.startsWith('image/')) {
          const f = it.getAsFile();
          if (f) imageBlobs.push(f);
        }
      }
      if (imageBlobs.length === 0) return;
      e.preventDefault();
      setMode('capture');
      void handleAddCaptureFiles(imageBlobs);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [open, editing, handleAddCaptureFiles]);

  const handleApplyBatchToManual = (prefill: BatchManualPrefill) => {
    setType(prefill.type);
    setAmount(String(prefill.amount));
    const acc = accounts.find((a) => a.id === prefill.accountId);
    if (acc) {
      setAccountId(acc.id);
      setCurrency(acc.currency);
    }
    setCategoryId(prefill.categoryId);
    setDescription(prefill.description);
    setOccurredAt(prefill.occurredAt || defaultDate);
    setSelectedTags(prefill.tags);
    if (prefill.tags.length > 0) {
      setShowAdvanced(true);
    }
    setMode('manual');
  };

  const currentDraft = serializeDraft({
    type,
    amount,
    accountId,
    toAccountId,
    toAmount,
    categoryId,
    description,
    occurredAt,
    selectedTags,
    installments,
    firstInstallmentMonth,
    budgetMonth,
    thirdPartyName,
    plannedItemId,
    closePlan,
    isShared,
    sharedAmount,
  });
  const isDirty =
    open &&
    ((initialDraftRef.current !== '' && currentDraft !== initialDraftRef.current) ||
      captures.length > 0 ||
      hasCaptureExtraction);

  const requestClose = () => {
    if (saving || deleting || captureBusy) return;
    if (isDirty && !confirmDiscard) {
      setConfirmDiscard(true);
      window.requestAnimationFrame(() => keepEditingBtnRef.current?.focus());
      return;
    }
    setConfirmDiscard(false);
    onClose();
  };

  const executeDelete = async () => {
    if (!editing || !onDelete || deleting) return;
    setDeleting(true);
    setDeleteError('');
    try {
      await onDelete(editing.id);
      setConfirmDeleteOpen(false);
      setConfirmDiscard(false);
      onClose();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'No se pudo eliminar el movimiento.');
    } finally {
      setDeleting(false);
    }
  };

  const selectedAccount = accounts.find((a) => a.id === accountId);
  const effectiveCurrency = selectedAccount?.currency ?? currency;
  const transferTargets = accounts.filter((a) => a.id !== accountId);
  const toAccount = type === 'transfer' ? accounts.find((a) => a.id === toAccountId) : undefined;
  const isCrossCurrencyTransfer =
    type === 'transfer' && Boolean(toAccount && toAccount.currency !== effectiveCurrency);
  const transferFxHint =
    isCrossCurrencyTransfer && toAccount
      ? formatImpliedFxHint(effectiveCurrency, Number(amount), toAccount.currency, Number(toAmount))
      : null;
  const isCreditCard = selectedAccount?.type === 'credit_card';
  const showCategory = type === 'expense' || type === 'income';
  const showThirdPartyField =
    type === 'third_party' || type === 'third_party_repayment' || (type === 'expense' && isShared);
  const filteredCategories = categories.filter((c) =>
    type === 'income' ? c.type === 'income' || c.type === 'both' : c.type === 'expense' || c.type === 'both'
  );
  const compatiblePlannedItems = showCategory
    ? plannedItems.filter(
        (p) =>
          p.type === type &&
          (p.status === 'planned' ||
            p.id === editing?.planned_item_id ||
            p.id === prefill?.planned_item_id)
      )
    : [];
  const selectedPlannedItem = plannedItemId
    ? compatiblePlannedItems.find((p) => p.id === plannedItemId)
    : undefined;
  const canCloseSelectedPlan = Boolean(
    !editing && selectedPlannedItem && selectedPlannedItem.status === 'planned'
  );

  const activeAdvancedCount =
    (showCategory && budgetMonth ? 1 : 0) +
    (!editing && type === 'expense' && isShared ? 1 : 0) +
    selectedTags.length;

  const advancedAvailableLabels = [
    showCategory ? 'presupuesto' : null,
    !editing && type === 'expense' ? 'compartida' : null,
    'etiquetas',
  ]
    .filter((item): item is string => item !== null)
    .join(', ');

  const parsedInstallmentsPreview = installments.trim() ? Math.trunc(Number(installments)) : null;
  const hasInstallments = Boolean(
    parsedInstallmentsPreview !== null &&
      Number.isFinite(parsedInstallmentsPreview) &&
      parsedInstallmentsPreview >= 2
  );

  const selectMovementType = (nextType: TransactionType) => {
    setType(nextType);
    if (nextType === 'income') {
      setCategoryId(categories.find((c) => c.type === 'income' || c.type === 'both')?.id ?? '');
    }
    if (nextType === 'expense') {
      setCategoryId(categories.find((c) => c.type === 'expense' || c.type === 'both')?.id ?? '');
    }
    if (nextType === 'transfer') {
      const validTargets = accounts.filter((a) => a.id !== accountId);
      if (!validTargets.some((a) => a.id === toAccountId)) {
        const preferredTarget = pickPreferredTransferTarget(
          accounts,
          accountId,
          effectiveCurrency
        );
        setToAccountId(preferredTarget?.id ?? '');
        setToAmount('');
      }
    }
    if (nextType !== 'expense') setIsShared(false);
    if (nextType !== 'expense' && nextType !== 'income') {
      setPlannedItemId('');
      setClosePlan(false);
    } else if (plannedItemId) {
      const currentPlan = plannedItems.find((p) => p.id === plannedItemId);
      if (!currentPlan || currentPlan.type !== nextType) {
        setPlannedItemId('');
        setClosePlan(false);
      }
    }
  };

  const handleTypeRadioKeyDown = (e: React.KeyboardEvent, currentId: TransactionType) => {
    if (!['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(e.key)) return;
    e.preventDefault();
    const enabled = ALL_MODAL_TYPES.filter(
      (t) => !(isCreditCard && (t.id === 'income' || t.id === 'transfer' || t.id === 'investment'))
    );
    const currentIdx = enabled.findIndex((t) => t.id === currentId);
    if (currentIdx === -1) return;
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
    const next = enabled[(currentIdx + step + enabled.length) % enabled.length];
    selectMovementType(next.id);
    typeBtnRefs.current[next.id]?.focus();
  };

  const handleOccurredAtChange = (nextDate: string) => {
    setOccurredAt(nextDate);
    if (!editing && selectedAccount?.type === 'credit_card' && !firstInstallmentTouched) {
      setFirstInstallmentMonth(defaultCardStatementMonth(nextDate, selectedAccount.closing_day));
    }
  };

  const toggleTag = (tagId: string) => {
    setSelectedTags((prev) =>
      prev.includes(tagId) ? prev.filter((t) => t !== tagId) : [...prev, tagId]
    );
  };

  const handleAddTag = async () => {
    const clean = newTagInput.trim().replace(/^#/, '');
    if (!clean || creatingTag) return;
    setCreatingTag(true);
    setError('');
    try {
      const created = await onCreateTag(clean);
      setSelectedTags((prev) => (prev.includes(created.id) ? prev : [...prev, created.id]));
      setNewTagInput('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo crear la etiqueta');
    } finally {
      setCreatingTag(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const numAmount = Number(amount);
    if (!Number.isFinite(numAmount) || (type === 'adjustment' ? numAmount === 0 : numAmount <= 0)) {
      setError('Ingresá un monto válido.');
      focusFirstInvalid();
      return;
    }
    if (!description.trim()) {
      setError('Ingresá una descripción.');
      focusFirstInvalid();
      return;
    }
    if (isCreditCard && (type === 'income' || type === 'transfer' || type === 'investment')) {
      setError('No podés registrar ingresos, transferencias ni inversiones desde una tarjeta de crédito.');
      return;
    }
    if (type === 'transfer') {
      if (transferTargets.length === 0 || !toAccountId) {
        setError('No hay otra cuenta disponible como destino.');
        return;
      }
      const targetAcc = accounts.find((a) => a.id === toAccountId);
      if (!targetAcc || targetAcc.id === accountId) {
        setError('La cuenta origen y destino deben ser distintas.');
        return;
      }
      if (targetAcc.currency !== effectiveCurrency) {
        const numToAmount = Number(toAmount);
        if (!Number.isFinite(numToAmount) || numToAmount <= 0) {
          setError(`Ingresá un monto recibido válido en ${targetAcc.currency}.`);
          focusFirstInvalid();
          return;
        }
      }
    }

    const parsedInst = installments ? Math.trunc(Number(installments)) : null;
    if (parsedInst !== null && (!Number.isFinite(parsedInst) || parsedInst < 2)) {
      setError('Las cuotas deben ser 2 o más.');
      focusFirstInvalid();
      return;
    }

    if (!editing && type === 'expense' && isShared) {
      const thirdAmt = Number(sharedAmount);
      if (!thirdPartyName.trim()) {
        setError('Indicá el nombre del tercero para dividir la compra.');
        setShowAdvanced(true);
        focusFirstInvalid();
        return;
      }
      if (!Number.isFinite(thirdAmt) || thirdAmt <= 0 || thirdAmt >= numAmount) {
        setError('La parte del tercero debe ser mayor a 0 y menor al total.');
        setShowAdvanced(true);
        focusFirstInvalid();
        return;
      }

      setSaving(true);
      setError('');
      try {
        await onSubmitShared({
          account_id: accountId,
          currency: effectiveCurrency,
          category_id: categoryId || null,
          description: description.trim(),
          occurred_at: occurredAt,
          own_amount: Math.round((numAmount - thirdAmt) * 100) / 100,
          third_party_amount: Math.round(thirdAmt * 100) / 100,
          third_party_name: thirdPartyName.trim(),
          installments_total: isCreditCard ? parsedInst : null,
          first_installment_month:
            isCreditCard && parsedInst
              ? firstInstallmentMonth ||
                defaultCardStatementMonth(occurredAt, selectedAccount?.closing_day)
              : null,
          tags: selectedTags,
          planned_item_id: plannedItemId || null,
          close_plan: canCloseSelectedPlan && closePlan,
        });
        onClose();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Error al guardar');
      } finally {
        setSaving(false);
      }
      return;
    }

    setSaving(true);
    setError('');
    try {
      await onSubmit({
        id: editing?.id,
        type,
        amount: numAmount,
        currency: effectiveCurrency,
        account_id: accountId,
        to_account_id: type === 'transfer' ? toAccountId : null,
        to_amount: isCrossCurrencyTransfer ? Number(toAmount) : null,
        category_id: showCategory ? categoryId || null : null,
        description: description.trim(),
        occurred_at: occurredAt,
        tags: selectedTags,
        installments_total: isCreditCard ? parsedInst : null,
        first_installment_month:
          isCreditCard && parsedInst
            ? firstInstallmentMonth ||
              defaultCardStatementMonth(occurredAt, selectedAccount?.closing_day)
            : null,
        budget_month:
          (type === 'income' || type === 'expense') && budgetMonth ? budgetMonth : null,
        third_party_name: showThirdPartyField ? thirdPartyName.trim() || null : null,
        planned_item_id: showCategory ? plannedItemId || null : null,
        close_plan: canCloseSelectedPlan && closePlan,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al guardar');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Modal
        open={open}
        onClose={requestClose}
        title={
          editing
            ? 'Editar movimiento'
            : mode === 'capture'
              ? 'Sumar capturas (IA)'
              : 'Nuevo movimiento'
        }
        maxWidthClass={!editing && mode === 'capture' ? 'max-w-xl' : undefined}
      >
        {!editing && (
          <div
            role="tablist"
            aria-label="Modo de carga"
            className="mb-3.5 grid grid-cols-2 gap-1 rounded-xl bg-[#0b0d10] p-1 text-xs font-medium"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'manual'}
              onClick={() => setMode('manual')}
              className={`min-h-[36px] rounded-lg px-2 py-1.5 transition ${
                mode === 'manual'
                  ? 'bg-[var(--bg-surface-elevated)] font-semibold text-[var(--text-primary)] ring-1 ring-white/15'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Carga manual
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'capture'}
              onClick={() => setMode('capture')}
              className={`inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 transition ${
                mode === 'capture'
                  ? 'bg-[var(--bg-surface-elevated)] font-semibold text-[var(--text-primary)] ring-1 ring-white/15'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5 text-[var(--filter-ink)]" aria-hidden="true" />
              Sumar capturas (IA)
            </button>
          </div>
        )}

        {!editing && mode === 'capture' && confirmDiscard && (
          <div
            role="alert"
            className="mb-3.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/40 bg-amber-400/12 px-3 py-2 text-xs text-[#fbbf24]"
          >
            <span>Tenés capturas sin guardar. ¿Descartarlas?</span>
            <div className="flex items-center gap-1.5">
              <button
                ref={keepEditingBtnRef}
                type="button"
                onClick={() => setConfirmDiscard(false)}
                className="min-h-[34px] rounded-lg border border-white/15 bg-[#111419] px-2.5 py-1 text-xs font-medium text-[#f3f5f8] hover:bg-[#171b22]"
              >
                Seguir acá
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmDiscard(false);
                  onClose();
                }}
                className="min-h-[34px] rounded-lg bg-[#dc2626] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#ef4444]"
              >
                Descartar
              </button>
            </div>
          </div>
        )}

        {!editing && mode === 'capture' ? (
          <BatchCapturePanel
            accounts={accounts}
            categories={categories}
            tags={tags}
            defaultDate={defaultDate}
            captures={captures}
            captureError={captureError}
            onAddFiles={handleAddCaptureFiles}
            onRemoveCapture={handleRemoveCapture}
            onClearCaptures={handleClearCaptures}
            onSaveConsolidated={async (payload) => {
              await onSubmit(payload);
            }}
            onApplyToManualForm={handleApplyBatchToManual}
            onBusyChange={setCaptureBusy}
            onExtractedChange={setHasCaptureExtraction}
          />
        ) : (
        <form ref={formRef} onSubmit={handleSubmit} noValidate className="space-y-3.5">
        {!editing &&
          (prefill?.bannerText ||
            (prefill?.currency && effectiveCurrency !== prefill.currency)) && (
            <div className="space-y-1 rounded-xl border border-emerald-400/30 bg-emerald-400/10 px-3 py-2 text-xs text-[#34d399]">
              {prefill?.bannerText && <p>{prefill.bannerText}</p>}
              {prefill?.currency && effectiveCurrency !== prefill.currency && (
                <p className="text-[#fbbf24]">
                  El plan está en {prefill.currency}; ingresá el monto real en {effectiveCurrency}.
                </p>
              )}
            </div>
          )}
        {editing?.type === 'adjustment' ? (
          <div className="rounded-xl border border-white/10 bg-[#0b0d10] px-3 py-2 text-xs text-[#d3dae6]">
            Tipo: <strong>Ajuste de conciliación</strong>
          </div>
        ) : (
          <div role="radiogroup" aria-label="Tipo de movimiento" className="space-y-1.5">
            <div className="grid grid-cols-3 gap-1 rounded-xl bg-[#0b0d10] p-1">
              {PRIMARY_MODAL_TYPES.map((t) => {
                const disabledForCard =
                  isCreditCard &&
                  (t.id === 'income' || t.id === 'transfer' || t.id === 'investment');
                const selected = type === t.id;
                return (
                  <button
                    key={t.id}
                    ref={(el) => {
                      typeBtnRefs.current[t.id] = el;
                    }}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    tabIndex={selected ? 0 : -1}
                    disabled={disabledForCard}
                    onKeyDown={(e) => handleTypeRadioKeyDown(e, t.id)}
                    onClick={() => selectMovementType(t.id)}
                    className={`min-h-[36px] rounded-lg py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
                      selected
                        ? 'bg-[var(--action-bg)] font-semibold text-[var(--action-ink)]'
                        : 'text-[#d3dae6] hover:bg-white/[0.05] hover:text-white'
                    }`}
                  >
                    {t.label}
                  </button>
                );
              })}
            </div>
            <div className="grid grid-cols-3 gap-1 rounded-xl border border-white/8 bg-[#0e1116] p-1">
              {SECONDARY_MODAL_TYPES.map((t) => {
                const disabledForCard =
                  isCreditCard &&
                  (t.id === 'income' || t.id === 'transfer' || t.id === 'investment');
                const selected = type === t.id;
                return (
                  <button
                    key={t.id}
                    ref={(el) => {
                      typeBtnRefs.current[t.id] = el;
                    }}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    tabIndex={selected ? 0 : -1}
                    disabled={disabledForCard}
                    onKeyDown={(e) => handleTypeRadioKeyDown(e, t.id)}
                    onClick={() => selectMovementType(t.id)}
                    className={`min-h-[32px] rounded-lg py-1 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
                      selected
                        ? 'bg-[var(--action-bg)] font-semibold text-[var(--action-ink)]'
                        : 'text-[#a1a9b8] hover:bg-white/[0.05] hover:text-[#f3f5f8]'
                    }`}
                  >
                    {t.label}
                  </button>
                );
              })}
            </div>
            {isCreditCard && (
              <p className="text-xs text-[var(--text-muted)]">
                Con tarjeta de crédito no aplican ingresos, transferencias ni inversiones.
              </p>
            )}
          </div>
        )}

        <div>
          <div className="mb-1 flex items-center justify-between gap-2">
            <label htmlFor={amountId} className="text-xs font-medium text-[var(--text-secondary)]">
              {isShared ? 'Monto total pagado' : 'Monto'}
            </label>
            <span className="rounded-md border border-white/10 bg-[var(--bg-surface-elevated)] px-2 py-0.5 text-xs font-medium text-[var(--text-subtle)]">
              {effectiveCurrency} · según cuenta
            </span>
          </div>
          <input
            id={amountId}
            data-autofocus
            type="number"
            step="0.01"
            required
            aria-invalid={Boolean(
              error &&
                (!Number.isFinite(Number(amount)) ||
                  (type === 'adjustment' ? Number(amount) === 0 : Number(amount) <= 0))
            )}
            aria-describedby={error ? errorId : undefined}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="12500"
            className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] tabular-nums placeholder:text-[var(--text-muted)] focus:border-[var(--filter-accent)]"
          />
        </div>

        <div>
          <label htmlFor={descId} className="mb-1 block text-xs font-medium text-[#a1a9b8]">
            Descripción
          </label>
          <input
            id={descId}
            type="text"
            required
            aria-invalid={Boolean(error && !description.trim())}
            aria-describedby={error ? errorId : undefined}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Ej: Compra semanal supermercado"
            className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[#0b0d10] px-3 py-2 text-sm text-[#f3f5f8] placeholder:text-[#8b95a7] focus:border-[var(--filter-accent)]"
          />
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label htmlFor={accountFieldId} className="mb-1 block text-xs font-medium text-[#a1a9b8]">
              {type === 'transfer' ? 'Cuenta origen' : 'Cuenta'}
            </label>
            <select
              id={accountFieldId}
              value={accountId}
              onChange={(e) => {
                const nextAccId = e.target.value;
                setAccountId(nextAccId);
                const nextAcc = accounts.find((a) => a.id === nextAccId);
                const nextCurrency = nextAcc?.currency ?? 'ARS';
                setCurrency(nextCurrency);
                const validTargets = accounts.filter((a) => a.id !== nextAccId);
                if (!validTargets.some((a) => a.id === toAccountId)) {
                  const preferredTarget = pickPreferredTransferTarget(
                    accounts,
                    nextAccId,
                    nextCurrency
                  );
                  setToAccountId(preferredTarget?.id ?? '');
                  setToAmount('');
                }
                if (!editing && nextAcc?.type === 'credit_card' && !firstInstallmentTouched) {
                  setFirstInstallmentMonth(
                    defaultCardStatementMonth(occurredAt, nextAcc.closing_day)
                  );
                }
              }}
              className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[#0b0d10] px-3 py-2 text-sm text-[#f3f5f8] focus:border-[var(--filter-accent)]"
            >
              {accounts.map((a) => (
                <option
                  key={a.id}
                  value={a.id}
                  disabled={
                    (type === 'income' || type === 'transfer' || type === 'investment') &&
                    a.type === 'credit_card'
                  }
                >
                  {a.name}
                </option>
              ))}
            </select>
          </div>

          {type === 'transfer' ? (
            <div>
              <label
                htmlFor={toAccountFieldId}
                className="mb-1 block text-xs font-medium text-[#a1a9b8]"
              >
                Cuenta destino
              </label>
              {transferTargets.length === 0 ? (
                <p className="rounded-xl border border-amber-400/35 bg-amber-400/10 px-3 py-2 text-xs text-[#fbbf24]">
                  No hay otra cuenta disponible.
                </p>
              ) : (
                <select
                  id={toAccountFieldId}
                  value={toAccountId}
                  onChange={(e) => {
                    const nextToId = e.target.value;
                    setToAccountId(nextToId);
                    const nextTo = accounts.find((a) => a.id === nextToId);
                    if (!nextTo || nextTo.currency === effectiveCurrency) {
                      setToAmount('');
                    } else if (!editing && toAccount?.currency !== nextTo.currency) {
                      setToAmount('');
                    }
                  }}
                  className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[#0b0d10] px-3 py-2 text-sm text-[#f3f5f8] focus:border-[var(--filter-accent)]"
                >
                  {transferTargets.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.currency})
                    </option>
                  ))}
                </select>
              )}
            </div>
          ) : showCategory ? (
            <div>
              <label
                htmlFor={categoryFieldId}
                className="mb-1 block text-xs font-medium text-[#a1a9b8]"
              >
                Categoría
              </label>
              <select
                id={categoryFieldId}
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[#0b0d10] px-3 py-2 text-sm text-[#f3f5f8] focus:border-[var(--filter-accent)]"
              >
                <option value="">Sin categoría</option>
                {filteredCategories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.icon} {c.name}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div>
              <label htmlFor={dateFieldId} className="mb-1 block text-xs font-medium text-[#a1a9b8]">
                Fecha
              </label>
              <input
                id={dateFieldId}
                type="date"
                required
                value={occurredAt}
                onChange={(e) => handleOccurredAtChange(e.target.value)}
                className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[#0b0d10] px-3 py-2 text-sm text-[#f3f5f8] focus:border-[var(--filter-accent)]"
              />
            </div>
          )}
        </div>

        {isCrossCurrencyTransfer && toAccount && (
          <div>
            <label
              htmlFor={toAmountFieldId}
              className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
            >
              Monto recibido en {toAccount.currency}
            </label>
            <input
              id={toAmountFieldId}
              type="number"
              step="0.01"
              min="0.01"
              required
              aria-invalid={Boolean(error && Number(toAmount) <= 0)}
              aria-describedby={error ? errorId : undefined}
              value={toAmount}
              onChange={(e) => setToAmount(e.target.value)}
              placeholder={`Ej: 100 (${toAccount.currency})`}
              className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] tabular-nums placeholder:text-[var(--text-muted)] focus:border-[var(--filter-accent)]"
            />
            {transferFxHint && (
              <p className="mt-1 text-xs text-[var(--text-secondary)] tabular-nums">
                {transferFxHint}
              </p>
            )}
          </div>
        )}

        {(type === 'transfer' || showCategory) && (
          <div className="space-y-2">
            <div
              className={
                showCategory && compatiblePlannedItems.length > 0
                  ? 'grid grid-cols-1 gap-2.5 sm:grid-cols-2'
                  : undefined
              }
            >
              <div>
                <label
                  htmlFor={dateFieldId}
                  className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                >
                  Fecha
                </label>
                <input
                  id={dateFieldId}
                  type="date"
                  required
                  value={occurredAt}
                  onChange={(e) => handleOccurredAtChange(e.target.value)}
                  className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--filter-accent)]"
                />
              </div>

              {showCategory && compatiblePlannedItems.length > 0 && (
                <div>
                  <label
                    htmlFor={plannedItemFieldId}
                    className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                  >
                    Plan / Presupuesto (opcional)
                  </label>
                  <select
                    id={plannedItemFieldId}
                    value={plannedItemId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setPlannedItemId(nextId);
                      if (!nextId) {
                        setClosePlan(false);
                      }
                    }}
                    className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--filter-accent)]"
                  >
                    <option value="">Ninguno</option>
                    {compatiblePlannedItems.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                        {p.status === 'completed' ? ' (cerrado)' : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            {canCloseSelectedPlan && selectedPlannedItem && (
              <label className="flex min-h-[36px] cursor-pointer items-center gap-2 rounded-xl border border-white/10 bg-[#0e1116] px-3 py-1.5 text-xs text-[#d3dae6]">
                <input
                  type="checkbox"
                  checked={closePlan}
                  onChange={(e) => setClosePlan(e.target.checked)}
                  className="rounded border-white/20 bg-[#111419] accent-[var(--filter-accent)]"
                />
                <span>
                  Cerrar <strong className="font-medium text-[#f3f5f8]">“{selectedPlannedItem.name}”</strong> en el plan al guardar
                </span>
              </label>
            )}
          </div>
        )}

        {knownThirdParties.length > 0 && (
          <datalist id={thirdPartyListId}>
            {knownThirdParties.map((person) => (
              <option key={person} value={person} />
            ))}
          </datalist>
        )}

        {(type === 'third_party' || type === 'third_party_repayment') && (
          <div>
            <label
              htmlFor={thirdPartyFieldId}
              className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
            >
              Tercero (persona)
            </label>
            <input
              id={thirdPartyFieldId}
              type="text"
              list={knownThirdParties.length > 0 ? thirdPartyListId : undefined}
              value={thirdPartyName}
              onChange={(e) => setThirdPartyName(e.target.value)}
              placeholder="Ej: Persona A"
              className="min-h-[40px] w-full rounded-xl border border-white/12 bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--filter-accent)]"
            />
            {!editing && type === 'third_party' && (
              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
                <span>Todo el monto queda a cobrar al tercero.</span>
                <button
                  type="button"
                  onClick={() => {
                    selectMovementType('expense');
                    setIsShared(true);
                    setShowAdvanced(true);
                  }}
                  className="font-medium text-[var(--third-party)] hover:underline"
                >
                  ¿Compra compartida? Dividir
                </button>
              </div>
            )}
          </div>
        )}

        {isCreditCard && (type === 'expense' || type === 'third_party') && (
          <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-white/10 bg-[#0e1116] p-3">
            <div>
              <label
                htmlFor={installmentsFieldId}
                className="mb-1 block text-xs font-medium text-[#a1a9b8]"
              >
                Cuotas (opcional)
              </label>
                <input
                  id={installmentsFieldId}
                  type="number"
                  min="2"
                  max="48"
                  aria-invalid={Boolean(
                    error &&
                      installments.trim() !== '' &&
                      (!Number.isFinite(Number(installments)) || Math.trunc(Number(installments)) < 2)
                  )}
                  aria-describedby={error ? errorId : undefined}
                  value={installments}
                  onChange={(e) => setInstallments(e.target.value)}
                  placeholder="Ej: 3"
                  className="min-h-[38px] w-full rounded-xl border border-white/12 bg-[var(--bg-canvas)] px-3 py-1.5 text-sm text-[var(--text-primary)] tabular-nums placeholder:text-[var(--text-muted)] focus:border-[var(--filter-accent)]"
                />
            </div>
            <div>
              <label
                htmlFor={firstInstMonthFieldId}
                className="mb-1 block text-xs font-medium text-[#a1a9b8]"
              >
                1ra cuota (mes)
              </label>
              <input
                id={firstInstMonthFieldId}
                type="month"
                disabled={!hasInstallments}
                value={firstInstallmentMonth}
                onChange={(e) => {
                  setFirstInstallmentMonth(e.target.value);
                  setFirstInstallmentTouched(true);
                }}
                className="min-h-[38px] w-full rounded-xl border border-white/12 bg-[#0b0d10] px-3 py-1.5 text-sm text-[#f3f5f8] focus:border-[var(--filter-accent)] disabled:cursor-not-allowed disabled:opacity-45"
              />
            </div>
            <p className="col-span-2 text-xs text-[#a1a9b8]">
              {hasInstallments ? (
                <>
                  {parsedInstallmentsPreview} cuotas · 1ra cuota en resumen{' '}
                  <span className="font-semibold text-[#f3f5f8]">
                    {formatMonthEs(
                      firstInstallmentMonth ||
                        defaultCardStatementMonth(occurredAt, selectedAccount?.closing_day)
                    )}
                  </span>
                </>
              ) : selectedAccount?.closing_day ? (
                <>
                  1 pago · cierre día {selectedAccount.closing_day} → entra en resumen{' '}
                  <span className="font-semibold text-[#f3f5f8]">
                    {formatMonthEs(
                      defaultCardStatementMonth(occurredAt, selectedAccount.closing_day)
                    )}
                  </span>{' '}
                  (ingresá 2+ cuotas para definir mes de 1ra cuota)
                </>
              ) : (
                'Ingresá 2 o más cuotas para elegir el mes de la 1ra cuota.'
              )}
            </p>
          </div>
        )}

        <div className="border-t border-white/8 pt-2">
          <button
            type="button"
            aria-expanded={showAdvanced}
            onClick={() => setShowAdvanced((prev) => !prev)}
            className="flex min-h-[36px] w-full items-center justify-between rounded-xl px-1 text-xs font-medium text-[#a1a9b8] transition hover:text-[#f3f5f8]"
          >
            <span>
              Opciones avanzadas
              {activeAdvancedCount > 0
                ? ` (${activeAdvancedCount} activas)`
                : ` (${advancedAvailableLabels})`}
            </span>
            {showAdvanced ? (
              <ChevronUp className="h-4 w-4 shrink-0" />
            ) : (
              <ChevronDown className="h-4 w-4 shrink-0" />
            )}
          </button>

          {showAdvanced && (
            <div className="mt-2.5 space-y-3 rounded-xl border border-white/8 bg-[#0e1116] p-3">
              {showCategory && (
                <div>
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <label
                      htmlFor={budgetMonthFieldId}
                      className="text-xs font-medium text-[#a1a9b8]"
                    >
                      Mes de presupuesto (opcional)
                    </label>
                    <button
                      type="button"
                      onClick={() => setBudgetMonth(nextMonthFromDate(occurredAt))}
                      className="text-xs font-medium text-[#34d399] hover:underline"
                    >
                      Mes siguiente
                    </button>
                  </div>
                  <input
                    id={budgetMonthFieldId}
                    type="month"
                    value={budgetMonth}
                    onChange={(e) => setBudgetMonth(e.target.value)}
                    className="min-h-[38px] w-full rounded-xl border border-white/12 bg-[#0b0d10] px-3 py-1.5 text-sm text-[#f3f5f8] focus:border-[var(--filter-accent)]"
                  />
                  <p className="mt-1 text-xs text-[#8b95a7]">
                    Útil para asignar un ingreso de fin de mes al presupuesto del mes siguiente sin alterar saldos.
                  </p>
                </div>
              )}

              {!editing && type === 'expense' && (
                <div className="space-y-2.5">
                  <label className="flex min-h-[38px] cursor-pointer items-center gap-2 rounded-xl border border-white/10 bg-[#0b0d10] px-3 py-2 text-xs text-[#d3dae6]">
                    <input
                      type="checkbox"
                      checked={isShared}
                      onChange={(e) => setIsShared(e.target.checked)}
                      className="rounded border-white/20 bg-[#111419] accent-[var(--filter-accent)]"
                    />
                    Compra compartida (dividir parte de tercero)
                  </label>

                  {isShared && (
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label
                          htmlFor={sharedThirdPartyFieldId}
                          className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                        >
                          Tercero (persona)
                        </label>
                        <input
                          id={sharedThirdPartyFieldId}
                          type="text"
                          list={knownThirdParties.length > 0 ? thirdPartyListId : undefined}
                          aria-invalid={Boolean(error && isShared && !thirdPartyName.trim())}
                          aria-describedby={error ? errorId : undefined}
                          value={thirdPartyName}
                          onChange={(e) => setThirdPartyName(e.target.value)}
                          placeholder="Ej: Persona A"
                          className="min-h-[38px] w-full rounded-xl border border-white/12 bg-[var(--bg-canvas)] px-3 py-1.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--filter-accent)]"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor={sharedAmountFieldId}
                          className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                        >
                          Parte del tercero
                        </label>
                        <input
                          id={sharedAmountFieldId}
                          type="number"
                          step="0.01"
                          aria-invalid={Boolean(
                            error &&
                              isShared &&
                              (!Number.isFinite(Number(sharedAmount)) ||
                                Number(sharedAmount) <= 0 ||
                                Number(sharedAmount) >= Number(amount))
                          )}
                          aria-describedby={error ? errorId : undefined}
                          value={sharedAmount}
                          onChange={(e) => setSharedAmount(e.target.value)}
                          placeholder="6000"
                          className="min-h-[38px] w-full rounded-xl border border-white/12 bg-[var(--bg-canvas)] px-3 py-1.5 text-sm text-[var(--text-primary)] tabular-nums placeholder:text-[var(--text-muted)] focus:border-[var(--filter-accent)]"
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div>
                <label
                  htmlFor={newTagFieldId}
                  className="mb-1.5 block text-xs font-medium text-[#a1a9b8]"
                >
                  Etiquetas
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {tags.map((t) => {
                    const active = selectedTags.includes(t.id);
                    return (
                      <button
                        key={t.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => toggleTag(t.id)}
                        className={`min-h-[32px] rounded-lg border px-2.5 py-1 text-xs transition ${
                          active
                            ? 'border-[var(--filter-border)] bg-[var(--filter-surface)] font-medium text-[var(--filter-ink)]'
                            : 'border-white/10 bg-[#0b0d10] text-[#a1a9b8] hover:text-[#f3f5f8]'
                        }`}
                      >
                        #{t.name}
                      </button>
                    );
                  })}
                </div>
                <div className="mt-2 flex gap-1.5">
                  <input
                    id={newTagFieldId}
                    type="text"
                    value={newTagInput}
                    onChange={(e) => setNewTagInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleAddTag();
                      }
                    }}
                    placeholder="Nueva etiqueta..."
                    className="min-h-[36px] flex-1 rounded-lg border border-white/12 bg-[#0b0d10] px-2.5 py-1 text-xs text-[#f3f5f8] placeholder:text-[#8b95a7] focus:border-[var(--filter-accent)]"
                  />
                  <button
                    type="button"
                    disabled={creatingTag || !newTagInput.trim()}
                    onClick={() => void handleAddTag()}
                    className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-white/12 bg-[#171b22] px-3 py-1 text-xs font-medium text-[#d3dae6] hover:bg-white/10 disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {creatingTag ? 'Agregando...' : 'Agregar'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {error && (
          <p
            id={errorId}
            role="alert"
            className="rounded-xl border border-rose-400/35 bg-rose-400/10 px-3 py-2 text-xs text-[#f87171]"
          >
            {error}
          </p>
        )}

        {confirmDiscard && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/40 bg-amber-400/12 px-3 py-2 text-xs text-[#fbbf24]"
          >
            <span>Tenés cambios sin guardar. ¿Descartarlos?</span>
            <div className="flex items-center gap-1.5">
              <button
                ref={keepEditingBtnRef}
                type="button"
                onClick={() => setConfirmDiscard(false)}
                className="min-h-[34px] rounded-lg border border-white/15 bg-[#111419] px-2.5 py-1 text-xs font-medium text-[#f3f5f8] hover:bg-[#171b22]"
              >
                Seguir editando
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmDiscard(false);
                  onClose();
                }}
                className="min-h-[34px] rounded-lg bg-[#dc2626] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#ef4444]"
              >
                Descartar
              </button>
            </div>
          </div>
        )}

        <div className="flex items-center justify-between gap-2 pt-1">
          {editing && onDelete ? (
            <button
              type="button"
              disabled={saving || deleting}
              onClick={() => {
                setDeleteError('');
                setConfirmDeleteOpen(true);
              }}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-rose-400/35 px-3 py-2 text-xs font-medium text-[#f87171] transition hover:bg-rose-400/12 disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Eliminar
            </button>
          ) : (
            <span />
          )}

          <div className="flex gap-2">
            <button
              type="button"
              onClick={requestClose}
              className="min-h-[40px] rounded-xl border border-white/12 px-4 py-2 text-xs font-medium text-[#d3dae6] transition hover:bg-white/6"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving || deleting || (type === 'transfer' && transferTargets.length === 0)}
              className="min-h-[40px] rounded-xl bg-[var(--action-bg)] px-4 py-2 text-xs font-semibold text-[var(--action-ink)] transition hover:bg-[var(--action-bg-hover)] disabled:opacity-50"
            >
              {saving ? 'Guardando...' : 'Guardar'}
            </button>
          </div>
        </div>
        </form>
        )}
      </Modal>

      <ConfirmDialog
        open={confirmDeleteOpen}
        title="Eliminar movimiento"
        message={
          editing
            ? `¿Eliminar "${editing.description}"? Esta acción recalcula los saldos inmediatamente.`
            : ''
        }
        confirmLabel="Eliminar"
        busy={deleting}
        error={deleteError}
        onCancel={() => {
          setDeleteError('');
          setConfirmDeleteOpen(false);
        }}
        onConfirm={executeDelete}
      />
    </>
  );
}
