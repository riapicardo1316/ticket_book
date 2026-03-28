/**
 * Browser Automation MCP Tools
 *
 * Provides Playwright-based browser control to the agent.
 * Uses the Chromium already installed in the container.
 *
 * Tools:
 *   browser_navigate - Go to a URL
 *   browser_screenshot - Take a screenshot
 *   browser_click - Click an element
 *   browser_type - Type text into an element
 *   browser_eval - Evaluate JavaScript in the page
 *   browser_get_text - Extract text content from the page
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import fs from 'fs';
import path from 'path';
import net from 'net';

// Lazy-loaded Playwright instance (shared across tool calls)
let browserInstance: any = null;
let pageInstance: any = null;

const SCREENSHOTS_DIR = '/workspace/group/browser_screenshots';

// SSRF protection: block private network ranges
const BLOCKED_RANGES = [
  /^127\./,
  /^10\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.168\./,
  /^169\.254\./,
  /^0\./,
  /^localhost$/i,
  /^\[::1\]/,
  /^\[fd/,
  /^\[fe80:/,
];

function isBlockedUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname;
    return BLOCKED_RANGES.some((re) => re.test(hostname));
  } catch {
    return true; // Block unparseable URLs
  }
}

async function getBrowser() {
  if (!browserInstance) {
    const { chromium } = await import('playwright-core');
    browserInstance = await chromium.launch({
      executablePath:
        process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium',
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
      ],
      headless: true,
    });
  }
  return browserInstance;
}

async function getPage() {
  if (!pageInstance || pageInstance.isClosed()) {
    const browser = await getBrowser();
    pageInstance = await browser.newPage();
    // Set reasonable viewport
    await pageInstance.setViewportSize({ width: 1280, height: 720 });
  }
  return pageInstance;
}

export function registerBrowserTools(server: McpServer): void {
  server.tool(
    'browser_navigate',
    'Navigate the browser to a URL. Opens a headless Chromium browser and loads the page. Use this to visit websites, web apps, or local files.',
    {
      url: z
        .string()
        .describe('URL to navigate to (e.g., "https://example.com")'),
      wait_for: z
        .enum(['load', 'domcontentloaded', 'networkidle'])
        .optional()
        .describe(
          'Wait condition (default: "load"). Use "networkidle" for SPAs.',
        ),
    },
    async (args) => {
      if (isBlockedUrl(args.url)) {
        return {
          content: [
            {
              type: 'text' as const,
              text: 'Blocked: cannot navigate to private/internal network addresses.',
            },
          ],
          isError: true,
        };
      }

      try {
        const page = await getPage();
        await page.goto(args.url, {
          waitUntil: args.wait_for || 'load',
          timeout: 30000,
        });
        const title = await page.title();
        return {
          content: [
            {
              type: 'text' as const,
              text: `Navigated to: ${args.url}\nTitle: ${title}`,
            },
          ],
        };
      } catch (err) {
        return {
          content: [
            {
              type: 'text' as const,
              text: `Navigation failed: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
          isError: true,
        };
      }
    },
  );

  server.tool(
    'browser_screenshot',
    'Take a screenshot of the current browser page. Returns the file path of the saved screenshot. Use send_message with file_path to share it with the user.',
    {
      full_page: z
        .boolean()
        .optional()
        .describe(
          'Capture the full scrollable page (default: false, viewport only)',
        ),
      selector: z
        .string()
        .optional()
        .describe('CSS selector to screenshot a specific element'),
    },
    async (args) => {
      try {
        const page = await getPage();
        fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
        const filename = `screenshot-${Date.now()}.png`;
        const filepath = path.join(SCREENSHOTS_DIR, filename);

        if (args.selector) {
          const element = await page.$(args.selector);
          if (!element) {
            return {
              content: [
                {
                  type: 'text' as const,
                  text: `Element not found: ${args.selector}`,
                },
              ],
              isError: true,
            };
          }
          await element.screenshot({ path: filepath });
        } else {
          await page.screenshot({
            path: filepath,
            fullPage: args.full_page || false,
          });
        }

        return {
          content: [
            { type: 'text' as const, text: `Screenshot saved: ${filepath}` },
          ],
        };
      } catch (err) {
        return {
          content: [
            {
              type: 'text' as const,
              text: `Screenshot failed: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
          isError: true,
        };
      }
    },
  );

  server.tool(
    'browser_click',
    'Click an element on the page by CSS selector or text content.',
    {
      selector: z
        .string()
        .optional()
        .describe('CSS selector of element to click'),
      text: z
        .string()
        .optional()
        .describe('Click element containing this text (uses getByText)'),
    },
    async (args) => {
      try {
        const page = await getPage();
        if (args.text) {
          await page.getByText(args.text).click({ timeout: 10000 });
        } else if (args.selector) {
          await page.click(args.selector, { timeout: 10000 });
        } else {
          return {
            content: [
              {
                type: 'text' as const,
                text: 'Must provide either selector or text',
              },
            ],
            isError: true,
          };
        }
        return { content: [{ type: 'text' as const, text: 'Clicked.' }] };
      } catch (err) {
        return {
          content: [
            {
              type: 'text' as const,
              text: `Click failed: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
          isError: true,
        };
      }
    },
  );

  server.tool(
    'browser_type',
    'Type text into a form field. Finds the element by CSS selector and fills it.',
    {
      selector: z
        .string()
        .describe('CSS selector of the input/textarea element'),
      text: z.string().describe('Text to type'),
      clear: z
        .boolean()
        .optional()
        .describe('Clear the field before typing (default: true)'),
    },
    async (args) => {
      try {
        const page = await getPage();
        if (args.clear !== false) {
          await page.fill(args.selector, args.text, { timeout: 10000 });
        } else {
          await page.type(args.selector, args.text, { timeout: 10000 });
        }
        return { content: [{ type: 'text' as const, text: 'Typed.' }] };
      } catch (err) {
        return {
          content: [
            {
              type: 'text' as const,
              text: `Type failed: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
          isError: true,
        };
      }
    },
  );

  server.tool(
    'browser_eval',
    'Evaluate JavaScript in the browser page context. Returns the result as a string.',
    {
      expression: z
        .string()
        .describe('JavaScript expression to evaluate in the page'),
    },
    async (args) => {
      try {
        const page = await getPage();
        const result = await page.evaluate(args.expression);
        return {
          content: [
            { type: 'text' as const, text: JSON.stringify(result, null, 2) },
          ],
        };
      } catch (err) {
        return {
          content: [
            {
              type: 'text' as const,
              text: `Eval failed: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
          isError: true,
        };
      }
    },
  );

  server.tool(
    'browser_get_text',
    'Extract all visible text content from the current page or a specific element.',
    {
      selector: z
        .string()
        .optional()
        .describe('CSS selector to extract text from (default: body)'),
    },
    async (args) => {
      try {
        const page = await getPage();
        const sel = args.selector || 'body';
        const text = await page.$eval(sel, (el: any) => el.innerText);
        // Truncate very long text
        const truncated =
          text.length > 10000
            ? text.slice(0, 10000) + '\n...(truncated)'
            : text;
        return {
          content: [{ type: 'text' as const, text: truncated }],
        };
      } catch (err) {
        return {
          content: [
            {
              type: 'text' as const,
              text: `Text extraction failed: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
          isError: true,
        };
      }
    },
  );
}

/**
 * Cleanup: close browser when process exits.
 */
export async function closeBrowser(): Promise<void> {
  if (pageInstance) {
    try {
      await pageInstance.close();
    } catch {
      /* ignore */
    }
    pageInstance = null;
  }
  if (browserInstance) {
    try {
      await browserInstance.close();
    } catch {
      /* ignore */
    }
    browserInstance = null;
  }
}
