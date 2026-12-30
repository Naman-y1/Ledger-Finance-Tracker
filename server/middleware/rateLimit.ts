import type { NextFunction, Request, Response } from 'express';

export interface RateLimitRule {
  windowMs: number;
  maxRequests: number;
}

export interface AuthRateLimitConfig {
  signup: RateLimitRule;
  login: RateLimitRule;
  resetPassword: RateLimitRule;
}

export const DEFAULT_AUTH_RATE_LIMITS: AuthRateLimitConfig = {
  signup: { windowMs: 15 * 60 * 1000, maxRequests: 10 },
  login: { windowMs: 15 * 60 * 1000, maxRequests: 15 },
  resetPassword: { windowMs: 15 * 60 * 1000, maxRequests: 10 },
};

/**
 * Sliding-window in-memory rate limiter for auth endpoints.
 * Keys can combine client IP and normalized username so both IP flooding and
 * targeted account brute-forcing are throttled.
 */
export class SlidingWindowLimiter {
  private buckets = new Map<string, number[]>();

  consume(key: string, rule: RateLimitRule, now = Date.now()): { allowed: boolean; retryAfterSec: number } {
    const cutoff = now - rule.windowMs;
    const existing = this.buckets.get(key) ?? [];
    const recent = existing.filter((ts) => ts > cutoff);

    if (recent.length >= rule.maxRequests) {
      const oldest = recent[0];
      const retryAfterMs = Math.max(1000, oldest + rule.windowMs - now);
      this.buckets.set(key, recent);
      return { allowed: false, retryAfterSec: Math.ceil(retryAfterMs / 1000) };
    }

    recent.push(now);
    this.buckets.set(key, recent);

    // Opportunistic cleanup when bucket map grows
    if (this.buckets.size > 5000) {
      for (const [k, list] of this.buckets.entries()) {
        if (list.length === 0 || list[list.length - 1] <= cutoff) {
          this.buckets.delete(k);
        }
      }
    }

    return { allowed: true, retryAfterSec: 0 };
  }
}

function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.ip || req.socket.remoteAddress || 'unknown';
}

export function createAuthRateLimitMiddleware(
  limiter: SlidingWindowLimiter,
  action: keyof AuthRateLimitConfig,
  rule: RateLimitRule,
  includeUsernameKey = false
) {
  return (req: Request, res: Response, next: NextFunction) => {
    const ip = getClientIp(req);
    const ipCheck = limiter.consume(`${action}:ip:${ip}`, rule);
    if (!ipCheck.allowed) {
      res.setHeader('Retry-After', String(ipCheck.retryAfterSec));
      res.status(429).json({
        error: `Too many attempts. Please wait ${ipCheck.retryAfterSec} seconds and try again.`,
      });
      return;
    }

    if (includeUsernameKey && typeof req.body?.username === 'string' && req.body.username.trim()) {
      const uname = req.body.username.trim().toLowerCase();
      const userCheck = limiter.consume(`${action}:user:${uname}`, rule);
      if (!userCheck.allowed) {
        res.setHeader('Retry-After', String(userCheck.retryAfterSec));
        res.status(429).json({
          error: `Too many attempts for this account. Please wait ${userCheck.retryAfterSec} seconds and try again.`,
        });
        return;
      }
    }

    next();
  };
}
