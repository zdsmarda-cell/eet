import { useCallback, useEffect, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Clock,
  KeyRound,
  Loader2,
  MonitorSmartphone,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  UserPlus,
  X,
} from 'lucide-react';
import type {
  AdminUserItem,
  CustomerProfile,
  EetEnvironment,
  EetMode,
  PaperWidth,
  ReceiptQrMode,
  RegisterItem,
  UserRole,
} from '../types';
import { apiClient } from '../lib/apiClient';
import { formatCzechAddress, formatDateTimeCs } from '../lib/format';
import {
  formatCzechBankAccountParts,
  parseCzechBankAccountParts,
  toCzechIban,
  validateCzechBankAccountParts,
  type CzechBankAccountParts,
} from '../lib/spayd';
import {
  fieldControlClass,
  localizeErrorMessage,
  validateEmail,
  validateIco,
  validateOptionalUrl,
  validatePassword,
  validateRequired,
  type FieldErrors,
} from '../lib/validation';
import { CzechBankAccountFields } from './CzechBankAccountFields';

interface AdminUsersSectionProps {
  currentCustomer: CustomerProfile;
  onSelfUpdated: (updated: CustomerProfile) => void;
  onSelfRegistersChanged: () => Promise<void>;
  onImpersonateUser?: (user: AdminUserItem) => Promise<void>;
  onToast: (msg: string) => void;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Nepodařilo se přečíst soubor certifikátu.'));
    reader.readAsDataURL(file);
  });
}

interface CreateUserFormState {
  email: string;
  password: string;
  role: UserRole;
  stallName: string;
  ownerName: string;
  ico: string;
  dic: string;
  street: string;
  houseNumber: string;
  postalCode: string;
  city: string;
  isVatPayer: boolean;
  eetEnvironment: EetEnvironment;
}

const EMPTY_CREATE_FORM: CreateUserFormState = {
  email: '',
  password: '',
  role: 'user',
  stallName: '',
  ownerName: '',
  ico: '',
  dic: '',
  street: '',
  houseNumber: '',
  postalCode: '',
  city: '',
  isVatPayer: true,
  eetEnvironment: 'playground',
};

interface EditUserFormState {
  id: string;
  email: string;
  role: UserRole;
  newPassword: string;
  stallName: string;
  ownerName: string;
  ico: string;
  dic: string;
  street: string;
  houseNumber: string;
  postalCode: string;
  city: string;
  isVatPayer: boolean;
  eetEnabled: boolean;
  eetEnvironment: EetEnvironment;
  eetMode: EetMode;
  simulateOffline: boolean;
  eetCustomUrl: string;
  activeRegisterId: string | null;
  bankParts: CzechBankAccountParts;
  receiptQrMode: ReceiptQrMode;
  receiptFooter: string;
  paperWidth: PaperWidth;
}

interface RegisterEditorState {
  mode: 'new' | 'edit';
  id?: string;
  name: string;
  idProvoz: string;
  idPokl: string;
  bankParts: CzechBankAccountParts;
  existingPlaygroundCertName: string | null;
  playgroundCertFileName: string | null;
  playgroundCertBase64: string | null;
  playgroundCertPassphrase: string;
  removePlaygroundCertificate: boolean;
  existingProductionCertName: string | null;
  productionCertFileName: string | null;
  productionCertBase64: string | null;
  productionCertPassphrase: string;
  removeProductionCertificate: boolean;
}

type CreateField = 'email' | 'password' | 'stallName' | 'ico';
type EditField =
  | 'email'
  | 'newPassword'
  | 'stallName'
  | 'ico'
  | 'prefix'
  | 'accountNumber'
  | 'bankCode'
  | 'swift'
  | 'eetCustomUrl';
type RegField =
  | 'name'
  | 'idProvoz'
  | 'idPokl'
  | 'prefix'
  | 'accountNumber'
  | 'bankCode'
  | 'swift'
  | 'playgroundCertificate'
  | 'productionCertificate';

export function AdminUsersSection({
  currentCustomer,
  onSelfUpdated,
  onSelfRegistersChanged,
  onImpersonateUser,
  onToast,
}: AdminUsersSectionProps) {
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [switchingUserId, setSwitchingUserId] = useState<string | null>(null);

  // Create user modal
  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState<CreateUserFormState>(EMPTY_CREATE_FORM);
  const [createErrors, setCreateErrors] = useState<FieldErrors<CreateField>>({});
  const [createFormError, setCreateFormError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  // Edit user modal (full profile + EET + registers & EET certificates)
  const [editForm, setEditForm] = useState<EditUserFormState | null>(null);
  const [editErrors, setEditErrors] = useState<FieldErrors<EditField>>({});
  const [editFormError, setEditFormError] = useState<string | null>(null);
  const [editSubTab, setEditSubTab] = useState<'profile' | 'registers'>('profile');
  const [savingEdit, setSavingEdit] = useState(false);
  const [userRegisters, setUserRegisters] = useState<RegisterItem[]>([]);
  const [loadingRegs, setLoadingRegs] = useState(false);
  const [regEditor, setRegEditor] = useState<RegisterEditorState | null>(null);
  const [regErrors, setRegErrors] = useState<FieldErrors<RegField>>({});
  const [savingReg, setSavingReg] = useState(false);

  // Delete confirmation state
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const clearCreateErr = (field: CreateField) => {
    setCreateErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
    if (createFormError) setCreateFormError(null);
  };

  const clearEditErr = (field: EditField) => {
    setEditErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
    if (editFormError) setEditFormError(null);
  };

  const clearRegErr = (field: RegField) => {
    setRegErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  const loadUsers = useCallback(async () => {
    setLoading(true);
    try {
      const list = await apiClient.adminListUsers();
      setUsers(list);
    } catch (err) {
      onToast(localizeErrorMessage(err, 'Nepodařilo se načíst seznam uživatelů.'));
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const loadTargetRegisters = useCallback(
    async (userId: string) => {
      setLoadingRegs(true);
      try {
        const list = await apiClient.adminListUserRegisters(userId);
        setUserRegisters(list);
      } catch (err) {
        onToast(localizeErrorMessage(err, 'Nepodařilo se načíst pokladny uživatele.'));
      } finally {
        setLoadingRegs(false);
      }
    },
    [onToast]
  );

  const openEditModal = (u: AdminUserItem, initialTab: 'profile' | 'registers' = 'profile') => {
    setEditForm({
      id: u.id,
      email: u.email,
      role: u.role,
      newPassword: '',
      stallName: u.stallName,
      ownerName: u.ownerName,
      ico: u.ico,
      dic: u.dic,
      street: u.street,
      houseNumber: u.houseNumber,
      postalCode: u.postalCode,
      city: u.city,
      isVatPayer: u.isVatPayer,
      eetEnabled: u.eetEnabled,
      eetEnvironment: u.eetEnvironment,
      eetMode: u.eetMode,
      simulateOffline: u.simulateOffline,
      eetCustomUrl: u.eetCustomUrl,
      activeRegisterId: u.activeRegisterId,
      bankParts: parseCzechBankAccountParts(u.iban, u.bankSwift),
      receiptQrMode: u.receiptQrMode,
      receiptFooter: u.receiptFooter,
      paperWidth: u.paperWidth,
    });
    setEditErrors({});
    setEditFormError(null);
    setEditSubTab(initialTab);
    setRegEditor(null);
    setRegErrors({});
    void loadTargetRegisters(u.id);
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateFormError(null);

    const errors: FieldErrors<CreateField> = {};
    const emailErr = validateEmail(createForm.email);
    if (emailErr) errors.email = emailErr;
    const passErr = validatePassword(createForm.password, { required: true, minLength: 5 });
    if (passErr) errors.password = passErr;
    const stallErr = validateRequired(
      createForm.stallName,
      'Zadejte název společnosti nebo provozovny.'
    );
    if (stallErr) errors.stallName = stallErr;
    const icoErr = validateIco(createForm.ico, true);
    if (icoErr) errors.ico = icoErr;

    if (Object.keys(errors).length > 0) {
      setCreateErrors(errors);
      return;
    }

    setCreateErrors({});
    setCreating(true);
    try {
      const created = await apiClient.adminCreateUser({
        email: createForm.email.trim(),
        password: createForm.password,
        role: createForm.role,
        stallName: createForm.stallName.trim(),
        ownerName: createForm.ownerName.trim(),
        ico: createForm.ico.replace(/\s+/g, ''),
        dic: createForm.dic.trim(),
        street: createForm.street.trim(),
        houseNumber: createForm.houseNumber.trim(),
        postalCode: createForm.postalCode.trim(),
        city: createForm.city.trim(),
        isVatPayer: createForm.isVatPayer,
        eetEnvironment: createForm.eetEnvironment,
      });
      setUsers((prev) => [...prev, created]);
      setCreateForm(EMPTY_CREATE_FORM);
      setCreateErrors({});
      setCreateOpen(false);
      onToast(
        `Uživatel ${created.email} (${created.role === 'admin' ? 'Administrátor' : 'Uživatel'}) byl vytvořen.`
      );
    } catch (err) {
      const msg = localizeErrorMessage(err, 'Nepodařilo se vytvořit uživatele.');
      if (msg.toLowerCase().includes('e-mail')) {
        setCreateErrors({ email: msg });
      } else {
        setCreateFormError(msg);
      }
    } finally {
      setCreating(false);
    }
  };

  const handleSaveEditUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editForm) return;
    setEditFormError(null);

    const errors: FieldErrors<EditField> = {};
    const emailErr = validateEmail(editForm.email);
    if (emailErr) errors.email = emailErr;
    const passErr = validatePassword(editForm.newPassword, { required: false, minLength: 5 });
    if (passErr) errors.newPassword = passErr;
    const stallErr = validateRequired(
      editForm.stallName,
      'Zadejte název společnosti nebo provozovny.'
    );
    if (stallErr) errors.stallName = stallErr;
    const icoErr = validateIco(editForm.ico, false);
    if (icoErr) errors.ico = icoErr;
    Object.assign(errors, validateCzechBankAccountParts(editForm.bankParts));
    const urlErr = validateOptionalUrl(editForm.eetCustomUrl);
    if (urlErr) errors.eetCustomUrl = urlErr;

    if (Object.keys(errors).length > 0) {
      setEditErrors(errors);
      return;
    }

    setEditErrors({});
    setSavingEdit(true);
    try {
      const updated = await apiClient.adminUpdateUser(editForm.id, {
        email: editForm.email.trim(),
        role: editForm.role,
        password: editForm.newPassword ? editForm.newPassword : undefined,
        stallName: editForm.stallName.trim(),
        ownerName: editForm.ownerName.trim(),
        ico: editForm.ico.replace(/\s+/g, ''),
        dic: editForm.dic.trim(),
        street: editForm.street.trim(),
        houseNumber: editForm.houseNumber.trim(),
        postalCode: editForm.postalCode.trim(),
        city: editForm.city.trim(),
        isVatPayer: editForm.isVatPayer,
        eetEnabled: editForm.eetEnabled,
        eetEnvironment: editForm.eetEnvironment,
        eetMode: editForm.eetMode,
        simulateOffline: editForm.simulateOffline,
        eetCustomUrl: editForm.eetCustomUrl.trim(),
        activeRegisterId: editForm.activeRegisterId,
        iban: formatCzechBankAccountParts(editForm.bankParts),
        bankSwift: editForm.bankParts.swift.trim().toUpperCase(),
        receiptQrMode: editForm.receiptQrMode,
        receiptFooter: editForm.receiptFooter.trim(),
        paperWidth: editForm.paperWidth,
      });
      setUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
      if (updated.id === currentCustomer.id) {
        const { registersCount: _rc, ...profile } = updated;
        onSelfUpdated(profile);
      }
      setEditForm((prev) => (prev ? { ...prev, newPassword: '' } : null));
      onToast(`Údaje uživatele ${updated.email} byly uloženy.`);
    } catch (err) {
      const msg = localizeErrorMessage(err, 'Nepodařilo se uložit změny uživatele.');
      const lower = msg.toLowerCase();
      if (lower.includes('e-mail')) {
        setEditErrors({ email: msg });
      } else if (lower.includes('swift') || lower.includes('bic')) {
        setEditErrors({ swift: msg });
      } else if (lower.includes('účt') || lower.includes('iban')) {
        setEditErrors({ accountNumber: msg });
      } else {
        setEditFormError(msg);
      }
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteUser = async (u: AdminUserItem) => {
    setDeletingId(u.id);
    try {
      await apiClient.adminDeleteUser(u.id);
      setUsers((prev) => prev.filter((item) => item.id !== u.id));
      setConfirmDeleteId(null);
      onToast(`Uživatel ${u.email} byl odstraněn.`);
    } catch (err) {
      onToast(localizeErrorMessage(err, 'Nepodařilo se odstranit uživatele.'));
    } finally {
      setDeletingId(null);
    }
  };

  // ---- Admin Register & EET Certificate Management for Selected User ----

  const handleCertFileChange = async (
    env: EetEnvironment,
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    if (!file || !regEditor) return;
    const errField: RegField =
      env === 'playground' ? 'playgroundCertificate' : 'productionCertificate';
    clearRegErr(errField);
    if (file.size > 1_000_000) {
      setRegErrors((prev) => ({
        ...prev,
        [errField]: 'Soubor certifikátu nesmí přesáhnout 1 MB.',
      }));
      return;
    }
    try {
      const base64 = await readFileAsBase64(file);
      if (env === 'playground') {
        setRegEditor({
          ...regEditor,
          playgroundCertFileName: file.name,
          playgroundCertBase64: base64,
          removePlaygroundCertificate: false,
        });
      } else {
        setRegEditor({
          ...regEditor,
          productionCertFileName: file.name,
          productionCertBase64: base64,
          removeProductionCertificate: false,
        });
      }
    } catch (err) {
      setRegErrors((prev) => ({
        ...prev,
        [errField]: localizeErrorMessage(err, 'Nepodařilo se přečíst soubor certifikátu.'),
      }));
    }
  };

  const handleSaveUserRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editForm || !regEditor) return;

    const errors: FieldErrors<RegField> = {};
    const nameErr = validateRequired(regEditor.name, 'Zadejte název pokladny.');
    if (nameErr) errors.name = nameErr;
    const provErr = validateRequired(regEditor.idProvoz, 'Zadejte ID provozovny (např. 11).');
    if (provErr) errors.idProvoz = provErr;
    const poklErr = validateRequired(regEditor.idPokl, 'Zadejte ID pokladny (např. POKL-01).');
    if (poklErr) errors.idPokl = poklErr;
    Object.assign(errors, validateCzechBankAccountParts(regEditor.bankParts));

    if (Object.keys(errors).length > 0) {
      setRegErrors(errors);
      return;
    }

    const formattedAccount = formatCzechBankAccountParts(regEditor.bankParts);
    const formattedSwift = regEditor.bankParts.swift.trim().toUpperCase();

    setRegErrors({});
    setSavingReg(true);
    try {
      if (regEditor.mode === 'new') {
        await apiClient.adminCreateUserRegister(editForm.id, {
          name: regEditor.name.trim(),
          idProvoz: regEditor.idProvoz.trim(),
          idPokl: regEditor.idPokl.trim(),
          bankAccount: formattedAccount,
          bankSwift: formattedSwift,
          playgroundCertificateFileName: regEditor.playgroundCertFileName,
          playgroundCertificateBase64: regEditor.playgroundCertBase64,
          playgroundCertificatePassphrase: regEditor.playgroundCertPassphrase,
          productionCertificateFileName: regEditor.productionCertFileName,
          productionCertificateBase64: regEditor.productionCertBase64,
          productionCertificatePassphrase: regEditor.productionCertPassphrase,
        });
        onToast(`Pokladna „${regEditor.name.trim()}“ přidána uživateli.`);
      } else if (regEditor.id) {
        await apiClient.adminUpdateUserRegister(editForm.id, regEditor.id, {
          name: regEditor.name.trim(),
          idProvoz: regEditor.idProvoz.trim(),
          idPokl: regEditor.idPokl.trim(),
          bankAccount: formattedAccount,
          bankSwift: formattedSwift,
          playgroundCertificateFileName: regEditor.playgroundCertFileName ?? undefined,
          playgroundCertificateBase64: regEditor.playgroundCertBase64 ?? undefined,
          playgroundCertificatePassphrase: regEditor.playgroundCertPassphrase,
          removePlaygroundCertificate: regEditor.removePlaygroundCertificate,
          productionCertificateFileName: regEditor.productionCertFileName ?? undefined,
          productionCertificateBase64: regEditor.productionCertBase64 ?? undefined,
          productionCertificatePassphrase: regEditor.productionCertPassphrase,
          removeProductionCertificate: regEditor.removeProductionCertificate,
        });
        onToast(`Pokladna „${regEditor.name.trim()}“ aktualizována.`);
      }
      setRegEditor(null);
      await loadTargetRegisters(editForm.id);
      await loadUsers();
      if (editForm.id === currentCustomer.id) {
        await onSelfRegistersChanged();
      }
    } catch (err) {
      const msg = localizeErrorMessage(err, 'Nepodařilo se uložit pokladnu uživatele.');
      const lower = msg.toLowerCase();
      if (lower.includes('swift') || lower.includes('bic')) {
        setRegErrors({ swift: msg });
      } else if (lower.includes('účt') || lower.includes('iban')) {
        setRegErrors({ accountNumber: msg });
      } else if (lower.includes('testovací certifikát')) {
        setRegErrors({ playgroundCertificate: msg });
      } else if (lower.includes('ostrý certifikát')) {
        setRegErrors({ productionCertificate: msg });
      } else {
        onToast(msg);
      }
    } finally {
      setSavingReg(false);
    }
  };

  const handleDeleteUserRegister = async (reg: RegisterItem) => {
    if (!editForm) return;
    try {
      await apiClient.adminDeleteUserRegister(editForm.id, reg.id);
      await loadTargetRegisters(editForm.id);
      await loadUsers();
      if (editForm.id === currentCustomer.id) {
        await onSelfRegistersChanged();
      }
      onToast(`Pokladna „${reg.name}“ byla odstraněna.`);
    } catch (err) {
      onToast(localizeErrorMessage(err, 'Nepodařilo se odstranit pokladnu.'));
    }
  };

  const totals = users.reduce(
    (acc, u) => ({
      registers: acc.registers + u.registersCount,
      eet: acc.eet + u.receiptsWithEetCount,
      nonEet: acc.nonEet + u.receiptsWithoutEetCount,
      printed: acc.printed + u.printedReceiptsCount,
    }),
    { registers: 0, eet: 0, nonEet: 0, printed: 0 }
  );

  const handleSwitchIntoProfile = async (u: AdminUserItem) => {
    if (!onImpersonateUser || switchingUserId) return;
    setSwitchingUserId(u.id);
    try {
      await onImpersonateUser(u);
    } finally {
      setSwitchingUserId(null);
    }
  };

  return (
    <section className="space-y-5">
      {/* Header row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-bold text-slate-950">
            Přehled uživatelů a zákazníků
          </h1>
          <p className="text-xs text-slate-500">
            Přehled všech účtů se statistikami pokladen, EET dokladů a WiFi tisku. Kliknutím na
            „Přepnout do profilu“ vstoupíte přímo do pohledu daného zákazníka.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadUsers()}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Obnovit</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setCreateForm(EMPTY_CREATE_FORM);
              setCreateErrors({});
              setCreateFormError(null);
              setCreateOpen(true);
            }}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-teal-700 px-4 text-xs font-semibold text-white hover:bg-teal-800 whitespace-nowrap"
          >
            <UserPlus className="h-4 w-4 shrink-0" />
            <span>Nový zákazník</span>
          </button>
        </div>
      </div>

      {/* Aggregate KPI strip */}
      <div className="grid grid-cols-2 gap-3 rounded-2xl border border-slate-200 bg-white p-4 sm:grid-cols-5">
        <div>
          <div className="text-[11px] font-medium text-slate-500">Uživatelů celkem</div>
          <div className="mt-0.5 font-mono text-xl font-bold text-slate-950 tabular-nums">
            {users.length}
          </div>
        </div>
        <div>
          <div className="text-[11px] font-medium text-slate-500">Pokladen</div>
          <div className="mt-0.5 font-mono text-xl font-bold text-slate-950 tabular-nums">
            {totals.registers}
          </div>
        </div>
        <div>
          <div className="text-[11px] font-medium text-slate-500">Účtenky s EET</div>
          <div className="mt-0.5 font-mono text-xl font-bold text-teal-700 tabular-nums">
            {totals.eet}
          </div>
        </div>
        <div>
          <div className="text-[11px] font-medium text-slate-500">Účtenky bez EET</div>
          <div className="mt-0.5 font-mono text-xl font-bold text-slate-700 tabular-nums">
            {totals.nonEet}
          </div>
        </div>
        <div>
          <div className="text-[11px] font-medium text-slate-500">Vytištěno (WiFi tiskárna)</div>
          <div className="mt-0.5 font-mono text-xl font-bold text-slate-950 tabular-nums">
            {totals.printed}
          </div>
        </div>
      </div>

      {/* User list */}
      {loading ? (
        <div className="flex items-center gap-2 py-8 text-sm text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin text-teal-700" />
          <span>Načítám seznam uživatelů…</span>
        </div>
      ) : users.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center">
          <p className="text-sm font-medium text-slate-700">
            V systému zatím nejsou žádní uživatelé.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {users.map((u) => {
            const isSelf = u.id === currentCustomer.id;
            const addressStr = formatCzechAddress(u);
            return (
              <div
                key={u.id}
                className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4"
              >
                <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-start">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <h3 className="font-display text-base font-bold text-slate-950">
                        {u.stallName || 'Bez názvu společnosti'}
                      </h3>
                      <span className="text-slate-300" aria-hidden="true">
                        ·
                      </span>
                      <span
                        className={`text-xs font-semibold ${
                          u.role === 'admin' ? 'text-teal-700' : 'text-slate-600'
                        }`}
                      >
                        {u.role === 'admin' ? 'Administrátor' : 'Zákazník (user)'}
                      </span>
                      {isSelf && (
                        <>
                          <span className="text-slate-300" aria-hidden="true">
                            ·
                          </span>
                          <span className="text-xs font-medium text-slate-500">Váš účet</span>
                        </>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-600">
                      <span className="font-mono text-slate-900">{u.email}</span>
                      <span className="text-slate-300" aria-hidden="true">
                        ·
                      </span>
                      <span>IČ: {u.ico || '—'}</span>
                      {u.dic && (
                        <>
                          <span className="text-slate-300" aria-hidden="true">
                            ·
                          </span>
                          <span>DIČ: {u.dic}</span>
                        </>
                      )}
                      <span className="text-slate-300" aria-hidden="true">
                        ·
                      </span>
                      <span>{u.isVatPayer ? 'Plátce DPH' : 'Neplátce DPH'}</span>
                      <span className="text-slate-300" aria-hidden="true">
                        ·
                      </span>
                      <span
                        className={
                          u.eetEnvironment === 'production'
                            ? 'font-semibold text-teal-700'
                            : 'text-slate-600'
                        }
                      >
                        EET: {u.eetEnvironment === 'production' ? 'Ostré prostředí' : 'Playground'}
                      </span>
                    </div>

                    <div className="text-xs text-slate-500">
                      {addressStr || 'Adresa společnosti nevyplněna'}
                    </div>
                  </div>

                  {/* Action Buttons */}
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {onImpersonateUser && (
                      <button
                        type="button"
                        disabled={switchingUserId !== null}
                        onClick={() => void handleSwitchIntoProfile(u)}
                        className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-teal-700 px-3.5 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-60 whitespace-nowrap"
                      >
                        <span>
                          {switchingUserId === u.id ? 'Přepínám…' : 'Přepnout do profilu'}
                        </span>
                        <ArrowRight className="h-3.5 w-3.5" />
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => openEditModal(u, 'profile')}
                      className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      <span>Upravit</span>
                    </button>

                    {!isSelf &&
                      (confirmDeleteId === u.id ? (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={deletingId === u.id}
                            onClick={() => handleDeleteUser(u)}
                            className="min-h-[42px] rounded-xl bg-rose-700 px-3 text-xs font-semibold text-white hover:bg-rose-800 disabled:opacity-60"
                          >
                            {deletingId === u.id ? 'Mažu…' : 'Potvrdit smazání'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="min-h-[42px] rounded-xl border border-slate-200 px-2.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                          >
                            Zrušit
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(u.id)}
                          aria-label={`Smazat uživatele ${u.email}`}
                          className="flex h-[42px] w-[42px] items-center justify-center rounded-xl border border-slate-200 text-slate-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      ))}
                  </div>
                </div>

                {/* Per-user live statistics grid */}
                <div className="grid grid-cols-2 gap-3 border-t border-slate-100 pt-3.5 sm:grid-cols-5">
                  <div className="flex items-center gap-2">
                    <MonitorSmartphone className="h-4 w-4 shrink-0 text-slate-400" />
                    <div>
                      <div className="text-[11px] text-slate-500">Pokladen</div>
                      <div className="font-mono text-sm font-bold text-slate-950 tabular-nums">
                        {u.registersCount}
                      </div>
                    </div>
                  </div>

                  <div>
                    <div className="text-[11px] text-slate-500">Účtenky s EET</div>
                    <div className="font-mono text-sm font-bold text-teal-700 tabular-nums">
                      {u.receiptsWithEetCount}
                    </div>
                  </div>

                  <div>
                    <div className="text-[11px] text-slate-500">Účtenky bez EET</div>
                    <div className="font-mono text-sm font-bold text-slate-700 tabular-nums">
                      {u.receiptsWithoutEetCount}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <Printer className="h-4 w-4 shrink-0 text-slate-400" />
                    <div>
                      <div className="text-[11px] text-slate-500">Vytištěno (WiFi)</div>
                      <div className="font-mono text-sm font-bold text-slate-950 tabular-nums">
                        {u.printedReceiptsCount}
                      </div>
                    </div>
                  </div>

                  <div className="col-span-2 flex items-center gap-2 sm:col-span-1">
                    <Clock className="h-4 w-4 shrink-0 text-slate-400" />
                    <div className="min-w-0">
                      <div className="text-[11px] text-slate-500">Poslední přihlášení</div>
                      <div className="truncate font-mono text-xs font-semibold text-slate-800 tabular-nums">
                        {u.lastLoginAt ? formatDateTimeCs(u.lastLoginAt) : 'Zatím nepřihlášen'}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ==================== MODAL: CREATE USER ==================== */}
      {createOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 p-3 sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-label="Nový uživatel"
        >
          <form
            onSubmit={handleCreateUser}
            noValidate
            className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-display text-base font-bold text-slate-950">
                Vytvořit nového uživatele
              </h3>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                aria-label="Zavřít"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              {createFormError && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800"
                >
                  {createFormError}
                </div>
              )}

              {/* Role & Credentials */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label htmlFor="cu-email" className="block text-xs font-semibold text-slate-700">
                    Přihlašovací e-mail *
                  </label>
                  <input
                    id="cu-email"
                    type="email"
                    aria-invalid={Boolean(createErrors.email)}
                    value={createForm.email}
                    onChange={(e) => {
                      setCreateForm({ ...createForm, email: e.target.value });
                      clearCreateErr('email');
                    }}
                    placeholder="uzivatel@firma.cz"
                    className={fieldControlClass(
                      Boolean(createErrors.email),
                      'mt-1 min-h-[44px] w-full rounded-xl border px-3 text-sm focus:outline-none'
                    )}
                  />
                  {createErrors.email && (
                    <p role="alert" className="mt-1 text-xs font-medium text-rose-700">
                      {createErrors.email}
                    </p>
                  )}
                </div>
                <div>
                  <label htmlFor="cu-pass" className="block text-xs font-semibold text-slate-700">
                    Heslo * (min. 5 znaků)
                  </label>
                  <input
                    id="cu-pass"
                    type="password"
                    aria-invalid={Boolean(createErrors.password)}
                    value={createForm.password}
                    onChange={(e) => {
                      setCreateForm({ ...createForm, password: e.target.value });
                      clearCreateErr('password');
                    }}
                    placeholder="•••••"
                    className={fieldControlClass(
                      Boolean(createErrors.password),
                      'mt-1 min-h-[44px] w-full rounded-xl border px-3 text-sm focus:outline-none'
                    )}
                  />
                  {createErrors.password && (
                    <p role="alert" className="mt-1 text-xs font-medium text-rose-700">
                      {createErrors.password}
                    </p>
                  )}
                </div>
              </div>

              {/* Role selector */}
              <div>
                <span className="block text-xs font-semibold text-slate-700">
                  Role a oprávnění účtu
                </span>
                <div className="mt-1.5 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
                  <button
                    type="button"
                    onClick={() => setCreateForm({ ...createForm, role: 'user' })}
                    className={`min-h-[42px] rounded-lg px-3 text-xs font-semibold transition-colors ${
                      createForm.role === 'user'
                        ? 'bg-white text-slate-950 shadow-xs'
                        : 'text-slate-600'
                    }`}
                  >
                    Uživatel (jen vlastní účet)
                  </button>
                  <button
                    type="button"
                    onClick={() => setCreateForm({ ...createForm, role: 'admin' })}
                    className={`min-h-[42px] rounded-lg px-3 text-xs font-semibold transition-colors ${
                      createForm.role === 'admin'
                        ? 'bg-teal-700 text-white shadow-xs'
                        : 'text-slate-600'
                    }`}
                  >
                    Administrátor (všichni uživatelé)
                  </button>
                </div>
              </div>

              {/* Company Info */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label htmlFor="cu-stall" className="block text-xs font-semibold text-slate-700">
                    Název společnosti / provozovny *
                  </label>
                  <input
                    id="cu-stall"
                    type="text"
                    aria-invalid={Boolean(createErrors.stallName)}
                    value={createForm.stallName}
                    onChange={(e) => {
                      setCreateForm({ ...createForm, stallName: e.target.value });
                      clearCreateErr('stallName');
                    }}
                    placeholder="Např. Farma Novák s.r.o."
                    className={fieldControlClass(
                      Boolean(createErrors.stallName),
                      'mt-1 min-h-[44px] w-full rounded-xl border px-3 text-sm focus:outline-none'
                    )}
                  />
                  {createErrors.stallName && (
                    <p role="alert" className="mt-1 text-xs font-medium text-rose-700">
                      {createErrors.stallName}
                    </p>
                  )}
                </div>

                <div>
                  <label htmlFor="cu-ico" className="block text-xs font-semibold text-slate-700">
                    IČ *
                  </label>
                  <input
                    id="cu-ico"
                    type="text"
                    aria-invalid={Boolean(createErrors.ico)}
                    value={createForm.ico}
                    onChange={(e) => {
                      setCreateForm({ ...createForm, ico: e.target.value });
                      clearCreateErr('ico');
                    }}
                    placeholder="12345678"
                    className={fieldControlClass(
                      Boolean(createErrors.ico),
                      'mt-1 min-h-[44px] w-full rounded-xl border px-3 font-mono text-sm focus:outline-none'
                    )}
                  />
                  {createErrors.ico && (
                    <p role="alert" className="mt-1 text-xs font-medium text-rose-700">
                      {createErrors.ico}
                    </p>
                  )}
                </div>

                <div>
                  <label htmlFor="cu-dic" className="block text-xs font-semibold text-slate-700">
                    DIČ (volitelné)
                  </label>
                  <input
                    id="cu-dic"
                    type="text"
                    value={createForm.dic}
                    onChange={(e) => setCreateForm({ ...createForm, dic: e.target.value })}
                    placeholder="CZ12345678"
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 font-mono text-sm focus:border-teal-700 focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="cu-street" className="block text-xs font-semibold text-slate-700">
                    Ulice
                  </label>
                  <input
                    id="cu-street"
                    type="text"
                    value={createForm.street}
                    onChange={(e) => setCreateForm({ ...createForm, street: e.target.value })}
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm focus:border-teal-700 focus:outline-none"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label htmlFor="cu-pc" className="block text-xs font-semibold text-slate-700">
                      Č.p. (pč)
                    </label>
                    <input
                      id="cu-pc"
                      type="text"
                      value={createForm.houseNumber}
                      onChange={(e) =>
                        setCreateForm({ ...createForm, houseNumber: e.target.value })
                      }
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 font-mono text-sm focus:border-teal-700 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="cu-psc" className="block text-xs font-semibold text-slate-700">
                      PSČ
                    </label>
                    <input
                      id="cu-psc"
                      type="text"
                      value={createForm.postalCode}
                      onChange={(e) =>
                        setCreateForm({ ...createForm, postalCode: e.target.value })
                      }
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 font-mono text-sm focus:border-teal-700 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="cu-city" className="block text-xs font-semibold text-slate-700">
                    Město
                  </label>
                  <input
                    id="cu-city"
                    type="text"
                    value={createForm.city}
                    onChange={(e) => setCreateForm({ ...createForm, city: e.target.value })}
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm focus:border-teal-700 focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="cu-owner" className="block text-xs font-semibold text-slate-700">
                    Kontaktní osoba
                  </label>
                  <input
                    id="cu-owner"
                    type="text"
                    value={createForm.ownerName}
                    onChange={(e) => setCreateForm({ ...createForm, ownerName: e.target.value })}
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm focus:border-teal-700 focus:outline-none"
                  />
                </div>
              </div>

              {/* VAT & EET Environment */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <span className="block text-xs font-semibold text-slate-700">Status DPH</span>
                  <div className="mt-1.5 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
                    <button
                      type="button"
                      onClick={() => setCreateForm({ ...createForm, isVatPayer: true })}
                      className={`min-h-[38px] rounded-lg text-xs font-semibold ${
                        createForm.isVatPayer
                          ? 'bg-white text-slate-950 shadow-xs'
                          : 'text-slate-600'
                      }`}
                    >
                      Plátce DPH
                    </button>
                    <button
                      type="button"
                      onClick={() => setCreateForm({ ...createForm, isVatPayer: false })}
                      className={`min-h-[38px] rounded-lg text-xs font-semibold ${
                        !createForm.isVatPayer
                          ? 'bg-white text-slate-950 shadow-xs'
                          : 'text-slate-600'
                      }`}
                    >
                      Neplátce DPH
                    </button>
                  </div>
                </div>

                <div>
                  <span className="block text-xs font-semibold text-slate-700">Prostředí EET</span>
                  <div className="mt-1.5 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
                    <button
                      type="button"
                      onClick={() => setCreateForm({ ...createForm, eetEnvironment: 'playground' })}
                      className={`min-h-[38px] rounded-lg text-xs font-semibold ${
                        createForm.eetEnvironment === 'playground'
                          ? 'bg-white text-slate-950 shadow-xs'
                          : 'text-slate-600'
                      }`}
                    >
                      Playground
                    </button>
                    <button
                      type="button"
                      onClick={() => setCreateForm({ ...createForm, eetEnvironment: 'production' })}
                      className={`min-h-[38px] rounded-lg text-xs font-semibold ${
                        createForm.eetEnvironment === 'production'
                          ? 'bg-teal-700 text-white shadow-xs'
                          : 'text-slate-600'
                      }`}
                    >
                      Ostré prostředí
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex gap-2 border-t border-slate-100 pt-4">
                <button
                  type="submit"
                  disabled={creating}
                  className="min-h-[48px] flex-1 rounded-xl bg-teal-700 px-4 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
                >
                  {creating ? 'Vytvářím účet…' : 'Vytvořit uživatele'}
                </button>
                <button
                  type="button"
                  onClick={() => setCreateOpen(false)}
                  className="min-h-[48px] rounded-xl border border-slate-200 px-4 text-sm font-medium text-slate-700"
                >
                  Zrušit
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* ==================== MODAL: FULL EDIT USER + REGISTERS & EET CERTS ==================== */}
      {editForm && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 p-3 sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-label="Úprava uživatele"
        >
          <div className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-2xl bg-white p-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
              <div>
                <h3 className="font-display text-base font-bold text-slate-950">
                  Úprava uživatele — {editForm.stallName || editForm.email}
                </h3>
                <p className="text-xs text-slate-500">
                  {editForm.email} · {editForm.role === 'admin' ? 'Administrátor' : 'Uživatel'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditForm(null);
                  setRegEditor(null);
                }}
                aria-label="Zavřít"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Sub-tabs inside Edit User modal */}
            <div className="mt-3 flex items-center gap-1.5 border-b border-slate-100 pb-3">
              <button
                type="button"
                onClick={() => setEditSubTab('profile')}
                className={`min-h-[40px] rounded-xl px-4 text-xs font-semibold transition-colors ${
                  editSubTab === 'profile'
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200/70'
                }`}
              >
                Účet, firma & EET
              </button>
              <button
                type="button"
                onClick={() => setEditSubTab('registers')}
                className={`min-h-[40px] rounded-xl px-4 text-xs font-semibold transition-colors ${
                  editSubTab === 'registers'
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200/70'
                }`}
              >
                Pokladny & EET certifikáty ({userRegisters.length})
              </button>
            </div>

            {/* SUB-TAB 1: PROFILE, ROLE, PASSWORD, COMPANY & EET SETTINGS */}
            {editSubTab === 'profile' && (
              <form onSubmit={handleSaveEditUser} noValidate className="mt-4 space-y-5">
                {editFormError && (
                  <div
                    role="alert"
                    className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800"
                  >
                    {editFormError}
                  </div>
                )}

                {/* Account, role & optional password reset */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div>
                    <label htmlFor="eu-email" className="block text-xs font-semibold text-slate-700">
                      Přihlašovací e-mail *
                    </label>
                    <input
                      id="eu-email"
                      type="email"
                      aria-invalid={Boolean(editErrors.email)}
                      value={editForm.email}
                      onChange={(e) => {
                        setEditForm({ ...editForm, email: e.target.value });
                        clearEditErr('email');
                      }}
                      className={fieldControlClass(
                        Boolean(editErrors.email),
                        'mt-1 min-h-[44px] w-full rounded-xl border px-3 text-sm focus:outline-none'
                      )}
                    />
                    {editErrors.email && (
                      <p role="alert" className="mt-1 text-xs font-medium text-rose-700">
                        {editErrors.email}
                      </p>
                    )}
                  </div>
                  <div>
                    <label htmlFor="eu-role" className="block text-xs font-semibold text-slate-700">
                      Role
                    </label>
                    <select
                      id="eu-role"
                      value={editForm.role}
                      onChange={(e) =>
                        setEditForm({ ...editForm, role: e.target.value as UserRole })
                      }
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-medium focus:border-teal-700 focus:outline-none"
                    >
                      <option value="user">Uživatel (user)</option>
                      <option value="admin">Administrátor (admin)</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="eu-pass" className="block text-xs font-semibold text-slate-700">
                      Nové heslo (nepovinné)
                    </label>
                    <input
                      id="eu-pass"
                      type="password"
                      aria-invalid={Boolean(editErrors.newPassword)}
                      value={editForm.newPassword}
                      onChange={(e) => {
                        setEditForm({ ...editForm, newPassword: e.target.value });
                        clearEditErr('newPassword');
                      }}
                      placeholder="Ponechte prázdné beze změny"
                      className={fieldControlClass(
                        Boolean(editErrors.newPassword),
                        'mt-1 min-h-[44px] w-full rounded-xl border px-3 text-sm focus:outline-none'
                      )}
                    />
                    {editErrors.newPassword && (
                      <p role="alert" className="mt-1 text-xs font-medium text-rose-700">
                        {editErrors.newPassword}
                      </p>
                    )}
                  </div>
                </div>

                {/* Company info & structured address */}
                <div className="grid grid-cols-1 gap-3 border-t border-slate-100 pt-4 sm:grid-cols-4">
                  <div className="sm:col-span-2">
                    <label htmlFor="eu-stall" className="block text-xs font-semibold text-slate-700">
                      Název společnosti / provozovny *
                    </label>
                    <input
                      id="eu-stall"
                      type="text"
                      aria-invalid={Boolean(editErrors.stallName)}
                      value={editForm.stallName}
                      onChange={(e) => {
                        setEditForm({ ...editForm, stallName: e.target.value });
                        clearEditErr('stallName');
                      }}
                      className={fieldControlClass(
                        Boolean(editErrors.stallName),
                        'mt-1 min-h-[44px] w-full rounded-xl border px-3 text-sm focus:outline-none'
                      )}
                    />
                    {editErrors.stallName && (
                      <p role="alert" className="mt-1 text-xs font-medium text-rose-700">
                        {editErrors.stallName}
                      </p>
                    )}
                  </div>
                  <div>
                    <label htmlFor="eu-ico" className="block text-xs font-semibold text-slate-700">
                      IČ
                    </label>
                    <input
                      id="eu-ico"
                      type="text"
                      aria-invalid={Boolean(editErrors.ico)}
                      value={editForm.ico}
                      onChange={(e) => {
                        setEditForm({ ...editForm, ico: e.target.value });
                        clearEditErr('ico');
                      }}
                      className={fieldControlClass(
                        Boolean(editErrors.ico),
                        'mt-1 min-h-[44px] w-full rounded-xl border px-3 font-mono text-sm focus:outline-none'
                      )}
                    />
                    {editErrors.ico && (
                      <p role="alert" className="mt-1 text-xs font-medium text-rose-700">
                        {editErrors.ico}
                      </p>
                    )}
                  </div>
                  <div>
                    <label htmlFor="eu-dic" className="block text-xs font-semibold text-slate-700">
                      DIČ
                    </label>
                    <input
                      id="eu-dic"
                      type="text"
                      value={editForm.dic}
                      onChange={(e) => setEditForm({ ...editForm, dic: e.target.value })}
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 font-mono text-sm focus:border-teal-700 focus:outline-none"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label htmlFor="eu-street" className="block text-xs font-semibold text-slate-700">
                      Ulice
                    </label>
                    <input
                      id="eu-street"
                      type="text"
                      value={editForm.street}
                      onChange={(e) => setEditForm({ ...editForm, street: e.target.value })}
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm focus:border-teal-700 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="eu-pc" className="block text-xs font-semibold text-slate-700">
                      Č.p. (pč)
                    </label>
                    <input
                      id="eu-pc"
                      type="text"
                      value={editForm.houseNumber}
                      onChange={(e) => setEditForm({ ...editForm, houseNumber: e.target.value })}
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 font-mono text-sm focus:border-teal-700 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="eu-psc" className="block text-xs font-semibold text-slate-700">
                      PSČ
                    </label>
                    <input
                      id="eu-psc"
                      type="text"
                      value={editForm.postalCode}
                      onChange={(e) => setEditForm({ ...editForm, postalCode: e.target.value })}
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 font-mono text-sm focus:border-teal-700 focus:outline-none"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label htmlFor="eu-city" className="block text-xs font-semibold text-slate-700">
                      Město
                    </label>
                    <input
                      id="eu-city"
                      type="text"
                      value={editForm.city}
                      onChange={(e) => setEditForm({ ...editForm, city: e.target.value })}
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm focus:border-teal-700 focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label htmlFor="eu-owner" className="block text-xs font-semibold text-slate-700">
                      Kontaktní osoba / Provozovatel
                    </label>
                    <input
                      id="eu-owner"
                      type="text"
                      value={editForm.ownerName}
                      onChange={(e) => setEditForm({ ...editForm, ownerName: e.target.value })}
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm focus:border-teal-700 focus:outline-none"
                    />
                  </div>
                </div>

                {/* VAT & EET settings */}
                <div className="space-y-3 border-t border-slate-100 pt-4">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="h-4 w-4 text-teal-700" />
                    <span className="text-xs font-bold text-slate-900">
                      Nastavení DPH, EET a účtenky
                    </span>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <span className="block text-xs font-semibold text-slate-700">
                        Prostředí EET
                      </span>
                      <div className="mt-1.5 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
                        <button
                          type="button"
                          onClick={() => setEditForm({ ...editForm, eetEnvironment: 'playground' })}
                          className={`min-h-[38px] rounded-lg text-xs font-semibold ${
                            editForm.eetEnvironment === 'playground'
                              ? 'bg-white text-slate-950 shadow-xs'
                              : 'text-slate-600'
                          }`}
                        >
                          Testovací (Playground)
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditForm({ ...editForm, eetEnvironment: 'production' })}
                          className={`min-h-[38px] rounded-lg text-xs font-semibold ${
                            editForm.eetEnvironment === 'production'
                              ? 'bg-teal-700 text-white shadow-xs'
                              : 'text-slate-600'
                          }`}
                        >
                          Ostré prostředí
                        </button>
                      </div>
                    </div>

                    <div>
                      <span className="block text-xs font-semibold text-slate-700">Status DPH</span>
                      <div className="mt-1.5 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
                        <button
                          type="button"
                          onClick={() => setEditForm({ ...editForm, isVatPayer: true })}
                          className={`min-h-[38px] rounded-lg text-xs font-semibold ${
                            editForm.isVatPayer
                              ? 'bg-white text-slate-950 shadow-xs'
                              : 'text-slate-600'
                          }`}
                        >
                          Plátce DPH
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditForm({ ...editForm, isVatPayer: false })}
                          className={`min-h-[38px] rounded-lg text-xs font-semibold ${
                            !editForm.isVatPayer
                              ? 'bg-white text-slate-950 shadow-xs'
                              : 'text-slate-600'
                          }`}
                        >
                          Neplátce DPH
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="flex min-h-[44px] cursor-pointer items-center justify-between rounded-xl border border-slate-200 px-3.5 py-2">
                      <span className="text-xs font-semibold text-slate-800">
                        EET povoleno pro účet
                      </span>
                      <input
                        type="checkbox"
                        checked={editForm.eetEnabled}
                        onChange={(e) => setEditForm({ ...editForm, eetEnabled: e.target.checked })}
                        className="h-5 w-5 accent-teal-700"
                      />
                    </label>
                    <label className="flex min-h-[44px] cursor-pointer items-center justify-between rounded-xl border border-slate-200 px-3.5 py-2">
                      <span className="text-xs font-semibold text-slate-800">
                        Simulovat offline výpadek EET
                      </span>
                      <input
                        type="checkbox"
                        checked={editForm.simulateOffline}
                        onChange={(e) =>
                          setEditForm({ ...editForm, simulateOffline: e.target.checked })
                        }
                        className="h-5 w-5 accent-amber-700"
                      />
                    </label>
                  </div>

                  <div className="space-y-3">
                    <CzechBankAccountFields
                      value={editForm.bankParts}
                      onChange={(next, changedKey) => {
                        setEditForm({ ...editForm, bankParts: next });
                        clearEditErr(changedKey);
                        if (changedKey === 'bankCode') clearEditErr('swift');
                      }}
                      errors={{
                        prefix: editErrors.prefix,
                        accountNumber: editErrors.accountNumber,
                        bankCode: editErrors.bankCode,
                        swift: editErrors.swift,
                      }}
                      label="Výchozí bankovní účet (záloha pro QR platby)"
                      helperText="Použije se jen tehdy, pokud pokladna nemá nastaven vlastní účet."
                    />
                    <div>
                      <label htmlFor="eu-url" className="block text-xs font-semibold text-slate-700">
                        Vlastní EET URL (volitelné)
                      </label>
                      <input
                        id="eu-url"
                        type="url"
                        aria-invalid={Boolean(editErrors.eetCustomUrl)}
                        value={editForm.eetCustomUrl}
                        onChange={(e) => {
                          setEditForm({ ...editForm, eetCustomUrl: e.target.value });
                          clearEditErr('eetCustomUrl');
                        }}
                        placeholder="https://eet.domena.cz/submit"
                        className={fieldControlClass(
                          Boolean(editErrors.eetCustomUrl),
                          'mt-1 min-h-[44px] w-full rounded-xl border px-3 font-mono text-xs focus:outline-none'
                        )}
                      />
                      {editErrors.eetCustomUrl && (
                        <p role="alert" className="mt-1 text-xs font-medium text-rose-700">
                          {editErrors.eetCustomUrl}
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex gap-2 border-t border-slate-100 pt-4">
                  <button
                    type="submit"
                    disabled={savingEdit}
                    className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl bg-teal-700 px-4 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
                  >
                    <Save className="h-4 w-4" />
                    <span>{savingEdit ? 'Ukládám změny…' : 'Uložit všechny změny'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditForm(null);
                      setRegEditor(null);
                    }}
                    className="min-h-[48px] rounded-xl border border-slate-200 px-4 text-sm font-medium text-slate-700"
                  >
                    Zavřít
                  </button>
                </div>
              </form>
            )}

            {/* SUB-TAB 2: REGISTERS & EET CERTIFICATES OF THIS USER */}
            {editSubTab === 'registers' && (
              <div className="mt-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-slate-500">
                    Pokladny a šifrované EET certifikáty pro účet{' '}
                    <span className="font-semibold text-slate-800">{editForm.email}</span>.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setRegErrors({});
                      setRegEditor({
                        mode: 'new',
                        name: '',
                        idProvoz: '11',
                        idPokl: `POKL-0${userRegisters.length + 1}`,
                        bankParts: { prefix: '', accountNumber: '', bankCode: '', swift: '' },
                        existingPlaygroundCertName: null,
                        playgroundCertFileName: null,
                        playgroundCertBase64: null,
                        playgroundCertPassphrase: '',
                        removePlaygroundCertificate: false,
                        existingProductionCertName: null,
                        productionCertFileName: null,
                        productionCertBase64: null,
                        productionCertPassphrase: '',
                        removeProductionCertificate: false,
                      });
                    }}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-teal-700 px-3.5 text-xs font-semibold text-white hover:bg-teal-800"
                  >
                    <Plus className="h-4 w-4" />
                    <span>Přidat pokladnu</span>
                  </button>
                </div>

                {/* Inline Register Create / Edit Form */}
                {regEditor && (
                  <form
                    onSubmit={handleSaveUserRegister}
                    noValidate
                    className="space-y-3 rounded-2xl border border-teal-200 bg-[#f4f5f7] p-4"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-900">
                        {regEditor.mode === 'new'
                          ? 'Nová pokladna uživatele'
                          : `Upravit pokladnu: ${regEditor.name}`}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setRegEditor(null);
                          setRegErrors({});
                        }}
                        className="text-xs font-medium text-slate-500 hover:text-slate-900"
                      >
                        Zrušit
                      </button>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <div>
                        <label
                          htmlFor="adm-reg-name"
                          className="block text-[11px] font-semibold text-slate-700"
                        >
                          Název pokladny *
                        </label>
                        <input
                          id="adm-reg-name"
                          type="text"
                          aria-invalid={Boolean(regErrors.name)}
                          value={regEditor.name}
                          onChange={(e) => {
                            setRegEditor({ ...regEditor, name: e.target.value });
                            clearRegErr('name');
                          }}
                          placeholder="Např. Stánek 1"
                          className={fieldControlClass(
                            Boolean(regErrors.name),
                            'mt-1 min-h-[42px] w-full rounded-xl border px-3 text-xs focus:outline-none'
                          )}
                        />
                        {regErrors.name && (
                          <p role="alert" className="mt-1 text-xs font-medium text-rose-700">
                            {regErrors.name}
                          </p>
                        )}
                      </div>
                      <div>
                        <label
                          htmlFor="adm-reg-prov"
                          className="block text-[11px] font-semibold text-slate-700"
                        >
                          ID provozovny *
                        </label>
                        <input
                          id="adm-reg-prov"
                          type="text"
                          aria-invalid={Boolean(regErrors.idProvoz)}
                          value={regEditor.idProvoz}
                          onChange={(e) => {
                            setRegEditor({ ...regEditor, idProvoz: e.target.value });
                            clearRegErr('idProvoz');
                          }}
                          className={fieldControlClass(
                            Boolean(regErrors.idProvoz),
                            'mt-1 min-h-[42px] w-full rounded-xl border px-3 font-mono text-xs focus:outline-none'
                          )}
                        />
                        {regErrors.idProvoz && (
                          <p role="alert" className="mt-1 text-xs font-medium text-rose-700">
                            {regErrors.idProvoz}
                          </p>
                        )}
                      </div>
                      <div>
                        <label
                          htmlFor="adm-reg-pokl"
                          className="block text-[11px] font-semibold text-slate-700"
                        >
                          ID pokladny *
                        </label>
                        <input
                          id="adm-reg-pokl"
                          type="text"
                          aria-invalid={Boolean(regErrors.idPokl)}
                          value={regEditor.idPokl}
                          onChange={(e) => {
                            setRegEditor({ ...regEditor, idPokl: e.target.value });
                            clearRegErr('idPokl');
                          }}
                          className={fieldControlClass(
                            Boolean(regErrors.idPokl),
                            'mt-1 min-h-[42px] w-full rounded-xl border px-3 font-mono text-xs focus:outline-none'
                          )}
                        />
                        {regErrors.idPokl && (
                          <p role="alert" className="mt-1 text-xs font-medium text-rose-700">
                            {regErrors.idPokl}
                          </p>
                        )}
                      </div>
                    </div>

                    <CzechBankAccountFields
                      value={regEditor.bankParts}
                      onChange={(next, changedKey) => {
                        setRegEditor({ ...regEditor, bankParts: next });
                        clearRegErr(changedKey);
                        if (changedKey === 'bankCode') clearRegErr('swift');
                      }}
                      errors={{
                        prefix: regErrors.prefix,
                        accountNumber: regErrors.accountNumber,
                        bankCode: regErrors.bankCode,
                        swift: regErrors.swift,
                      }}
                      label="Bankovní účet pokladny pro QR platby (SPAYD)"
                      compact
                    />

                    {/* Dual EET Certificate Upload: Playground & Production */}
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {/* Testovací (Playground) */}
                      <div
                        className={`space-y-2 rounded-xl border bg-white p-3 ${
                          regErrors.playgroundCertificate ? 'border-rose-500' : 'border-slate-200'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-semibold text-slate-800">
                            Testovací certifikát (Playground)
                          </span>
                          {!regEditor.removePlaygroundCertificate &&
                            (regEditor.playgroundCertFileName ||
                              regEditor.existingPlaygroundCertName) && (
                              <button
                                type="button"
                                onClick={() =>
                                  setRegEditor({
                                    ...regEditor,
                                    playgroundCertFileName: null,
                                    playgroundCertBase64: null,
                                    existingPlaygroundCertName: null,
                                    removePlaygroundCertificate: true,
                                  })
                                }
                                className="text-xs font-semibold text-rose-700 hover:underline"
                              >
                                Odebrat
                              </button>
                            )}
                        </div>

                        {!regEditor.removePlaygroundCertificate &&
                        (regEditor.playgroundCertFileName ||
                          regEditor.existingPlaygroundCertName) ? (
                          <div className="flex items-center gap-1.5 text-xs font-medium text-teal-800">
                            <KeyRound className="h-3.5 w-3.5 shrink-0" />
                            <span className="truncate">
                              {regEditor.playgroundCertFileName ??
                                regEditor.existingPlaygroundCertName}
                            </span>
                          </div>
                        ) : (
                          <p className="text-[11px] text-slate-500">
                            Nenahrán (balíček CAEET_Playground z eet.gov.cz).
                          </p>
                        )}

                        <label className="flex min-h-[38px] cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 bg-slate-50 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-100">
                          <Upload className="h-3.5 w-3.5 text-amber-600" />
                          <span>Nahrát testovací (.p12 / .pem)</span>
                          <input
                            type="file"
                            accept=".p12,.pfx,.pem,.crt,.cer"
                            onChange={(e) => handleCertFileChange('playground', e)}
                            className="sr-only"
                          />
                        </label>

                        {regErrors.playgroundCertificate && (
                          <p role="alert" className="text-xs font-medium text-rose-700">
                            {regErrors.playgroundCertificate}
                          </p>
                        )}

                        {regEditor.playgroundCertBase64 && (
                          <input
                            type="password"
                            value={regEditor.playgroundCertPassphrase}
                            onChange={(e) =>
                              setRegEditor({
                                ...regEditor,
                                playgroundCertPassphrase: e.target.value,
                              })
                            }
                            placeholder="Heslo k testovacímu certifikátu (např. eet)"
                            className="min-h-[38px] w-full rounded-lg border border-slate-300 px-3 text-xs focus:border-teal-700 focus:outline-none"
                          />
                        )}
                      </div>

                      {/* Ostrý (Produkce) */}
                      <div
                        className={`space-y-2 rounded-xl border bg-white p-3 ${
                          regErrors.productionCertificate ? 'border-rose-500' : 'border-slate-200'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-semibold text-slate-800">
                            Ostrý certifikát (Produkce)
                          </span>
                          {!regEditor.removeProductionCertificate &&
                            (regEditor.productionCertFileName ||
                              regEditor.existingProductionCertName) && (
                              <button
                                type="button"
                                onClick={() =>
                                  setRegEditor({
                                    ...regEditor,
                                    productionCertFileName: null,
                                    productionCertBase64: null,
                                    existingProductionCertName: null,
                                    removeProductionCertificate: true,
                                  })
                                }
                                className="text-xs font-semibold text-rose-700 hover:underline"
                              >
                                Odebrat
                              </button>
                            )}
                        </div>

                        {!regEditor.removeProductionCertificate &&
                        (regEditor.productionCertFileName ||
                          regEditor.existingProductionCertName) ? (
                          <div className="flex items-center gap-1.5 text-xs font-medium text-teal-800">
                            <KeyRound className="h-3.5 w-3.5 shrink-0" />
                            <span className="truncate">
                              {regEditor.productionCertFileName ??
                                regEditor.existingProductionCertName}
                            </span>
                          </div>
                        ) : (
                          <p className="text-[11px] text-slate-500">
                            Nenahrán (z portálu MOJE daně / DIS+).
                          </p>
                        )}

                        <label className="flex min-h-[38px] cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 bg-slate-50 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-100">
                          <Upload className="h-3.5 w-3.5 text-teal-700" />
                          <span>Nahrát ostrý (.p12 / .pem)</span>
                          <input
                            type="file"
                            accept=".p12,.pfx,.pem,.crt,.cer"
                            onChange={(e) => handleCertFileChange('production', e)}
                            className="sr-only"
                          />
                        </label>

                        {regErrors.productionCertificate && (
                          <p role="alert" className="text-xs font-medium text-rose-700">
                            {regErrors.productionCertificate}
                          </p>
                        )}

                        {regEditor.productionCertBase64 && (
                          <input
                            type="password"
                            value={regEditor.productionCertPassphrase}
                            onChange={(e) =>
                              setRegEditor({
                                ...regEditor,
                                productionCertPassphrase: e.target.value,
                              })
                            }
                            placeholder="Heslo k ostrému certifikátu (volitelné)"
                            className="min-h-[38px] w-full rounded-lg border border-slate-300 px-3 text-xs focus:border-teal-700 focus:outline-none"
                          />
                        )}
                      </div>
                    </div>

                    <div className="flex justify-end gap-2">
                      <button
                        type="submit"
                        disabled={savingReg}
                        className="min-h-[40px] rounded-xl bg-teal-700 px-4 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
                      >
                        {savingReg ? 'Ukládám…' : 'Uložit pokladnu'}
                      </button>
                    </div>
                  </form>
                )}

                {/* Registers list */}
                {loadingRegs ? (
                  <div className="flex items-center gap-2 py-6 text-xs text-slate-500">
                    <Loader2 className="h-4 w-4 animate-spin text-teal-700" />
                    <span>Načítám pokladny uživatele…</span>
                  </div>
                ) : userRegisters.length === 0 ? (
                  <div className="rounded-xl border border-slate-200 p-6 text-center text-xs text-slate-500">
                    Uživatel zatím nemá žádnou pokladnu.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {userRegisters.map((reg) => (
                      <div
                        key={reg.id}
                        className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-4"
                      >
                        <div className="space-y-2">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="truncate font-display text-sm font-bold text-slate-950">
                                {reg.name}
                              </div>
                              <div className="font-mono text-[11px] text-slate-500">
                                Provozovna: {reg.idProvoz} · Pokladna: {reg.idPokl}
                              </div>
                            </div>
                            {editForm.activeRegisterId === reg.id && (
                              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-teal-700 whitespace-nowrap">
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                Aktivní
                              </span>
                            )}
                          </div>

                          <div className="rounded-lg bg-[#f4f5f7] p-2.5 text-[11px]">
                            {reg.bankAccount ? (
                              <div className="space-y-0.5">
                                <div className="text-slate-500">Účet pro QR platbu</div>
                                <div className="font-mono font-semibold text-slate-900">
                                  {reg.bankAccount}
                                  {reg.bankSwift ? ` · SWIFT: ${reg.bankSwift}` : ''}
                                </div>
                                {toCzechIban(reg.bankAccount) && (
                                  <div className="font-mono text-[10px] text-teal-800">
                                    IBAN: {toCzechIban(reg.bankAccount)}
                                    {reg.bankSwift ? `+${reg.bankSwift}` : ''}
                                  </div>
                                )}
                              </div>
                            ) : (
                              <div className="text-amber-800">Účet pro QR platbu nenastaven</div>
                            )}
                          </div>

                          <div className="space-y-1.5">
                            <div
                              className={`rounded-lg p-2 text-[11px] ${
                                editForm.eetEnvironment === 'playground'
                                  ? 'border border-amber-200 bg-amber-50/50'
                                  : 'bg-[#f4f5f7]'
                              }`}
                            >
                              <div className="mb-0.5 flex items-center justify-between text-[10px] font-bold uppercase text-slate-500">
                                <span>Testovací (Playground)</span>
                                {editForm.eetEnvironment === 'playground' && (
                                  <span className="text-amber-800">Aktivní</span>
                                )}
                              </div>
                              {reg.hasPlaygroundCertificate ? (
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex min-w-0 items-center gap-1.5 font-semibold text-teal-800">
                                    <KeyRound className="h-3 w-3 shrink-0" />
                                    <span className="truncate">
                                      {reg.playgroundCertificateFileName}
                                    </span>
                                  </div>
                                  <span className="shrink-0 text-[10px] text-slate-500">
                                    {formatDateTimeCs(
                                      reg.playgroundCertificateUploadedAt ?? undefined
                                    )}
                                  </span>
                                </div>
                              ) : (
                                <div className="flex items-center gap-1.5 text-amber-800">
                                  <ShieldAlert className="h-3 w-3 shrink-0" />
                                  <span>Nenahrán</span>
                                </div>
                              )}
                            </div>

                            <div
                              className={`rounded-lg p-2 text-[11px] ${
                                editForm.eetEnvironment === 'production'
                                  ? 'border border-teal-200 bg-teal-50/50'
                                  : 'bg-[#f4f5f7]'
                              }`}
                            >
                              <div className="mb-0.5 flex items-center justify-between text-[10px] font-bold uppercase text-slate-500">
                                <span>Ostrý (Produkce)</span>
                                {editForm.eetEnvironment === 'production' && (
                                  <span className="text-teal-800">Aktivní</span>
                                )}
                              </div>
                              {reg.hasProductionCertificate ? (
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex min-w-0 items-center gap-1.5 font-semibold text-teal-800">
                                    <KeyRound className="h-3 w-3 shrink-0" />
                                    <span className="truncate">
                                      {reg.productionCertificateFileName}
                                    </span>
                                  </div>
                                  <span className="shrink-0 text-[10px] text-slate-500">
                                    {formatDateTimeCs(
                                      reg.productionCertificateUploadedAt ?? undefined
                                    )}
                                  </span>
                                </div>
                              ) : (
                                <div className="flex items-center gap-1.5 text-amber-800">
                                  <ShieldAlert className="h-3 w-3 shrink-0" />
                                  <span>Nenahrán</span>
                                </div>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="mt-3 flex items-center justify-end gap-1.5 border-t border-slate-100 pt-2.5">
                          <button
                            type="button"
                            onClick={() => {
                              setRegErrors({});
                              setRegEditor({
                                mode: 'edit',
                                id: reg.id,
                                name: reg.name,
                                idProvoz: reg.idProvoz,
                                idPokl: reg.idPokl,
                                bankParts: parseCzechBankAccountParts(reg.bankAccount, reg.bankSwift),
                                existingPlaygroundCertName: reg.playgroundCertificateFileName,
                                playgroundCertFileName: null,
                                playgroundCertBase64: null,
                                playgroundCertPassphrase: '',
                                removePlaygroundCertificate: false,
                                existingProductionCertName: reg.productionCertificateFileName,
                                productionCertFileName: null,
                                productionCertBase64: null,
                                productionCertPassphrase: '',
                                removeProductionCertificate: false,
                              });
                            }}
                            className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-200 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            <Pencil className="h-3 w-3" />
                            <span>Upravit / Certifikáty</span>
                          </button>
                          {userRegisters.length > 1 && (
                            <button
                              type="button"
                              onClick={() => handleDeleteUserRegister(reg)}
                              aria-label={`Smazat pokladnu ${reg.name}`}
                              className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
