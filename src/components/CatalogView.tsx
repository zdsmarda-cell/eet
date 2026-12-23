import { useCallback, useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FolderPlus,
  Loader2,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import type { CategorySummary, CustomerProfile, ProductItem, VatRate } from '../types';
import { apiClient } from '../lib/apiClient';
import { formatCzk } from '../lib/format';
import {
  fieldControlClass,
  localizeErrorMessage,
  validateOptionalPrice,
  validateRequired,
  type FieldErrors,
} from '../lib/validation';

interface CatalogViewProps {
  customer: CustomerProfile;
  onCatalogChanged: () => void;
  onToast: (msg: string) => void;
}

const VAT_RATES: VatRate[] = [21, 12, 0];

interface CategoryProductsState {
  items: ProductItem[];
  total: number;
  hasMore: boolean;
  loading: boolean;
  loaded: boolean;
}

export function CatalogView({ customer, onCatalogChanged, onToast }: CatalogViewProps) {
  const [categories, setCategories] = useState<CategorySummary[]>([]);
  const [loadingCats, setLoadingCats] = useState(true);
  const [expandedCatId, setExpandedCatId] = useState<string | null>(null);
  const [catProducts, setCatProducts] = useState<Record<string, CategoryProductsState>>({});

  // Category modal state
  const [catModal, setCatModal] = useState<{ mode: 'new' | 'edit'; id?: string; name: string } | null>(
    null
  );
  const [catError, setCatError] = useState<string | null>(null);

  // Product modal state (Name + VAT Rate primary required; defaultPrice optional)
  const [prodModal, setProdModal] = useState<{
    mode: 'new' | 'edit';
    id?: string;
    categoryId: string;
    name: string;
    vatRate: VatRate;
    defaultPrice: string;
  } | null>(null);
  const [prodErrors, setProdErrors] = useState<FieldErrors<'name' | 'defaultPrice'>>({});

  const fetchCategories = useCallback(async () => {
    setLoadingCats(true);
    try {
      const list = await apiClient.getCategories(true);
      setCategories(list);
      if (list.length > 0 && !expandedCatId) {
        setExpandedCatId(list[0].id);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Nepodařilo se načíst kategorie.');
    } finally {
      setLoadingCats(false);
    }
  }, [expandedCatId, onToast]);

  useEffect(() => {
    fetchCategories();
  }, [customer.id]);

  const loadProductsForCategory = useCallback(
    async (categoryId: string, offset = 0, append = false) => {
      setCatProducts((prev) => ({
        ...prev,
        [categoryId]: {
          items: append ? prev[categoryId]?.items ?? [] : [],
          total: prev[categoryId]?.total ?? 0,
          hasMore: prev[categoryId]?.hasMore ?? false,
          loading: true,
          loaded: prev[categoryId]?.loaded ?? false,
        },
      }));
      try {
        const page = await apiClient.getProductsPage({
          categoryId,
          limit: 15,
          offset,
          includeInactive: true,
        });
        setCatProducts((prev) => ({
          ...prev,
          [categoryId]: {
            items: append ? [...(prev[categoryId]?.items ?? []), ...page.items] : page.items,
            total: page.total,
            hasMore: page.hasMore,
            loading: false,
            loaded: true,
          },
        }));
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Chyba při načítání položek.');
        setCatProducts((prev) => ({
          ...prev,
          [categoryId]: {
            ...(prev[categoryId] ?? { items: [], total: 0, hasMore: false, loaded: false }),
            loading: false,
          },
        }));
      }
    },
    [onToast]
  );

  // Lazy-load products only when a category is expanded
  useEffect(() => {
    if (!expandedCatId) return;
    if (!catProducts[expandedCatId]?.loaded) {
      loadProductsForCategory(expandedCatId, 0, false);
    }
  }, [expandedCatId, catProducts, loadProductsForCategory]);

  const handleSaveCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!catModal) return;
    const nameErr = validateRequired(catModal.name, 'Zadejte název kategorie.');
    if (nameErr) {
      setCatError(nameErr);
      return;
    }
    setCatError(null);
    try {
      if (catModal.mode === 'new') {
        const created = await apiClient.createCategory(catModal.name.trim());
        setCategories((prev) => [...prev, created]);
        setExpandedCatId(created.id);
        onToast(`Kategorie „${created.name}“ vytvořena.`);
      } else if (catModal.id) {
        const updated = await apiClient.updateCategory(catModal.id, {
          name: catModal.name.trim(),
        });
        setCategories((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
        onToast(`Kategorie přejmenována na „${updated.name}“.`);
      }
      setCatModal(null);
      onCatalogChanged();
    } catch (err) {
      setCatError(localizeErrorMessage(err, 'Chyba při ukládání kategorie.'));
    }
  };

  const handleDeleteCategory = async (cat: CategorySummary) => {
    try {
      await apiClient.deleteCategory(cat.id);
      setCategories((prev) => prev.filter((c) => c.id !== cat.id));
      if (expandedCatId === cat.id) setExpandedCatId(null);
      onCatalogChanged();
      onToast(`Kategorie „${cat.name}“ odstraněna.`);
    } catch (err) {
      onToast(localizeErrorMessage(err, 'Nepodařilo se smazat kategorii.'));
    }
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prodModal) return;

    const errors: FieldErrors<'name' | 'defaultPrice'> = {};
    const nameErr = validateRequired(prodModal.name, 'Zadejte název položky.');
    if (nameErr) errors.name = nameErr;
    const priceErr = validateOptionalPrice(prodModal.defaultPrice);
    if (priceErr) errors.defaultPrice = priceErr;

    if (Object.keys(errors).length > 0) {
      setProdErrors(errors);
      return;
    }
    setProdErrors({});

    let parsedPrice: number | null = null;
    if (prodModal.defaultPrice.trim() !== '') {
      const n = Number(prodModal.defaultPrice.replace(',', '.'));
      parsedPrice = Math.round(n * 100) / 100;
    }

    try {
      if (prodModal.mode === 'new') {
        await apiClient.createProduct({
          categoryId: prodModal.categoryId,
          name: prodModal.name.trim(),
          vatRate: prodModal.vatRate,
          defaultPrice: parsedPrice,
        });
        onToast(`Položka „${prodModal.name.trim()}“ přidána.`);
      } else if (prodModal.id) {
        await apiClient.updateProduct(prodModal.id, {
          name: prodModal.name.trim(),
          vatRate: prodModal.vatRate,
          defaultPrice: parsedPrice,
        });
        onToast(`Položka „${prodModal.name.trim()}“ upravena.`);
      }

      const targetCatId = prodModal.categoryId;
      setProdModal(null);
      await Promise.all([
        fetchCategories(),
        loadProductsForCategory(targetCatId, 0, false),
      ]);
      onCatalogChanged();
    } catch (err) {
      onToast(localizeErrorMessage(err, 'Nepodařilo se uložit položku.'));
    }
  };

  const handleDeleteProduct = async (prod: ProductItem) => {
    try {
      await apiClient.deleteProduct(prod.id);
      await Promise.all([
        fetchCategories(),
        loadProductsForCategory(prod.categoryId, 0, false),
      ]);
      onCatalogChanged();
      onToast(`Položka „${prod.name}“ smazána.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Nepodařilo se smazat položku.');
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-5 px-4 py-4 sm:px-6 lg:py-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-bold text-slate-950">
            Kategorie a položky
          </h1>
          <p className="text-xs text-slate-500">
            U každé položky je primární název a daňová sazba DPH. Výchozí cena je volitelná.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setCatError(null);
            setCatModal({ mode: 'new', name: '' });
          }}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-teal-700 px-4 text-xs font-semibold text-white transition-colors hover:bg-teal-800 whitespace-nowrap"
        >
          <FolderPlus className="h-4 w-4" />
          <span>Nová kategorie</span>
        </button>
      </div>

      {loadingCats ? (
        <div className="flex items-center gap-2 py-8 text-sm text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin text-teal-700" />
          <span>Načítám kategorie ze serveru…</span>
        </div>
      ) : categories.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center">
          <p className="text-sm font-medium text-slate-700">Zatím nejsou vytvořeny žádné kategorie.</p>
          <button
            type="button"
            onClick={() => {
              setCatError(null);
              setCatModal({ mode: 'new', name: '' });
            }}
            className="mt-4 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-teal-700 px-4 text-xs font-semibold text-white hover:bg-teal-800"
          >
            <FolderPlus className="h-4 w-4" />
            <span>Vytvořit první kategorii</span>
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {categories.map((cat) => {
            const expanded = expandedCatId === cat.id;
            const state = catProducts[cat.id];

            return (
              <section
                key={cat.id}
                className="overflow-hidden rounded-2xl border border-slate-200 bg-white"
              >
                {/* Category Header Row */}
                <div className="flex items-center justify-between gap-2 px-4 py-3">
                  <button
                    type="button"
                    onClick={() => setExpandedCatId(expanded ? null : cat.id)}
                    className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2.5 text-left"
                  >
                    {expanded ? (
                      <ChevronDown className="h-4 w-4 shrink-0 text-teal-700" />
                    ) : (
                      <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
                    )}
                    <div className="min-w-0">
                      <div className="truncate font-display text-base font-bold text-slate-900">
                        {cat.name}
                      </div>
                      <div className="text-xs text-slate-500 tabular-nums">
                        {cat.productCount}{' '}
                        {cat.productCount === 1
                          ? 'položka'
                          : cat.productCount < 5
                            ? 'položky'
                            : 'položek'}
                      </div>
                    </div>
                  </button>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setProdErrors({});
                        setProdModal({
                          mode: 'new',
                          categoryId: cat.id,
                          name: '',
                          vatRate: customer.isVatPayer ? 12 : 0,
                          defaultPrice: '',
                        });
                      }}
                      className="inline-flex min-h-[40px] items-center gap-1 rounded-xl bg-slate-900 px-3 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>Položka</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setCatError(null);
                        setCatModal({ mode: 'edit', id: cat.id, name: cat.name });
                      }}
                      aria-label={`Přejmenovat kategorii ${cat.name}`}
                      className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50"
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteCategory(cat)}
                      aria-label={`Smazat kategorii ${cat.name}`}
                      className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 text-slate-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {/* Lazy-loaded Category Products */}
                {expanded && (
                  <div className="border-t border-slate-100 bg-[#f9fafb]">
                    {state?.loading && state.items.length === 0 ? (
                      <div className="flex items-center gap-2 px-5 py-4 text-xs text-slate-500">
                        <Loader2 className="h-4 w-4 animate-spin text-teal-700" />
                        <span>Načítám položky kategorie…</span>
                      </div>
                    ) : !state || state.items.length === 0 ? (
                      <div className="px-5 py-5 text-center text-xs text-slate-500">
                        V této kategorii zatím nejsou žádné položky.
                      </div>
                    ) : (
                      <>
                        <ul className="divide-y divide-slate-100">
                          {state.items.map((prod) => (
                            <li
                              key={prod.id}
                              className="flex items-center justify-between gap-3 bg-white px-5 py-3"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="truncate text-sm font-semibold text-slate-900">
                                  {prod.name}
                                </div>
                                <div className="mt-0.5 flex items-center gap-2 text-xs text-slate-500 tabular-nums">
                                  <span className="font-semibold text-teal-800">
                                    DPH {prod.vatRate} %
                                  </span>
                                  <span aria-hidden="true">·</span>
                                  <span>
                                    {prod.defaultPrice !== null
                                      ? `Výchozí cena ${formatCzk(prod.defaultPrice)}`
                                      : 'Cena se zadává při prodeji (volitelná)'}
                                  </span>
                                </div>
                              </div>

                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setProdErrors({});
                                    setProdModal({
                                      mode: 'edit',
                                      id: prod.id,
                                      categoryId: prod.categoryId,
                                      name: prod.name,
                                      vatRate: prod.vatRate,
                                      defaultPrice:
                                        prod.defaultPrice !== null ? String(prod.defaultPrice) : '',
                                    });
                                  }}
                                  aria-label={`Upravit ${prod.name}`}
                                  className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                                >
                                  <Pencil className="h-4 w-4" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteProduct(prod)}
                                  aria-label={`Smazat ${prod.name}`}
                                  className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
                                >
                                  <Trash2 className="h-4 w-4" />
                                </button>
                              </div>
                            </li>
                          ))}
                        </ul>

                        {state.hasMore && (
                          <div className="p-3 text-center">
                            <button
                              type="button"
                              disabled={state.loading}
                              onClick={() =>
                                loadProductsForCategory(cat.id, state.items.length, true)
                              }
                              className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                            >
                              {state.loading
                                ? 'Načítám…'
                                : `Načíst další (${state.total - state.items.length} zbývá)`}
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}

      {/* Category Modal */}
      {catModal && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 p-0 backdrop-blur-xs sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setCatModal(null);
          }}
        >
          <form
            onSubmit={handleSaveCategory}
            noValidate
            className="w-full max-w-sm overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:rounded-2xl pb-safe"
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <h2 className="font-display text-base font-bold text-slate-900">
                {catModal.mode === 'new' ? 'Nová kategorie' : 'Upravit kategorii'}
              </h2>
              <button
                type="button"
                onClick={() => setCatModal(null)}
                className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="space-y-4 p-5">
              <div>
                <label htmlFor="cat-name" className="block text-xs font-semibold text-slate-700">
                  Název kategorie *
                </label>
                <input
                  id="cat-name"
                  type="text"
                  aria-invalid={Boolean(catError)}
                  value={catModal.name}
                  onChange={(e) => {
                    setCatModal({ ...catModal, name: e.target.value });
                    if (catError) setCatError(null);
                  }}
                  placeholder="např. Gril, Nápoje, Ovoce a zelenina"
                  className={fieldControlClass(
                    Boolean(catError),
                    'mt-1.5 min-h-[46px] w-full rounded-xl border px-3.5 text-sm focus:outline-none'
                  )}
                />
                {catError && (
                  <p role="alert" className="mt-1 text-xs font-medium text-rose-700">
                    {catError}
                  </p>
                )}
              </div>
              <div className="flex gap-2">
                <button
                  type="submit"
                  className="min-h-[48px] flex-1 rounded-xl bg-teal-700 px-4 text-sm font-semibold text-white hover:bg-teal-800"
                >
                  Uložit kategorii
                </button>
                <button
                  type="button"
                  onClick={() => setCatModal(null)}
                  className="min-h-[48px] rounded-xl border border-slate-200 px-4 text-sm font-medium text-slate-700"
                >
                  Zrušit
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Product Modal (Primary: Name + Tax Rate; Secondary optional: Default price) */}
      {prodModal && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 p-0 backdrop-blur-xs sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setProdModal(null);
          }}
        >
          <form
            onSubmit={handleSaveProduct}
            noValidate
            className="w-full max-w-md overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:rounded-2xl pb-safe"
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <h2 className="font-display text-base font-bold text-slate-900">
                {prodModal.mode === 'new' ? 'Nová položka' : 'Upravit položku'}
              </h2>
              <button
                type="button"
                onClick={() => setProdModal(null)}
                className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-4 p-5">
              <div>
                <label htmlFor="prod-name" className="block text-xs font-semibold text-slate-700">
                  Název položky (povinné) *
                </label>
                <input
                  id="prod-name"
                  type="text"
                  aria-invalid={Boolean(prodErrors.name)}
                  value={prodModal.name}
                  onChange={(e) => {
                    setProdModal({ ...prodModal, name: e.target.value });
                    if (prodErrors.name) {
                      setProdErrors((prev) => ({ ...prev, name: undefined }));
                    }
                  }}
                  placeholder="např. Domácí klobása / Vážené ovoce"
                  className={fieldControlClass(
                    Boolean(prodErrors.name),
                    'mt-1.5 min-h-[46px] w-full rounded-xl border px-3.5 text-sm focus:outline-none'
                  )}
                />
                {prodErrors.name && (
                  <p role="alert" className="mt-1 text-xs font-medium text-rose-700">
                    {prodErrors.name}
                  </p>
                )}
              </div>

              <div>
                <span className="block text-xs font-semibold text-slate-700">
                  Daňová sazba DPH (povinné)
                </span>
                <div className="mt-1.5 grid grid-cols-3 gap-1.5 rounded-xl bg-slate-100 p-1">
                  {VAT_RATES.map((rate) => (
                    <button
                      key={rate}
                      type="button"
                      onClick={() => setProdModal({ ...prodModal, vatRate: rate })}
                      className={`min-h-[44px] rounded-lg font-mono text-sm font-semibold tabular-nums transition-colors ${
                        prodModal.vatRate === rate
                          ? 'bg-teal-700 text-white shadow-xs'
                          : 'text-slate-700 hover:bg-white'
                      }`}
                    >
                      {rate} %
                    </button>
                  ))}
                </div>
                <p className="mt-1 text-[11px] text-slate-500">
                  {customer.isVatPayer
                    ? 'Při odeslání EET se částka automaticky rozpočítá podle této sazby.'
                    : 'Jste nastaveni jako neplátce DPH — sazba zůstává uložena pro účetnictví.'}
                </p>
              </div>

              <div>
                <label htmlFor="prod-price" className="block text-xs font-semibold text-slate-700">
                  Výchozí cena v Kč (volitelné — lze nechat prázdné)
                </label>
                <input
                  id="prod-price"
                  type="text"
                  inputMode="decimal"
                  aria-invalid={Boolean(prodErrors.defaultPrice)}
                  value={prodModal.defaultPrice}
                  onChange={(e) => {
                    setProdModal({ ...prodModal, defaultPrice: e.target.value });
                    if (prodErrors.defaultPrice) {
                      setProdErrors((prev) => ({ ...prev, defaultPrice: undefined }));
                    }
                  }}
                  placeholder="Nechte prázdné pro ruční zadání při prodeji"
                  className={fieldControlClass(
                    Boolean(prodErrors.defaultPrice),
                    'mt-1.5 min-h-[46px] w-full rounded-xl border px-3.5 font-mono text-sm focus:outline-none'
                  )}
                />
                {prodErrors.defaultPrice && (
                  <p role="alert" className="mt-1 text-xs font-medium text-rose-700">
                    {prodErrors.defaultPrice}
                  </p>
                )}
              </div>

              <div className="flex gap-2 pt-1">
                <button
                  type="submit"
                  className="min-h-[48px] flex-1 rounded-xl bg-teal-700 px-4 text-sm font-semibold text-white hover:bg-teal-800"
                >
                  Uložit položku
                </button>
                <button
                  type="button"
                  onClick={() => setProdModal(null)}
                  className="min-h-[48px] rounded-xl border border-slate-200 px-4 text-sm font-medium text-slate-700"
                >
                  Zrušit
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
