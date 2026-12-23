import QRCode from 'qrcode';
import type {
  CustomerProfile,
  DiacriticsMode,
  PrinterConnectionState,
  ReceiptDetail,
} from '../types';
import { apiClient } from './apiClient';
import {
  formatCzk,
  formatCzechAddress,
  formatDateTimeCs,
  paymentMethodLabel,
  stripCzechDiacritics,
} from './format';
import { localizeErrorMessage } from './validation';

export class EscPosBuilder {
  private chunks: number[] = [];
  private readonly cols: number;
  private readonly diacriticsMode: DiacriticsMode;

  constructor(paperWidth: 58 | 80, diacriticsMode: DiacriticsMode) {
    this.cols = paperWidth === 80 ? 48 : 32;
    this.diacriticsMode = diacriticsMode;
  }

  init(): this {
    this.chunks.push(0x1b, 0x40);
    if (this.diacriticsMode === 'cp852') {
      this.chunks.push(0x1b, 0x74, 18);
    }
    return this;
  }

  align(mode: 'left' | 'center' | 'right'): this {
    const code = mode === 'left' ? 0 : mode === 'center' ? 1 : 2;
    this.chunks.push(0x1b, 0x61, code);
    return this;
  }

  bold(on: boolean): this {
    this.chunks.push(0x1b, 0x45, on ? 1 : 0);
    return this;
  }

  doubleHeight(on: boolean): this {
    this.chunks.push(0x1d, 0x21, on ? 0x01 : 0x00);
    return this;
  }

  private encodeText(text: string): number[] {
    if (this.diacriticsMode === 'utf8') {
      return Array.from(new TextEncoder().encode(text));
    }
    const clean = stripCzechDiacritics(text);
    const bytes: number[] = [];
    for (let i = 0; i < clean.length; i++) {
      bytes.push(clean.charCodeAt(i) & 0x7f);
    }
    return bytes;
  }

  line(text = ''): this {
    this.chunks.push(...this.encodeText(text), 0x0a);
    return this;
  }

  row(left: string, right: string): this {
    const cleanLeft = this.diacriticsMode === 'utf8' ? left : stripCzechDiacritics(left);
    const cleanRight = this.diacriticsMode === 'utf8' ? right : stripCzechDiacritics(right);
    const maxLeft = Math.max(4, this.cols - cleanRight.length - 1);
    const trimmedLeft =
      cleanLeft.length > maxLeft ? cleanLeft.slice(0, maxLeft - 1) + '.' : cleanLeft;
    const spaces = Math.max(1, this.cols - trimmedLeft.length - cleanRight.length);
    return this.line(trimmedLeft + ' '.repeat(spaces) + cleanRight);
  }

  divider(char = '-'): this {
    return this.line(char.repeat(this.cols));
  }

  qrCode(content: string, moduleSize = 5): this {
    const dataBytes = Array.from(new TextEncoder().encode(content));
    const storeLen = dataBytes.length + 3;
    const pL = storeLen & 0xff;
    const pH = (storeLen >> 8) & 0xff;

    this.align('center');
    this.chunks.push(0x1d, 0x28, 0x6b, 4, 0, 49, 65, 50, 0);
    this.chunks.push(0x1d, 0x28, 0x6b, 3, 0, 49, 67, Math.min(8, Math.max(3, moduleSize)));
    this.chunks.push(0x1d, 0x28, 0x6b, 3, 0, 49, 69, 49);
    this.chunks.push(0x1d, 0x28, 0x6b, pL, pH, 49, 80, 48, ...dataBytes);
    this.chunks.push(0x1d, 0x28, 0x6b, 3, 0, 49, 81, 48);
    this.chunks.push(0x0a);
    return this;
  }

  feed(lines = 3): this {
    this.chunks.push(0x1b, 0x64, lines);
    return this;
  }

  cut(): this {
    this.chunks.push(0x1d, 0x56, 66, 0);
    return this;
  }

  build(): Uint8Array {
    return new Uint8Array(this.chunks);
  }
}

export function buildReceiptEscPos(receipt: ReceiptDetail, customer: CustomerProfile): Uint8Array {
  const b = new EscPosBuilder(customer.paperWidth, customer.diacriticsMode);
  b.init();

  b.align('center')
    .bold(true)
    .doubleHeight(true)
    .line(customer.stallName)
    .doubleHeight(false)
    .bold(false);

  const formattedAddress = formatCzechAddress(customer);
  if (customer.ownerName) b.line(customer.ownerName);
  if (formattedAddress) b.line(formattedAddress);
  if (customer.ico) b.line(`ICO: ${customer.ico}`);
  if (customer.dic) {
    b.line(`DIC: ${customer.dic}${receipt.isVatPayerSnapshot ? '' : ' (Neplatce DPH)'}`);
  } else if (!receipt.isVatPayerSnapshot) {
    b.line('Neplatce DPH');
  }

  b.align('left').divider('=');

  if (receipt.isStorno) {
    b.align('center')
      .bold(true)
      .line(`*** STORNO UCTENKY ${receipt.stornoOfReceiptNumber ?? ''} ***`)
      .bold(false)
      .align('left');
  } else if (receipt.isSummaryOnly) {
    b.align('center')
      .bold(true)
      .line('*** SUMARNI ZAZNAM ***')
      .bold(false)
      .align('left');
  }

  b.row('Uctenka:', receipt.receiptNumber);
  if (receipt.variableSymbol) b.row('Var. symbol:', receipt.variableSymbol);
  b.row('Datum:', formatDateTimeCs(receipt.createdAt));
  b.row('Pokladna:', receipt.registerName || receipt.idPokl);
  b.row('Provozovna / Pokl:', `${receipt.idProvoz} / ${receipt.idPokl}`);
  b.row('Platba:', paymentMethodLabel(receipt.paymentMethod));
  b.divider('-');

  for (const item of receipt.items) {
    b.line(item.name);
    if (item.unitPrice === null) {
      b.row(`  ${item.quantity} ks (sumarni)`, '-');
    } else {
      const lineTotal = item.unitPrice * item.quantity;
      const qtyDetail = `  ${item.quantity} x ${item.unitPrice.toFixed(0)} Kc${receipt.isVatPayerSnapshot ? ` (${item.vatRate}%)` : ''}`;
      b.row(qtyDetail, `${lineTotal.toFixed(2)} Kc`);
    }
  }

  b.divider('-');
  b.bold(true)
    .doubleHeight(true)
    .row(
      'CELKEM:',
      receipt.totalAmount === null ? 'SUMARNI' : `${receipt.totalAmount.toFixed(2)} Kc`
    )
    .doubleHeight(false)
    .bold(false);

  if (receipt.paymentMethod === 'cash' && receipt.cashReceived !== undefined) {
    b.row('Prijato:', `${receipt.cashReceived.toFixed(2)} Kc`);
    b.row('Vraceno:', `${(receipt.cashChange ?? 0).toFixed(2)} Kc`);
  }

  if (receipt.isVatPayerSnapshot && receipt.vatBreakdown.length > 0) {
    b.divider('-');
    b.line('Sazba     Zaklad       DPH');
    for (const row of receipt.vatBreakdown) {
      b.row(
        `${String(row.rate).padStart(2, ' ')}%  ${row.base.toFixed(2).padStart(9, ' ')}`,
        `${row.vat.toFixed(2)} Kc`
      );
    }
  }

  if (receipt.eet.requested) {
    b.divider('-');
    b.align('center').bold(true).line('EET - EVIDENCE TRZEB').bold(false).align('left');
    b.row('Rezim:', receipt.eet.mode === 'regular' ? 'Bezny' : 'Zjednoduseny');
    if (receipt.eet.fik) {
      b.line('FIK:');
      b.line(receipt.eet.fik);
    } else {
      b.line('FIK: (offline fronta k doposlani)');
    }
    if (receipt.eet.bkp) {
      b.line('BKP:');
      b.line(receipt.eet.bkp);
    }
  }

  b.divider('-');
  if (receipt.paymentMethod === 'qr' && receipt.spaydPayload) {
    b.align('center').line('QR PLATBA');
    if (receipt.variableSymbol) b.align('center').line(`VS: ${receipt.variableSymbol}`);
    b.qrCode(receipt.spaydPayload, 5);
  } else if (customer.receiptQrMode === 'spayd' && receipt.spaydPayload) {
    b.align('center').line('QR PLATBA');
    if (receipt.variableSymbol) b.align('center').line(`VS: ${receipt.variableSymbol}`);
    b.qrCode(receipt.spaydPayload, 5);
  } else if (customer.receiptQrMode === 'both') {
    if (receipt.spaydPayload) {
      b.align('center').line('QR PLATBA');
      if (receipt.variableSymbol) b.align('center').line(`VS: ${receipt.variableSymbol}`);
      b.qrCode(receipt.spaydPayload, 4);
    }
    b.align('center').line('OVEROVACI QR KOD');
    b.qrCode(receipt.qrPayload, 4);
  } else {
    b.align('center').line('OVEROVACI QR KOD');
    b.qrCode(receipt.qrPayload, 5);
  }

  if (customer.receiptFooter) {
    b.align('center').line(customer.receiptFooter);
  }

  b.feed(4).cut();
  return b.build();
}

export function buildDailyReportEscPos(params: {
  customer: CustomerProfile;
  dateLabel: string;
  count: number;
  stornoCount: number;
  totalNet: number;
  cashTotal: number;
  qrTotal: number;
  cardTotal: number;
  eetImmediate: number;
  eetDelayed: number;
  pendingEet: number;
}): Uint8Array {
  const b = new EscPosBuilder(params.customer.paperWidth, params.customer.diacriticsMode);
  b.init()
    .align('center')
    .bold(true)
    .doubleHeight(true)
    .line('DENNI UZAVERKA (X)')
    .doubleHeight(false)
    .bold(false)
    .line(params.customer.stallName)
    .line(params.dateLabel)
    .divider('=')
    .align('left')
    .row('Pocet dokladu:', String(params.count))
    .row('Z toho storno:', String(params.stornoCount))
    .row('EET ihned:', String(params.eetImmediate))
    .row('EET doposlano:', String(params.eetDelayed))
    .row('EET ceka:', String(params.pendingEet))
    .divider('-')
    .row('QR Platba:', `${params.qrTotal.toFixed(2)} Kc`)
    .row('Hotove:', `${params.cashTotal.toFixed(2)} Kc`);

  if (params.cardTotal > 0) {
    b.row('Karta (historie):', `${params.cardTotal.toFixed(2)} Kc`);
  }

  b.divider('-')
    .bold(true)
    .doubleHeight(true)
    .row('CELKEM TRZBA:', `${params.totalNet.toFixed(2)} Kc`)
    .doubleHeight(false)
    .bold(false)
    .feed(4)
    .cut();
  return b.build();
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function deriveWifiPrinterState(
  customer: CustomerProfile | null,
  lastError: string | null = null
): PrinterConnectionState {
  if (!customer) {
    return {
      status: 'disconnected',
      mode: 'browser',
      host: '',
      port: 9100,
      deviceName: null,
      lastError,
    };
  }

  const mode = customer.wifiPrinterMode || 'browser';
  const host = customer.wifiPrinterHost || '';
  const port = customer.wifiPrinterPort || 9100;

  if (mode === 'virtual') {
    return {
      status: 'virtual',
      mode,
      host,
      port,
      deviceName: `Virtuální WiFi (${customer.paperWidth} mm)`,
      lastError,
    };
  }

  if (mode === 'tcp') {
    if (!host.trim()) {
      return {
        status: 'disconnected',
        mode,
        host: '',
        port,
        deviceName: null,
        lastError: lastError ?? 'Není zadána IP adresa WiFi tiskárny.',
      };
    }
    return {
      status: lastError ? 'error' : 'connected',
      mode,
      host: host.trim(),
      port,
      deviceName: `WiFi ${host.trim()}:${port}`,
      lastError,
    };
  }

  // mode === 'browser' (AirPrint / Android Mopria / OS WiFi printer)
  return {
    status: 'connected',
    mode: 'browser',
    host,
    port,
    deviceName: `Systémová WiFi (${customer.paperWidth} mm)`,
    lastError,
  };
}

function appendRow(doc: Document, parent: HTMLElement, left: string, right: string, bold = false) {
  const row = doc.createElement('div');
  row.className = bold ? 'row bold' : 'row';
  const l = doc.createElement('span');
  l.textContent = left;
  const r = doc.createElement('span');
  r.textContent = right;
  row.append(l, r);
  parent.append(row);
}

function appendDivider(doc: Document, parent: HTMLElement, strong = false) {
  const hr = doc.createElement('div');
  hr.className = strong ? 'div-strong' : 'div-dash';
  parent.append(hr);
}

function appendCenterText(doc: Document, parent: HTMLElement, text: string, className = '') {
  const p = doc.createElement('div');
  p.className = `center ${className}`.trim();
  p.textContent = text;
  parent.append(p);
}

function createThermalPrintIframe(
  paperWidth: 58 | 80,
  buildBody: (doc: Document, root: HTMLElement) => void
): Promise<void> {
  return new Promise((resolve) => {
    const iframe = document.createElement('iframe');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    iframe.style.visibility = 'hidden';

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      window.setTimeout(() => {
        iframe.remove();
      }, 300);
      resolve();
    };

    document.body.append(iframe);
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    if (!doc || !win) {
      cleanup();
      return;
    }

    const style = doc.createElement('style');
    style.textContent = `
      @page { size: ${paperWidth}mm auto; margin: 2mm; }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        padding: 3mm 2mm;
        width: ${paperWidth - 4}mm;
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: ${paperWidth === 80 ? '11px' : '10px'};
        line-height: 1.35;
        color: #000;
        background: #fff;
      }
      .center { text-align: center; }
      .bold { font-weight: 700; }
      .title { font-size: ${paperWidth === 80 ? '14px' : '13px'}; font-weight: 700; margin-bottom: 2px; }
      .total { font-size: ${paperWidth === 80 ? '14px' : '13px'}; font-weight: 700; margin: 4px 0; }
      .muted { font-size: 9px; color: #222; }
      .mono-wrap { word-break: break-all; font-size: 8.5px; }
      .row { display: flex; justify-content: space-between; gap: 6px; }
      .div-dash { border-top: 1px dashed #000; margin: 5px 0; }
      .div-strong { border-top: 1.5px solid #000; margin: 5px 0; }
      .qr-box { text-align: center; margin: 6px 0; }
      .qr-box img { width: ${paperWidth === 80 ? '38mm' : '32mm'}; height: auto; display: block; margin: 3px auto; }
    `;
    doc.head.append(style);

    const root = doc.createElement('div');
    buildBody(doc, root);
    doc.body.append(root);

    win.addEventListener('afterprint', cleanup, { once: true });
    // Wait briefly so data-URL images finish decoding before invoking OS print dialog
    window.setTimeout(() => {
      try {
        win.focus();
        win.print();
      } catch {
        // Fallback cleanup below
      }
      window.setTimeout(cleanup, 1200);
    }, 120);
  });
}

async function printReceiptViaBrowserWifi(
  receipt: ReceiptDetail,
  customer: CustomerProfile
): Promise<void> {
  const showSpayd =
    Boolean(receipt.spaydPayload) &&
    (receipt.paymentMethod === 'qr' ||
      customer.receiptQrMode === 'spayd' ||
      customer.receiptQrMode === 'both');
  const showEetQr =
    Boolean(receipt.qrPayload) &&
    (customer.receiptQrMode === 'eet' || customer.receiptQrMode === 'both' || !showSpayd);

  const spaydUrl =
    showSpayd && receipt.spaydPayload
      ? await QRCode.toDataURL(receipt.spaydPayload, { width: 220, margin: 1 })
      : null;
  const eetUrl =
    showEetQr && receipt.qrPayload
      ? await QRCode.toDataURL(receipt.qrPayload, { width: 220, margin: 1 })
      : null;

  await createThermalPrintIframe(customer.paperWidth, (doc, root) => {
    appendCenterText(doc, root, customer.stallName, 'title');
    if (customer.ownerName) appendCenterText(doc, root, customer.ownerName, 'muted');
    const addr = formatCzechAddress(customer);
    if (addr) appendCenterText(doc, root, addr, 'muted');
    if (customer.ico) appendCenterText(doc, root, `IČ: ${customer.ico}`, 'muted');
    if (customer.dic) {
      appendCenterText(
        doc,
        root,
        `DIČ: ${customer.dic}${receipt.isVatPayerSnapshot ? '' : ' (Neplátce DPH)'}`,
        'muted'
      );
    } else if (!receipt.isVatPayerSnapshot) {
      appendCenterText(doc, root, 'Neplátce DPH', 'muted');
    }

    appendDivider(doc, root, true);

    if (receipt.isStorno) {
      appendCenterText(
        doc,
        root,
        `STORNO ÚČTENKY ${receipt.stornoOfReceiptNumber ?? ''}`,
        'bold'
      );
    } else if (receipt.isSummaryOnly) {
      appendCenterText(doc, root, 'SUMÁRNÍ ZÁZNAM (BEZ CEN)', 'bold');
    }

    appendRow(doc, root, 'Účtenka:', receipt.receiptNumber);
    if (receipt.variableSymbol) {
      appendRow(doc, root, 'Var. symbol:', receipt.variableSymbol);
    }
    appendRow(doc, root, 'Datum:', formatDateTimeCs(receipt.createdAt));
    appendRow(doc, root, 'Pokladna:', receipt.registerName || receipt.idPokl);
    appendRow(doc, root, 'Provoz / Pokl:', `${receipt.idProvoz} / ${receipt.idPokl}`);
    appendRow(doc, root, 'Platba:', paymentMethodLabel(receipt.paymentMethod));

    appendDivider(doc, root);

    for (const item of receipt.items) {
      const nameEl = doc.createElement('div');
      nameEl.className = 'bold';
      nameEl.textContent = item.name;
      root.append(nameEl);

      if (item.unitPrice === null) {
        appendRow(doc, root, `  ${item.quantity} ks (sumární)`, '—');
      } else {
        const lineTotal = item.unitPrice * item.quantity;
        const left = `  ${item.quantity} × ${item.unitPrice.toFixed(0)} Kč${
          receipt.isVatPayerSnapshot ? ` (${item.vatRate}%)` : ''
        }`;
        appendRow(doc, root, left, formatCzk(lineTotal));
      }
    }

    appendDivider(doc, root);
    const totalRow = doc.createElement('div');
    totalRow.className = 'row total';
    const tl = doc.createElement('span');
    tl.textContent = 'CELKEM';
    const tr = doc.createElement('span');
    tr.textContent = receipt.totalAmount === null ? 'SUMÁRNÍ' : formatCzk(receipt.totalAmount);
    totalRow.append(tl, tr);
    root.append(totalRow);

    if (receipt.paymentMethod === 'cash' && receipt.cashReceived !== undefined) {
      appendRow(doc, root, 'Přijato:', formatCzk(receipt.cashReceived));
      appendRow(doc, root, 'Vráceno:', formatCzk(receipt.cashChange ?? 0));
    }

    if (receipt.isVatPayerSnapshot && receipt.vatBreakdown.length > 0) {
      appendDivider(doc, root);
      appendRow(doc, root, 'Sazba / Základ', 'DPH', true);
      for (const row of receipt.vatBreakdown) {
        appendRow(doc, root, `${row.rate}% (${row.base.toFixed(2)} Kč)`, formatCzk(row.vat));
      }
    }

    if (receipt.eet.requested) {
      appendDivider(doc, root);
      appendCenterText(doc, root, 'EET — EVIDENCE TRŽEB', 'bold');
      appendRow(doc, root, 'Režim:', receipt.eet.mode === 'regular' ? 'Běžný' : 'Zjednodušený');
      if (receipt.eet.fik) {
        const fikEl = doc.createElement('div');
        fikEl.className = 'mono-wrap';
        fikEl.textContent = `FIK: ${receipt.eet.fik}`;
        root.append(fikEl);
      } else {
        const offEl = doc.createElement('div');
        offEl.className = 'muted';
        offEl.textContent = 'FIK: offline fronta k doposlání';
        root.append(offEl);
      }
      if (receipt.eet.bkp) {
        const bkpEl = doc.createElement('div');
        bkpEl.className = 'mono-wrap';
        bkpEl.textContent = `BKP: ${receipt.eet.bkp}`;
        root.append(bkpEl);
      }
    }

    if (spaydUrl) {
      appendDivider(doc, root);
      const box = doc.createElement('div');
      box.className = 'qr-box';
      const label = doc.createElement('div');
      label.className = 'bold';
      label.textContent = 'QR PLATBA (SPAYD)';
      box.append(label);
      if (receipt.variableSymbol) {
        const vsEl = doc.createElement('div');
        vsEl.className = 'muted';
        vsEl.textContent = `VS: ${receipt.variableSymbol}`;
        box.append(vsEl);
      }
      const img = doc.createElement('img');
      img.src = spaydUrl;
      img.alt = 'QR platba';
      box.append(img);
      root.append(box);
    }

    if (eetUrl) {
      appendDivider(doc, root);
      const box = doc.createElement('div');
      box.className = 'qr-box';
      const label = doc.createElement('div');
      label.className = 'bold';
      label.textContent = 'OVĚŘOVACÍ QR KÓD';
      const img = doc.createElement('img');
      img.src = eetUrl;
      img.alt = 'Ověřovací QR kód';
      box.append(label, img);
      root.append(box);
    }

    if (customer.receiptFooter) {
      appendDivider(doc, root);
      appendCenterText(doc, root, customer.receiptFooter, 'muted');
    }
  });
}

async function printTestSlipViaBrowserWifi(customer: CustomerProfile): Promise<void> {
  const qrUrl = await QRCode.toDataURL(`TRHKASA|WIFI-TEST|${customer.ico}|${Date.now()}`, {
    width: 180,
    margin: 1,
  });

  await createThermalPrintIframe(customer.paperWidth, (doc, root) => {
    appendCenterText(doc, root, 'TRHKASA — TEST WIFI TISKU', 'title');
    appendDivider(doc, root, true);
    appendRow(doc, root, 'Provozovna:', customer.stallName);
    appendRow(doc, root, 'Šířka papíru:', `${customer.paperWidth} mm`);
    appendRow(doc, root, 'Čas:', formatDateTimeCs(new Date().toISOString()));
    appendDivider(doc, root);
    const box = doc.createElement('div');
    box.className = 'qr-box';
    const img = doc.createElement('img');
    img.src = qrUrl;
    img.alt = 'Test QR';
    box.append(img);
    root.append(box);
    appendCenterText(doc, root, 'WiFi tiskárna je připravena k prodeji.', 'muted');
  });
}

async function printDailyReportViaBrowserWifi(params: {
  customer: CustomerProfile;
  dateLabel: string;
  count: number;
  stornoCount: number;
  totalNet: number;
  cashTotal: number;
  qrTotal: number;
  cardTotal: number;
  eetImmediate: number;
  eetDelayed: number;
  pendingEet: number;
}): Promise<void> {
  await createThermalPrintIframe(params.customer.paperWidth, (doc, root) => {
    appendCenterText(doc, root, 'DENNÍ UZÁVĚRKA (X)', 'title');
    appendCenterText(doc, root, params.customer.stallName, 'muted');
    appendCenterText(doc, root, params.dateLabel, 'muted');
    appendDivider(doc, root, true);
    appendRow(doc, root, 'Počet dokladů:', String(params.count));
    appendRow(doc, root, 'Z toho storno:', String(params.stornoCount));
    appendRow(doc, root, 'EET ihned:', String(params.eetImmediate));
    appendRow(doc, root, 'EET doposláno:', String(params.eetDelayed));
    appendRow(doc, root, 'EET čeká:', String(params.pendingEet));
    appendDivider(doc, root);
    appendRow(doc, root, 'QR Platba:', formatCzk(params.qrTotal));
    appendRow(doc, root, 'Hotově:', formatCzk(params.cashTotal));
    if (params.cardTotal > 0) {
      appendRow(doc, root, 'Karta (historie):', formatCzk(params.cardTotal));
    }
    appendDivider(doc, root, true);
    appendRow(doc, root, 'CELKEM TRŽBA:', formatCzk(params.totalNet), true);
  });
}

export async function printReceiptOnWifi(
  receipt: ReceiptDetail,
  customer: CustomerProfile
): Promise<{ ok: boolean; printedAt?: string; message: string }> {
  const mode = customer.wifiPrinterMode || 'browser';

  if (mode === 'virtual') {
    await new Promise((resolve) => window.setTimeout(resolve, 200));
    await apiClient.markReceiptPrinted(receipt.id).catch(() => undefined);
    return {
      ok: true,
      printedAt: new Date().toISOString(),
      message: `Účtenka ${receipt.receiptNumber} odeslána do virtuální WiFi tiskárny.`,
    };
  }

  if (mode === 'tcp') {
    try {
      const res = await apiClient.printReceiptWifiTcp(receipt.id);
      return { ok: true, printedAt: res.printedAt, message: res.message };
    } catch (err) {
      return {
        ok: false,
        message: localizeErrorMessage(
          err,
          'Nepodařilo se odeslat účtenku na síťovou WiFi tiskárnu.'
        ),
      };
    }
  }

  // mode === 'browser' (OS WiFi / AirPrint / Android Mopria)
  try {
    await printReceiptViaBrowserWifi(receipt, customer);
    await apiClient.markReceiptPrinted(receipt.id).catch(() => undefined);
    return {
      ok: true,
      printedAt: new Date().toISOString(),
      message: `Účtenka ${receipt.receiptNumber} připravena k tisku na WiFi tiskárně.`,
    };
  } catch (err) {
    return {
      ok: false,
      message: localizeErrorMessage(err, 'Tisk přes systémovou WiFi tiskárnu se nezdařil.'),
    };
  }
}

export async function printDailyReportOnWifi(params: {
  customer: CustomerProfile;
  dateLabel: string;
  count: number;
  stornoCount: number;
  totalNet: number;
  cashTotal: number;
  qrTotal: number;
  cardTotal: number;
  eetImmediate: number;
  eetDelayed: number;
  pendingEet: number;
}): Promise<{ ok: boolean; message: string }> {
  const mode = params.customer.wifiPrinterMode || 'browser';

  if (mode === 'virtual') {
    await new Promise((resolve) => window.setTimeout(resolve, 200));
    return { ok: true, message: 'Denní uzávěrka odeslána do virtuální WiFi tiskárny.' };
  }

  if (mode === 'tcp') {
    try {
      const bytes = buildDailyReportEscPos(params);
      const res = await apiClient.printRawWifiTcp(bytesToBase64(bytes));
      return { ok: true, message: res.message };
    } catch (err) {
      return {
        ok: false,
        message: localizeErrorMessage(err, 'Nepodařilo se vytisknout uzávěrku na WiFi tiskárně.'),
      };
    }
  }

  try {
    await printDailyReportViaBrowserWifi(params);
    return { ok: true, message: 'Denní uzávěrka připravena k tisku na WiFi tiskárně.' };
  } catch (err) {
    return {
      ok: false,
      message: localizeErrorMessage(err, 'Tisk denní uzávěrky se nezdařil.'),
    };
  }
}

export async function testWifiPrinter(
  customer: CustomerProfile,
  override?: { mode?: CustomerProfile['wifiPrinterMode']; host?: string; port?: number }
): Promise<{ ok: boolean; message: string }> {
  const mode = override?.mode ?? customer.wifiPrinterMode ?? 'browser';

  if (mode === 'virtual') {
    await new Promise((resolve) => window.setTimeout(resolve, 200));
    return { ok: true, message: 'Zkušební lístek odeslán do virtuální WiFi tiskárny.' };
  }

  if (mode === 'tcp') {
    try {
      const res = await apiClient.testWifiPrinterTcp({
        host: override?.host ?? customer.wifiPrinterHost,
        port: override?.port ?? customer.wifiPrinterPort,
      });
      return { ok: true, message: res.message };
    } catch (err) {
      return {
        ok: false,
        message: localizeErrorMessage(err, 'Test spojení se síťovou WiFi tiskárnou selhal.'),
      };
    }
  }

  try {
    await printTestSlipViaBrowserWifi(customer);
    return { ok: true, message: 'Zkušební lístek odeslán na systémovou WiFi tiskárnu.' };
  } catch (err) {
    return {
      ok: false,
      message: localizeErrorMessage(err, 'Zkušební tisk přes systémovou WiFi tiskárnu selhal.'),
    };
  }
}
