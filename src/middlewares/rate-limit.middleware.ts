import { Request, RequestHandler } from "express";
import { errorResponse } from "../utils/response";

interface IRateLimitOptions {
  windowMs: number;
  max: number;
  message?: string;
}

interface IWindowEntry {
  count: number;
  resetAt: number;
}

const clientKey = (req: Request): string => req.ip || req.socket.remoteAddress || "unknown";

const secondsUntil = (time: number): number => Math.max(1, Math.ceil((time - Date.now()) / 1000));

// Counts per key in fixed windows and drops expired entries periodically
class WindowCounter {
  private readonly entries = new Map<string, IWindowEntry>();

  constructor(private readonly windowMs: number) {
    setInterval(() => {
      const now = Date.now();
      for (const [key, entry] of this.entries) {
        if (entry.resetAt <= now) this.entries.delete(key);
      }
    }, Math.min(windowMs, 60_000)).unref();
  }

  public hit(key: string): IWindowEntry {
    const now = Date.now();
    let entry = this.entries.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + this.windowMs };
      this.entries.set(key, entry);
    }
    entry.count += 1;
    return entry;
  }
}

// In-memory, so each dyno keeps its own counts. Move to a shared store (e.g. Redis) when scaling out.
export function createRateLimiter({
  windowMs,
  max,
  message = "Too many requests. Please try again later.",
}: IRateLimitOptions): RequestHandler {
  const counter = new WindowCounter(windowMs);

  return (req, res, next) => {
    const entry = counter.hit(clientKey(req));

    res.setHeader("RateLimit-Limit", max);
    res.setHeader("RateLimit-Remaining", Math.max(0, max - entry.count));
    res.setHeader("RateLimit-Reset", secondsUntil(entry.resetAt));

    if (entry.count > max) {
      res.setHeader("Retry-After", secondsUntil(entry.resetAt));
      errorResponse(res, 429, message);
      return;
    }

    next();
  };
}

export const createAuthRateLimiter = (): RequestHandler =>
  createRateLimiter({
    windowMs: 15 * 60_000,
    max: 30,
    message: "Too many authentication requests. Please try again in 15 minutes.",
  });

// Scanners walk lists of paths that don't exist here (/.env, /wp-login.php, /.git/config...).
// A client that hits too many unknown routes is refused entirely for a while.
export class ScanGuard {
  private readonly notFoundCounter: WindowCounter;
  private readonly bannedUntil = new Map<string, number>();

  constructor(
    private readonly maxNotFound = 20,
    windowMs = 10 * 60_000,
    private readonly banMs = 30 * 60_000
  ) {
    this.notFoundCounter = new WindowCounter(windowMs);
  }

  public rejectBanned: RequestHandler = (req, res, next) => {
    const key = clientKey(req);
    const until = this.bannedUntil.get(key);
    if (until && until > Date.now()) {
      res.setHeader("Retry-After", secondsUntil(until));
      errorResponse(res, 429, "Too many requests. Please try again later.");
      return;
    }
    if (until) this.bannedUntil.delete(key);
    next();
  };

  public recordNotFound(req: Request): void {
    const key = clientKey(req);
    if (this.notFoundCounter.hit(key).count >= this.maxNotFound) {
      this.bannedUntil.set(key, Date.now() + this.banMs);
      console.warn(`Blocked ${key} for ${this.banMs / 60_000} minutes after repeated requests to unknown routes`);
    }
  }
}
