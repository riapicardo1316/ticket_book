/**
 * Device Node Control
 *
 * Registry for paired devices with WebSocket communication.
 * Devices advertise capabilities (camera, screen, shell, location, clipboard).
 */

import { WebSocket, WebSocketServer } from 'ws';
import type { Server } from 'http';

interface Device {
  id: string;
  name: string;
  userId: string;
  capabilities: string[];
  pairedAt: string;
  ws: WebSocket | null;
}

interface DeviceCommand {
  command: string;
  args?: Record<string, unknown>;
}

const devices = new Map<string, Device>();
let deviceWss: WebSocketServer | null = null;

// Admin-controlled allowlist of commands
const ALLOWED_COMMANDS = new Set([
  'screenshot',
  'clipboard_read',
  'clipboard_write',
  'notification',
  'location',
  'open_url',
]);

/**
 * Initialize the device WebSocket server.
 */
export function initDeviceServer(server: Server): void {
  deviceWss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url!, `http://${request.headers.host}`);
    if (url.pathname === '/api/devices/ws') {
      const deviceId = url.searchParams.get('deviceId');
      if (!deviceId || !devices.has(deviceId)) {
        socket.destroy();
        return;
      }

      deviceWss!.handleUpgrade(request, socket, head, (ws) => {
        const device = devices.get(deviceId)!;
        device.ws = ws;

        ws.on('close', () => {
          device.ws = null;
        });

        ws.send(JSON.stringify({ type: 'connected', deviceId }));
      });
    }
  });
}

/**
 * Pair a new device.
 */
export function pairDevice(
  userId: string,
  name: string,
  capabilities: string[],
): { deviceId: string } {
  const deviceId = `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  devices.set(deviceId, {
    id: deviceId,
    name,
    userId,
    capabilities,
    pairedAt: new Date().toISOString(),
    ws: null,
  });
  return { deviceId };
}

/**
 * Unpair a device.
 */
export function unpairDevice(deviceId: string): boolean {
  const device = devices.get(deviceId);
  if (!device) return false;
  device.ws?.close();
  devices.delete(deviceId);
  return true;
}

/**
 * Invoke a command on a device.
 */
export async function invokeDeviceCommand(
  deviceId: string,
  command: string,
  args?: Record<string, unknown>,
): Promise<{ success: boolean; result?: unknown; error?: string }> {
  if (!ALLOWED_COMMANDS.has(command)) {
    return { success: false, error: `Command "${command}" not in allowlist` };
  }

  const device = devices.get(deviceId);
  if (!device) return { success: false, error: 'Device not found' };
  if (!device.ws || device.ws.readyState !== WebSocket.OPEN) {
    return { success: false, error: 'Device not connected' };
  }

  return new Promise((resolve) => {
    const requestId = `req-${Date.now()}`;
    const timeout = setTimeout(() => {
      resolve({ success: false, error: 'Device command timeout (30s)' });
    }, 30_000);

    const handler = (data: any) => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.requestId === requestId) {
          clearTimeout(timeout);
          device.ws!.off('message', handler);
          resolve({ success: true, result: msg.result });
        }
      } catch {
        /* ignore parse errors */
      }
    };

    device.ws!.on('message', handler);
    device.ws!.send(
      JSON.stringify({ type: 'command', requestId, command, args }),
    );
  });
}

/**
 * List all devices for a user.
 */
export function listDevices(userId?: string): {
  id: string;
  name: string;
  userId: string;
  capabilities: string[];
  connected: boolean;
}[] {
  return [...devices.values()]
    .filter((d) => !userId || d.userId === userId)
    .map((d) => ({
      id: d.id,
      name: d.name,
      userId: d.userId,
      capabilities: d.capabilities,
      connected: d.ws !== null && d.ws.readyState === WebSocket.OPEN,
    }));
}
