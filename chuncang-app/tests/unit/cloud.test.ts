import { beforeEach, describe, expect, it } from 'vitest';
import {
  CLOUD_CONFIG_KEY,
  CloudError,
  clearConfig,
  loadConfig,
  loadSession,
  loadSyncedVersion,
  normalizeUrl,
  parseAnonKey,
  parseProfile,
  planPush,
  pullState,
  pushState,
  readRemoteVersion,
  saveConfig,
  saveSession,
  saveSyncedVersion,
  sessionIsFresh,
  signIn,
  validateConfig,
  writeAudit,
  type CloudSession,
  type FetchLike
} from '../../src/application/cloud';
import type { StorageLike } from '../../src/application/store';

class MemoryStorage implements StorageLike {
  private readonly data = new Map<string, string>();

  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }

  removeItem(key: string): void {
    this.data.delete(key);
  }
}

function b64url(value: unknown): string {
  return btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function jwt(role: string): string {
  return `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({ iss: 'supabase', ref: 'demo', role, exp: 4102444800 })}.signature`;
}

const UID = '3f1c7d5e-1111-4222-8333-444455556666';
const URL_OK = 'https://demo1234.supabase.co';
const NOW = Date.UTC(2026, 11, 20, 3, 0, 0);

interface Call {
  url: string;
  method: string;
  body?: string;
}

function mockFetch(handler: (call: Call) => { status?: number; body?: unknown }) {
  const calls: Call[] = [];
  const impl: FetchLike = async (url, init) => {
    const call: Call = { url, method: init.method, body: init.body };
    calls.push(call);
    const result = handler(call);
    const status = result.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => (typeof result.body === 'string' ? result.body : JSON.stringify(result.body ?? null))
    };
  };
  return { impl, calls };
}

const session: CloudSession = {
  accessToken: 'access-token',
  refreshToken: 'refresh-token',
  expiresAt: NOW + 3_600_000,
  email: 'boss@example.com',
  profile: { id: UID, storeId: 'main', role: 'boss', displayName: '老板' }
};

describe('云端配置 CLD-CFG', () => {
  it('只接受 https 项目地址，并去掉路径与结尾斜杠', () => {
    expect(normalizeUrl('https://demo1234.supabase.co/')).toBe(URL_OK);
    expect(normalizeUrl('  https://demo1234.supabase.co/rest/v1  ')).toBe(URL_OK);
    expect(normalizeUrl('http://localhost:54321')).toBe('http://localhost:54321');
    expect(normalizeUrl('https://xxxxx.supabase.co')).toBe('https://xxxxx.supabase.co');
  });

  it('拒绝非 http(s) 与内网 http 地址', () => {
    expect(normalizeUrl('ftp://demo.supabase.co')).toBeNull();
    expect(normalizeUrl('http://demo1234.supabase.co')).toBeNull();
    expect(normalizeUrl('not a url')).toBeNull();
    expect(normalizeUrl('')).toBeNull();
  });

  it('能解析真实 anon key 的 role', () => {
    const info = parseAnonKey(jwt('anon'));
    expect(info).not.toBeNull();
    expect(info?.role).toBe('anon');
    expect(info?.projectRef).toBe('demo');
  });

  it('占位符与残缺 key 解析失败', () => {
    expect(parseAnonKey('eyJhbGci...')).toBeNull();
    expect(parseAnonKey('eyJhbGciOiJIUzI1NiJ9.not-base64')).toBeNull();
    expect(parseAnonKey('')).toBeNull();
  });

  it('拒绝 service_role key', () => {
    const checked = validateConfig(URL_OK, jwt('service_role'));
    expect(checked.ok).toBe(false);
    expect(checked.ok ? null : checked.problem).toBe('SERVICE_ROLE_KEY');
  });

  it('占位配置被判定为无效', () => {
    const checked = validateConfig('https://xxxxx.supabase.co', 'eyJhbGci...');
    expect(checked.ok).toBe(false);
    expect(checked.ok ? null : checked.problem).toBe('INVALID_KEY');
    const badUrl = validateConfig('demo1234.supabase.co', jwt('anon'));
    expect(badUrl.ok).toBe(false);
    expect(badUrl.ok ? null : badUrl.problem).toBe('INVALID_URL');
  });

  it('合法配置可保存、读取、清除', () => {
    const storage = new MemoryStorage();
    saveConfig(storage, { url: URL_OK, anonKey: jwt('anon') });
    expect(loadConfig(storage)?.url).toBe(URL_OK);
    clearConfig(storage);
    expect(loadConfig(storage)).toBeNull();
  });

  it('存储里被改坏的配置不会被当成有效配置', () => {
    const storage = new MemoryStorage();
    storage.setItem(CLOUD_CONFIG_KEY, JSON.stringify({ url: 'https://xxxxx.supabase.co', anonKey: 'eyJhbGci...' }));
    expect(loadConfig(storage)).toBeNull();
    storage.setItem(CLOUD_CONFIG_KEY, '{oops');
    expect(loadConfig(storage)).toBeNull();
  });
});

describe('会话与版本 CLD-SES', () => {
  it('会话可持久化并恢复', () => {
    const storage = new MemoryStorage();
    saveSession(storage, session);
    const restored = loadSession(storage);
    expect(restored?.profile.role).toBe('boss');
    expect(restored?.profile.storeId).toBe('main');
    expect(restored?.email).toBe('boss@example.com');
  });

  it('未知角色不会被当成有效档案', () => {
    expect(parseProfile({ id: UID, store_id: 'main', role: 'admin' })).toBeNull();
    expect(parseProfile({ id: UID, store_id: 'main', role: 'boss' })?.role).toBe('boss');
    expect(parseProfile(null)).toBeNull();
  });

  it('会话临近过期需要刷新', () => {
    expect(sessionIsFresh(session, NOW)).toBe(true);
    expect(sessionIsFresh(session, NOW + 3_570_000)).toBe(false);
  });

  it('同步版本号可持久化', () => {
    const storage = new MemoryStorage();
    expect(loadSyncedVersion(storage)).toBeNull();
    saveSyncedVersion(storage, 12);
    expect(loadSyncedVersion(storage)).toBe(12);
  });
});

describe('乐观锁 CLD-LOCK', () => {
  it('云端没有数据时首次上传为插入', () => {
    expect(planPush(0, null)).toEqual({ kind: 'insert', nextVersion: 1 });
  });

  it('版本一致时允许更新并自增', () => {
    expect(planPush(3, 3)).toEqual({ kind: 'update', nextVersion: 4 });
  });

  it('版本不一致时拒绝写入', () => {
    let error: unknown = null;
    try {
      planPush(3, 5);
    } catch (caught) {
      error = caught;
    }
    expect(error instanceof CloudError).toBe(true);
    expect((error as CloudError).code).toBe('VERSION_CONFLICT');
  });
});

describe('登录 CLD-AUTH', () => {
  it('登录成功后带回服务端角色', async () => {
    const { impl, calls } = mockFetch(call => {
      if (call.url.includes('/auth/v1/token?grant_type=password')) {
        return { body: { access_token: 'at', refresh_token: 'rt', expires_in: 3600, user: { id: UID, email: 'boss@example.com' } } };
      }
      if (call.url.includes('/rest/v1/profiles')) {
        return { body: [{ id: UID, store_id: 'main', role: 'boss', display_name: '老板' }] };
      }
      return { status: 404, body: { message: 'not found' } };
    });
    const result = await signIn(impl, { url: URL_OK, anonKey: jwt('anon') }, 'boss@example.com', 'secret', NOW);
    expect(result.profile.role).toBe('boss');
    expect(result.profile.storeId).toBe('main');
    expect(result.expiresAt).toBe(NOW + 3_600_000);
    expect(calls[0]?.body).toContain('boss@example.com');
  });

  it('密码错误抛出 AUTH_FAILED', async () => {
    const { impl } = mockFetch(() => ({ status: 400, body: { error_description: 'Invalid login credentials' } }));
    let error: unknown = null;
    try {
      await signIn(impl, { url: URL_OK, anonKey: jwt('anon') }, 'boss@example.com', 'wrong', NOW);
    } catch (caught) {
      error = caught;
    }
    expect(error instanceof CloudError).toBe(true);
    expect((error as CloudError).code).toBe('AUTH_FAILED');
    expect((error as CloudError).message).toContain('Invalid login credentials');
  });

  it('没有员工档案时抛出 NO_PROFILE', async () => {
    const { impl } = mockFetch(call => {
      if (call.url.includes('/auth/v1/token')) {
        return { body: { access_token: 'at', refresh_token: 'rt', expires_in: 3600, user: { id: UID, email: 'x@example.com' } } };
      }
      return { body: [] };
    });
    let error: unknown = null;
    try {
      await signIn(impl, { url: URL_OK, anonKey: jwt('anon') }, 'x@example.com', 'secret', NOW);
    } catch (caught) {
      error = caught;
    }
    expect((error as CloudError).code).toBe('NO_PROFILE');
  });

  it('网络异常统一抛 NETWORK', async () => {
    const impl: FetchLike = async () => {
      throw new Error('offline');
    };
    let error: unknown = null;
    try {
      await signIn(impl, { url: URL_OK, anonKey: jwt('anon') }, 'a@b.com', 'x', NOW);
    } catch (caught) {
      error = caught;
    }
    expect((error as CloudError).code).toBe('NETWORK');
  });
});

describe('同步读写 CLD-SYNC', () => {
  const config = { url: URL_OK, anonKey: jwt('anon') };

  it('云端为空时读取返回 null', async () => {
    const { impl, calls } = mockFetch(() => ({ body: [] }));
    const remote = await readRemoteVersion(impl, config, session, 'main');
    expect(remote).toBeNull();
    expect(calls[0]?.url).toContain('store_id=eq.main');
  });

  it('拉取返回版本与整包数据', async () => {
    const { impl } = mockFetch(() => ({
      body: [{ version: 7, state: { schemaVersion: 7, products: [] }, updated_at: '2026-12-20T03:00:00.000Z', updated_by: UID }]
    }));
    const remote = await pullState(impl, config, session, 'main');
    expect(remote?.version).toBe(7);
    expect(remote?.state).toEqual({ schemaVersion: 7, products: [] });
  });

  it('首次上传走插入', async () => {
    const { impl, calls } = mockFetch(call => (call.method === 'GET' ? { body: [] } : { status: 201, body: [{ version: 1 }] }));
    const result = await pushState(impl, config, session, 'main', { schemaVersion: 7 }, 0, NOW);
    expect(result.version).toBe(1);
    expect(result.previousVersion).toBeNull();
    const write = calls[1];
    expect(write?.method).toBe('POST');
    expect(JSON.parse(write?.body ?? '{}').version).toBe(1);
  });

  it('版本一致时走条件更新', async () => {
    const { impl, calls } = mockFetch(call => (call.method === 'GET' ? { body: [{ version: 3 }] } : { body: [{ version: 4 }] }));
    const result = await pushState(impl, config, session, 'main', { schemaVersion: 7 }, 3, NOW);
    expect(result.version).toBe(4);
    expect(result.previousVersion).toBe(3);
    const write = calls[1];
    expect(write?.method).toBe('PATCH');
    expect(write?.url).toContain('version=eq.3');
  });

  it('云端版本更新后拒绝覆盖', async () => {
    const { impl, calls } = mockFetch(() => ({ body: [{ version: 9 }] }));
    let error: unknown = null;
    try {
      await pushState(impl, config, session, 'main', { schemaVersion: 7 }, 3, NOW);
    } catch (caught) {
      error = caught;
    }
    expect((error as CloudError).code).toBe('VERSION_CONFLICT');
    expect(calls.length).toBe(1);
  });

  it('条件更新未命中任何行时判定冲突', async () => {
    const { impl } = mockFetch(call => (call.method === 'GET' ? { body: [{ version: 3 }] } : { body: [] }));
    let error: unknown = null;
    try {
      await pushState(impl, config, session, 'main', { schemaVersion: 7 }, 3, NOW);
    } catch (caught) {
      error = caught;
    }
    expect((error as CloudError).code).toBe('VERSION_CONFLICT');
  });

  it('审计日志失败不影响主流程', async () => {
    const ok = mockFetch(() => ({ status: 201, body: [] }));
    expect(await writeAudit(ok.impl, config, session, 'main', 'push', 'v1')).toBe(true);
    const bad = mockFetch(() => ({ status: 500, body: { message: 'boom' } }));
    expect(await writeAudit(bad.impl, config, session, 'main', 'push', 'v1')).toBe(false);
    const offline: FetchLike = async () => {
      throw new Error('offline');
    };
    expect(await writeAudit(offline, config, session, 'main', 'push', 'v1')).toBe(false);
  });
});

describe('云端面板前置条件 CLD-GUARD', () => {
  let storage: MemoryStorage;

  beforeEach(() => {
    storage = new MemoryStorage();
  });

  it('没有配置时登录与同步都不可用（配置为空）', () => {
    expect(loadConfig(storage)).toBeNull();
    expect(loadSession(storage)).toBeNull();
  });
});
