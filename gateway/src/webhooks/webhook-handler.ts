/**
 * Webhook Handler
 *
 * HTTP endpoints that trigger agent runs when hit.
 * Useful for Gmail Pub/Sub, GitHub webhooks, Zapier, etc.
 *
 * Webhooks are registered in a JSON config file and each has a unique ID.
 * POST /api/webhooks/{hookId} triggers the configured action.
 */

import fs from 'fs';
import path from 'path';
import { DATA_DIR } from '../containers.js';
import type { Express, Request, Response } from 'express';

interface WebhookConfig {
  id: string;
  userId: string;
  description: string;
  prompt: string; // What the agent should do when triggered
  includeBody: boolean; // Include webhook POST body in the prompt
  createdAt: string;
}

const WEBHOOKS_FILE = path.join(DATA_DIR, 'webhooks.json');

function loadWebhooks(): WebhookConfig[] {
  try {
    if (fs.existsSync(WEBHOOKS_FILE)) {
      return JSON.parse(fs.readFileSync(WEBHOOKS_FILE, 'utf-8'));
    }
  } catch {
    /* ignore */
  }
  return [];
}

function saveWebhooks(webhooks: WebhookConfig[]): void {
  fs.mkdirSync(path.dirname(WEBHOOKS_FILE), { recursive: true });
  fs.writeFileSync(WEBHOOKS_FILE, JSON.stringify(webhooks, null, 2));
}

/**
 * Register webhook routes on the Express app.
 */
export function registerWebhookRoutes(
  app: Express,
  triggerAgent: (userId: string, prompt: string) => void,
): void {
  // Trigger a webhook
  app.post('/api/webhooks/:hookId', (req: Request, res: Response) => {
    const webhooks = loadWebhooks();
    const hook = webhooks.find((w) => w.id === req.params.hookId);

    if (!hook) {
      res.status(404).json({ error: 'Webhook not found' });
      return;
    }

    let prompt = hook.prompt;
    if (hook.includeBody && req.body) {
      prompt += `\n\nWebhook payload:\n${JSON.stringify(req.body, null, 2)}`;
    }

    triggerAgent(hook.userId, prompt);
    console.log(
      `Webhook triggered: ${hook.id} for user ${hook.userId.slice(0, 8)}`,
    );
    res.json({ success: true, triggered: hook.id });
  });

  // List webhooks (authenticated)
  app.get('/api/webhooks', (req: Request, res: Response) => {
    const webhooks = loadWebhooks();
    res.json({
      webhooks: webhooks.map(({ id, description, createdAt }) => ({
        id,
        description,
        createdAt,
      })),
    });
  });

  // Create a webhook
  app.post('/api/webhooks', (req: Request, res: Response) => {
    const { userId, description, prompt, includeBody } = req.body;
    if (!userId || !prompt) {
      res.status(400).json({ error: 'Missing userId or prompt' });
      return;
    }

    const id = `wh-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const webhook: WebhookConfig = {
      id,
      userId,
      description: description || '',
      prompt,
      includeBody: includeBody ?? true,
      createdAt: new Date().toISOString(),
    };

    const webhooks = loadWebhooks();
    webhooks.push(webhook);
    saveWebhooks(webhooks);

    res.json({
      success: true,
      webhook: { id, description: webhook.description },
    });
  });

  // Delete a webhook
  app.delete('/api/webhooks/:hookId', (req: Request, res: Response) => {
    const webhooks = loadWebhooks();
    const filtered = webhooks.filter((w) => w.id !== req.params.hookId);
    if (filtered.length === webhooks.length) {
      res.status(404).json({ error: 'Webhook not found' });
      return;
    }
    saveWebhooks(filtered);
    res.json({ success: true });
  });
}
