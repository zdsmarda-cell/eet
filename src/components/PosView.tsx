import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Ban,
  Banknote,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
  Loader2,
  Maximize2,
  Minus,
  Plus,
  Printer,
  QrCode,
  ReceiptText,
  RefreshCw,
  Search,
  ShieldCheck,
  ShieldOff,
  ShoppingBag,
  Store,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import type {
  CartItem,
  CategorySummary,
  CustomerProfile,
  PaymentMethod,
  PrinterConnectionState,
  ProductItem,
  ReceiptFilters,
  ReceiptListItem,
  RegisterItem,
} from '../types';
import { apiClient, isNetworkError } from '../lib/apiClient';
import {
  generateLocalVariableSymbol,
  loadOfflineCatalog,
  offlineReceiptToListItem,
  type OfflineQueuedReceipt,
} from '../lib/offlineStore';
import {
  eetDeliveryStatusLabel,
  formatCzk,
  formatCzkFixed,
  formatDateTimeCs,
  paymentMethodLabel,
} from '../lib/format';
import { buildSpaydPayload, toCzechIban } from '../lib/spayd';
import { fieldControlClass } from '../lib/validation';
import { QrCanvas } from './QrCanvas';
import {
  countActiveReceiptFilters,
  matchesReceiptListItem,
  ReceiptFiltersPanel,
} from './ReceiptFiltersPanel';
import {
  getReceiptStornoEligibility,
  StornoConfirmModal,
} from './StornoConfirmModal';

interface PosViewProps {
  customer: CustomerProfile;
  registers: RegisterItem[];
  printerState: PrinterConnectionState;
  catalogRevision: number;
  dataRevision: number;
  receiptFilters: ReceiptFilters;
  requestedSubTab?: { tab: 'sale' | 'receipts'; nonce: number } | null;
  isOffline: boolean;
  offlineReceipts: OfflineQueuedReceipt[];
  offlineCatalogCachedAt: string | null;
  onReceiptFiltersChange: (next: ReceiptFilters) => void;
  onSelectRegister: (registerId: string) => Promise<void>;
  onSaleCompleted: (params: {
    items: CartItem[];
    paymentMethod: PaymentMethod;
    cashReceived?: number;
    eetRequested: boolean;
    registerId?: string | null;
    variableSymbol?: string;
    printReceipt: boolean;
  }) => Promise<boolean>;
  onOpenReceipt: (receiptId: string) => Promise<void>;
  onReprintReceipt: (receiptId: string) => Promise<void>;
  onStornoReceipt: (receiptId: string) => Promise<boolean>;
  onOpenPrinterModal: () => void;
  onToast: (msg: string) => void;
}

const PAGE_SIZE = 12;
const RECEIPTS_PAGE_SIZE = 100;

function buildPaginationItems(current: number, total: number): Array<number | 'ellipsis'> {
  if (total <= 7) {
    return Array.from({ length: total }, (_, idx) => idx + 1);
  }
  const items: Array<number | 'ellipsis'> = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(total - 1, current + 1);
  if (start > 2) items.push('ellipsis');
  for (let p = start; p <= end; p += 1) items.push(p);
  if (end < total - 1) items.push('ellipsis');
  items.push(total);
  return items;
}

export function PosView({
  customer,
  registers,
  printerState,
  catalogRevision,
  dataRevision,
  receiptFilters,
  requestedSubTab,
  isOffline,
  offlineReceipts,
  offlineCatalogCachedAt,
  onReceiptFiltersChange,
  onSelectRegister,
  onSaleCompleted,
  onOpenReceipt,
  onReprintReceipt,
  onStornoReceipt,
  onOpenPrinterModal,
  onToast,
}: PosViewProps) {
  const [subTab, setSubTabState] = useState<'sale' | 'receipts'>(() => {
    try {
      return window.sessionStorage.getItem('trhkasa_pos_subtab_v1') === 'receipts'
        ? 'receipts'
        : 'sale';
    } catch {
      return 'sale';
    }
  });
  const setSubTab = useCallback((next: 'sale' | 'receipts') => {
    setSubTabState(next);
    try {
      window.sessionStorage.setItem('trhkasa_pos_subtab_v1', next);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (!requestedSubTab) return;
    setSubTab(requestedSubTab.tab);
    if (requestedSubTab.tab === 'receipts') {
      setReceiptSearch('');
    }
  }, [requestedSubTab, setSubTab]);

  // Lazy-loaded categories + per-category paginated products
  const [categories, setCategories] = useState<CategorySummary[]>([]);
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null);
  const [loadingCategories, setLoadingCategories] = useState(true);

  const [products, setProducts] = useState<ProductItem[]>([]);
  const [productsTotal, setProductsTotal] = useState(0);
  const [hasMoreProducts, setHasMoreProducts] = useState(false);
  const [loadingProducts, setLoadingProducts] = useState(false);

  // Recent receipts list (paginated by 100 across dates)
  const [recentReceipts, setRecentReceipts] = useState<ReceiptListItem[]>([]);
  const [recentTotal, setRecentTotal] = useState(0);
  const [receiptsPage, setReceiptsPage] = useState(1);
  const [loadingReceipts, setLoadingReceipts] = useState(false);
  const [receiptSearch, setReceiptSearch] = useState('');
  const [printingReceiptId, setPrintingReceiptId] = useState<string | null>(null);
  const [exportingExcel, setExportingExcel] = useState(false);
  const [stornoModalReceipt, setStornoModalReceipt] = useState<ReceiptListItem | null>(null);
  const [stornoSubmitting, setStornoSubmitting] = useState(false);
  const receiptsReqIdRef = useRef(0);

  // Active register & effective bank account (register account has priority over fallback customer.iban)
  const activeRegister = useMemo(
    () => registers.find((r) => r.id === customer.activeRegisterId) ?? registers[0] ?? null,
    [registers, customer.activeRegisterId]
  );
  const registerHasValidAccount = Boolean(toCzechIban(activeRegister?.bankAccount));
  const effectiveBankAccount = registerHasValidAccount
    ? activeRegister!.bankAccount.trim()
    : customer.iban;
  const effectiveBankSwift = registerHasValidAccount
    ? activeRegister!.bankSwift
    : customer.bankSwift;
  const effectiveIban = useMemo(() => toCzechIban(effectiveBankAccount), [effectiveBankAccount]);

  // Unique 10-digit random Variable Symbol (YYMMDD + 4 random digits) pre-fetched from server
  // (or generated locally in offline mode) so QR scanned by customer matches the saved receipt's VS.
  const [draftVs, setDraftVs] = useState<string | null>(null);
  const refreshDraftVs = useCallback(async () => {
    if (isOffline) {
      const used = new Set(
        offlineReceipts
          .map((r) => r.receipt.variableSymbol)
          .filter((v): v is string => Boolean(v))
      );
      setDraftVs(generateLocalVariableSymbol(undefined, used));
      return;
    }
    try {
      const vs = await apiClient.generateVariableSymbol();
      setDraftVs(vs);
    } catch {
      setDraftVs(generateLocalVariableSymbol());
    }
  }, [isOffline, offlineReceipts]);

  useEffect(() => {
    void refreshDraftVs();
  }, [customer.id, isOffline, refreshDraftVs]);

  // Cart & checkout state (QR first, Cash second — NO card payment)
  const [cart, setCart] = useState<CartItem[]>([]);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('qr');
  const [eetRequested, setEetRequested] = useState<boolean>(customer.eetEnabled);
  const [printReceipt, setPrintReceipt] = useState<boolean>(customer.autoPrintOnSale);
  const [cashInput, setCashInput] = useState('');
  const [mobileCartOpen, setMobileCartOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Fullscreen QR overlay so customer can scan right from screen
  const [zoomedQr, setZoomedQr] = useState<{
    payload: string;
    amount: number;
    variableSymbol?: string | null;
    accountLabel?: string;
  } | null>(null);

  // Mobile 1-tap product price + EET + Print entry sheet
  const [entryProduct, setEntryProduct] = useState<ProductItem | null>(null);
  const [entryPriceStr, setEntryPriceStr] = useState('');
  const [entryQty, setEntryQty] = useState(1);
  const [entryEet, setEntryEet] = useState<boolean>(customer.eetEnabled);
  const [entryPayment, setEntryPayment] = useState<PaymentMethod>('qr');
  const [entryPrintReceipt, setEntryPrintReceipt] = useState<boolean>(customer.autoPrintOnSale);

  useEffect(() => {
    setEetRequested(customer.eetEnabled);
    setEntryEet(customer.eetEnabled);
  }, [customer.eetEnabled]);

  useEffect(() => {
    setPrintReceipt(customer.autoPrintOnSale);
    setEntryPrintReceipt(customer.autoPrintOnSale);
  }, [customer.autoPrintOnSale]);

  // Step 1: Load lightweight category headers (falls back seamlessly to cached offline catalog)
  useEffect(() => {
    let cancelled = false;
    setLoadingCategories(true);

    const applyCategories = (list: CategorySummary[]) => {
      if (cancelled) return;
      setCategories(list);
      if (list.length > 0) {
        setSelectedCategoryId((prev) =>
          prev && list.some((c) => c.id === prev) ? prev : list[0].id
        );
      } else {
        setSelectedCategoryId(null);
        setProducts([]);
      }
    };

    const loadFromOfflineCache = async (): Promise<boolean> => {
      const cached = await loadOfflineCatalog(customer.id);
      if (!cached || cancelled) return false;
      applyCategories(cached.categories);
      return true;
    };

    if (isOffline) {
      void loadFromOfflineCache().finally(() => {
        if (!cancelled) setLoadingCategories(false);
      });
    } else {
      apiClient
        .getCategories(false)
        .then((list) => applyCategories(list))
        .catch(async (err) => {
          if (isNetworkError(err)) {
            const loaded = await loadFromOfflineCache();
            if (loaded) return;
          }
          if (!cancelled) onToast(err instanceof Error ? err.message : 'Chyba načítání kategorií.');
        })
        .finally(() => {
          if (!cancelled) setLoadingCategories(false);
        });
    }

    return () => {
      cancelled = true;
    };
  }, [customer.id, catalogRevision, isOffline, onToast]);

  // Step 2: Lazy-load paginated products ONLY for the active category (with offline cache fallback)
  const loadCategoryProducts = useCallback(
    async (categoryId: string, offset: number, append: boolean) => {
      setLoadingProducts(true);
      const loadFromCache = async (): Promise<boolean> => {
        const cached = await loadOfflineCatalog(customer.id);
        if (!cached) return false;
        const all = cached.productsByCategory[categoryId] ?? [];
        const slice = all.slice(offset, offset + PAGE_SIZE);
        setProducts((prev) => (append ? [...prev, ...slice] : slice));
        setProductsTotal(all.length);
        setHasMoreProducts(offset + slice.length < all.length);
        return true;
      };

      try {
        if (isOffline) {
          await loadFromCache();
          return;
        }
        const page = await apiClient.getProductsPage({
          categoryId,
          limit: PAGE_SIZE,
          offset,
          includeInactive: false,
        });
        setProducts((prev) => (append ? [...prev, ...page.items] : page.items));
        setProductsTotal(page.total);
        setHasMoreProducts(page.hasMore);
      } catch (err) {
        if (isNetworkError(err)) {
          const loaded = await loadFromCache();
          if (loaded) return;
        }
        onToast(err instanceof Error ? err.message : 'Chyba načítání položek.');
      } finally {
        setLoadingProducts(false);
      }
    },
    [customer.id, isOffline, onToast]
  );

  useEffect(() => {
    if (!selectedCategoryId) return;
    loadCategoryProducts(selectedCategoryId, 0, false);
  }, [selectedCategoryId, catalogRevision, loadCategoryProducts]);

  // Step 3: Load recent receipts list (100 per page) when user opens Seznam účtenek or changes page/filters
  const loadRecentReceipts = useCallback(
    async (pageNumber: number, q: string, filters: ReceiptFilters) => {
      const reqId = ++receiptsReqIdRef.current;
      if (isOffline) {
        setRecentReceipts([]);
        setRecentTotal(0);
        setLoadingReceipts(false);
        return;
      }
      const safePage = Math.max(1, pageNumber);
      const offset = (safePage - 1) * RECEIPTS_PAGE_SIZE;
      setLoadingReceipts(true);
      try {
        const page = await apiClient.getRecentReceipts({
          limit: RECEIPTS_PAGE_SIZE,
          offset,
          q,
          filters,
        });
        if (reqId !== receiptsReqIdRef.current) return;
        setRecentReceipts(page.items);
        setRecentTotal(page.total);
        const maxPage = Math.max(1, Math.ceil(page.total / RECEIPTS_PAGE_SIZE));
        if (safePage > maxPage) {
          setReceiptsPage(maxPage);
        }
      } catch (err) {
        if (reqId !== receiptsReqIdRef.current) return;
        if (!isNetworkError(err)) {
          onToast(err instanceof Error ? err.message : 'Chyba načítání seznamu účtenek.');
        }
      } finally {
        if (reqId === receiptsReqIdRef.current) {
          setLoadingReceipts(false);
        }
      }
    },
    [isOffline, onToast]
  );

  const {
    paymentMethod: filterPayment,
    eetEnvironment: filterEetEnv,
    eetStatus: filterEetStatus,
    printed: filterPrinted,
    storno: filterStorno,
    dateFrom: filterDateFrom,
    dateTo: filterDateTo,
  } = receiptFilters;

  // Reset to page 1 whenever search or filters change
  useEffect(() => {
    setReceiptsPage(1);
  }, [
    receiptSearch,
    filterPayment,
    filterEetEnv,
    filterEetStatus,
    filterPrinted,
    filterStorno,
    filterDateFrom,
    filterDateTo,
  ]);

  useEffect(() => {
    if (subTab !== 'receipts') return;
    const activeFilters: ReceiptFilters = {
      paymentMethod: filterPayment,
      eetEnvironment: filterEetEnv,
      eetStatus: filterEetStatus,
      printed: filterPrinted,
      storno: filterStorno,
      dateFrom: filterDateFrom,
      dateTo: filterDateTo,
    };
    if (!receiptSearch.trim()) {
      void loadRecentReceipts(receiptsPage, '', activeFilters);
      return;
    }
    const timer = window.setTimeout(() => {
      void loadRecentReceipts(receiptsPage, receiptSearch, activeFilters);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [
    subTab,
    receiptsPage,
    receiptSearch,
    filterPayment,
    filterEetEnv,
    filterEetStatus,
    filterPrinted,
    filterStorno,
    filterDateFrom,
    filterDateTo,
    dataRevision,
    loadRecentReceipts,
  ]);

  const offlineReceiptItems = useMemo<ReceiptListItem[]>(() => {
    const q = receiptSearch.trim().toLowerCase();
    return [...offlineReceipts]
      .reverse()
      .map(offlineReceiptToListItem)
      .filter((r) => {
        if (!matchesReceiptListItem(r, receiptFilters)) return false;
        if (!q) return true;
        return (
          r.receiptNumber.toLowerCase().includes(q) ||
          (r.variableSymbol ?? '').toLowerCase().includes(q) ||
          r.itemsPreview.toLowerCase().includes(q)
        );
      });
  }, [offlineReceipts, receiptFilters, receiptSearch]);

  const visibleReceipts = useMemo(() => {
    if (isOffline) return offlineReceiptItems;
    const serverFiltered = recentReceipts.filter((r) => matchesReceiptListItem(r, receiptFilters));
    if (receiptsPage === 1 && offlineReceiptItems.length > 0) {
      return [...offlineReceiptItems, ...serverFiltered];
    }
    return serverFiltered;
  }, [isOffline, offlineReceiptItems, recentReceipts, receiptFilters, receiptsPage]);

  const displayedTotalReceipts = isOffline
    ? offlineReceiptItems.length
    : recentTotal + offlineReceiptItems.length;
  const totalReceiptPages = isOffline ? 1 : Math.max(1, Math.ceil(recentTotal / RECEIPTS_PAGE_SIZE));
  const receiptRangeStart =
    displayedTotalReceipts === 0
      ? 0
      : isOffline
        ? 1
        : (receiptsPage - 1) * RECEIPTS_PAGE_SIZE + 1;
  const receiptRangeEnd = isOffline
    ? visibleReceipts.length
    : Math.min(displayedTotalReceipts, (receiptsPage - 1) * RECEIPTS_PAGE_SIZE + visibleReceipts.length);

  const handleQuickExportExcel = async () => {
    if (exportingExcel) return;
    setExportingExcel(true);
    try {
      const months = await apiClient.getAvailableMonths();
      const currentMonth = new Date().toISOString().slice(0, 7);
      const fromMonth = months.length > 0 ? months[months.length - 1] : currentMonth;
      const toMonth = months.length > 0 ? months[0] : currentMonth;
      await apiClient.downloadAccountingExcel(fromMonth, toMonth, receiptFilters);
      onToast('Účetní Excel (.xlsx) se všemi odpovídajícími účtenkami byl vygenerován a stažen.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Chyba při stahování Excelu.');
    } finally {
      setExportingExcel(false);
    }
  };

  const handleQuickReprint = async (receiptId: string) => {
    if (printingReceiptId) return;
    setPrintingReceiptId(receiptId);
    try {
      await onReprintReceipt(receiptId);
    } finally {
      setPrintingReceiptId(null);
    }
  };

  const handleConfirmStornoModal = async () => {
    if (!stornoModalReceipt || stornoSubmitting) return;
    setStornoSubmitting(true);
    try {
      const ok = await onStornoReceipt(stornoModalReceipt.id);
      if (ok) {
        setStornoModalReceipt(null);
      }
    } finally {
      setStornoSubmitting(false);
    }
  };

  const activeCategoryName = useMemo(
    () => categories.find((c) => c.id === selectedCategoryId)?.name ?? '',
    [categories, selectedCategoryId]
  );

  const openProductEntry = (product: ProductItem) => {
    setEntryProduct(product);
    setEntryPriceStr(
      product.defaultPrice !== null && product.defaultPrice >= 1
        ? String(product.defaultPrice)
        : ''
    );
    setEntryQty(1);
    setEntryEet(customer.eetEnabled);
    setEntryPayment(paymentMethod);
    setEntryPrintReceipt(printReceipt);
  };

  const handleNumpad = (key: string) => {
    if (key === 'C') {
      setEntryPriceStr('');
      return;
    }
    if (key === 'BS') {
      setEntryPriceStr((prev) => prev.slice(0, -1));
      return;
    }
    if (key === '.' && entryPriceStr.includes('.')) return;
    if (entryPriceStr.length >= 7) return;
    setEntryPriceStr((prev) => (prev === '0' && key !== '.' ? key : prev + key));
  };

  const parsedEntryPrice: number | null = useMemo(() => {
    const trimmed = entryPriceStr.trim();
    if (!trimmed) return null;
    const n = Number(trimmed.replace(',', '.'));
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
  }, [entryPriceStr]);

  const isEntryPriceValid = parsedEntryPrice !== null && parsedEntryPrice >= 1;
  const entryPriceTooLow = entryPriceStr.trim() !== '' && !isEntryPriceValid;

  const entryTotalAmount: number | null = useMemo(() => {
    if (!isEntryPriceValid || parsedEntryPrice === null) return null;
    return Math.round(parsedEntryPrice * entryQty * 100) / 100;
  }, [isEntryPriceValid, parsedEntryPrice, entryQty]);

  const entrySpaydPayload = useMemo(() => {
    if (entryTotalAmount === null || entryTotalAmount < 1 || !effectiveIban) {
      return null;
    }
    return buildSpaydPayload({
      iban: effectiveIban,
      swift: effectiveBankSwift,
      amount: entryTotalAmount,
      stallName: customer.stallName,
      variableSymbol: draftVs ?? undefined,
    });
  }, [entryTotalAmount, effectiveIban, effectiveBankSwift, customer.stallName, draftVs]);

  const buildEntryCartItem = (): CartItem | null => {
    if (!entryProduct) return null;
    if (parsedEntryPrice === null || parsedEntryPrice < 1) return null;
    return {
      lineId: `ln-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      productId: entryProduct.id,
      categoryName: activeCategoryName,
      name: entryProduct.name,
      unitPrice: parsedEntryPrice,
      quantity: entryQty,
      vatRate: entryProduct.vatRate,
    };
  };

  const handleAddEntryToCart = () => {
    const item = buildEntryCartItem();
    if (!item) {
      onToast('Zadejte hodnotu položky — každá položka musí mít alespoň 1 Kč.');
      return;
    }
    setCart((prev) => [...prev, item]);
    setEetRequested(entryEet);
    setPaymentMethod(entryPayment);
    setPrintReceipt(entryPrintReceipt);
    setEntryProduct(null);
    onToast(
      `Přidáno: ${item.quantity}× ${item.name} (${formatCzk((item.unitPrice ?? 0) * item.quantity)})`
    );
  };

  // Instant 1-tap sale directly from the product entry sheet
  const handleInstantSale = async () => {
    const item = buildEntryCartItem();
    if (!item) {
      onToast('Nelze uložit účtenku bez hodnoty — každá položka musí mít alespoň 1 Kč.');
      return;
    }
    if (submitting) return;
    setSubmitting(true);
    try {
      const ok = await onSaleCompleted({
        items: [item],
        paymentMethod: entryPayment,
        cashReceived:
          entryPayment === 'cash' && item.unitPrice !== null
            ? item.unitPrice * item.quantity
            : undefined,
        eetRequested: entryEet,
        registerId: customer.activeRegisterId,
        variableSymbol: draftVs ?? undefined,
        printReceipt: entryPrintReceipt,
      });
      if (ok) {
        setEntryProduct(null);
        void refreshDraftVs();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const updateCartQty = (lineId: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((i) => (i.lineId === lineId ? { ...i, quantity: i.quantity + delta } : i))
        .filter((i) => i.quantity > 0)
    );
  };

  const totalCount = useMemo(() => cart.reduce((s, i) => s + i.quantity, 0), [cart]);

  const hasInvalidCartItem = useMemo(
    () =>
      cart.some(
        (i) => i.unitPrice === null || !Number.isFinite(i.unitPrice) || i.unitPrice < 1
      ),
    [cart]
  );

  const totalAmount: number | null = useMemo(() => {
    if (cart.length === 0 || hasInvalidCartItem) return null;
    return (
      Math.round(cart.reduce((sum, i) => sum + (i.unitPrice ?? 0) * i.quantity, 0) * 100) / 100
    );
  }, [cart, hasInvalidCartItem]);

  const cashInvalidFormat =
    paymentMethod === 'cash' &&
    totalAmount !== null &&
    cashInput.trim() !== '' &&
    (!Number.isFinite(Number(cashInput.replace(',', '.'))) ||
      Number(cashInput.replace(',', '.')) < 0);

  const parsedCash = useMemo(() => {
    if (totalAmount === null) return 0;
    const n = Number(cashInput.replace(',', '.'));
    return Number.isFinite(n) && n >= 0 ? n : totalAmount;
  }, [cashInput, totalAmount]);

  const cashInsufficient =
    paymentMethod === 'cash' &&
    totalAmount !== null &&
    cashInput.trim() !== '' &&
    !cashInvalidFormat &&
    parsedCash < totalAmount;

  const liveSpaydPayload = useMemo(() => {
    if (totalAmount === null || totalAmount < 1 || !effectiveIban) return null;
    return buildSpaydPayload({
      iban: effectiveIban,
      swift: effectiveBankSwift,
      amount: totalAmount,
      stallName: customer.stallName,
      variableSymbol: draftVs ?? undefined,
    });
  }, [totalAmount, effectiveIban, effectiveBankSwift, customer.stallName, draftVs]);

  const handleCheckoutCart = async () => {
    if (cart.length === 0 || submitting || cashInsufficient || cashInvalidFormat) return;
    if (hasInvalidCartItem || totalAmount === null || totalAmount < 1) {
      onToast('Nelze uložit účtenku bez hodnoty — každá položka musí mít alespoň 1 Kč.');
      return;
    }
    setSubmitting(true);
    try {
      const ok = await onSaleCompleted({
        items: cart,
        paymentMethod,
        cashReceived: paymentMethod === 'cash' ? parsedCash : undefined,
        eetRequested,
        registerId: customer.activeRegisterId,
        variableSymbol: draftVs ?? undefined,
        printReceipt,
      });
      if (ok) {
        setCart([]);
        setCashInput('');
        setMobileCartOpen(false);
        void refreshDraftVs();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const renderCartPanel = () => (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
        <div>
          <h2 className="font-display text-base font-bold text-slate-900">Účet / Košík</h2>
          <p className="text-xs text-slate-500 tabular-nums">
            {totalCount === 0 ? 'Klepněte na produkt pro zadání ceny' : `${totalCount} ks v košíku`}
          </p>
        </div>
        {cart.length > 0 && (
          <button
            type="button"
            onClick={() => {
              setCart([]);
              setCashInput('');
            }}
            className="inline-flex min-h-[40px] items-center gap-1 rounded-lg px-2.5 text-xs font-medium text-slate-500 hover:bg-slate-100 hover:text-rose-700"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Smazat</span>
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto px-5 py-3">
        {cart.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 text-center">
            <ShoppingBag className="h-8 w-8 text-slate-300" />
            <p className="mt-2.5 text-sm font-medium text-slate-600">Košík je prázdný</p>
            <p className="mt-1 max-w-[240px] text-xs text-slate-400">
              Vyberte produkt vlevo — můžete jej rovnou uložit v jednom kroku nebo přidat více
              položek sem.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {cart.map((item) => (
              <li key={item.lineId} className="flex items-center justify-between gap-2 py-3">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium text-slate-900">{item.name}</div>
                  <div className="text-xs text-slate-500 tabular-nums">
                    {item.unitPrice === null ? 'Bez ceny (sumární)' : `${formatCzk(item.unitPrice)} / ks`}
                    {' · '}DPH {item.vatRate} %
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => updateCartQty(item.lineId, -1)}
                    aria-label="Odebrat kus"
                    className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
                  >
                    <Minus className="h-3.5 w-3.5" />
                  </button>
                  <span className="w-6 text-center font-mono text-xs font-semibold tabular-nums">
                    {item.quantity}
                  </span>
                  <button
                    type="button"
                    onClick={() => updateCartQty(item.lineId, 1)}
                    aria-label="Přidat kus"
                    className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="w-20 text-right font-mono text-xs font-semibold text-slate-900 tabular-nums shrink-0">
                  {item.unitPrice === null
                    ? 'Sumární'
                    : formatCzk(item.unitPrice * item.quantity)}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="space-y-3 border-t border-slate-200 bg-[#f9fafb] px-5 py-4">
        {/* Payment method: ONLY QR Platba (first) and Hotově */}
        <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-slate-200/75 p-1">
          {(
            [
              { id: 'qr', label: 'QR Platba', Icon: QrCode },
              { id: 'cash', label: 'Hotově', Icon: Banknote },
            ] as const
          ).map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setPaymentMethod(id)}
              className={`flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                paymentMethod === id
                  ? 'bg-white text-slate-950 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        {/* QR code preview shown FIRST right after selecting QR Platba, clickable to zoom */}
        {paymentMethod === 'qr' && totalAmount !== null && totalAmount > 0 && (
          liveSpaydPayload ? (
            <button
              type="button"
              onClick={() =>
                setZoomedQr({
                  payload: liveSpaydPayload,
                  amount: totalAmount,
                  variableSymbol: draftVs,
                  accountLabel: effectiveBankAccount,
                })
              }
              className="group w-full rounded-xl border border-teal-200 bg-white p-3 text-center transition-colors hover:border-teal-500"
            >
              <div className="mb-1.5 flex items-center justify-center gap-1.5 text-[11px] font-semibold text-teal-800">
                <QrCode className="h-3.5 w-3.5" />
                <span>QR Platba · klepnutím zvětšíte pro zákazníka</span>
                <Maximize2 className="h-3 w-3 text-teal-600" />
              </div>
              <QrCanvas value={liveSpaydPayload} size={140} label="QR Platba SPAYD" />
              <div className="mt-1 font-mono text-xs font-bold text-slate-900 tabular-nums">
                {formatCzkFixed(totalAmount)}
              </div>
              {draftVs && (
                <div className="mt-0.5 font-mono text-[11px] font-semibold text-teal-800 tabular-nums">
                  VS: {draftVs}
                </div>
              )}
              {effectiveBankAccount && (
                <div className="mt-0.5 truncate font-mono text-[10px] text-slate-500">
                  Účet: {effectiveBankAccount}
                </div>
              )}
            </button>
          ) : (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              Pro zobrazení platebního QR kódu nastavte číslo účtu u aktivní pokladny v sekci{' '}
              <strong>Administrace → Pokladny &amp; certifikáty</strong> (nebo výchozí účet v{' '}
              <strong>Nastavení</strong>).
            </div>
          )
        )}

        {paymentMethod === 'cash' && totalAmount !== null && totalAmount > 0 && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="cart-cash" className="text-xs font-medium text-slate-600">
                Přijato hotově
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  id="cart-cash"
                  type="text"
                  inputMode="decimal"
                  aria-invalid={Boolean(cashInvalidFormat || cashInsufficient)}
                  placeholder={String(totalAmount)}
                  value={cashInput}
                  onChange={(e) => setCashInput(e.target.value)}
                  className={fieldControlClass(
                    Boolean(cashInvalidFormat || cashInsufficient),
                    'w-24 rounded-lg border px-2 py-1 text-right font-mono text-sm font-semibold tabular-nums focus:outline-none'
                  )}
                />
                <span className="text-xs text-slate-500">Kč</span>
              </div>
            </div>
            {cashInvalidFormat ? (
              <p role="alert" className="text-xs font-medium text-rose-700">
                Zadejte platnou nezápornou částku v Kč.
              </p>
            ) : cashInsufficient ? (
              <p role="alert" className="text-xs font-medium text-rose-700">
                Přijatá hotovost je nižší než celková cena (chybí{' '}
                {formatCzk(totalAmount - parsedCash)}).
              </p>
            ) : (
              cashInput.trim() !== '' && (
                <div className="flex justify-between text-xs font-semibold text-teal-800">
                  <span>Vrátit:</span>
                  <span className="font-mono tabular-nums">
                    {formatCzk(Math.max(0, parsedCash - totalAmount))}
                  </span>
                </div>
              )
            )}
          </div>
        )}

        {/* Per-sale EET toggle */}
        <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            {eetRequested && customer.eetEnabled ? (
              <ShieldCheck className="h-4 w-4 text-teal-700 shrink-0" />
            ) : (
              <ShieldOff className="h-4 w-4 text-slate-400 shrink-0" />
            )}
            <div>
              <div className="text-xs font-semibold text-slate-900">Evidovat do EET</div>
              <div className="text-[11px] text-slate-500">
                {!customer.eetEnabled
                  ? 'EET vypnuto v nastavení'
                  : customer.isVatPayer
                    ? 'Plátce DPH'
                    : 'Neplátce DPH'}
              </div>
            </div>
          </div>
          <div className="flex rounded-lg bg-slate-100 p-0.5 shrink-0">
            <button
              type="button"
              disabled={!customer.eetEnabled}
              onClick={() => setEetRequested(true)}
              className={`min-h-[34px] rounded-md px-2.5 text-xs font-semibold transition-colors disabled:opacity-40 ${
                eetRequested && customer.eetEnabled
                  ? 'bg-teal-700 text-white'
                  : 'text-slate-600'
              }`}
            >
              Ano
            </button>
            <button
              type="button"
              onClick={() => setEetRequested(false)}
              className={`min-h-[34px] rounded-md px-2.5 text-xs font-semibold transition-colors ${
                !eetRequested || !customer.eetEnabled
                  ? 'bg-slate-800 text-white'
                  : 'text-slate-600'
              }`}
            >
              Ne
            </button>
          </div>
        </div>

        {/* Explicit Print on WiFi printer checkbox */}
        <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 hover:bg-slate-50">
          <div className="flex items-center gap-2.5">
            <input
              type="checkbox"
              checked={printReceipt}
              onChange={(e) => setPrintReceipt(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-teal-700 focus:ring-teal-700"
            />
            <div>
              <div className="text-xs font-semibold text-slate-900">
                Vytisknout účtenku na WiFi tiskárně
              </div>
              <div className="text-[11px] text-slate-500">
                {printerState.deviceName || 'Nastavte WiFi tiskárnu v hlavičce'}
              </div>
            </div>
          </div>
          <Wifi className="h-4 w-4 shrink-0 text-teal-700" />
        </label>

        {hasInvalidCartItem && (
          <div
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800"
          >
            Každá položka na účtence musí mít cenu alespoň 1 Kč.
          </div>
        )}

        <div className="flex items-baseline justify-between pt-0.5">
          <span className="text-sm font-medium text-slate-600">Celkem</span>
          <span className="font-mono text-xl font-bold text-slate-950 tabular-nums">
            {totalAmount === null ? '0 Kč' : formatCzk(totalAmount)}
          </span>
        </div>

        <button
          type="button"
          disabled={
            cart.length === 0 ||
            submitting ||
            hasInvalidCartItem ||
            totalAmount === null ||
            totalAmount < 1 ||
            cashInsufficient ||
            cashInvalidFormat
          }
          onClick={handleCheckoutCart}
          className="flex min-h-[50px] w-full items-center justify-center rounded-xl bg-teal-700 px-4 text-sm font-semibold text-white transition-colors hover:bg-teal-800 disabled:bg-slate-300 disabled:text-slate-500"
        >
          {submitting
            ? 'Ukládám na server…'
            : eetRequested
              ? printReceipt
                ? 'Uložit · EET + WiFi tisk'
                : 'Uložit a odeslat EET'
              : printReceipt
                ? 'Uložit + WiFi tisk'
                : 'Uložit bez tisku'}
        </button>
      </div>
    </div>
  );

  return (
    <div className="mx-auto max-w-7xl px-4 py-4 sm:px-6 lg:py-6">
      {/* Top Sub-Navigation inside Pokladna: Prodej | Seznam účtenek */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div
          className="inline-flex rounded-xl border border-slate-200 bg-white p-1 shadow-xs"
          role="tablist"
          aria-label="Režim pokladny"
        >
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'sale'}
            onClick={() => setSubTab('sale')}
            className={`inline-flex min-h-[40px] items-center gap-2 rounded-lg px-4 text-xs font-semibold transition-colors whitespace-nowrap ${
              subTab === 'sale'
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:text-slate-950'
            }`}
          >
            <Store className="h-4 w-4 shrink-0" />
            <span>Prodej</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'receipts'}
            onClick={() => setSubTab('receipts')}
            className={`inline-flex min-h-[40px] items-center gap-2 rounded-lg px-4 text-xs font-semibold transition-colors whitespace-nowrap ${
              subTab === 'receipts'
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:text-slate-950'
            }`}
          >
            <ReceiptText className="h-4 w-4 shrink-0" />
            <span>
              {isOffline
                ? `Offline účtenky${offlineReceipts.length > 0 ? ` (${offlineReceipts.length})` : ''}`
                : `Seznam účtenek${displayedTotalReceipts > 0 ? ` (${displayedTotalReceipts})` : ''}`}
            </span>
          </button>
        </div>

        {/* Customer, Register & EET environment context strip */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
          <span className="font-semibold text-slate-800">{customer.stallName}</span>
          <span aria-hidden="true">·</span>
          <span
            className={
              isOffline
                ? 'font-semibold text-amber-800'
                : customer.eetEnvironment === 'production'
                  ? 'font-semibold text-teal-800'
                  : 'font-semibold text-amber-800'
            }
          >
            EET {customer.eetEnvironment === 'production' ? 'Ostré' : 'Playground'}
            {!customer.eetEnabled
              ? ' (vypnuto)'
              : isOffline
                ? ' (offline režim)'
                : customer.simulateOffline
                  ? ' (offline test)'
                  : ''}
          </span>
          {isOffline && offlineCatalogCachedAt && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-[11px] text-slate-500 tabular-nums">
                Sortiment z {formatDateTimeCs(offlineCatalogCachedAt)}
              </span>
            </>
          )}
          {registers.length > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <select
                aria-label="Aktivní pokladna"
                value={customer.activeRegisterId ?? registers[0].id}
                onChange={(e) => onSelectRegister(e.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-800 focus:border-teal-700 focus:outline-none"
              >
                {registers.map((reg) => (
                  <option key={reg.id} value={reg.id}>
                    {reg.name} ({reg.idPokl})
                  </option>
                ))}
              </select>
            </>
          )}
        </div>
      </div>

      {subTab === 'receipts' ? (
        /* ALL RECEIPTS LIST WITH 1-CLICK WIFI REPRINT */
        <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
            <div>
              <h1 className="font-display text-base font-bold text-slate-900">
                {isOffline ? 'Lokálně uložené offline účtenky' : 'Všechny vystavené účtenky'}
              </h1>
              <p className="text-xs text-slate-500">
                {isOffline
                  ? 'Zobrazeny jsou účtenky vystavené bez internetu na tomto zařízení. Jakmile se připojení obnoví, automaticky se přenesou na server.'
                  : 'Kliknutím na doklad zobrazíte QR kód a detail, nebo jej ihned znovu vytiskněte na WiFi tiskárně.'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={receiptSearch}
                  onChange={(e) => setReceiptSearch(e.target.value)}
                  placeholder="Hledat číslo dokladu, VS či položku…"
                  className="min-h-[40px] w-56 rounded-xl border border-slate-200 bg-[#f4f5f7] py-1.5 pr-3 pl-9 text-xs text-slate-900 focus:border-teal-700 focus:bg-white focus:outline-none sm:w-64"
                />
              </div>
              {!isOffline && (
                <>
                  <button
                    type="button"
                    onClick={() => void loadRecentReceipts(receiptsPage, receiptSearch, receiptFilters)}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loadingReceipts ? 'animate-spin' : ''}`} />
                    <span>Obnovit</span>
                  </button>
                  <button
                    type="button"
                    disabled={exportingExcel}
                    onClick={() => void handleQuickExportExcel()}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-teal-700 px-3.5 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
                  >
                    {exportingExcel ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <FileSpreadsheet className="h-3.5 w-3.5" />
                    )}
                    <span>{exportingExcel ? 'Generuji…' : 'Export Excel'}</span>
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={onOpenPrinterModal}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-teal-800 hover:bg-teal-50"
              >
                <Wifi className="h-3.5 w-3.5" />
                <span>{printerState.deviceName || 'WiFi tiskárna'}</span>
              </button>
            </div>
          </div>

          <ReceiptFiltersPanel
            filters={receiptFilters}
            onChange={onReceiptFiltersChange}
            defaultOpen={true}
            hint="Vybrané filtry se okamžitě projeví v seznamu účtenek i v účetním exportu do Excelu (.xlsx)."
          />

          {loadingReceipts && visibleReceipts.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin text-teal-700" />
              <span>Načítám seznam účtenek…</span>
            </div>
          ) : visibleReceipts.length === 0 ? (
            <div className="px-5 py-12 text-center">
              <ReceiptText className="mx-auto h-8 w-8 text-slate-300" />
              <p className="mt-2 text-sm font-medium text-slate-700">
                {receiptSearch || countActiveReceiptFilters(receiptFilters) > 0
                  ? 'Žádná účtenka neodpovídá zvoleným filtrům nebo hledání.'
                  : 'Zatím nebyla vystavena žádná účtenka.'}
              </p>
            </div>
          ) : (
            <>
              {/* Summary & Excel note bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/50 px-5 py-2 text-[11px] text-slate-600 tabular-nums">
                <span>
                  Zobrazeno <strong>{receiptRangeStart}–{receiptRangeEnd}</strong> z{' '}
                  <strong>{displayedTotalReceipts}</strong> účtenek
                  {!isOffline ? ` (stránkování po ${RECEIPTS_PAGE_SIZE})` : ' (uloženo lokálně)'}
                </span>
                <span className="text-slate-500">
                  {isOffline
                    ? 'Po obnovení internetu se účtenky automaticky přenesou na server.'
                    : 'Export do Excelu obsahuje vždy všechny vyfiltrované účtenky bez omezení stránky.'}
                </span>
              </div>

              {/* Desktop structured table with dedicated Storno column */}
              <div
                className={`hidden overflow-x-auto lg:block transition-opacity ${
                  loadingReceipts ? 'opacity-60' : ''
                }`}
              >
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      <th className="py-2.5 pr-3 pl-5">Doklad / Datum</th>
                      <th className="px-3 py-2.5">Platba / Tisk</th>
                      <th className="px-3 py-2.5">EET</th>
                      <th className="px-3 py-2.5">Storno</th>
                      <th className="px-3 py-2.5 text-right">Částka</th>
                      <th className="py-2.5 pr-5 pl-3 text-right">Akce</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {visibleReceipts.map((r) => {
                      const isReprinting = printingReceiptId === r.id;
                      const stornoCheck = r.isOfflinePending || isOffline
                        ? { allowed: false, reason: 'Offline' }
                        : getReceiptStornoEligibility(r);
                      return (
                        <tr
                          key={r.id}
                          className={`hover:bg-slate-50/80 ${
                            r.isOfflinePending
                              ? 'bg-amber-50/40'
                              : r.stornoedByReceiptNumber
                                ? 'bg-rose-50/30'
                                : ''
                          }`}
                        >
                          <td className="py-3 pr-3 pl-5 align-top">
                            <button
                              type="button"
                              onClick={() => void onOpenReceipt(r.id)}
                              className="block max-w-xs text-left"
                            >
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono text-sm font-bold text-slate-950 tabular-nums">
                                  {r.receiptNumber}
                                </span>
                                {r.isOfflinePending && (
                                  <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                                    Čeká na přenos
                                  </span>
                                )}
                                <span className="text-xs text-slate-500 tabular-nums">
                                  {formatDateTimeCs(r.createdAt)}
                                </span>
                              </div>
                              <div className="mt-0.5 truncate text-xs text-slate-500">
                                {r.itemsPreview || `${r.itemsCount} ks`}
                                {r.registerName ? ` · ${r.registerName}` : ''}
                              </div>
                            </button>
                          </td>

                          <td className="px-3 py-3 align-top whitespace-nowrap">
                            <div className="font-medium text-slate-800">
                              {paymentMethodLabel(r.paymentMethod)}
                            </div>
                            {r.variableSymbol && (
                              <div className="font-mono text-[11px] font-semibold text-teal-800 tabular-nums">
                                VS {r.variableSymbol}
                              </div>
                            )}
                            <div className="mt-0.5">
                              {r.printedAt ? (
                                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-teal-800">
                                  <Check className="h-3 w-3" />
                                  Vytištěno
                                </span>
                              ) : (
                                <span className="text-[11px] text-slate-400">Nevytištěno</span>
                              )}
                            </div>
                          </td>

                          <td className="px-3 py-3 align-top">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`text-[11px] font-semibold ${
                                  r.eetStatus === 'sent_immediate'
                                    ? 'text-teal-700'
                                    : r.eetStatus === 'sent_delayed'
                                      ? 'text-indigo-700'
                                      : r.eetStatus === 'pending_offline'
                                        ? 'text-amber-700'
                                        : r.eetStatus === 'expired_offline'
                                          ? 'text-rose-700'
                                          : 'text-slate-400'
                                }`}
                              >
                                {eetDeliveryStatusLabel(r.eetStatus)}
                              </span>
                              {r.eetRequested && r.eetStatus !== 'not_registered' && (
                                <span
                                  className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                    r.eetEnvironment === 'production'
                                      ? 'bg-teal-50 text-teal-800'
                                      : 'bg-amber-50 text-amber-800'
                                  }`}
                                >
                                  {r.eetEnvironment === 'production' ? 'Ostré EET' : 'Testovací EET'}
                                </span>
                              )}
                            </div>
                            {r.eetStatus === 'sent_delayed' && r.eetSentAt && (
                              <div className="mt-1 space-y-0.5 text-[11px] tabular-nums">
                                <div className="font-medium text-amber-900">
                                  1. Offline:{' '}
                                  {formatDateTimeCs(
                                    r.offlineSnapshot?.createdAt ??
                                      r.eetGeneratedOfflineAt ??
                                      r.createdAt
                                  )}
                                  {r.offlineSnapshot?.printedAt
                                    ? ` (tisk ${formatDateTimeCs(r.offlineSnapshot.printedAt)})`
                                    : ''}
                                </div>
                                <div className="font-semibold text-teal-800">
                                  2. Odesláno do EET: {formatDateTimeCs(r.eetSentAt)}
                                </div>
                              </div>
                            )}
                          </td>

                          <td className="px-3 py-3 align-top whitespace-nowrap">
                            {r.stornoedByReceiptNumber ? (
                              <div>
                                <span className="inline-flex items-center gap-1 rounded bg-rose-100 px-2 py-0.5 text-[11px] font-bold text-rose-800">
                                  <Ban className="h-3 w-3" />
                                  Stornováno
                                </span>
                                <div className="mt-0.5 font-mono text-[11px] text-rose-700">
                                  → {r.stornoedByReceiptNumber}
                                </div>
                                {(r.stornoEetSentAt || r.stornoedAt) && (
                                  <div className="mt-0.5 text-[10px] text-slate-600 tabular-nums">
                                    {r.stornoEetSentAt
                                      ? `EET storno: ${formatDateTimeCs(r.stornoEetSentAt)}`
                                      : `Storno: ${formatDateTimeCs(r.stornoedAt)}${r.stornoEetStatus ? ` (${eetDeliveryStatusLabel(r.stornoEetStatus)})` : ''}`}
                                  </div>
                                )}
                                <div className="mt-0.5 text-[10px] font-semibold text-teal-700">
                                  2 EET záznamy (XML)
                                </div>
                              </div>
                            ) : r.isStorno ? (
                              <div>
                                <span className="inline-flex items-center rounded border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-bold text-rose-800">
                                  Storno doklad
                                </span>
                                {r.stornoOfReceiptNumber && (
                                  <div className="mt-0.5 font-mono text-[11px] text-slate-500">
                                    ← {r.stornoOfReceiptNumber}
                                  </div>
                                )}
                              </div>
                            ) : (
                              <span className="text-slate-400">Ne</span>
                            )}
                          </td>

                          <td className="px-3 py-3 text-right align-top whitespace-nowrap">
                            <span
                              className={`font-mono text-sm font-bold tabular-nums ${
                                r.isStorno
                                  ? 'text-rose-700'
                                  : r.stornoedByReceiptNumber
                                    ? 'text-slate-400 line-through'
                                    : 'text-slate-950'
                              }`}
                            >
                              {r.isSummaryOnly || r.totalAmount === null
                                ? 'Sumární'
                                : formatCzkFixed(r.totalAmount)}
                            </span>
                          </td>

                          <td className="py-3 pr-5 pl-3 text-right align-top whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              {stornoCheck.allowed && (
                                <button
                                  type="button"
                                  onClick={() => setStornoModalReceipt(r)}
                                  title="Stornovat účtenku a odeslat storno do EET (do 48 h)"
                                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-2.5 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                                >
                                  <Ban className="h-3.5 w-3.5" />
                                  <span>Stornovat</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => void onOpenReceipt(r.id)}
                                title="Zobrazit QR kód a detail dokladu"
                                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                              >
                                <QrCode className="h-3.5 w-3.5 text-teal-700" />
                                <span>Detail</span>
                              </button>
                              <button
                                type="button"
                                disabled={Boolean(printingReceiptId)}
                                onClick={() => void handleQuickReprint(r.id)}
                                title="Opakovaný tisk účtenky na WiFi tiskárně"
                                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-teal-700 px-2.5 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
                              >
                                {isReprinting ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Printer className="h-3.5 w-3.5" />
                                )}
                                <span>{isReprinting ? 'Tisknu…' : 'Tisk'}</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Mobile / Tablet stacked list */}
              <ul
                className={`divide-y divide-slate-100 lg:hidden transition-opacity ${
                  loadingReceipts ? 'opacity-60' : ''
                }`}
              >
                {visibleReceipts.map((r) => {
                  const isReprinting = printingReceiptId === r.id;
                  const stornoCheck =
                    r.isOfflinePending || isOffline
                      ? { allowed: false, reason: 'Offline' }
                      : getReceiptStornoEligibility(r);
                  return (
                    <li
                      key={r.id}
                      className={`flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 hover:bg-slate-50/80 ${
                        r.isOfflinePending
                          ? 'bg-amber-50/40'
                          : r.stornoedByReceiptNumber
                            ? 'bg-rose-50/30'
                            : ''
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => void onOpenReceipt(r.id)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                          <span className="font-mono text-sm font-bold text-slate-950 tabular-nums">
                            {r.receiptNumber}
                          </span>
                          {r.isOfflinePending && (
                            <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                              ČEKÁ NA PŘENOS
                            </span>
                          )}
                          {r.stornoedByReceiptNumber && (
                            <span className="inline-flex items-center gap-1 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-800">
                              <Ban className="h-2.5 w-2.5" />
                              STORNOVÁNO ({r.stornoedByReceiptNumber})
                            </span>
                          )}
                          {r.isStorno && (
                            <span className="rounded border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold text-rose-800">
                              STORNO DOKLAD{r.stornoOfReceiptNumber ? ` (${r.stornoOfReceiptNumber})` : ''}
                            </span>
                          )}
                          <span className="text-xs text-slate-500 tabular-nums">
                            {formatDateTimeCs(r.createdAt)}
                          </span>
                          <span className="text-xs font-medium text-slate-700">
                            {paymentMethodLabel(r.paymentMethod)}
                          </span>
                          {r.variableSymbol && (
                            <span className="font-mono text-[11px] font-semibold text-teal-800 tabular-nums">
                              VS {r.variableSymbol}
                            </span>
                          )}
                          <span
                            className={`text-[11px] font-semibold ${
                              r.eetStatus === 'sent_immediate'
                                ? 'text-teal-700'
                                : r.eetStatus === 'sent_delayed'
                                  ? 'text-indigo-700'
                                  : r.eetStatus === 'pending_offline'
                                    ? 'text-amber-700'
                                    : r.eetStatus === 'expired_offline'
                                      ? 'text-rose-700'
                                      : 'text-slate-400'
                            }`}
                          >
                            {eetDeliveryStatusLabel(r.eetStatus)}
                          </span>
                          {r.eetRequested && r.eetStatus !== 'not_registered' && (
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                r.eetEnvironment === 'production'
                                  ? 'bg-teal-50 text-teal-800'
                                  : 'bg-amber-50 text-amber-800'
                              }`}
                            >
                              {r.eetEnvironment === 'production' ? 'Ostré EET' : 'Testovací EET'}
                            </span>
                          )}
                          {r.printedAt ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-teal-800">
                              <Check className="h-3 w-3" />
                              Vytištěno
                            </span>
                          ) : (
                            <span className="text-[11px] text-slate-400">Nevytištěno</span>
                          )}
                        </div>
                        <div className="mt-0.5 truncate text-xs text-slate-500">
                          {r.itemsPreview || `${r.itemsCount} ks`}
                          {r.registerName ? ` · ${r.registerName}` : ''}
                        </div>
                        {r.eetStatus === 'sent_delayed' && r.eetSentAt && (
                          <div className="mt-1 space-y-0.5 text-[11px] tabular-nums">
                            <div className="font-medium text-amber-900">
                              1. Offline:{' '}
                              {formatDateTimeCs(
                                r.offlineSnapshot?.createdAt ??
                                  r.eetGeneratedOfflineAt ??
                                  r.createdAt
                              )}
                              {r.offlineSnapshot?.printedAt
                                ? ` · tisk ${formatDateTimeCs(r.offlineSnapshot.printedAt)}`
                                : ''}
                            </div>
                            <div className="font-semibold text-teal-800">
                              2. Odesláno do EET: {formatDateTimeCs(r.eetSentAt)}
                            </div>
                          </div>
                        )}
                        {r.stornoedByReceiptNumber && (r.stornoEetSentAt || r.stornoedAt) && (
                          <div className="mt-0.5 text-[11px] font-medium text-rose-800 tabular-nums">
                            {r.stornoEetSentAt
                              ? `EET storno (${r.stornoedByReceiptNumber}): ${formatDateTimeCs(r.stornoEetSentAt)}`
                              : `Storno (${r.stornoedByReceiptNumber}): ${formatDateTimeCs(r.stornoedAt)}`}
                            {' · 2 EET záznamy'}
                          </div>
                        )}
                      </button>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <div
                          className={`font-mono text-sm font-bold tabular-nums ${
                            r.isStorno
                              ? 'text-rose-700'
                              : r.stornoedByReceiptNumber
                                ? 'text-slate-400 line-through'
                                : 'text-slate-950'
                          }`}
                        >
                          {r.isSummaryOnly || r.totalAmount === null
                            ? 'Sumární'
                            : formatCzkFixed(r.totalAmount)}
                        </div>
                        {stornoCheck.allowed && (
                          <button
                            type="button"
                            onClick={() => setStornoModalReceipt(r)}
                            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                          >
                            <Ban className="h-3.5 w-3.5" />
                            <span>Stornovat</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void onOpenReceipt(r.id)}
                          title="Zobrazit QR kód a detail dokladu"
                          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          <QrCode className="h-3.5 w-3.5 text-teal-700" />
                          <span className="hidden sm:inline">QR / Detail</span>
                        </button>
                        <button
                          type="button"
                          disabled={Boolean(printingReceiptId)}
                          onClick={() => void handleQuickReprint(r.id)}
                          title="Opakovaný tisk účtenky na WiFi tiskárně"
                          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-teal-700 px-3 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
                        >
                          {isReprinting ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Printer className="h-3.5 w-3.5" />
                          )}
                          <span>{isReprinting ? 'Tisknu…' : 'Znovu tisk'}</span>
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>

              {/* Numbered Pagination by 100 */}
              {totalReceiptPages > 1 && (
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 bg-slate-50/50 px-5 py-3.5">
                  <span className="text-xs text-slate-600 tabular-nums">
                    Strana <strong>{receiptsPage}</strong> z <strong>{totalReceiptPages}</strong> ·
                    celkem {recentTotal} účtenek
                  </span>
                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      disabled={loadingReceipts || receiptsPage <= 1}
                      onClick={() => setReceiptsPage((p) => Math.max(1, p - 1))}
                      className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-45"
                    >
                      <ChevronLeft className="h-4 w-4" />
                      <span>Předchozí</span>
                    </button>

                    {buildPaginationItems(receiptsPage, totalReceiptPages).map((entry, idx) =>
                      entry === 'ellipsis' ? (
                        <span key={`e-${idx}`} className="px-2 text-xs text-slate-400">
                          …
                        </span>
                      ) : (
                        <button
                          key={entry}
                          type="button"
                          disabled={loadingReceipts}
                          onClick={() => setReceiptsPage(entry)}
                          className={`min-h-[38px] min-w-[38px] rounded-xl px-2.5 font-mono text-xs font-semibold transition-colors tabular-nums ${
                            entry === receiptsPage
                              ? 'bg-teal-700 text-white shadow-xs'
                              : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          {entry}
                        </button>
                      )
                    )}

                    <button
                      type="button"
                      disabled={loadingReceipts || receiptsPage >= totalReceiptPages}
                      onClick={() => setReceiptsPage((p) => Math.min(totalReceiptPages, p + 1))}
                      className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-45"
                    >
                      <span>Další</span>
                      <ChevronRight className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      ) : (
        /* SALE TAB: Category tabs + Products Grid + Cart Panel */
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_390px] xl:grid-cols-[1fr_420px]">
          <div className="min-w-0 space-y-4">
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>{customer.isVatPayer ? 'Plátce DPH' : 'Neplátce DPH'}</span>
              <span className="tabular-nums">
                {productsTotal > 0 ? `Zobrazeno ${products.length} z ${productsTotal}` : ''}
              </span>
            </div>

            {loadingCategories ? (
              <div className="flex items-center gap-2 py-4 text-xs text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin text-teal-700" />
                <span>Načítám kategorie…</span>
              </div>
            ) : categories.length === 0 ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center">
                <p className="text-sm font-semibold text-slate-800">
                  Zatím nemáte žádné kategorie
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  V záložce Sortiment si vytvořte vlastní kategorie a položky s daňovou sazbou.
                </p>
              </div>
            ) : (
              <>
                <div
                  className="flex items-center gap-1.5 overflow-x-auto pb-1"
                  role="tablist"
                  aria-label="Kategorie produktů"
                >
                  {categories.map((cat) => {
                    const active = cat.id === selectedCategoryId;
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setSelectedCategoryId(cat.id)}
                        className={`min-h-[44px] rounded-xl px-4 text-sm font-semibold transition-colors whitespace-nowrap shrink-0 ${
                          active
                            ? 'bg-slate-900 text-white shadow-xs'
                            : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        {cat.name}{' '}
                        <span
                          className={`ml-1 font-mono text-xs tabular-nums ${
                            active ? 'text-slate-300' : 'text-slate-400'
                          }`}
                        >
                          {cat.productCount}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {loadingProducts && products.length === 0 ? (
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    {[1, 2, 3, 4].map((n) => (
                      <div
                        key={n}
                        className="h-28 animate-pulse rounded-2xl border border-slate-200 bg-white p-4"
                      />
                    ))}
                  </div>
                ) : products.length === 0 ? (
                  <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center">
                    <p className="text-sm font-medium text-slate-700">
                      Kategorie „{activeCategoryName}“ neobsahuje žádné aktivní položky.
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      Přidejte položku v záložce Sortiment.
                    </p>
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
                      {products.map((product) => (
                        <button
                          key={product.id}
                          type="button"
                          onClick={() => openProductEntry(product)}
                          className="flex min-h-[116px] flex-col justify-between rounded-2xl border border-slate-200 bg-white p-4 text-left transition-all hover:border-teal-700/50 active:scale-[0.98]"
                        >
                          <div className="line-clamp-2 font-display text-[15px] font-bold leading-snug text-slate-900">
                            {product.name}
                          </div>

                          <div className="mt-3 flex items-baseline justify-between gap-2">
                            <span className="font-mono text-base font-bold text-slate-950 tabular-nums">
                              {product.defaultPrice !== null
                                ? formatCzk(product.defaultPrice)
                                : 'Cena ručně'}
                            </span>
                            <span className="font-mono text-[11px] font-medium text-slate-500 tabular-nums">
                              DPH {product.vatRate} %
                            </span>
                          </div>
                        </button>
                      ))}
                    </div>

                    {hasMoreProducts && selectedCategoryId && (
                      <div className="pt-2 text-center">
                        <button
                          type="button"
                          disabled={loadingProducts}
                          onClick={() =>
                            loadCategoryProducts(selectedCategoryId, products.length, true)
                          }
                          className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-200 bg-white px-5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                        >
                          {loadingProducts ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <ChevronDown className="h-4 w-4" />
                          )}
                          <span>
                            Načíst další položky ({productsTotal - products.length} zbývá)
                          </span>
                        </button>
                      </div>
                    )}
                  </>
                )}
              </>
            )}
          </div>

          {/* Right: Persistent Cart Panel on Desktop */}
          <aside className="hidden lg:block">
            <div className="sticky top-20 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
              {renderCartPanel()}
            </div>
          </aside>
        </div>
      )}

      {/* Mobile Floating Cart Trigger (only on sale tab when cart has items) */}
      {subTab === 'sale' && totalCount > 0 && (
        <div className="fixed right-4 bottom-18 left-4 z-30 lg:hidden">
          <button
            type="button"
            onClick={() => setMobileCartOpen(true)}
            className="flex min-h-[52px] w-full items-center justify-between rounded-2xl bg-slate-950 px-4 py-3 text-white shadow-lg active:scale-[0.99]"
          >
            <div className="flex items-center gap-2">
              <ShoppingBag className="h-5 w-5 text-teal-400" />
              <span className="text-sm font-semibold">Košík ({totalCount} ks)</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="font-mono text-sm font-bold tabular-nums">
                {totalAmount === null ? 'Sumární' : formatCzk(totalAmount)}
              </span>
              <span className="text-xs font-semibold text-teal-300">Dokončit →</span>
            </div>
          </button>
        </div>
      )}

      {/* Mobile Cart Bottom Sheet */}
      {mobileCartOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end bg-slate-950/50 backdrop-blur-xs lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Košík a dokončení prodeje"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMobileCartOpen(false);
          }}
        >
          <div className="flex max-h-[88vh] w-full flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl pb-safe">
            <div className="flex items-center justify-between px-4 pt-3">
              <div className="mx-auto h-1.5 w-10 rounded-full bg-slate-300" />
              <button
                type="button"
                onClick={() => setMobileCartOpen(false)}
                aria-label="Zavřít košík"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">{renderCartPanel()}</div>
          </div>
        </div>
      )}

      {/* Mobile-First Product Price Entry + EET + Print Choice Bottom Sheet */}
      {entryProduct && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/55 p-0 backdrop-blur-xs sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Zadání ceny: ${entryProduct.name}`}
          onClick={(e) => {
            if (e.target === e.currentTarget) setEntryProduct(null);
          }}
        >
          <div className="max-h-[94vh] w-full max-w-sm overflow-y-auto rounded-t-3xl bg-white shadow-2xl sm:rounded-2xl pb-safe">
            <div className="flex items-start justify-between border-b border-slate-200 px-5 py-3.5">
              <div className="min-w-0 pr-2">
                <h2 className="truncate font-display text-base font-bold text-slate-950">
                  {entryProduct.name}
                </h2>
                <p className="text-xs text-slate-500">
                  {activeCategoryName} · Daňová sazba {entryProduct.vatRate} %
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEntryProduct(null)}
                aria-label="Zavřít zadání ceny"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-3 p-4">
              {/* Price readout + Quantity stepper */}
              <div className="flex items-center gap-2">
                <div
                  className={`flex-1 rounded-xl border px-3.5 py-2.5 text-right ${
                    entryPriceTooLow
                      ? 'border-rose-300 bg-rose-50'
                      : 'border-slate-200 bg-[#f4f5f7]'
                  }`}
                >
                  <div
                    className={`text-[11px] ${
                      entryPriceTooLow ? 'font-semibold text-rose-700' : 'text-slate-500'
                    }`}
                  >
                    {entryPriceTooLow
                      ? 'Cena položky musí být alespoň 1 Kč'
                      : !isEntryPriceValid
                        ? 'Zadejte cenu položky (min. 1 Kč)'
                        : entryQty > 1
                          ? `${entryQty} × ${parsedEntryPrice} Kč = ${formatCzk((parsedEntryPrice ?? 0) * entryQty)}`
                          : 'Cena za kus (min. 1 Kč)'}
                  </div>
                  <div className="font-mono text-2xl font-bold text-slate-950 tabular-nums">
                    {entryPriceStr ? `${entryPriceStr} Kč` : '— Kč'}
                  </div>
                </div>

                <div className="flex flex-col items-center gap-1 rounded-xl border border-slate-200 bg-white p-1">
                  <button
                    type="button"
                    onClick={() => setEntryQty((q) => q + 1)}
                    aria-label="Přidat kus"
                    className="flex h-8 w-10 items-center justify-center rounded-lg bg-slate-100 text-slate-800 hover:bg-slate-200"
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                  <span className="font-mono text-xs font-bold tabular-nums">{entryQty} ks</span>
                  <button
                    type="button"
                    onClick={() => setEntryQty((q) => Math.max(1, q - 1))}
                    aria-label="Odebrat kus"
                    className="flex h-8 w-10 items-center justify-center rounded-lg bg-slate-100 text-slate-800 hover:bg-slate-200"
                  >
                    <Minus className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {/* Touch numeric keypad */}
              <div className="grid grid-cols-3 gap-1.5">
                {['7', '8', '9', '4', '5', '6', '1', '2', '3', 'C', '0', 'BS'].map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => handleNumpad(key)}
                    className="flex min-h-[46px] items-center justify-center rounded-xl border border-slate-200 bg-white font-mono text-lg font-semibold text-slate-900 transition-colors hover:bg-slate-50 active:bg-slate-100"
                  >
                    {key === 'BS' ? '⌫' : key === 'C' ? 'Smazat' : key}
                  </button>
                ))}
              </div>

              {/* Payment selector: always visible to prevent mobile numpad jumping while typing */}
              <div className="space-y-2">
                <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
                  {(
                    [
                      { id: 'qr', label: 'QR Platba', Icon: QrCode },
                      { id: 'cash', label: 'Hotově', Icon: Banknote },
                    ] as const
                  ).map(({ id, label, Icon }) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setEntryPayment(id)}
                      className={`flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition-colors ${
                        entryPayment === id
                          ? 'bg-white text-slate-950 shadow-xs'
                          : 'text-slate-600'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0" />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>

                {entryPayment === 'qr' &&
                  (effectiveBankAccount ? (
                    <button
                      type="button"
                      disabled={!entrySpaydPayload || entryTotalAmount === null || entryTotalAmount < 1}
                      onClick={() => {
                        if (!entrySpaydPayload || entryTotalAmount === null) return;
                        setZoomedQr({
                          payload: entrySpaydPayload,
                          amount: entryTotalAmount,
                          variableSymbol: draftVs,
                          accountLabel: effectiveBankAccount,
                        });
                      }}
                      className="flex min-h-[38px] w-full items-center justify-between rounded-xl border border-teal-200 bg-teal-50/50 px-3 py-2 text-left text-xs font-semibold text-teal-900 hover:bg-teal-50 disabled:cursor-not-allowed disabled:border-slate-200 disabled:bg-slate-50 disabled:text-slate-400"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <QrCode className="h-4 w-4 shrink-0" />
                        <span>
                          {entrySpaydPayload && entryTotalAmount !== null && entryTotalAmount >= 1
                            ? `Zobrazit QR kód (${formatCzk(entryTotalAmount)}${
                                draftVs ? ` · VS ${draftVs}` : ''
                              })`
                            : 'Zobrazit QR kód (po zadání částky)'}
                        </span>
                      </span>
                      <Maximize2 className="h-3.5 w-3.5 shrink-0" />
                    </button>
                  ) : (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
                      Nastavte číslo účtu pokladny v sekci Administrace → Pokladny &amp; certifikáty.
                    </div>
                  ))}
              </div>

              {/* Direct EET Yes/No choice — always visible and interactive right away */}
              <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-[#f9fafb] px-3 py-2">
                <span className="text-xs font-semibold text-slate-800">Evidovat EET?</span>
                <div className="flex gap-1">
                  <button
                    type="button"
                    disabled={!customer.eetEnabled}
                    onClick={() => setEntryEet(true)}
                    className={`min-h-[36px] rounded-lg px-3 text-xs font-semibold transition-colors disabled:opacity-40 ${
                      entryEet && customer.eetEnabled
                        ? 'bg-teal-700 text-white'
                        : 'border border-slate-200 bg-white text-slate-700'
                    }`}
                  >
                    Ano · EET
                  </button>
                  <button
                    type="button"
                    onClick={() => setEntryEet(false)}
                    className={`min-h-[36px] rounded-lg px-3 text-xs font-semibold transition-colors ${
                      !entryEet || !customer.eetEnabled
                        ? 'bg-slate-900 text-white'
                        : 'border border-slate-200 bg-white text-slate-700'
                    }`}
                  >
                    Ne
                  </button>
                </div>
              </div>

              {/* Explicit WiFi print checkbox */}
              <label className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-slate-200 bg-[#f9fafb] px-3 py-2">
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={entryPrintReceipt}
                    onChange={(e) => setEntryPrintReceipt(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-teal-700 focus:ring-teal-700"
                  />
                  <span className="text-xs font-semibold text-slate-800">
                    Vytisknout účtenku (WiFi)
                  </span>
                </div>
                <Wifi className="h-3.5 w-3.5 text-teal-700" />
              </label>

              {/* Primary 1-tap Save vs Add to Cart */}
              <div className="grid grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  disabled={!isEntryPriceValid}
                  onClick={handleAddEntryToCart}
                  className="min-h-[48px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:cursor-not-allowed disabled:border-slate-200 disabled:bg-slate-100 disabled:text-slate-400"
                >
                  + Do košíku
                </button>
                <button
                  type="button"
                  disabled={submitting || !isEntryPriceValid}
                  onClick={handleInstantSale}
                  className="min-h-[48px] rounded-xl bg-teal-700 px-3 text-xs font-semibold text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-500"
                >
                  {submitting
                    ? 'Ukládám…'
                    : !isEntryPriceValid
                      ? 'Zadejte cenu (≥ 1 Kč)'
                      : entryEet
                        ? entryPrintReceipt
                          ? 'Uložit · EET + tisk'
                          : 'Uložit + EET'
                        : entryPrintReceipt
                          ? 'Uložit + tisk'
                          : 'Uložit bez tisku'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Fullscreen QR Zoom Overlay for Customer Display */}
      {zoomedQr && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/85 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label="Zvětšený QR kód pro platbu"
          onClick={() => setZoomedQr(null)}
        >
          <div
            className="w-full max-w-sm rounded-3xl bg-white p-6 text-center shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold tracking-wide text-teal-800 uppercase">
                QR Platba (SPAYD)
              </span>
              <button
                type="button"
                onClick={() => setZoomedQr(null)}
                aria-label="Zavřít zvětšený QR kód"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="mt-3 flex justify-center">
              <QrCanvas value={zoomedQr.payload} size={260} label="QR Platba SPAYD" />
            </div>
            <div className="mt-4 font-mono text-2xl font-extrabold text-slate-950 tabular-nums">
              {formatCzkFixed(zoomedQr.amount)}
            </div>
            {zoomedQr.variableSymbol && (
              <div className="mt-1 font-mono text-sm font-bold text-teal-800 tabular-nums">
                VS: {zoomedQr.variableSymbol}
              </div>
            )}
            {zoomedQr.accountLabel && (
              <div className="mt-0.5 font-mono text-xs text-slate-500">
                Účet: {zoomedQr.accountLabel}
              </div>
            )}
            <p className="mt-1 text-xs text-slate-500">{customer.stallName}</p>
            <button
              type="button"
              onClick={() => setZoomedQr(null)}
              className="mt-5 min-h-[46px] w-full rounded-xl bg-slate-900 px-4 text-sm font-semibold text-white hover:bg-slate-800"
            >
              Zavřít QR kód
            </button>
          </div>
        </div>
      )}
      {stornoModalReceipt && (
        <StornoConfirmModal
          receipt={stornoModalReceipt}
          submitting={stornoSubmitting}
          onConfirm={handleConfirmStornoModal}
          onClose={() => {
            if (!stornoSubmitting) setStornoModalReceipt(null);
          }}
        />
      )}
    </div>
  );
}
