/**
 * Canvas/A2UI Protocol
 *
 * WebSocket server for pushing rich UI components to connected clients.
 * Components: table, chart, form, markdown, code
 */

import { WebSocket, WebSocketServer } from 'ws';
import type { Server } from 'http';

interface CanvasUpdate {
  component: string;
  data: unknown;
  title?: string;
}

const userConnections = new Map<string, Set<WebSocket>>();

let canvasWss: WebSocketServer | null = null;

/**
 * Initialize the Canvas WebSocket server on the existing HTTP server.
 */
export function initCanvasServer(server: Server): void {
  canvasWss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url!, `http://${request.headers.host}`);
    if (url.pathname === '/api/canvas') {
      const userId = url.searchParams.get('userId');
      if (!userId) {
        socket.destroy();
        return;
      }

      canvasWss!.handleUpgrade(request, socket, head, (ws) => {
        // Track connection
        if (!userConnections.has(userId)) {
          userConnections.set(userId, new Set());
        }
        userConnections.get(userId)!.add(ws);

        ws.on('close', () => {
          const conns = userConnections.get(userId);
          if (conns) {
            conns.delete(ws);
            if (conns.size === 0) userConnections.delete(userId);
          }
        });

        ws.send(JSON.stringify({ type: 'connected', userId }));
      });
    }
    // Don't destroy other upgrade requests — they may be for telegram WS
  });
}

/**
 * Push a canvas update to a specific user's connected clients.
 */
export function pushCanvas(userId: string, update: CanvasUpdate): void {
  const conns = userConnections.get(userId);
  if (!conns || conns.size === 0) {
    console.log(`Canvas push for ${userId.slice(0, 8)} — no connected clients`);
    return;
  }

  const payload = JSON.stringify({ type: 'canvas_update', ...update });
  for (const ws of conns) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(payload);
    }
  }
}

/**
 * Get count of connected canvas clients per user.
 */
export function getCanvasConnections(): { userId: string; clients: number }[] {
  return [...userConnections.entries()].map(([userId, conns]) => ({
    userId,
    clients: conns.size,
  }));
}
