import type {
  CustomerProfile,
  DiacriticsMode,
  PrinterConnectionState,
  ReceiptDetail,
} from '../types';
import {
  formatCzechAddress,
  formatDateTimeCs,
  paymentMethodLabel,
  stripCzechDiacritics,
} from './format';
import { localizeErrorMessage } from './validation';

const KNOWN_PRINTER_SERVICES = [
  '000018f0-0000-1000-8000-00805f9b34fb',
  '49535343-fe7d-4ae5-8fa9-9fafd205e455',
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
  '0000ff00-0000-1000-8000-00805f9b34fb',
  '0000ffe0-0000-1000-8000-00805f9b34fb',
  '0000ae30-0000-1000-8000-00805f9b34fb',
  '0000fee7-0000-1000-8000-00805f9b34fb',
];

interface MinimalBluetoothCharacteristic {
  uuid: string;
  properties: {
    write: boolean;
    writeWithoutResponse: boolean;
  };
  writeValue(value: BufferSource): Promise<void>;
  writeValueWithoutResponse?(value: BufferSource): Promise<void>;
}

interface MinimalBluetoothService {
  uuid: string;
  getCharacteristics(): Promise<MinimalBluetoothCharacteristic[]>;
}

interface MinimalBluetoothGatt {
  connected: boolean;
  connect(): Promise<MinimalBluetoothGatt>;
  disconnect(): void;
  getPrimaryServices(): Promise<MinimalBluetoothService[]>;
}

interface MinimalBluetoothDevice {
  id: string;
  name?: string;
  gatt?: MinimalBluetoothGatt;
  addEventListener(type: string, listener: () => void): void;
}

interface MinimalNavigatorBluetooth {
  requestDevice(options: {
    acceptAllDevices?: boolean;
    optionalServices?: string[];
  }): Promise<MinimalBluetoothDevice>;
}

function getBluetoothApi(): MinimalNavigatorBluetooth | null {
  const nav = navigator as Navigator & { bluetooth?: MinimalNavigatorBluetooth };
  return nav.bluetooth ?? null;
}

export function isWebBluetoothSupported(): boolean {
  return typeof navigator !== 'undefined' && Boolean(getBluetoothApi());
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
  b.row('Datum:', formatDateTimeCs(receipt.createdAt));
  b.row('Pokladna:', receipt.registerName || receipt.idPokl);
  b.row('Provozovna / Pokl:', `${receipt.idProvoz} / ${receipt.idPokl}`);
  b.row('Platba:', paymentMethodLabel(receipt.paymentMethod));
  b.divider('-');

  for (const item of receipt.items) {
    b.line(item.name);
    if (item.unitPrice === null) {
      b.row(`  ${item.quantity} ks (sumarni)`, '—');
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
      if (receipt.eet.pkp) {
        b.line('PKP:');
        b.line(receipt.eet.pkp.slice(0, 32));
        b.line(receipt.eet.pkp.slice(32, 64));
      }
    }
    if (receipt.eet.bkp) {
      b.line('BKP:');
      b.line(receipt.eet.bkp);
    }
  }

  b.divider('-');
  if (customer.receiptQrMode === 'spayd' && receipt.spaydPayload) {
    b.align('center').line('QR PLATBA');
    b.qrCode(receipt.spaydPayload, 5);
  } else if (customer.receiptQrMode === 'both') {
    b.align('center').line('OVEROVACI QR KOD');
    b.qrCode(receipt.qrPayload, 4);
    if (receipt.spaydPayload) {
      b.align('center').line('QR PLATBA');
      b.qrCode(receipt.spaydPayload, 4);
    }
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

export function buildTestPrintEscPos(customer: CustomerProfile): Uint8Array {
  const b = new EscPosBuilder(customer.paperWidth, customer.diacriticsMode);
  b.init()
    .align('center')
    .bold(true)
    .doubleHeight(true)
    .line('TRHKASA - TEST TISKU')
    .doubleHeight(false)
    .bold(false)
    .divider('=')
    .align('left')
    .row('Provozovna:', customer.stallName)
    .row('Sirka papiru:', `${customer.paperWidth} mm`)
    .row('Kodovani:', customer.diacriticsMode.toUpperCase())
    .row('Cas:', formatDateTimeCs(new Date().toISOString()))
    .divider('-')
    .align('center')
    .line('Test QR kodu:')
    .qrCode(`TRHKASA|TEST|${customer.ico}|${Date.now()}`, 5)
    .line('Tiskarna je pripravena k prodeji.')
    .feed(4)
    .cut();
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
    .row('Hotove:', `${params.cashTotal.toFixed(2)} Kc`)
    .row('QR Platba:', `${params.qrTotal.toFixed(2)} Kc`)
    .row('Karta:', `${params.cardTotal.toFixed(2)} Kc`)
    .divider('-')
    .bold(true)
    .doubleHeight(true)
    .row('CELKEM TRZBA:', `${params.totalNet.toFixed(2)} Kc`)
    .doubleHeight(false)
    .bold(false)
    .feed(4)
    .cut();
  return b.build();
}

class BluetoothThermalPrinterManager {
  private device: MinimalBluetoothDevice | null = null;
  private characteristic: MinimalBluetoothCharacteristic | null = null;
  private virtualMode = false;
  private listeners = new Set<(state: PrinterConnectionState) => void>();
  private state: PrinterConnectionState = {
    status: 'disconnected',
    deviceName: null,
    deviceId: null,
    characteristicUuid: null,
    lastError: null,
    supported: isWebBluetoothSupported(),
  };

  subscribe(listener: (state: PrinterConnectionState) => void): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getState(): PrinterConnectionState {
    return this.state;
  }

  private emit(partial: Partial<PrinterConnectionState>): void {
    this.state = { ...this.state, ...partial };
    this.listeners.forEach((fn) => fn(this.state));
  }

  enableVirtualPrinter(): void {
    this.disconnectHardware();
    this.virtualMode = true;
    this.emit({
      status: 'virtual',
      deviceName: 'Virtuální 58mm BT tiskárna',
      deviceId: 'virtual-escpos-01',
      characteristicUuid: '00002af1-virtual',
      lastError: null,
    });
  }

  async connect(): Promise<boolean> {
    const bt = getBluetoothApi();
    if (!bt) {
      this.emit({
        status: 'error',
        lastError:
          'Tento prohlížeč nepodporuje Web Bluetooth (použijte Chrome na Androidu nebo zapněte Virtuální tiskárnu / tisk přes prohlížeč).',
      });
      return false;
    }

    this.virtualMode = false;
    this.emit({ status: 'connecting', lastError: null });

    try {
      const device = await bt.requestDevice({
        acceptAllDevices: true,
        optionalServices: KNOWN_PRINTER_SERVICES,
      });

      if (!device.gatt) {
        throw new Error('Vybrané zařízení nepodporuje GATT (BLE) tisk.');
      }

      device.addEventListener('gattserverdisconnected', () => {
        if (!this.virtualMode) {
          this.characteristic = null;
          this.emit({
            status: 'disconnected',
            characteristicUuid: null,
            lastError: 'Bluetooth spojení s tiskárnou bylo přerušeno.',
          });
        }
      });

      const server = await device.gatt.connect();
      const services = await server.getPrimaryServices();

      let writableChar: MinimalBluetoothCharacteristic | null = null;
      for (const service of services) {
        try {
          const chars = await service.getCharacteristics();
          for (const c of chars) {
            if (c.properties.writeWithoutResponse || c.properties.write) {
              writableChar = c;
              break;
            }
          }
          if (writableChar) break;
        } catch {
          // Skip unreadable services
        }
      }

      if (!writableChar) {
        device.gatt.disconnect();
        throw new Error(
          'Tiskárna byla spárována, ale nebyla nalezena zapisovatelná BLE charakteristika pro ESC/POS.'
        );
      }

      this.device = device;
      this.characteristic = writableChar;

      this.emit({
        status: 'connected',
        deviceName: device.name || 'Bluetooth tiskárna',
        deviceId: device.id,
        characteristicUuid: writableChar.uuid,
        lastError: null,
      });
      return true;
    } catch (err) {
      const msg =
        err instanceof Error && err.name === 'NotFoundError'
          ? 'Výběr Bluetooth zařízení byl zrušen.'
          : localizeErrorMessage(err, 'Nepodařilo se připojit k tiskárně.');

      this.emit({ status: 'disconnected', lastError: msg });
      return false;
    }
  }

  private disconnectHardware(): void {
    try {
      if (this.device?.gatt?.connected) {
        this.device.gatt.disconnect();
      }
    } catch {
      // Ignore
    }
    this.device = null;
    this.characteristic = null;
  }

  disconnect(): void {
    this.virtualMode = false;
    this.disconnectHardware();
    this.emit({
      status: 'disconnected',
      deviceName: null,
      deviceId: null,
      characteristicUuid: null,
      lastError: null,
    });
  }

  async printRawBytes(bytes: Uint8Array): Promise<{ ok: boolean; bytesSent: number; message: string }> {
    if (this.virtualMode) {
      await new Promise((resolve) => window.setTimeout(resolve, 220));
      return {
        ok: true,
        bytesSent: bytes.length,
        message: `Odesláno ${bytes.length} B (ESC/POS + QR) do virtuální tiskárny.`,
      };
    }

    if (!this.characteristic || !this.device?.gatt?.connected) {
      return { ok: false, bytesSent: 0, message: 'Bluetooth tiskárna není připojena.' };
    }

    try {
      const CHUNK_SIZE = 100;
      for (let offset = 0; offset < bytes.length; offset += CHUNK_SIZE) {
        const chunk = bytes.slice(offset, offset + CHUNK_SIZE);
        if (
          this.characteristic.properties.writeWithoutResponse &&
          this.characteristic.writeValueWithoutResponse
        ) {
          await this.characteristic.writeValueWithoutResponse(chunk);
        } else {
          await this.characteristic.writeValue(chunk);
        }
        await new Promise((resolve) => window.setTimeout(resolve, 18));
      }
      return {
        ok: true,
        bytesSent: bytes.length,
        message: `Účtenka vytištěna (${bytes.length} B odesláno přes Bluetooth).`,
      };
    } catch (err) {
      const msg = localizeErrorMessage(err, 'Chyba při odesílání dat do tiskárny.');
      this.emit({ lastError: msg });
      return { ok: false, bytesSent: 0, message: msg };
    }
  }
}

export const bluetoothPrinter = new BluetoothThermalPrinterManager();
