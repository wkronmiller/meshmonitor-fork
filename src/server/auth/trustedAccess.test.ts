/**
 * trustedAccess — DISABLE_AUTH fork patch
 *
 * Covers the switch that makes the network (rather than MeshMonitor accounts)
 * the access boundary: it must be inert when off, bind the trusted admin when
 * on, and refuse rather than fall back to anonymous when no admin exists.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import express, { Express } from 'express';
import session from 'express-session';
import request from 'supertest';
import databaseService from '../../services/database.js';
import { getEnvironmentConfig } from '../config/environment.js';
import { trustedAccess } from './trustedAccess.js';

vi.mock('../../services/database.js', () => ({
  default: {
    findUserByUsernameAsync: vi.fn(),
    auth: { getAllUsers: vi.fn() }
  }
}));

vi.mock('../config/environment.js', () => ({
  getEnvironmentConfig: vi.fn()
}));

const mockDb = databaseService as any;
const mockConfig = getEnvironmentConfig as any;

const admin = { id: 2, username: 'admin', isAdmin: true, isActive: true };
const otherAdmin = { id: 7, username: 'ops', isAdmin: true, isActive: true };

const buildApp = (): Express => {
  const app = express();
  app.use(session({
    secret: 'test-secret',
    resave: false,
    saveUninitialized: false,
    cookie: { secure: false }
  }));
  app.use(trustedAccess());
  app.get('/who', (req: any, res) => {
    res.json({
      sessionUserId: req.session.userId ?? null,
      requestUser: req.user?.username ?? null
    });
  });
  return app;
};

describe('trustedAccess (DISABLE_AUTH)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockConfig.mockReturnValue({ disableAuth: true, adminUsername: 'admin' });
    mockDb.findUserByUsernameAsync.mockImplementation(async (username: string) => {
      if (username === admin.username) return admin;
      if (username === otherAdmin.username) return otherAdmin;
      return null;
    });
    mockDb.auth.getAllUsers.mockResolvedValue([admin, otherAdmin]);
  });

  it('does nothing when DISABLE_AUTH is off', async () => {
    mockConfig.mockReturnValue({ disableAuth: false, adminUsername: 'admin' });

    const res = await request(buildApp()).get('/who');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ sessionUserId: null, requestUser: null });
    expect(mockDb.findUserByUsernameAsync).not.toHaveBeenCalled();
  });

  it('binds the ADMIN_USERNAME account to the session', async () => {
    const res = await request(buildApp()).get('/who');

    expect(res.body).toEqual({ sessionUserId: admin.id, requestUser: 'admin' });
  });

  it('keeps the trusted identity across requests without replacing the session', async () => {
    const agent = request.agent(buildApp());
    const first = await agent.get('/who');
    const second = await agent.get('/who');

    expect(first.body.sessionUserId).toBe(admin.id);
    expect(second.body.sessionUserId).toBe(admin.id);
    expect(second.body.requestUser).toBe('admin');
  });

  it('falls back to the most recently active admin when ADMIN_USERNAME is absent', async () => {
    mockDb.findUserByUsernameAsync.mockImplementation(async (username: string) => (
      username === otherAdmin.username ? otherAdmin : null
    ));
    mockDb.auth.getAllUsers.mockResolvedValue([
      { ...admin, lastLoginAt: 100 },
      { ...otherAdmin, lastLoginAt: 900 }
    ]);

    const res = await request(buildApp()).get('/who');

    expect(res.body).toEqual({ sessionUserId: otherAdmin.id, requestUser: 'ops' });
  });

  it('skips inactive accounts', async () => {
    mockDb.findUserByUsernameAsync.mockImplementation(async (username: string) => {
      if (username === admin.username) return { ...admin, isActive: false };
      if (username === otherAdmin.username) return otherAdmin;
      return null;
    });
    mockDb.auth.getAllUsers.mockResolvedValue([
      { ...admin, isActive: false, lastLoginAt: 900 },
      { ...otherAdmin, lastLoginAt: 100 }
    ]);

    const res = await request(buildApp()).get('/who');

    expect(res.body).toEqual({ sessionUserId: otherAdmin.id, requestUser: 'ops' });
  });

  it('answers 503 instead of falling back to anonymous when no admin exists', async () => {
    mockDb.findUserByUsernameAsync.mockResolvedValue(null);
    mockDb.auth.getAllUsers.mockResolvedValue([
      { id: 1, username: 'anonymous', isAdmin: false, isActive: true }
    ]);

    const res = await request(buildApp()).get('/who');

    expect(res.status).toBe(503);
    expect(res.body.code).toBe('TRUSTED_ACCESS_UNAVAILABLE');
  });
});

