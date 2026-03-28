/**
 * Security Middleware
 *
 * SSRF protection, origin checks, and path boundary enforcement.
 */

import type { Request, Response, NextFunction } from 'express';
import path from 'path';

const PRIVATE_IP_RANGES = [
  /^127\./,
  /^10\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.168\./,
  /^169\.254\./,
  /^0\./,
  /^localhost$/i,
];

/**
 * Check if a URL points to a private/internal network address.
 */
export function isPrivateUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname;
    return PRIVATE_IP_RANGES.some((re) => re.test(hostname));
  } catch {
    return true; // Block unparseable URLs
  }
}

/**
 * SSRF protection middleware for webhook URLs.
 * Only applies to routes that accept user-provided URLs.
 */
export function ssrfProtection(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const body = req.body as Record<string, unknown>;
  if (body && typeof body.url === 'string') {
    if (isPrivateUrl(body.url)) {
      res.status(400).json({
        error: 'URL points to private network — blocked for security',
      });
      return;
    }
  }
  next();
}

/**
 * Path boundary enforcement — reject path traversal attempts.
 */
export function pathBoundaryCheck(
  basePath: string,
  requestedPath: string,
): boolean {
  const resolved = path.resolve(basePath, requestedPath);
  return resolved.startsWith(path.resolve(basePath));
}
