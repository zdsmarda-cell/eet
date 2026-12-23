import ExcelJS from 'exceljs';
import type { CustomerProfile, ReceiptDetail, ReceiptFilters } from '../src/types.ts';

function formatCsDateTime(iso?: string): string {
  if (!iso) return '';
  return new Intl.DateTimeFormat('cs-CZ', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(new Date(iso));
}

function eetStatusCs(status: ReceiptDetail['eet']['status']): string {
  switch (status) {
    case 'sent_immediate':
      return 'Odesláno ihned (online)';
    case 'sent_delayed':
      return 'Offline → doposláno později';
    case 'pending_offline':
      return 'Čeká v offline frontě';
    case 'expired_offline':
      return 'Vypršela 48h lhůta (neodesláno)';
    case 'not_registered':
      return 'Neeviduji do EET';
  }
}

function eetOutcomeCs(outcome: ReceiptDetail['eet']['transmissions'][number]['outcome']): string {
  switch (outcome) {
    case 'sent_immediate':
      return 'Odesláno ihned';
    case 'sent_delayed':
      return 'Doposláno z fronty';
    case 'queued_offline':
      return 'Uloženo do offline fronty';
    case 'failed':
      return 'Chyba odeslání';
    case 'expired':
      return 'Vyřazeno (vypršela 48h lhůta)';
  }
}

function paymentLabelCs(m: ReceiptDetail['paymentMethod']): string {
  switch (m) {
    case 'cash':
      return 'Hotově';
    case 'qr':
      return 'QR Platba';
    case 'card':
      return 'Karta';
  }
}

function formatAddress(c: CustomerProfile): string {
  const streetPart = [c.street, c.houseNumber].filter(Boolean).join(' ');
  const cityPart = [c.postalCode, c.city].filter(Boolean).join(' ');
  return [streetPart, cityPart].filter(Boolean).join(', ');
}

function paymentFilterLabelCs(f?: ReceiptFilters['paymentMethod']): string {
  if (f === 'cash') return 'Pouze hotově';
  if (f === 'qr') return 'Pouze QR platba';
  return 'Všechny (Hotově i QR)';
}

function eetEnvFilterLabelCs(f?: ReceiptFilters['eetEnvironment']): string {
  if (f === 'playground') return 'Pouze testovací EET (Playground)';
  if (f === 'production') return 'Pouze ostré EET';
  if (f === 'none') return 'Pouze doklady bez EET';
  return 'Vše (Testovací, Ostré i Bez EET)';
}

function printedFilterLabelCs(f?: ReceiptFilters['printed']): string {
  if (f === 'printed') return 'Pouze vytištěné účtenky';
  if (f === 'unprinted') return 'Pouze nevytištěné účtenky';
  return 'Všechny (Vytištěné i nevytištěné)';
}

function stornoFilterLabelCs(f?: ReceiptFilters['storno']): string {
  if (f === 'active') return 'Pouze nestornované doklady';
  if (f === 'stornoed') return 'Pouze stornované účtenky';
  if (f === 'storno_doc') return 'Pouze storno doklady';
  return 'Všechny (Aktivní, Stornované i Storno doklady)';
}

function eetStatusFilterLabelCs(f?: ReceiptFilters['eetStatus']): string {
  switch (f) {
    case 'sent_immediate':
      return 'Pouze odesláno ihned online';
    case 'sent_delayed':
      return 'Pouze offline → doposláno později';
    case 'pending_offline':
      return 'Pouze čekající v offline frontě';
    case 'expired_offline':
      return 'Pouze vyřazené po 48h lhůtě';
    case 'not_registered':
      return 'Pouze bez EET / sumární';
    default:
      return 'Všechny stavy EET';
  }
}

function dateRangeFilterLabelCs(dateFrom?: string, dateTo?: string): string {
  const fmt = (iso: string) => {
    const [y, m, d] = iso.split('-');
    return d && m && y ? `${d}.${m}.${y}` : iso;
  };
  if (dateFrom && dateTo) {
    return dateFrom === dateTo ? fmt(dateFrom) : `${fmt(dateFrom)} až ${fmt(dateTo)}`;
  }
  if (dateFrom) return `Od ${fmt(dateFrom)}`;
  if (dateTo) return `Do ${fmt(dateTo)}`;
  return 'Celé vybrané období';
}

export async function generateAccountingExcelBuffer(params: {
  customer: CustomerProfile;
  receipts: ReceiptDetail[];
  fromMonth: string;
  toMonth: string;
  filters?: Partial<ReceiptFilters>;
}): Promise<Buffer> {
  const { customer, receipts, fromMonth, toMonth, filters } = params;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'TrhKasa Server';
  workbook.created = new Date();

  const sheetSales = workbook.addWorksheet('Přehled tržeb');
  sheetSales.columns = [
    { header: 'Číslo účtenky', key: 'receiptNumber', width: 15 },
    { header: 'Variabilní symbol', key: 'variableSymbol', width: 15 },
    { header: 'Pokladna', key: 'registerName', width: 20 },
    { header: 'Datum a čas vystavení', key: 'createdAt', width: 21 },
    { header: 'Typ dokladu', key: 'docType', width: 16 },
    { header: 'Stornováno', key: 'stornoStatus', width: 24 },
    { header: 'Způsob platby', key: 'payment', width: 13 },
    { header: 'Vytištěno', key: 'printed', width: 22 },
    { header: 'Celkem (Kč)', key: 'total', width: 14 },
    { header: 'Základ 21 %', key: 'base21', width: 13 },
    { header: 'DPH 21 %', key: 'vat21', width: 12 },
    { header: 'Základ 12 %', key: 'base12', width: 13 },
    { header: 'DPH 12 %', key: 'vat12', width: 12 },
    { header: 'Sazba 0 % / Osvob.', key: 'base0', width: 16 },
    { header: 'EET prostředí', key: 'eetEnv', width: 14 },
    { header: 'Stav EET', key: 'eetStatus', width: 26 },
    { header: 'Offline vygenerováno', key: 'offlineAt', width: 21 },
    { header: 'Odesláno do EET', key: 'sentAt', width: 21 },
    { header: 'FIK', key: 'fik', width: 38 },
    { header: 'BKP', key: 'bkp', width: 44 },
    { header: 'Položky', key: 'items', width: 42 },
  ];

  const headerRow = sheetSales.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF0F766E' },
  };
  headerRow.alignment = { vertical: 'middle' };
  headerRow.height = 24;

  let grandTotal = 0;
  let sumBase21 = 0;
  let sumVat21 = 0;
  let sumBase12 = 0;
  let sumVat12 = 0;
  let sumBase0 = 0;
  let countImmediate = 0;
  let countDelayed = 0;
  let countPending = 0;
  let countExpired = 0;
  let countNoEet = 0;
  let countPrinted = 0;
  let countUnprinted = 0;
  let sumCash = 0;
  let sumQr = 0;
  let sumCard = 0;

  for (const r of receipts) {
    const r21 = r.vatBreakdown.find((v) => v.rate === 21);
    const r12 = r.vatBreakdown.find((v) => v.rate === 12);
    const r0 = r.vatBreakdown.find((v) => v.rate === 0);

    const amt = r.totalAmount ?? 0;
    if (!r.isSummaryOnly && r.totalAmount !== null) {
      grandTotal += amt;
      if (r.paymentMethod === 'cash') sumCash += amt;
      if (r.paymentMethod === 'qr') sumQr += amt;
      if (r.paymentMethod === 'card') sumCard += amt;
    }

    sumBase21 += r21?.base ?? 0;
    sumVat21 += r21?.vat ?? 0;
    sumBase12 += r12?.base ?? 0;
    sumVat12 += r12?.vat ?? 0;
    sumBase0 += r0?.total ?? 0;

    if (r.eet.status === 'sent_immediate') countImmediate += 1;
    else if (r.eet.status === 'sent_delayed') countDelayed += 1;
    else if (r.eet.status === 'pending_offline') countPending += 1;
    else if (r.eet.status === 'expired_offline') countExpired += 1;
    else countNoEet += 1;

    if (r.printedAt) countPrinted += 1;
    else countUnprinted += 1;

    sheetSales.addRow({
      receiptNumber: r.receiptNumber,
      variableSymbol: r.variableSymbol ?? '',
      registerName: r.registerName || r.idPokl,
      createdAt: formatCsDateTime(r.createdAt),
      docType: r.isStorno
        ? `Storno (${r.stornoOfReceiptNumber ?? ''})`
        : r.isSummaryOnly
          ? 'Sumární záznam'
          : 'Prodej',
      stornoStatus: r.stornoedByReceiptNumber
        ? `Stornováno (${r.stornoedByReceiptNumber})`
        : r.isStorno
          ? `Storno doklad (k ${r.stornoOfReceiptNumber ?? ''})`
          : 'Ne',
      payment: paymentLabelCs(r.paymentMethod),
      printed: r.printedAt ? `Ano (${formatCsDateTime(r.printedAt)})` : 'Ne',
      total: r.totalAmount === null ? '' : r.totalAmount,
      base21: r21 ? r21.base : 0,
      vat21: r21 ? r21.vat : 0,
      base12: r12 ? r12.base : 0,
      vat12: r12 ? r12.vat : 0,
      base0: r0 ? r0.total : 0,
      eetEnv:
        r.eet.requested && r.eet.status !== 'not_registered'
          ? r.eet.environment === 'production'
            ? 'Ostré'
            : 'Playground'
          : 'Bez EET',
      eetStatus: eetStatusCs(r.eet.status),
      offlineAt: formatCsDateTime(r.eet.generatedOfflineAt),
      sentAt: formatCsDateTime(r.eet.sentAt),
      fik: r.eet.fik ?? '',
      bkp: r.eet.bkp ?? '',
      items: r.items
        .map(
          (i) =>
            `${i.quantity}x ${i.name} (${i.unitPrice === null ? 'bez ceny' : `${i.unitPrice} Kč`}, DPH ${i.vatRate}%)`
        )
        .join('; '),
    });
  }

  for (const colKey of ['total', 'base21', 'vat21', 'base12', 'vat12', 'base0']) {
    sheetSales.getColumn(colKey).numFmt = '#,##0.00';
  }

  // ---- SHEET 2: Souhrn pro účetnictví ----
  const sheetSummary = workbook.addWorksheet('Souhrn pro účetnictví');
  sheetSummary.columns = [{ width: 34 }, { width: 28 }, { width: 20 }];

  sheetSummary.addRow(['Účetní podklad — TrhKasa']).font = { bold: true, size: 14 };
  sheetSummary.addRow(['Období:', `${fromMonth} až ${toMonth}`]);
  sheetSummary.addRow(['Společnost / Provozovna:', customer.stallName]);
  sheetSummary.addRow(['Adresa:', formatAddress(customer) || '—']);
  sheetSummary.addRow(['IČ / DIČ:', `${customer.ico || '—'} / ${customer.dic || '—'}`]);
  sheetSummary.addRow(['Daňový režim:', customer.isVatPayer ? 'Plátce DPH' : 'Neplátce DPH']);
  sheetSummary.addRow([
    'Aktivní EET prostředí:',
    customer.eetEnvironment === 'production' ? 'Ostré prostředí' : 'Testovací (Playground)',
  ]);
  sheetSummary.addRow(['Filtr — Způsob platby:', paymentFilterLabelCs(filters?.paymentMethod)]);
  sheetSummary.addRow(['Filtr — Prostředí EET:', eetEnvFilterLabelCs(filters?.eetEnvironment)]);
  sheetSummary.addRow(['Filtr — Stav EET:', eetStatusFilterLabelCs(filters?.eetStatus)]);
  sheetSummary.addRow(['Filtr — Tisk účtenky:', printedFilterLabelCs(filters?.printed)]);
  sheetSummary.addRow(['Filtr — Storno:', stornoFilterLabelCs(filters?.storno)]);
  sheetSummary.addRow([
    'Filtr — Časové rozpětí:',
    dateRangeFilterLabelCs(filters?.dateFrom, filters?.dateTo),
  ]);
  sheetSummary.addRow(['Počet vyexportovaných dokladů:', receipts.length]);
  sheetSummary.addRow([]);

  const vatHeader = sheetSummary.addRow(['Rozpis tržeb podle sazeb DPH', 'Základ (Kč)', 'DPH (Kč)']);
  vatHeader.font = { bold: true };
  sheetSummary.addRow(['Základní sazba 21 %', sumBase21, sumVat21]);
  sheetSummary.addRow(['Snížená sazba 12 %', sumBase12, sumVat12]);
  sheetSummary.addRow(['Sazba 0 % / Neplátce', sumBase0, 0]);
  const totalRow = sheetSummary.addRow(['CELKEM TRŽBY S DPH', grandTotal, sumVat21 + sumVat12]);
  totalRow.font = { bold: true };

  sheetSummary.addRow([]);
  const payHeader = sheetSummary.addRow(['Souhrn podle způsobu platby', 'Částka (Kč)']);
  payHeader.font = { bold: true };
  sheetSummary.addRow(['Hotově', sumCash]);
  sheetSummary.addRow(['QR Platba', sumQr]);
  if (sumCard > 0) {
    sheetSummary.addRow(['Karta (historické)', sumCard]);
  }

  sheetSummary.addRow([]);
  const eetHeader = sheetSummary.addRow(['Statistika evidence EET', 'Počet dokladů']);
  eetHeader.font = { bold: true };
  sheetSummary.addRow(['Odesláno ihned online', countImmediate]);
  sheetSummary.addRow(['Vygenerováno offline → doposláno později', countDelayed]);
  sheetSummary.addRow(['Čeká v offline frontě', countPending]);
  sheetSummary.addRow(['Vypršela 48h lhůta (neodesláno)', countExpired]);
  sheetSummary.addRow(['Neeviduji do EET / Sumární', countNoEet]);

  sheetSummary.addRow([]);
  const printHeader = sheetSummary.addRow(['Statistika tisku účtenek', 'Počet dokladů']);
  printHeader.font = { bold: true };
  sheetSummary.addRow(['Vytištěné účtenky', countPrinted]);
  sheetSummary.addRow(['Nevytištěné účtenky', countUnprinted]);

  sheetSummary.getColumn(2).numFmt = '#,##0.00';
  sheetSummary.getColumn(3).numFmt = '#,##0.00';

  // ---- SHEET 3: Audit EET odesílání ----
  const sheetAudit = workbook.addWorksheet('Audit EET odesílání');
  sheetAudit.columns = [
    { header: 'Číslo účtenky', key: 'receiptNumber', width: 16 },
    { header: 'Pokladna', key: 'registerName', width: 20 },
    { header: 'Prostředí', key: 'environment', width: 14 },
    { header: 'Čas pokusu', key: 'attemptedAt', width: 22 },
    { header: 'První zaslání', key: 'first', width: 14 },
    { header: 'Výsledek', key: 'outcome', width: 20 },
    { header: 'FIK', key: 'fik', width: 38 },
    { header: 'Poznámka', key: 'message', width: 48 },
  ];

  const auditHeader = sheetAudit.getRow(1);
  auditHeader.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  auditHeader.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF1E293B' },
  };

  for (const r of receipts) {
    for (const log of r.eet.transmissions) {
      sheetAudit.addRow({
        receiptNumber: r.receiptNumber,
        registerName: r.registerName || r.idPokl,
        environment: log.environment === 'production' ? 'Ostré' : 'Playground',
        attemptedAt: formatCsDateTime(log.attemptedAt),
        first: log.firstSubmission ? 'Ano' : 'Ne (opakované)',
        outcome: eetOutcomeCs(log.outcome),
        fik: log.fik ?? '',
        message: log.message,
      });
    }
  }

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}
