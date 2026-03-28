import { useEffect, useRef, useState } from 'react';
import Layout from '../components/Layout';
import QRCodeDisplay from '../components/QRCode';
import ErrorBanner from '../components/ErrorBanner';

interface ConnectWhatsAppProps {
  onConnected: () => void;
  alreadyConnected: boolean;
  error: string | null;
  onError: (error: string | null) => void;
}

export default function ConnectWhatsApp({
  onConnected,
  alreadyConnected,
  error,
  onError,
}: ConnectWhatsAppProps) {
  const [qrData, setQrData] = useState<string | null>(null);
  const [status, setStatus] = useState<'connecting' | 'waiting' | 'connected'>(
    'connecting',
  );
  const wsRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    if (alreadyConnected) {
      setStatus('connected');
      return;
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(
      `${protocol}//${window.location.host}/api/whatsapp/qr`,
    );
    wsRef.current = ws;

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'qr') {
          setQrData(msg.data);
          setStatus('waiting');
          onError(null);
        } else if (msg.type === 'connected') {
          setStatus('connected');
          setTimeout(() => onConnected(), 800);
        } else if (msg.type === 'error') {
          onError(msg.message || 'WhatsApp connection failed');
        }
      } catch {
        // Ignore parse errors
      }
    };

    ws.onerror = () => {
      onError('WebSocket connection failed — is Synth Claw running?');
    };

    ws.onclose = () => {
      if (status !== 'connected') {
        setTimeout(() => {
          if (wsRef.current === ws) {
            onError('Connection lost. Refresh the page to try again.');
          }
        }, 2000);
      }
    };

    return () => {
      ws.close();
      wsRef.current = null;
    };
  }, [alreadyConnected]); // eslint-disable-line react-hooks/exhaustive-deps

  if (status === 'connected') {
    return (
      <Layout step={3}>
        <div className="screen-enter screen-active" style={{ textAlign: 'center' }}>
          <div
            style={{
              color: 'var(--success)',
              fontSize: 40,
              lineHeight: 1,
              marginBottom: 12,
            }}
          >
            ✓
          </div>
          <p style={{ fontSize: 18, fontWeight: 600, color: 'var(--success)' }}>
            Connected!
          </p>
        </div>
      </Layout>
    );
  }

  return (
    <Layout step={3}>
      <div className="screen-enter screen-active">
        <h1 style={{ fontSize: 28, fontWeight: 700, marginBottom: 8 }}>
          Connect WhatsApp
        </h1>
        <p style={{ fontSize: 15, color: 'var(--text-secondary)', marginBottom: 32 }}>
          Scan the QR code with your WhatsApp app.
        </p>

        {error && <ErrorBanner message={error} onDismiss={() => onError(null)} />}

        {qrData ? (
          <>
            <QRCodeDisplay data={qrData} />
            <p
              className="status-pulse"
              style={{
                fontFamily: 'Geist Mono, monospace',
                fontSize: 13,
                color: 'var(--text-secondary)',
                textAlign: 'center',
                marginTop: 16,
              }}
            >
              Waiting for scan...
            </p>
          </>
        ) : (
          <p
            style={{
              fontFamily: 'Geist Mono, monospace',
              color: 'var(--text-secondary)',
              textAlign: 'center',
            }}
          >
            Generating QR code...
          </p>
        )}
      </div>
    </Layout>
  );
}
