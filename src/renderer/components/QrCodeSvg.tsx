import React, { useMemo } from 'react';
import { generateQrMatrix } from '../../shared/qrCode';

interface QrCodeSvgProps {
  value: string;
  size?: number;
  className?: string;
}

export default function QrCodeSvg({ value, size = 148, className = '' }: QrCodeSvgProps) {
  const matrix = useMemo(() => {
    if (!value) return null;
    try {
      return generateQrMatrix(value);
    } catch {
      return null;
    }
  }, [value]);

  if (!matrix) return null;

  const n = matrix.length;
  const quiet = 2;
  const total = n + quiet * 2;

  const rects: React.ReactNode[] = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r][c]) {
        rects.push(<rect key={`${r}-${c}`} x={c + quiet} y={r + quiet} width={1} height={1} />);
      }
    }
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${total} ${total}`}
      shapeRendering="crispEdges"
      className={`rounded-xl bg-white p-1.5 shadow-sm ${className}`}
      role="img"
      aria-label="ArchiveTune Connect Pairing QR Code"
    >
      <rect width={total} height={total} fill="#ffffff" />
      <g fill="#000000">{rects}</g>
    </svg>
  );
}
