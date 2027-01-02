import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export interface RateLimitRule {
  windowMs: number;
  maxRequests: number;
}

export interface AuthRateLimitConfig {
  signup: RateLimitRule;
  login: RateLimitRule;
  resetPassword: RateLimitRule;
  twofaVerify: RateLimitRule;
  sensitiveAuth: RateLimitRule;
  heavyOperation: RateLimitRule;
}

export const DEFAULT_AUTH_RATE_LIMITS: AuthRateLimitConfig = {
  signup: { windowMs: 15 * 60 * 1000, maxRequests: 10 },
  login: { windowMs: 15 * 60 * 1000, maxRequests: 15 },
  resetPassword: { windowMs: 15 * 60 * 1000, maxRequests: 10 },
  twofaVerify: { windowMs: 15 * 60 * 1000, maxRequests: 10 },
  sensitiveAuth: { windowMs: 15 * 60 * 1000, maxRequests: 20 },
  heavyOperation: { windowMs: 5 * 60 * 1000, maxRequests: 30 },
};

/**
 * Sliding-window in-memory rate limiter for auth and resource-intensive endpoints.
 * Keys combine trusted client IP with normalized username, challenge token hash, or user ID
 * so both IP flooding and targeted account brute-forcing are throttled.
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

/**
 * Resolves the client IP strictly through Express (`req.ip`), which only honors
 * `X-Forwarded-For` when `trust proxy` is explicitly configured via TRUST_PROXY.
 */
export function getTrustedClientIp(req: Request): string {
  return (req.ip || req.socket.remoteAddress || 'unknown').replace(/^::ffff:/, '').slice(0, 64);
}

export interface RateLimitMiddlewareOptions {
  includeUsernameKey?: boolean;
  includeChallengeKey?: boolean;
  includeUserIdKey?: boolean;
}

export function createAuthRateLimitMiddleware(
  limiter: SlidingWindowLimiter,
  action: keyof AuthRateLimitConfig,
  rule: RateLimitRule,
  optionsOrIncludeUsername: boolean | RateLimitMiddlewareOptions = false
) {
  const opts: RateLimitMiddlewareOptions =
    typeof optionsOrIncludeUsername === 'boolean'
      ? { includeUsernameKey: optionsOrIncludeUsername }
      : optionsOrIncludeUsername;

  return (req: Request, res: Response, next: NextFunction) => {
    const ip = getTrustedClientIp(req);
    const ipCheck = limiter.consume(`${action}:ip:${ip}`, rule);
    if (!ipCheck.allowed) {
      res.setHeader('Retry-After', String(ipCheck.retryAfterSec));
      res.status(429).json({
        error: `Too many attempts. Please wait ${ipCheck.retryAfterSec} seconds and try again.`,
      });
      return;
    }

    const rawAccountKey =
      typeof req.body?.identifier === 'string' && req.body.identifier.trim()
        ? req.body.identifier.trim()
        : typeof req.body?.username === 'string' && req.body.username.trim()
          ? req.body.username.trim()
          : '';
    if (opts.includeUsernameKey && rawAccountKey) {
      const uname = rawAccountKey.toLowerCase();
      const userCheck = limiter.consume(`${action}:user:${uname}`, rule);
      if (!userCheck.allowed) {
        res.setHeader('Retry-After', String(userCheck.retryAfterSec));
        res.status(429).json({
          error: `Too many attempts for this account. Please wait ${userCheck.retryAfterSec} seconds and try again.`,
        });
        return;
      }
    }

    if (
      opts.includeChallengeKey &&
      typeof req.body?.challenge_token === 'string' &&
      req.body.challenge_token.trim()
    ) {
      const challengeHash = crypto
        .createHash('sha256')
        .update(req.body.challenge_token.trim())
        .digest('hex')
        .slice(0, 24);
      const chCheck = limiter.consume(`${action}:challenge:${challengeHash}`, rule);
      if (!chCheck.allowed) {
        res.setHeader('Retry-After', String(chCheck.retryAfterSec));
        res.status(429).json({
          error: `Too many verification attempts. Please wait ${chCheck.retryAfterSec} seconds and try again.`,
        });
        return;
      }
    }

    if (opts.includeUserIdKey && req.authUser?.id) {
      const uidCheck = limiter.consume(`${action}:uid:${req.authUser.id}`, rule);
      if (!uidCheck.allowed) {
        res.setHeader('Retry-After', String(uidCheck.retryAfterSec));
        res.status(429).json({
          error: `Too many requests. Please wait ${uidCheck.retryAfterSec} seconds and try again.`,
        });
        return;
      }
    }

    next();
  };
}
