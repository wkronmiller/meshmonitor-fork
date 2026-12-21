/**
 * Trusted-Network Access (DISABLE_AUTH)
 *
 * One operational switch, added by this fork: with `DISABLE_AUTH=true` every
 * request is handled as the instance's administrator, because the only way to
 * reach the instance is a network that already authenticates the caller (a
 * Tailscale tailnet, a loopback-only reverse proxy, ...). MeshMonitor's own
 * accounts, login page and API tokens stop being an access boundary; the
 * network is.
 *
 * Why bind to a real user row instead of a synthetic `req.user`: permissions,
 * per-user settings, unread watermarks, API-token ownership and audit rows are
 * all keyed by `users.id`. The identity used here is the administrator that
 * bootstrapping already creates (`ADMIN_USERNAME`, see
 * `DatabaseService.ensureAdminUser`), so every one of those paths keeps
 * working and this fork's diff stays small. A fresh database still gets the
 * normal first-run admin, with its full permission set, before the first
 * request is served.
 */
import type { NextFunction, Request, Response } from 'express';
import type { User } from '../../types/auth.js';
import databaseService from '../../services/database.js';
import { logger } from '../../utils/logger.js';
import { getEnvironmentConfig } from '../config/environment.js';

/** Whether this instance trusts its network instead of its own accounts. */
export function isAuthDisabled(): boolean {
  return getEnvironmentConfig().disableAuth;
}

/**
 * The active administrator whose identity trusted requests assume.
 *
 * `ADMIN_USERNAME` wins when that account exists and is active, so an operator
 * can pin the identity. Otherwise the most recently active admin is used, which
 * keeps an existing deployment's per-user settings and grants. Returns null
 * only when the instance has no active administrator at all, which is a
 * configuration error rather than an anonymous fallback: with authentication
 * disabled there is nothing to fall back to.
 */
export async function resolveTrustedUser(): Promise<User | null> {
  const config = getEnvironmentConfig();

  const named = (await databaseService.findUserByUsernameAsync(config.adminUsername)) as User | null;
  if (named?.isActive) {
    return named;
  }

  const admins = (await databaseService.auth.getAllUsers())
    .filter(candidate => candidate.isAdmin && candidate.isActive)
    .sort((left, right) => Number(right.lastLoginAt ?? 0) - Number(left.lastLoginAt ?? 0));
  const chosen = admins[0];
  if (!chosen) {
    logger.error('DISABLE_AUTH is enabled but this instance has no active administrator account.');
    return null;
  }

  // Read the row again so the caller gets the same shape as the named lookup,
  // and refuse if it changed under us rather than trusting a stale list.
  const fallback = (await databaseService.findUserByUsernameAsync(chosen.username)) as User | null;
  if (!fallback?.isActive) {
    logger.error('DISABLE_AUTH is enabled but this instance has no active administrator account.');
    return null;
  }
  return fallback;
}

let announced = false;

/**
 * Bind every request to the trusted administrator, then continue.
 *
 * Session fields are only written when they differ, so a browser that already
 * carries the trusted session does not rewrite the session store on each
 * request. Downstream middleware (`requireAuth`, `requirePermission`,
 * `requireAdmin`, `/auth/status`, the Socket.IO handshake) all resolve the user
 * from `req.session.userId`, so writing it here is what makes the whole
 * application treat the request as signed in.
 */
export function trustedAccess() {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!isAuthDisabled()) {
      return next();
    }

    try {
      const user = await resolveTrustedUser();
      if (!user) {
        return res.status(503).json({
          error: 'This instance has no active administrator for DISABLE_AUTH',
          code: 'TRUSTED_ACCESS_UNAVAILABLE'
        });
      }

      if (!announced) {
        announced = true;
        logger.warn(
          `⚠️  DISABLE_AUTH=true — every request is handled as administrator '${user.username}'. ` +
          'MeshMonitor accounts and API tokens are not access control; the network must be.'
        );
      }

      req.user = user;

      if (req.session && req.session.userId !== user.id) {
        req.session.userId = user.id;
        req.session.username = user.username;
        req.session.authProvider = 'local';
        req.session.isAdmin = user.isAdmin;
      }

      return next();
    } catch (error) {
      logger.error('DISABLE_AUTH: could not resolve the trusted administrator:', error);
      return next(error);
    }
  };
}
