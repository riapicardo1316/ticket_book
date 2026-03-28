import { QRCodeSVG } from 'qrcode.react';

interface QRCodeDisplayProps {
  data: string;
}

export default function QRCodeDisplay({ data }: QRCodeDisplayProps) {
  return (
    <div style={{ display: 'flex', justifyContent: 'center' }}>
      <div
        style={{
          background: 'var(--bg)',
          border: '1px solid var(--border)',
          borderRadius: 4,
          padding: 16,
          display: 'inline-block',
        }}
      >
        <QRCodeSVG
          value={data}
          size={260}
          bgColor="#FFFFFF"
          fgColor="#0A0A0A"
          level="M"
        />
      </div>
    </div>
  );
}
