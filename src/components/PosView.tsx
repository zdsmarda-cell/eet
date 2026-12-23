import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Banknote,
  ChevronDown,
  CreditCard,
  Loader2,
  Minus,
  Plus,
  QrCode,
  ShieldCheck,
  ShieldOff,
  ShoppingBag,
  Trash2,
  X,
} from 'lucide-react';
import type {
  CartItem,
  CategorySummary,
  CustomerProfile,
  PaymentMethod,
  PrinterConnectionState,
  ProductItem,
  RegisterItem,
} from '../types';
import { apiClient } from '../lib/apiClient';
import { formatCzk, formatCzkFixed } from '../lib/format';
import { buildSpaydPayload, isValidCzechIban } from '../lib/spayd';
import { fieldControlClass } from '../lib/validation';
import { QrCanvas } from './QrCanvas';

interface PosViewProps {
  customer: CustomerProfile;
  registers: RegisterItem[];
  printerState: PrinterConnectionState;
  catalogRevision: number;
  onSelectRegister: (registerId: string) => Promise<void>;
  onSaleCompleted: (params: {
    items: CartItem[];
    paymentMethod: PaymentMethod;
    cashReceived?: number;
    eetRequested: boolean;
    registerId?: string | null;
  }) => Promise<boolean>;
  onToast: (msg: string) => void;
}

const PAGE_SIZE = 12;

export function PosView({
  customer,
  registers,
  printerState,
  catalogRevision,
  onSelectRegister,
  onSaleCompleted,
  onToast,
}: PosViewProps) {
  // Lazy-loaded categories + per-category paginated products
  const [categories, setCategories] = useState<CategorySummary[]>([]);
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null);
  const [loadingCategories, setLoadingCategories] = useState(true);

  const [products, setProducts] = useState<ProductItem[]>([]);
  const [productsTotal, setProductsTotal] = useState(0);
  const [hasMoreProducts, setHasMoreProducts] = useState(false);
  const [loadingProducts, setLoadingProducts] = useState(false);

  // Cart & checkout state
  const [cart, setCart] = useState<CartItem[]>([]);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash');
  const [eetRequested, setEetRequested] = useState<boolean>(customer.eetEnabled);
  const [cashInput, setCashInput] = useState('');
  const [mobileCartOpen, setMobileCartOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Mobile 1-tap product price + EET entry sheet
  const [entryProduct, setEntryProduct] = useState<ProductItem | null>(null);
  const [entryPriceStr, setEntryPriceStr] = useState('');
  const [entryQty, setEntryQty] = useState(1);
  const [entryEet, setEntryEet] = useState<boolean>(customer.eetEnabled);
  const [entryPayment, setEntryPayment] = useState<PaymentMethod>('cash');

  useEffect(() => {
    setEetRequested(customer.eetEnabled);
    setEntryEet(customer.eetEnabled);
  }, [customer.eetEnabled]);

  // Step 1: Load ONLY lightweight category headers
  useEffect(() => {
    let cancelled = false;
    setLoadingCategories(true);
    apiClient
      .getCategories(false)
      .then((list) => {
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
      })
      .catch((err) => {
        if (!cancelled) onToast(err instanceof Error ? err.message : 'Chyba načítání kategorií.');
      })
      .finally(() => {
        if (!cancelled) setLoadingCategories(false);
      });

    return () => {
      cancelled = true;
    };
  }, [customer.id, catalogRevision, onToast]);

  // Step 2: Lazy-load paginated products ONLY for the active category
  const loadCategoryProducts = useCallback(
    async (categoryId: string, offset: number, append: boolean) => {
      setLoadingProducts(true);
      try {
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
        onToast(err instanceof Error ? err.message : 'Chyba načítání položek.');
      } finally {
        setLoadingProducts(false);
      }
    },
    [onToast]
  );

  useEffect(() => {
    if (!selectedCategoryId) return;
    loadCategoryProducts(selectedCategoryId, 0, false);
  }, [selectedCategoryId, catalogRevision, loadCategoryProducts]);

  const activeCategoryName = useMemo(
    () => categories.find((c) => c.id === selectedCategoryId)?.name ?? '',
    [categories, selectedCategoryId]
  );

  const openProductEntry = (product: ProductItem) => {
    setEntryProduct(product);
    setEntryPriceStr(product.defaultPrice !== null ? String(product.defaultPrice) : '');
    setEntryQty(1);
    setEntryEet(customer.eetEnabled);
    setEntryPayment(paymentMethod);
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

  const buildEntryCartItem = (): CartItem | null => {
    if (!entryProduct) return null;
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
    if (!item) return;
    setCart((prev) => [...prev, item]);
    setEetRequested(entryEet && parsedEntryPrice !== null);
    setEntryProduct(null);
    onToast(
      `Přidáno: ${item.quantity}× ${item.name} (${
        item.unitPrice === null ? 'sumární bez ceny' : formatCzk(item.unitPrice * item.quantity)
      })`
    );
  };

  // Instant 1-tap sale directly from the product entry sheet
  const handleInstantSale = async () => {
    const item = buildEntryCartItem();
    if (!item || submitting) return;
    setSubmitting(true);
    try {
      const ok = await onSaleCompleted({
        items: [item],
        paymentMethod: entryPayment,
        cashReceived:
          entryPayment === 'cash' && item.unitPrice !== null
            ? item.unitPrice * item.quantity
            : undefined,
        eetRequested: entryEet && item.unitPrice !== null,
        registerId: customer.activeRegisterId,
      });
      if (ok) {
        setEntryProduct(null);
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

  const hasAnyPricedItem = useMemo(() => cart.some((i) => i.unitPrice !== null), [cart]);

  const totalAmount: number | null = useMemo(() => {
    if (!hasAnyPricedItem) return null;
    return Math.round(
      cart.reduce((sum, i) => sum + (i.unitPrice ?? 0) * i.quantity, 0) * 100
    ) / 100;
  }, [cart, hasAnyPricedItem]);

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
    if (totalAmount === null || totalAmount <= 0 || !isValidCzechIban(customer.iban)) return null;
    return buildSpaydPayload({
      iban: customer.iban,
      amount: totalAmount,
      stallName: customer.stallName,
    });
  }, [totalAmount, customer.iban, customer.stallName]);

  const handleCheckoutCart = async () => {
    if (cart.length === 0 || submitting || cashInsufficient) return;
    setSubmitting(true);
    try {
      const ok = await onSaleCompleted({
        items: cart,
        paymentMethod,
        cashReceived: paymentMethod === 'cash' && totalAmount !== null ? parsedCash : undefined,
        eetRequested: eetRequested && totalAmount !== null,
        registerId: customer.activeRegisterId,
      });
      if (ok) {
        setCart([]);
        setCashInput('');
        setMobileCartOpen(false);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const isPrinterReady =
    printerState.status === 'connected' || printerState.status === 'virtual';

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
        {/* Per-sale EET toggle */}
        <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            {eetRequested && totalAmount !== null ? (
              <ShieldCheck className="h-4 w-4 text-teal-700 shrink-0" />
            ) : (
              <ShieldOff className="h-4 w-4 text-slate-400 shrink-0" />
            )}
            <div>
              <div className="text-xs font-semibold text-slate-900">Evidovat do EET</div>
              <div className="text-[11px] text-slate-500">
                {totalAmount === null
                  ? 'Sumární záznam bez ceny se do EET neodesílá'
                  : customer.isVatPayer
                    ? 'Struktura EET pro plátce DPH'
                    : 'Struktura EET pro neplátce DPH'}
              </div>
            </div>
          </div>
          <div className="flex rounded-lg bg-slate-100 p-0.5 shrink-0">
            <button
              type="button"
              disabled={totalAmount === null || !customer.eetEnabled}
              onClick={() => setEetRequested(true)}
              className={`min-h-[34px] rounded-md px-2.5 text-xs font-semibold transition-colors disabled:opacity-40 ${
                eetRequested && totalAmount !== null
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
                !eetRequested || totalAmount === null
                  ? 'bg-slate-800 text-white'
                  : 'text-slate-600'
              }`}
            >
              Ne
            </button>
          </div>
        </div>

        {/* Payment method */}
        <div className="grid grid-cols-3 gap-1 rounded-xl bg-slate-200/75 p-1">
          {(
            [
              { id: 'cash', label: 'Hotově', Icon: Banknote },
              { id: 'qr', label: 'QR Platba', Icon: QrCode },
              { id: 'card', label: 'Karta', Icon: CreditCard },
            ] as const
          ).map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setPaymentMethod(id)}
              className={`flex min-h-[40px] items-center justify-center gap-1 rounded-lg px-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                paymentMethod === id
                  ? 'bg-white text-slate-950 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span>{label}</span>
            </button>
          ))}
        </div>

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
                Přijatá hotovost je nižší než celková cena (chybí {formatCzk(totalAmount - parsedCash)}).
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

        {paymentMethod === 'qr' && liveSpaydPayload && totalAmount !== null && (
          <div className="rounded-xl border border-slate-200 bg-white p-3 text-center">
            <QrCanvas value={liveSpaydPayload} size={128} label="QR Platba SPAYD" />
            <div className="mt-1 font-mono text-[11px] text-slate-500 tabular-nums">
              {formatCzkFixed(totalAmount)}
            </div>
          </div>
        )}

        <div className="flex items-baseline justify-between pt-0.5">
          <span className="text-sm font-medium text-slate-600">Celkem</span>
          <span className="font-mono text-xl font-bold text-slate-950 tabular-nums">
            {totalAmount === null ? 'Sumární bez ceny' : formatCzk(totalAmount)}
          </span>
        </div>

        <button
          type="button"
          disabled={cart.length === 0 || submitting || cashInsufficient || cashInvalidFormat}
          onClick={handleCheckoutCart}
          className="flex min-h-[50px] w-full items-center justify-center rounded-xl bg-teal-700 px-4 text-sm font-semibold text-white transition-colors hover:bg-teal-800 disabled:bg-slate-300 disabled:text-slate-500"
        >
          {submitting
            ? 'Ukládám na server…'
            : eetRequested && totalAmount !== null
              ? isPrinterReady && customer.autoPrintOnSale
                ? 'Uložit · EET + BT tisk'
                : 'Uložit a odeslat EET'
              : 'Uložit bez EET'}
        </button>
      </div>
    </div>
  );

  return (
    <div className="mx-auto max-w-7xl px-4 py-4 sm:px-6 lg:py-6">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_390px] xl:grid-cols-[1fr_420px]">
        {/* Left: Category tabs + Lazy-loaded Products */}
        <div className="min-w-0 space-y-4">
          {/* Customer, Register & EET environment context strip */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="font-semibold text-slate-800">{customer.stallName}</span>
              <span aria-hidden="true">·</span>
              <span>{customer.isVatPayer ? 'Plátce DPH' : 'Neplátce DPH'}</span>
              <span aria-hidden="true">·</span>
              <span
                className={
                  customer.eetEnvironment === 'production'
                    ? 'font-semibold text-teal-800'
                    : 'font-semibold text-amber-800'
                }
              >
                EET {customer.eetEnvironment === 'production' ? 'Ostré' : 'Playground'}
                {!customer.eetEnabled
                  ? ' (vypnuto)'
                  : customer.simulateOffline
                    ? ' (offline test)'
                    : ''}
              </span>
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
            <span className="tabular-nums">
              {productsTotal > 0 ? `Zobrazeno ${products.length} z ${productsTotal}` : ''}
            </span>
          </div>

          {/* Horizontal scrollable Category selector (lazy loads products on click) */}
          {loadingCategories ? (
            <div className="flex items-center gap-2 py-4 text-xs text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin text-teal-700" />
              <span>Načítám kategorie…</span>
            </div>
          ) : categories.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center">
              <p className="text-sm font-semibold text-slate-800">Zatím nemáte žádné kategorie</p>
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

              {/* Lazy-loaded Products Grid */}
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

      {/* Mobile Floating Cart Trigger (only when cart has items) */}
      {totalCount > 0 && (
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
              <div className="h-1.5 w-10 rounded-full bg-slate-300 mx-auto" />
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

      {/* Mobile-First Product Price Entry + EET Choice Bottom Sheet */}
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
          <div className="w-full max-w-sm overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:rounded-2xl pb-safe">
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
                <div className="flex-1 rounded-xl border border-slate-200 bg-[#f4f5f7] px-3.5 py-2.5 text-right">
                  <div className="text-[11px] text-slate-500">
                    {parsedEntryPrice === null
                      ? 'Prázdná cena = sumární záznam'
                      : entryQty > 1
                        ? `${entryQty} × ${parsedEntryPrice} Kč = ${formatCzk(parsedEntryPrice * entryQty)}`
                        : 'Koncová cena (volitelná)'}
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
                    className="flex min-h-[48px] items-center justify-center rounded-xl border border-slate-200 bg-white font-mono text-lg font-semibold text-slate-900 transition-colors hover:bg-slate-50 active:bg-slate-100"
                  >
                    {key === 'BS' ? '⌫' : key === 'C' ? 'Smazat' : key}
                  </button>
                ))}
              </div>

              {/* Direct EET Yes/No choice + Payment selector */}
              <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-[#f9fafb] px-3 py-2">
                <span className="text-xs font-semibold text-slate-800">Evidovat EET?</span>
                <div className="flex gap-1">
                  <button
                    type="button"
                    disabled={parsedEntryPrice === null || !customer.eetEnabled}
                    onClick={() => setEntryEet(true)}
                    className={`min-h-[36px] rounded-lg px-3 text-xs font-semibold transition-colors disabled:opacity-40 ${
                      entryEet && parsedEntryPrice !== null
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
                      !entryEet || parsedEntryPrice === null
                        ? 'bg-slate-900 text-white'
                        : 'border border-slate-200 bg-white text-slate-700'
                    }`}
                  >
                    Ne
                  </button>
                </div>
              </div>

              {parsedEntryPrice !== null && (
                <div className="grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1">
                  {(
                    [
                      { id: 'cash', label: 'Hotově' },
                      { id: 'qr', label: 'QR Platba' },
                      { id: 'card', label: 'Karta' },
                    ] as const
                  ).map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setEntryPayment(p.id)}
                      className={`min-h-[36px] rounded-lg text-xs font-semibold transition-colors ${
                        entryPayment === p.id
                          ? 'bg-white text-slate-950 shadow-xs'
                          : 'text-slate-600'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              )}

              {/* Primary 1-tap Save vs Add to Cart */}
              <div className="grid grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleAddEntryToCart}
                  className="min-h-[48px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                >
                  + Do košíku
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleInstantSale}
                  className="min-h-[48px] rounded-xl bg-teal-700 px-3 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
                >
                  {submitting
                    ? 'Ukládám…'
                    : parsedEntryPrice === null
                      ? 'Uložit sumárně'
                      : entryEet
                        ? 'Uložit + EET'
                        : 'Uložit bez EET'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
