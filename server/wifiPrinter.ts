import net from 'node:net';
import type { CustomerProfile, DiacriticsMode, ReceiptDetail } from '../src/types.ts';

const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;
const WIFI_PRINT_TIMEOUT_MS = 6000;
const MAX_PRINT_PAYLOAD_BYTES = 65_536;

function isPrivateLanIpv4(host: string): boolean {
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  const m = host.match(/^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (m) {
    const second = Number(m[1]);
    return second >= 16 && second <= 31;
  }
  return false;
}

export interface WifiPrintResult {
  ok: boolean;
  bytesSent: number;
  message: string;
}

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
  '–': 0x2d,
  '—': 0x2d,
  '×': 0x78,
  '·': 0x20,
  '…': 0x2e,
};

function stripDiacritics(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[–—]/g, '-')
    .replace(/×/g, 'x')
    .replace(/·/g, ' ')
    .replace(/…/g, '...');
}

function encodeTextBytes(text: string, mode: DiacriticsMode): number[] {
  if (mode === 'utf8') {
    return Array.from(Buffer.from(text, 'utf8'));
  }
  if (mode === 'ascii') {
    const clean = stripDiacritics(text);
    const out: number[] = [];
    for (let i = 0; i < clean.length; i++) {
      const code = clean.charCodeAt(i);
      out.push(code >= 32 && code <= 126 ? code : 0x3f);
    }
    return out;
  }
  const out: number[] = [];
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    if (code >= 32 && code <= 126) {
      out.push(code);
    } else if (CP852_MAP[ch] !== undefined) {
      out.push(CP852_MAP[ch]);
    } else {
      const fallback = stripDiacritics(ch);
      const fbCode = fallback.charCodeAt(0);
      out.push(fbCode >= 32 && fbCode <= 126 ? fbCode : 0x3f);
    }
  }
  return out;
}

function formatDateTimeCs(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatAddress(c: CustomerProfile): string {
  const line1 = [c.street, c.houseNumber].filter(Boolean).join(' ').trim();
  const line2 = [c.postalCode, c.city].filter(Boolean).join(' ').trim();
  return [line1, line2].filter(Boolean).join(', ');
}

function paymentLabel(method: string): string {
  if (method === 'qr') return 'QR Platba';
  if (method === 'card') return 'Karta';
  return 'Hotove';
}

function buildQrEscPosCommands(payload: string, moduleSize = 5): number[] {
  const data = Array.from(Buffer.from(payload, 'utf8'));
  const storeLen = data.length + 3;
  const pL = storeLen & 0xff;
  const pH = (storeLen >> 8) & 0xff;
  return [
    ESC, 0x61, 0x01,
    GS, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00,
    GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, Math.max(3, Math.min(8, moduleSize)),
    GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x31,
    GS, 0x28, 0x6b, pL, pH, 0x31, 0x50, 0x30,
    ...data,
    GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30,
    LF,
  ];
}

export function buildServerReceiptEscPos(receipt: ReceiptDetail, customer: CustomerProfile): Buffer {
  const cols = customer.paperWidth === 80 ? 48 : 32;
  const mode = customer.diacriticsMode;
  const bytes: number[] = [];

  const push = (...arr: number[]) => bytes.push(...arr);
  const line = (text: string) => {
    push(...encodeTextBytes(text, mode), LF);
  };
  const sep = (ch = '-') => line(ch.repeat(cols));
  const align = (a: 0 | 1 | 2) => push(ESC, 0x61, a);
  const bold = (on: boolean) => push(ESC, 0x45, on ? 1 : 0);
  const doubleSize = (on: boolean) => push(GS, 0x21, on ? 0x11 : 0x00);
  const lr = (left: string, right: string) => {
    const cleanLeft = mode === 'ascii' ? stripDiacritics(left) : left;
    const cleanRight = mode === 'ascii' ? stripDiacritics(right) : right;
    const space = cols - cleanLeft.length - cleanRight.length;
    if (space >= 1) {
      line(`${cleanLeft}${' '.repeat(space)}${cleanRight}`);
    } else {
      const cut = Math.max(1, cols - cleanRight.length - 1);
      line(`${cleanLeft.slice(0, cut)} ${cleanRight}`);
    }
  };

  push(ESC, 0x40);
  if (mode === 'cp852') push(ESC, 0x74, 0x12);

  align(1);
  bold(true);
  doubleSize(true);
  line(customer.stallName || 'TrhKasa');
  doubleSize(false);
  bold(false);
  if (customer.ownerName) line(customer.ownerName);
  const addr = formatAddress(customer);
  if (addr) line(addr);
  line(`IC: ${customer.ico || '-'}${customer.dic ? `  DIC: ${customer.dic}` : ''}`);
  if (!receipt.isVatPayerSnapshot) line('Neplatce DPH');
  sep('=');

  align(0);
  if (receipt.isStorno) {
    align(1);
    bold(true);
    line(`*** STORNO ${receipt.stornoOfReceiptNumber ?? ''} ***`);
    bold(false);
    align(0);
  }
  lr('Doklad:', receipt.receiptNumber);
  if (receipt.variableSymbol) lr('Var. symbol:', receipt.variableSymbol);
  lr('Datum:', formatDateTimeCs(receipt.createdAt));
  if (receipt.registerName) lr('Pokladna:', receipt.registerName);
  lr('Provoz./Pokl:', `${receipt.idProvoz}/${receipt.idPokl}`);
  lr('Platba:', paymentLabel(receipt.paymentMethod));
  sep('-');

  for (const item of receipt.items) {
    line(item.name);
    if (item.unitPrice === null) {
      lr(`  ${item.quantity} ks (sumarni)`, '-');
    } else {
      const total = (item.unitPrice * item.quantity).toFixed(2);
      lr(`  ${item.quantity}x ${item.unitPrice.toFixed(0)} Kc (${item.vatRate}%)`, `${total} Kc`);
    }
  }
  sep('-');

  bold(true);
  lr(
    'CELKEM:',
    receipt.totalAmount === null ? 'Sumarni' : `${receipt.totalAmount.toFixed(2)} Kc`
  );
  bold(false);

  if (receipt.paymentMethod === 'cash' && receipt.cashReceived !== undefined) {
    lr('Prijato:', `${receipt.cashReceived.toFixed(2)} Kc`);
    lr('Vraceno:', `${(receipt.cashChange ?? 0).toFixed(2)} Kc`);
  }

  if (receipt.isVatPayerSnapshot && receipt.vatBreakdown.length > 0) {
    sep('-');
    line('DPH    Zaklad       Dan');
    for (const row of receipt.vatBreakdown) {
      lr(`${row.rate}%  ${row.base.toFixed(2)}`, `${row.vat.toFixed(2)} Kc`);
    }
  }

  if (receipt.eet.requested) {
    sep('-');
    align(1);
    bold(true);
    line(`EET (${receipt.eet.environment === 'production' ? 'OSTRE' : 'PLAYGROUND'})`);
    bold(false);
    align(0);
    if (receipt.eet.fik) {
      line(`POK: ${receipt.eet.fik}`);
    } else {
      line('POK: nepridelen (offline)');
    }
    if (receipt.eet.bkp) {
      line(`BKP: ${receipt.eet.bkp}`);
    }
  }

  if (receipt.paymentMethod === 'qr' && receipt.spaydPayload) {
    sep('-');
    const qrSize = customer.paperWidth === 80 ? 6 : 5;
    align(1);
    line('QR Platba (SPAYD)');
    if (receipt.variableSymbol) line(`VS: ${receipt.variableSymbol}`);
    push(...buildQrEscPosCommands(receipt.spaydPayload, qrSize));
  }

  if (customer.receiptFooter) {
    align(1);
    line(customer.receiptFooter);
  }
  push(LF, LF, LF, GS, 0x56, 0x42, 0x00);
  return Buffer.from(bytes);
}

export function buildServerTestSlipEscPos(customer: CustomerProfile): Buffer {
  const cols = customer.paperWidth === 80 ? 48 : 32;
  const mode = customer.diacriticsMode;
  const bytes: number[] = [];
  const push = (...arr: number[]) => bytes.push(...arr);
  const line = (text: string) => push(...encodeTextBytes(text, mode), LF);

  push(ESC, 0x40);
  if (mode === 'cp852') push(ESC, 0x74, 0x12);
  push(ESC, 0x61, 0x01, ESC, 0x45, 0x01);
  line('TRHKASA - WIFI TEST TISKU');
  push(ESC, 0x45, 0x00);
  line('='.repeat(cols));
  line(customer.stallName || 'Provozovna');
  line(`Tiskarna: ${customer.wifiPrinterHost}:${customer.wifiPrinterPort}`);
  line(`Sirka papiru: ${customer.paperWidth} mm`);
  line(`Cas: ${formatDateTimeCs(new Date().toISOString())}`);
  line('='.repeat(cols));
  push(...buildQrEscPosCommands(`TRHKASA|WIFI-TEST|${Date.now()}`, 5));
  line('WiFi tiskarna je pripravena.');
  push(LF, LF, LF, GS, 0x56, 0x42, 0x00);
  return Buffer.from(bytes);
}

/**
 * Validates a WiFi printer host/port target:
 * - Allows standard LAN/WiFi IPv4 addresses (e.g. 192.168.x.x, 10.x.x.x) or DNS hostnames.
 * - Blocks loopback and cloud metadata endpoints to prevent local-host or metadata probing.
 */
export function validateWifiPrinterTarget(
  rawHost: string,
  rawPort: number
): { host?: string; port?: number; error?: string } {
  const host = rawHost.trim().toLowerCase();
  if (!host || host.length > 253) {
    return { error: 'Zadejte IP adresu nebo název WiFi tiskárny (např. 192.168.1.100).' };
  }
  if (!/^[a-z0-9.-]+$/.test(host)) {
    return { error: 'IP adresa nebo název WiFi tiskárny obsahuje nepovolené znaky.' };
  }

  // Block loopback and cloud link-local metadata endpoints
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.startsWith('127.') ||
    host.startsWith('169.254.') ||
    host === 'metadata.google.internal' ||
    host.endsWith('.metadata.google.internal')
  ) {
    return {
      error: 'Zadaná adresa tiskárny není povolena (nelze použít localhost ani systémovou metadata adresu).',
    };
  }

  const port = Math.round(Number(rawPort));
  if (!Number.isFinite(port) || port < 1 || port > 65535) {
    return { error: 'Port WiFi tiskárny musí být číslo od 1 do 65535 (obvykle 9100).' };
  }

  return { host, port };
}

export async function sendEscPosToWifiPrinter(params: {
  host: string;
  port: number;
  payload: Buffer;
}): Promise<WifiPrintResult> {
  const check = validateWifiPrinterTarget(params.host, params.port);
  if (check.error || !check.host || !check.port) {
    return { ok: false, bytesSent: 0, message: check.error || 'Neplatná adresa WiFi tiskárny.' };
  }
  if (params.payload.length === 0 || params.payload.length > MAX_PRINT_PAYLOAD_BYTES) {
    return { ok: false, bytesSent: 0, message: 'Neplatná velikost tiskových dat.' };
  }

  const targetHost = check.host;
  const targetPort = check.port;

  return new Promise<WifiPrintResult>((resolve) => {
    let settled = false;
    let connected = false;
    const finish = (result: WifiPrintResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const socket = new net.Socket();
    socket.setTimeout(WIFI_PRINT_TIMEOUT_MS);

    socket.on('timeout', () => {
      socket.destroy();
      const timeoutSec = Math.round(WIFI_PRINT_TIMEOUT_MS / 1000);
      const message =
        !connected && isPrivateLanIpv4(targetHost)
          ? `Server se nedokázal připojit k lokální IP ${targetHost}:${targetPort} do ${timeoutSec} s (cloudový server nevidí do vaší místní Wi-Fi). Použijte v nastavení tiskárny „Automaticky podle zařízení“ — na PC přes Lokální tiskový můstek nebo na Androidu přes RawBT.`
          : `WiFi tiskárna (${targetHost}:${targetPort}) neodpověděla do ${timeoutSec} s. Zkontrolujte IP adresu, zapnutí tiskárny nebo přepněte režim tisku.`;
      finish({
        ok: false,
        bytesSent: 0,
        message,
      });
    });

    socket.on('error', (err) => {
      socket.destroy();
      const code = (err as NodeJS.ErrnoException).code;
      const detail =
        code === 'ECONNREFUSED'
          ? 'spojení bylo odmítnuto (ověřte port 9100)'
          : code === 'EHOSTUNREACH' || code === 'ENETUNREACH'
            ? 'tiskárna není z tohoto serveru síťově dostupná'
            : code === 'ENOTFOUND'
              ? 'název tiskárny nelze přeložit (DNS)'
              : err.message;
      finish({
        ok: false,
        bytesSent: 0,
        message: `Nepodařilo se odeslat tisk na WiFi tiskárnu (${targetHost}:${targetPort}): ${detail}.`,
      });
    });

    socket.connect(targetPort, targetHost, () => {
      connected = true;
      socket.write(params.payload, (writeErr) => {
        if (writeErr) {
          socket.destroy();
          finish({
            ok: false,
            bytesSent: 0,
            message: `Chyba při přenosu dat do WiFi tiskárny: ${writeErr.message}`,
          });
          return;
        }
        socket.setTimeout(0);
        socket.end(() => {
          finish({
            ok: true,
            bytesSent: params.payload.length,
            message: `Odesláno na WiFi tiskárnu (${targetHost}:${targetPort} · ${params.payload.length} B).`,
          });
        });
      });
    });
  });
}
