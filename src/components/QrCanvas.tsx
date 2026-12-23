import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

interface QrCanvasProps {
  value: string;
  size?: number;
  label?: string;
}

export function QrCanvas({ value, size = 144, label }: QrCanvasProps) {
  const [dataUrl, setDataUrl] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(value, {
      width: size * 2,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#0f172a',
        light: '#ffffff',
      },
    })
      .then((url) => {
        if (!cancelled) setDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setDataUrl(null);
      });

    return () => {
      cancelled = true;
    };
  }, [value, size]);

  if (!dataUrl) {
    return (
      <div
        style={{ width: size, height: size }}
        className="mx-auto flex items-center justify-center border border-slate-200 bg-slate-50 text-xs text-slate-400"
      >
        QR…
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center">
      <img
        src={dataUrl}
        alt={label || 'QR kód účtenky'}
        width={size}
        height={size}
        className="block rounded bg-white p-1"
      />
    </div>
  );
}
