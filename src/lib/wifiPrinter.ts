import QRCode from 'qrcode';
import type {
  ClientPlatform,
  CustomerProfile,
  DeviceWifiPrinterMode,
  DiacriticsMode,
  EffectiveWifiPrinterMode,
  EpsonEposProtocol,
  PrinterConnectionState,
  ReceiptDetail,
  WifiPrinterMode,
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

const DEVICE_PRINTER_STORAGE_KEY = 'trhkasa_device_printer_v1';
export const DEFAULT_LOCAL_BRIDGE_URL = 'http://127.0.0.1:19100';
export const DEFAULT_EPSON_EPOS_DEVICE_ID = 'local_printer';

const CP852_MAP: Record<string, number> = {
  Á: 0xb5,
  á: 0xa0,
  Č: 0xac,
  č: 0x9f,
  Ď: 0xd2,
  ď: 0xd4,
  É: 0x90,
  é: 0x82,
  Ě: 0xb7,
  ě: 0xd8,
  Í: 0xd6,
  í: 0xa1,
  Ň: 0xd5,
  ň: 0xe5,
  Ó: 0xe0,
  ó: 0xa2,
  Ř: 0xfc,
  ř: 0xfd,
  Š: 0xe6,
  š: 0xe7,
  Ť: 0x9b,
  ť: 0x9c,
  Ú: 0xe9,
  ú: 0xa3,
  Ů: 0xde,
  ů: 0x85,
  Ý: 0xed,
  ý: 0xec,
  Ž: 0xa6,
  ž: 0xa7,
};

export interface ClientPlatformInfo {
  platform: ClientPlatform;
  label: string;
  shortLabel: string;
  autoHint: string;
}

export function detectClientPlatform(): ClientPlatformInfo {
  if (typeof navigator === 'undefined') {
    return {
      platform: 'desktop',
      label: 'PC (Windows / macOS / Linux)',
      shortLabel: 'PC',
      autoHint: 'Tichý tisk přes Lokální tiskový můstek na IP:9100 (bez potvrzovacího okna)',
    };
  }
  const ua = navigator.userAgent || '';
  const navPlatform = (navigator.platform || '').toLowerCase();
  const maxTouch = typeof navigator.maxTouchPoints === 'number' ? navigator.maxTouchPoints : 0;

  if (/android/i.test(ua)) {
    return {
      platform: 'android',
      label: 'Android (mobil / tablet)',
      shortLabel: 'Android',
      autoHint: 'Tichý tisk přes aplikaci RawBT přímo po lokální Wi-Fi (bez okna prohlížeče)',
    };
  }
  if (/iphone|ipad|ipod/i.test(ua) || (navPlatform === 'macintel' && maxTouch > 1)) {
    return {
      platform: 'ios',
      label: 'iOS / iPadOS (iPhone / iPad)',
      shortLabel: 'iOS',
      autoHint: 'AirPrint, nebo lokální síťový tiskový můstek (pokud zadáte jeho IP v LAN)',
    };
  }
  return {
    platform: 'desktop',
    label: 'PC (Windows / macOS / Linux)',
    shortLabel: 'PC',
    autoHint: 'Tichý tisk přes Lokální tiskový můstek na IP:9100 (bez potvrzovacího okna)',
  };
}

export interface DevicePrinterConfig {
  mode: DeviceWifiPrinterMode;
  bridgeUrl: string;
  eposProtocol: EpsonEposProtocol;
  eposDeviceId: string;
  configured: boolean;
}

const VALID_DEVICE_MODES = new Set<DeviceWifiPrinterMode>([
  'auto',
  'epson_epos',
  'bridge',
  'rawbt',
  'tcp',
  'browser',
  'virtual',
]);

const VALID_EPOS_PROTOCOLS = new Set<EpsonEposProtocol>(['auto', 'https', 'http']);

export function normalizeBridgeUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  return trimmed || DEFAULT_LOCAL_BRIDGE_URL;
}

export function normalizeEposDeviceId(raw?: string): string {
  const cleaned = (raw || '').trim().replace(/[^a-zA-Z0-9._-]/g, '');
  return cleaned || DEFAULT_EPSON_EPOS_DEVICE_ID;
}

export function isLoopbackBridgeUrl(raw: string): boolean {
  const lower = raw.trim().toLowerCase();
  return (
    lower.startsWith('http://127.0.0.1') ||
    lower.startsWith('http://localhost') ||
    lower.startsWith('https://127.0.0.1') ||
    lower.startsWith('https://localhost')
  );
}

export function getDevicePrinterConfig(): DevicePrinterConfig {
  const fallback: DevicePrinterConfig = {
    mode: 'auto',
    bridgeUrl: DEFAULT_LOCAL_BRIDGE_URL,
    eposProtocol: 'auto',
    eposDeviceId: DEFAULT_EPSON_EPOS_DEVICE_ID,
    configured: false,
  };
  if (typeof window === 'undefined') {
    return fallback;
  }
  try {
    const raw = window.localStorage.getItem(DEVICE_PRINTER_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<DevicePrinterConfig>;
    const mode: DeviceWifiPrinterMode =
      parsed.mode && VALID_DEVICE_MODES.has(parsed.mode) ? parsed.mode : 'auto';
    const bridgeUrl =
      typeof parsed.bridgeUrl === 'string' && parsed.bridgeUrl.trim()
        ? normalizeBridgeUrl(parsed.bridgeUrl)
        : DEFAULT_LOCAL_BRIDGE_URL;
    const eposProtocol: EpsonEposProtocol =
      parsed.eposProtocol && VALID_EPOS_PROTOCOLS.has(parsed.eposProtocol)
        ? parsed.eposProtocol
        : 'auto';
    const eposDeviceId = normalizeEposDeviceId(parsed.eposDeviceId);
    return { mode, bridgeUrl, eposProtocol, eposDeviceId, configured: true };
  } catch {
    return fallback;
  }
}

export function saveDevicePrinterConfig(cfg: {
  mode: DeviceWifiPrinterMode;
  bridgeUrl: string;
  eposProtocol?: EpsonEposProtocol;
  eposDeviceId?: string;
}): void {
  if (typeof window === 'undefined') return;
  try {
    const current = getDevicePrinterConfig();
    window.localStorage.setItem(
      DEVICE_PRINTER_STORAGE_KEY,
      JSON.stringify({
        mode: VALID_DEVICE_MODES.has(cfg.mode) ? cfg.mode : 'auto',
        bridgeUrl: normalizeBridgeUrl(cfg.bridgeUrl),
        eposProtocol:
          cfg.eposProtocol && VALID_EPOS_PROTOCOLS.has(cfg.eposProtocol)
            ? cfg.eposProtocol
            : current.eposProtocol,
        eposDeviceId: normalizeEposDeviceId(cfg.eposDeviceId ?? current.eposDeviceId),
      })
    );
  } catch {
    // ignore storage errors
  }
}

export function resolveEffectivePrinterMode(params: {
  deviceMode: DeviceWifiPrinterMode;
  configuredOnDevice: boolean;
  platform: ClientPlatform;
  host: string;
  bridgeUrl: string;
  accountMode: WifiPrinterMode;
}): EffectiveWifiPrinterMode {
  const { deviceMode, configuredOnDevice, platform, host, bridgeUrl, accountMode } = params;

  if (!configuredOnDevice) {
    if (accountMode === 'epson_epos') return 'epson_epos';
    if (accountMode === 'virtual') return 'virtual';
    if (accountMode === 'tcp') return 'tcp';
    return 'browser';
  }

  if (deviceMode !== 'auto') {
    return deviceMode;
  }

  if (accountMode === 'epson_epos' && host.trim()) {
    return 'epson_epos';
  }

  if (platform === 'android') {
    return 'rawbt';
  }
  if (platform === 'desktop') {
    return host.trim() ? 'bridge' : 'browser';
  }
  // iOS / iPadOS: use LAN print bridge if user explicitly configured a non-loopback LAN bridge URL; otherwise AirPrint
  if (host.trim() && bridgeUrl.trim() && !isLoopbackBridgeUrl(bridgeUrl)) {
    return 'bridge';
  }
  return 'browser';
}

export function toAccountPrinterMode(mode: DeviceWifiPrinterMode): WifiPrinterMode {
  if (mode === 'epson_epos' || mode === 'tcp' || mode === 'virtual') return mode;
  return 'browser';
}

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
    if (this.diacriticsMode === 'cp852') {
      const bytes: number[] = [];
      for (const ch of text) {
        const mapped = CP852_MAP[ch];
        if (mapped !== undefined) {
          bytes.push(mapped);
        } else {
          const clean = stripCzechDiacritics(ch);
          for (let i = 0; i < clean.length; i++) {
            bytes.push(clean.charCodeAt(i) & 0x7f);
          }
        }
      }
      return bytes;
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

  wrappedLines(text: string): this {
    const clean = text.trim();
    if (!clean) return this;
    for (let i = 0; i < clean.length; i += this.cols) {
      this.line(clean.slice(i, i + this.cols));
    }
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

export function buildReceiptEscPos(
  receipt: ReceiptDetail,
  customer: CustomerProfile,
  opts?: { includeCut?: boolean }
): Uint8Array {
  const includeCut = opts?.includeCut ?? true;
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
    const isOfflineEet = !receipt.eet.fik && receipt.eet.status === 'pending_offline';
    b.row(
      'Rezim:',
      `${receipt.eet.mode === 'regular' ? 'Bezny' : 'Zjednoduseny'}${isOfflineEet ? ' (OFFLINE)' : ''}`
    );
    if (receipt.eet.fik) {
      b.line('FIK:');
      b.wrappedLines(receipt.eet.fik);
    } else {
      b.line('FIK: (offline - ceka na doposlani)');
      if (receipt.eet.pkp) {
        b.line('PKP:');
        b.wrappedLines(receipt.eet.pkp);
      }
    }
    if (receipt.eet.bkp) {
      b.line('BKP:');
      b.wrappedLines(receipt.eet.bkp);
    }
  }

  if (receipt.paymentMethod === 'qr' && receipt.spaydPayload) {
    b.divider('-');
    b.align('center').line('QR PLATBA');
    if (receipt.variableSymbol) b.align('center').line(`VS: ${receipt.variableSymbol}`);
    b.qrCode(receipt.spaydPayload, 5);
  }

  if (customer.receiptFooter) {
    b.align('center').line(customer.receiptFooter);
  }

  b.feed(includeCut ? 4 : 5);
  if (includeCut) {
    b.cut();
  }
  return b.build();
}

export function buildDailyReportEscPos(
  params: {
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
  },
  opts?: { includeCut?: boolean }
): Uint8Array {
  const includeCut = opts?.includeCut ?? true;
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
    .feed(includeCut ? 4 : 5);
  if (includeCut) {
    b.cut();
  }
  return b.build();
}

export function buildTestSlipEscPos(
  customer: CustomerProfile,
  host: string,
  port: number,
  channelLabel: string,
  opts?: { includeCut?: boolean }
): Uint8Array {
  const includeCut = opts?.includeCut ?? true;
  const b = new EscPosBuilder(customer.paperWidth, customer.diacriticsMode);
  b.init()
    .align('center')
    .bold(true)
    .doubleHeight(true)
    .line('TRHKASA - TEST TISKU')
    .doubleHeight(false)
    .bold(false)
    .line(customer.stallName)
    .divider('=')
    .align('left')
    .line(`Rezim: ${channelLabel}`);
  if (host.trim()) {
    b.line(port > 0 ? `Tiskarna: ${host.trim()}:${port}` : `Tiskarna: ${host.trim()}`);
  }
  b.line(`Sirka papiru: ${customer.paperWidth} mm`)
    .line(`Cas: ${formatDateTimeCs(new Date().toISOString())}`)
    .divider('=')
    .qrCode(`TRHKASA|WIFI-TEST|${Date.now()}`, 5)
    .align('center')
    .line('WiFi tiskarna je pripravena.')
    .feed(includeCut ? 4 : 5);
  if (includeCut) {
    b.cut();
  }
  return b.build();
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function resolveEpsonEposEndpoint(params: {
  host: string;
  port?: number;
  protocol?: EpsonEposProtocol;
  deviceId?: string;
  timeoutMs?: number;
}): {
  url: string;
  baseUrl: string;
  protocol: 'https' | 'http';
  host: string;
  port: number;
  deviceId: string;
} {
  const cleanHost = params.host
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '');
  const isHttpsPage =
    typeof window !== 'undefined' && window.location?.protocol === 'https:';
  const resolvedProtocol: 'https' | 'http' =
    params.protocol === 'https'
      ? 'https'
      : params.protocol === 'http'
        ? 'http'
        : isHttpsPage
          ? 'https'
          : 'http';

  const rawPort = params.port ? Math.round(Number(params.port)) : 0;
  // Ignore legacy raw-TCP port 9100 so switching to Epson ePOS uses standard HTTPS (443) / HTTP (80)
  const effectivePort =
    Number.isFinite(rawPort) && rawPort >= 1 && rawPort <= 65535 && rawPort !== 9100
      ? rawPort
      : resolvedProtocol === 'https'
        ? 443
        : 80;

  const isDefaultPort =
    (resolvedProtocol === 'https' && effectivePort === 443) ||
    (resolvedProtocol === 'http' && effectivePort === 80);
  const portSuffix = isDefaultPort ? '' : `:${effectivePort}`;
  const baseUrl = `${resolvedProtocol}://${cleanHost}${portSuffix}`;
  const deviceId = normalizeEposDeviceId(params.deviceId);
  const timeoutMs = params.timeoutMs ?? 10000;
  const url = `${baseUrl}/cgi-bin/epos/service.cgi?devid=${encodeURIComponent(
    deviceId
  )}&timeout=${timeoutMs}`;

  return {
    url,
    baseUrl,
    protocol: resolvedProtocol,
    host: cleanHost,
    port: effectivePort,
    deviceId,
  };
}

export function buildEpsonEposSoapEnvelope(
  escPosBytes: Uint8Array,
  deviceId = DEFAULT_EPSON_EPOS_DEVICE_ID,
  timeoutMs = 10000
): string {
  const safeDevId = normalizeEposDeviceId(deviceId);
  const hexCommand = bytesToHex(escPosBytes);
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/">',
    '  <s:Header>',
    '    <parameter xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print">',
    `      <devid>${safeDevId}</devid>`,
    `      <timeout>${timeoutMs}</timeout>`,
    '    </parameter>',
    '  </s:Header>',
    '  <s:Body>',
    '    <epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print">',
    `      <command>${hexCommand}</command>`,
    '    </epos-print>',
    '  </s:Body>',
    '</s:Envelope>',
  ].join('\n');
}

const EPSON_ERROR_MESSAGES_CS: Record<string, string> = {
  EPTR_COVER_OPEN: 'Kryt tiskárny Epson je otevřený. Zavřete jej a zkuste tisk znovu.',
  EPTR_REC_EMPTY: 'V tiskárně Epson došel papír. Vložte novou 58mm roli.',
  EPTR_OFF_LINE: 'Tiskárna Epson je offline nebo vypnutá.',
  EPTR_BATTERY_LOW: 'Baterie tiskárny Epson TM-P20II je vybitá.',
  EPTR_MECHANICAL: 'Mechanická chyba tiskárny Epson. Zkontrolujte vložení papíru.',
  EPTR_UNRECOVERABLE: 'Chyba tiskárny Epson – vypněte a znovu zapněte tiskárnu.',
  EPTR_CUTTER: 'Tiskárna nepodporuje automatický odstřih papíru.',
  DeviceNotFound: 'Zařízení „local_printer“ nebylo nalezeno. Zkontrolujte ID zařízení v Epson WebConfig.',
  EX_TIMEOUT: 'Tiskárna Epson neodpověděla v časovém limitu (10 s).',
  EX_BADPORT: 'Tiskárna Epson není připravena na ePOS-Print rozhraní.',
  SchemaError: 'Tiskárna Epson odmítla formát tiskových dat (SchemaError).',
  PrintSystemError: 'Interní chyba tiskového systému Epson.',
};

export function parseEpsonEposResponse(xml: string): {
  ok: boolean;
  code?: string;
  message: string;
} {
  const successMatch = xml.match(/<[^>]*response\b[^>]*\bsuccess\s*=\s*["'](true|false)["']/i);
  const codeMatch = xml.match(/<[^>]*response\b[^>]*\bcode\s*=\s*["']([^"']*)["']/i);
  const code = codeMatch?.[1]?.trim() || '';

  if (successMatch && successMatch[1].toLowerCase() === 'true') {
    return { ok: true, message: 'Vytištěno přímo přes Epson ePOS-Print Wi-Fi.' };
  }

  if (code) {
    const translated = EPSON_ERROR_MESSAGES_CS[code];
    return {
      ok: false,
      code,
      message: translated || `Tiskárna Epson vrátila chybu: ${code}.`,
    };
  }

  // Some Epson firmware versions return empty 200 OK if command accepted
  if (!successMatch && xml.trim().length === 0) {
    return { ok: true, message: 'Odesláno do tiskárny Epson přes Wi-Fi.' };
  }

  return {
    ok: false,
    message: 'Tiskárna Epson vrátila neočekávanou odpověď. Zkontrolujte zapnutý ePOS-Print v WebConfig.',
  };
}

export async function printEscPosViaEpsonEpos(params: {
  host: string;
  port?: number;
  protocol?: EpsonEposProtocol;
  deviceId?: string;
  bytes: Uint8Array;
}): Promise<{ ok: boolean; message: string }> {
  if (!params.host.trim()) {
    return {
      ok: false,
      message: 'Zadejte IP adresu tiskárny Epson TM-P20II v místní Wi-Fi síti (např. 192.168.1.50).',
    };
  }

  const endpoint = resolveEpsonEposEndpoint({
    host: params.host,
    port: params.port,
    protocol: params.protocol,
    deviceId: params.deviceId,
    timeoutMs: 10000,
  });

  const soapBody = buildEpsonEposSoapEnvelope(params.bytes, endpoint.deviceId, 10000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 11000);

  try {
    const res = await fetch(endpoint.url, {
      method: 'POST',
      mode: 'cors',
      headers: {
        'Content-Type': 'text/xml; charset=utf-8',
        SOAPAction: '""',
        'If-Modified-Since': 'Thu, 01 Jan 1970 00:00:00 GMT',
      },
      body: soapBody,
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));

    const text = await res.text().catch(() => '');
    if (res.status === 404 || res.status === 405) {
      return {
        ok: false,
        message: `Tiskárna ${endpoint.host} vrátila HTTP ${res.status}. V Epson WebConfig (${endpoint.baseUrl}/) zapněte ePOS-Print a nastavte CORS (Access-Control-Allow-Origin) na *.`,
      };
    }
    if (!res.ok) {
      return {
        ok: false,
        message: `Tiskárna Epson (${endpoint.host}) vrátila chybu HTTP ${res.status}.`,
      };
    }

    const parsed = parseEpsonEposResponse(text);
    if (parsed.ok) {
      return {
        ok: true,
        message: `Vytištěno přímo na Epson TM-P20II (${endpoint.host}, ${params.bytes.length} B).`,
      };
    }
    return parsed;
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    if (isAbort) {
      return {
        ok: false,
        message: `Tiskárna Epson (${endpoint.host}) neodpověděla do 11 s. Zkontrolujte, že je zapnutá a ve stejné Wi-Fi síti.`,
      };
    }
    if (endpoint.protocol === 'https') {
      return {
        ok: false,
        message: `Nepodařilo se spojit s Epson (${endpoint.baseUrl}). Na tomto zařízení nejprve jednou otevřete ${endpoint.baseUrl}/ a potvrďte SSL certifikát tiskárny, a v Epson WebConfig zkontrolujte zapnutý ePOS-Print + CORS (*).`,
      };
    }
    return {
      ok: false,
      message: `Nepodařilo se spojit s Epson (${endpoint.baseUrl}). Zkontrolujte stejnou Wi-Fi síť, zapnutý ePOS-Print a CORS (*) v Epson WebConfig.`,
    };
  }
}

export function printEscPosViaRawBt(bytes: Uint8Array): { ok: boolean; message: string } {
  const b64 = bytesToBase64(bytes);
  const link = document.createElement('a');
  link.href = `rawbt:base64,${b64}`;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  window.setTimeout(() => {
    link.remove();
  }, 1500);
  return {
    ok: true,
    message: `Odesláno na pozadí do Android RawBT (${bytes.length} B).`,
  };
}

export async function checkLocalPrintBridgeHealth(
  bridgeUrl: string
): Promise<{ ok: boolean; message: string }> {
  const cleanUrl = normalizeBridgeUrl(bridgeUrl);
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 2000);
    const res = await fetch(`${cleanUrl}/health`, {
      method: 'GET',
      signal: controller.signal,
    }).finally(() => window.clearTimeout(timer));
    if (!res.ok) {
      return { ok: false, message: `Lokální můstek vrátil chybu (${res.status}).` };
    }
    return { ok: true, message: `Lokální tiskový můstek běží (${cleanUrl}).` };
  } catch {
    return {
      ok: false,
      message: `Lokální tiskový můstek na ${cleanUrl} neběží.`,
    };
  }
}

export async function printEscPosViaLocalBridge(params: {
  bridgeUrl: string;
  host: string;
  port: number;
  bytes: Uint8Array;
}): Promise<{ ok: boolean; message: string }> {
  const cleanUrl = normalizeBridgeUrl(params.bridgeUrl);
  const host = params.host.trim();
  const port = Number.isFinite(params.port) && params.port >= 1 && params.port <= 65535
    ? Math.round(params.port)
    : 9100;

  if (!host) {
    return {
      ok: false,
      message: 'Zadejte IP adresu WiFi tiskárny (např. 192.168.1.50).',
    };
  }

  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 7000);
    const res = await fetch(`${cleanUrl}/print`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        host,
        port,
        payloadBase64: bytesToBase64(params.bytes),
      }),
      signal: controller.signal,
    }).finally(() => window.clearTimeout(timer));

    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      message?: string;
      error?: string;
    };
    if (!res.ok || !data.ok) {
      return {
        ok: false,
        message:
          data.error ||
          data.message ||
          `Lokální tiskový můstek vrátil chybu (${res.status}).`,
      };
    }
    return {
      ok: true,
      message:
        data.message ||
        `Vytištěno na pozadí přes lokální můstek → ${host}:${port} (${params.bytes.length} B).`,
    };
  } catch (err) {
    const isAbort = err instanceof DOMException && err.name === 'AbortError';
    return {
      ok: false,
      message: isAbort
        ? `Lokální tiskový můstek (${cleanUrl}) neodpověděl včas.`
        : `Lokální tiskový můstek (${cleanUrl}) neběží. Stáhněte soubor trhkasa-print-bridge.mjs a spusťte jej příkazem „node trhkasa-print-bridge.mjs“.`,
    };
  }
}

export function getLocalPrintBridgeScriptContent(): string {
  return `#!/usr/bin/env node
/**
 * TrhKasa — Lokální tiskový můstek (HTTP -> RAW TCP/IP port 9100)
 * Umožňuje tichý tisk na pozadí z cloudové webové aplikace/PWA přímo na vaši lokální Wi-Fi tiskárnu.
 *
 * Spuštění (vyžaduje Node.js 18+):
 *   node trhkasa-print-bridge.mjs
 *
 * Volitelné proměnné prostředí:
 *   BRIDGE_HOST=127.0.0.1   (pro přístup jen z tohoto PC; pro sdílení v LAN použijte 0.0.0.0)
 *   BRIDGE_PORT=19100
 */
import http from 'node:http';
import net from 'node:net';

const BRIDGE_HOST = process.env.BRIDGE_HOST || '127.0.0.1';
const BRIDGE_PORT = Number(process.env.BRIDGE_PORT || 19100);
const PRINTER_TIMEOUT_MS = 6000;

function setCorsHeaders(req, res) {
  const origin = req.headers.origin || '*';
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
}

function sendJson(req, res, statusCode, body) {
  setCorsHeaders(req, res);
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function sendTcpEscPos(host, port, payload) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const socket = new net.Socket();
    socket.setTimeout(PRINTER_TIMEOUT_MS);

    socket.on('timeout', () => {
      socket.destroy();
      finish({ ok: false, error: \`Tiskárna \${host}:\${port} neodpověděla do \${PRINTER_TIMEOUT_MS / 1000} s.\` });
    });

    socket.on('error', (err) => {
      socket.destroy();
      finish({ ok: false, error: \`Chyba spojení s \${host}:\${port}: \${err.message}\` });
    });

    socket.connect(port, host, () => {
      socket.write(payload, (writeErr) => {
        if (writeErr) {
          socket.destroy();
          finish({ ok: false, error: \`Chyba zápisu: \${writeErr.message}\` });
          return;
        }
        socket.setTimeout(0);
        socket.end(() => {
          finish({ ok: true, bytesSent: payload.length });
        });
      });
    });
  });
}

const server = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') {
    setCorsHeaders(req, res);
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === 'GET' && req.url === '/health') {
    sendJson(req, res, 200, { ok: true, service: 'trhkasa-print-bridge', version: '1.0' });
    return;
  }

  if (req.method === 'POST' && req.url === '/print') {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 200_000) req.destroy();
    });
    req.on('end', async () => {
      try {
        const body = JSON.parse(raw || '{}');
        const host = typeof body.host === 'string' ? body.host.trim() : '';
        const port = Math.round(Number(body.port || 9100));
        const b64 = typeof body.payloadBase64 === 'string' ? body.payloadBase64.trim() : '';

        if (!host || !/^[a-zA-Z0-9.-]+$/.test(host)) {
          sendJson(req, res, 400, { ok: false, error: 'Neplatná IP adresa tiskárny.' });
          return;
        }
        if (!Number.isFinite(port) || port < 1 || port > 65535) {
          sendJson(req, res, 400, { ok: false, error: 'Neplatný port tiskárny.' });
          return;
        }
        const payload = Buffer.from(b64, 'base64');
        if (payload.length === 0 || payload.length > 65_536) {
          sendJson(req, res, 400, { ok: false, error: 'Neplatná tisková data.' });
          return;
        }

        const result = await sendTcpEscPos(host, port, payload);
        if (!result.ok) {
          console.error('[TrhKasa Bridge] Chyba:', result.error);
          sendJson(req, res, 502, { ok: false, error: result.error });
          return;
        }
        console.log(\`[TrhKasa Bridge] Vytištěno \${result.bytesSent} B -> \${host}:\${port}\`);
        sendJson(req, res, 200, {
          ok: true,
          bytesSent: result.bytesSent,
          message: \`Vytištěno na pozadí (\${host}:\${port} · \${result.bytesSent} B).\`,
        });
      } catch (err) {
        sendJson(req, res, 400, {
          ok: false,
          error: err instanceof Error ? err.message : 'Neplatný požadavek.',
        });
      }
    });
    return;
  }

  sendJson(req, res, 404, { ok: false, error: 'Endpoint nenalezen.' });
});

server.listen(BRIDGE_PORT, BRIDGE_HOST, () => {
  console.log(\`[TrhKasa Bridge] Lokální tiskový můstek běží na http://\${BRIDGE_HOST}:\${BRIDGE_PORT}\`);
  console.log('[TrhKasa Bridge] Připraven přeposílat ESC/POS tisk na lokální Wi-Fi tiskárny (port 9100).');
});
`;
}

export function deriveWifiPrinterState(
  customer: CustomerProfile | null,
  lastError: string | null = null
): PrinterConnectionState {
  const platformInfo = detectClientPlatform();
  const deviceCfg = getDevicePrinterConfig();

  if (!customer) {
    return {
      status: 'disconnected',
      mode: 'browser',
      deviceMode: deviceCfg.mode,
      effectiveMode: 'browser',
      platform: platformInfo.platform,
      bridgeUrl: deviceCfg.bridgeUrl,
      eposProtocol: deviceCfg.eposProtocol,
      eposDeviceId: deviceCfg.eposDeviceId,
      host: '',
      port: 9100,
      deviceName: null,
      lastError,
    };
  }

  const accountMode = customer.wifiPrinterMode || 'browser';
  const host = customer.wifiPrinterHost || '';
  const port = customer.wifiPrinterPort || 9100;
  const effectiveMode = resolveEffectivePrinterMode({
    deviceMode: deviceCfg.mode,
    configuredOnDevice: deviceCfg.configured,
    platform: platformInfo.platform,
    host,
    bridgeUrl: deviceCfg.bridgeUrl,
    accountMode,
  });

  const base = {
    mode: accountMode,
    deviceMode: deviceCfg.configured ? deviceCfg.mode : accountMode,
    effectiveMode,
    platform: platformInfo.platform,
    bridgeUrl: deviceCfg.bridgeUrl,
    eposProtocol: deviceCfg.eposProtocol,
    eposDeviceId: deviceCfg.eposDeviceId,
    host: host.trim(),
    port,
    lastError,
  };

  if (effectiveMode === 'epson_epos') {
    if (!host.trim()) {
      return {
        ...base,
        status: 'disconnected',
        deviceName: null,
        lastError: lastError ?? 'Není zadána IP adresa tiskárny Epson TM-P20II.',
      };
    }
    return {
      ...base,
      status: lastError ? 'error' : 'connected',
      deviceName: `Epson ePOS WiFi (${host.trim()} · ${customer.paperWidth} mm)`,
    };
  }

  if (effectiveMode === 'virtual') {
    return {
      ...base,
      status: 'virtual',
      deviceName: `Virtuální WiFi (${customer.paperWidth} mm)`,
    };
  }

  if (effectiveMode === 'rawbt') {
    return {
      ...base,
      status: lastError ? 'error' : 'connected',
      deviceName: `Android RawBT (${customer.paperWidth} mm)`,
    };
  }

  if (effectiveMode === 'bridge') {
    if (!host.trim()) {
      return {
        ...base,
        status: 'disconnected',
        deviceName: null,
        lastError: lastError ?? 'Není zadána IP adresa WiFi tiskárny.',
      };
    }
    return {
      ...base,
      status: lastError ? 'error' : 'connected',
      deviceName: `Lokální můstek → ${host.trim()}:${port}`,
    };
  }

  if (effectiveMode === 'tcp') {
    if (!host.trim()) {
      return {
        ...base,
        status: 'disconnected',
        deviceName: null,
        lastError: lastError ?? 'Není zadána IP adresa WiFi tiskárny.',
      };
    }
    return {
      ...base,
      status: lastError ? 'error' : 'connected',
      deviceName: `Server TCP ${host.trim()}:${port}`,
    };
  }

  // effectiveMode === 'browser' (AirPrint / Android Mopria / OS WiFi printer)
  return {
    ...base,
    status: 'connected',
    deviceName: `Systémová WiFi (${customer.paperWidth} mm)`,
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
  const showSpayd = receipt.paymentMethod === 'qr' && Boolean(receipt.spaydPayload);

  const spaydUrl =
    showSpayd && receipt.spaydPayload
      ? await QRCode.toDataURL(receipt.spaydPayload, { width: 220, margin: 1 })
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
      const isOfflineEet = !receipt.eet.fik && receipt.eet.status === 'pending_offline';
      appendRow(
        doc,
        root,
        'Režim:',
        `${receipt.eet.mode === 'regular' ? 'Běžný' : 'Zjednodušený'}${isOfflineEet ? ' (OFFLINE)' : ''}`
      );
      if (receipt.eet.fik) {
        const fikEl = doc.createElement('div');
        fikEl.className = 'mono-wrap';
        fikEl.textContent = `FIK: ${receipt.eet.fik}`;
        root.append(fikEl);
      } else {
        const offEl = doc.createElement('div');
        offEl.className = 'muted';
        offEl.textContent = 'FIK: offline — čeká na doposlání';
        root.append(offEl);
        if (receipt.eet.pkp) {
          const pkpEl = doc.createElement('div');
          pkpEl.className = 'mono-wrap';
          pkpEl.textContent = `PKP: ${receipt.eet.pkp}`;
          root.append(pkpEl);
        }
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
  const state = deriveWifiPrinterState(customer);
  const mode = state.effectiveMode;

  const markPrintedIfOnline = async () => {
    if (!receipt.isOfflinePending) {
      await apiClient.markReceiptPrinted(receipt.id).catch(() => undefined);
    }
  };

  if (mode === 'epson_epos') {
    const bytes = buildReceiptEscPos(receipt, customer, { includeCut: false });
    const res = await printEscPosViaEpsonEpos({
      host: state.host,
      port: state.port,
      protocol: state.eposProtocol,
      deviceId: state.eposDeviceId,
      bytes,
    });
    if (res.ok) {
      await markPrintedIfOnline();
      return {
        ok: true,
        printedAt: new Date().toISOString(),
        message: `Účtenka ${receipt.receiptNumber}: ${res.message}`,
      };
    }
    return res;
  }

  if (mode === 'virtual') {
    await new Promise((resolve) => window.setTimeout(resolve, 200));
    await markPrintedIfOnline();
    return {
      ok: true,
      printedAt: new Date().toISOString(),
      message: `Účtenka ${receipt.receiptNumber} odeslána do virtuální WiFi tiskárny.`,
    };
  }

  if (mode === 'rawbt') {
    const bytes = buildReceiptEscPos(receipt, customer);
    const res = printEscPosViaRawBt(bytes);
    await markPrintedIfOnline();
    return {
      ok: res.ok,
      printedAt: new Date().toISOString(),
      message: `Účtenka ${receipt.receiptNumber} odeslána na pozadí do RawBT.`,
    };
  }

  if (mode === 'bridge') {
    const bytes = buildReceiptEscPos(receipt, customer);
    const res = await printEscPosViaLocalBridge({
      bridgeUrl: state.bridgeUrl,
      host: state.host,
      port: state.port,
      bytes,
    });
    if (res.ok) {
      await markPrintedIfOnline();
      return {
        ok: true,
        printedAt: new Date().toISOString(),
        message: `Účtenka ${receipt.receiptNumber}: ${res.message}`,
      };
    }
    return res;
  }

  if (mode === 'tcp') {
    if (receipt.isOfflinePending) {
      return {
        ok: false,
        message:
          'Vzdálený serverový TCP tisk vyžaduje internet. Pro tisk v offline režimu použijte přímý WiFi tisk Epson ePOS, lokální můstek, RawBT nebo AirPrint.',
      };
    }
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
    await markPrintedIfOnline();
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
  const state = deriveWifiPrinterState(params.customer);
  const mode = state.effectiveMode;

  if (mode === 'epson_epos') {
    const bytes = buildDailyReportEscPos(params, { includeCut: false });
    return printEscPosViaEpsonEpos({
      host: state.host,
      port: state.port,
      protocol: state.eposProtocol,
      deviceId: state.eposDeviceId,
      bytes,
    });
  }

  if (mode === 'virtual') {
    await new Promise((resolve) => window.setTimeout(resolve, 200));
    return { ok: true, message: 'Denní uzávěrka odeslána do virtuální WiFi tiskárny.' };
  }

  if (mode === 'rawbt') {
    const bytes = buildDailyReportEscPos(params);
    return printEscPosViaRawBt(bytes);
  }

  if (mode === 'bridge') {
    const bytes = buildDailyReportEscPos(params);
    return printEscPosViaLocalBridge({
      bridgeUrl: state.bridgeUrl,
      host: state.host,
      port: state.port,
      bytes,
    });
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
  override?: {
    deviceMode?: DeviceWifiPrinterMode;
    host?: string;
    port?: number;
    bridgeUrl?: string;
    eposProtocol?: EpsonEposProtocol;
    eposDeviceId?: string;
    paperWidth?: 58 | 80;
  }
): Promise<{ ok: boolean; message: string }> {
  const platformInfo = detectClientPlatform();
  const deviceCfg = getDevicePrinterConfig();
  const host = override?.host ?? customer.wifiPrinterHost ?? '';
  const port = override?.port ?? customer.wifiPrinterPort ?? 9100;
  const bridgeUrl = normalizeBridgeUrl(override?.bridgeUrl ?? deviceCfg.bridgeUrl);
  const eposProtocol = override?.eposProtocol ?? deviceCfg.eposProtocol;
  const eposDeviceId = normalizeEposDeviceId(override?.eposDeviceId ?? deviceCfg.eposDeviceId);
  const effectiveCustomer: CustomerProfile = override?.paperWidth
    ? { ...customer, paperWidth: override.paperWidth }
    : customer;
  const requestedMode = override?.deviceMode ?? deviceCfg.mode;
  const effectiveMode = resolveEffectivePrinterMode({
    deviceMode: requestedMode,
    configuredOnDevice: true,
    platform: platformInfo.platform,
    host,
    bridgeUrl,
    accountMode: customer.wifiPrinterMode || 'browser',
  });

  if (effectiveMode === 'epson_epos') {
    const endpoint = resolveEpsonEposEndpoint({
      host,
      port,
      protocol: eposProtocol,
      deviceId: eposDeviceId,
    });
    const bytes = buildTestSlipEscPos(
      effectiveCustomer,
      endpoint.host,
      endpoint.port === 443 || endpoint.port === 80 ? 0 : endpoint.port,
      'Epson ePOS WiFi (TM-P20II)',
      { includeCut: false }
    );
    return printEscPosViaEpsonEpos({
      host,
      port,
      protocol: eposProtocol,
      deviceId: eposDeviceId,
      bytes,
    });
  }

  if (effectiveMode === 'virtual') {
    await new Promise((resolve) => window.setTimeout(resolve, 200));
    return { ok: true, message: 'Zkušební lístek odeslán do virtuální WiFi tiskárny.' };
  }

  if (effectiveMode === 'rawbt') {
    const bytes = buildTestSlipEscPos(effectiveCustomer, host, port, 'Android RawBT');
    return printEscPosViaRawBt(bytes);
  }

  if (effectiveMode === 'bridge') {
    const bytes = buildTestSlipEscPos(effectiveCustomer, host, port, 'Lokalni mustek');
    return printEscPosViaLocalBridge({
      bridgeUrl,
      host,
      port,
      bytes,
    });
  }

  if (effectiveMode === 'tcp') {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return {
        ok: false,
        message:
          'Vzdálený serverový TCP tisk vyžaduje internet. Pro test a tisk přes lokální WiFi bez internetu přepněte režim na Epson ePOS (TM-P20II), lokální můstek, RawBT nebo AirPrint.',
      };
    }
    try {
      const res = await apiClient.testWifiPrinterTcp({ host, port });
      return { ok: true, message: res.message };
    } catch (err) {
      return {
        ok: false,
        message: localizeErrorMessage(err, 'Test spojení se síťovou WiFi tiskárnou selhal.'),
      };
    }
  }

  try {
    await printTestSlipViaBrowserWifi(effectiveCustomer);
    return { ok: true, message: 'Zkušební lístek odeslán na systémovou WiFi tiskárnu.' };
  } catch (err) {
    return {
      ok: false,
      message: localizeErrorMessage(err, 'Zkušební tisk přes systémovou WiFi tiskárnu selhal.'),
    };
  }
}
