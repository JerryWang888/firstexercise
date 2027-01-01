import type { UserRole } from '../domain/models';
import type { StorageLike } from './store';

/** 本地保存的 Supabase 连接配置 */
export interface CloudConfig {
  /** 形如 https://abcd1234.supabase.co（已去掉结尾斜杠） */
  url: string;
  /** 项目 anon public key，可公开在浏览器使用；service_role 一律拒绝 */
  anonKey: string;
}

export interface CloudProfile {
  id: string;
  storeId: string;
  role: UserRole;
  displayName: string;
}

export interface CloudSession {
  accessToken: string;
  refreshToken: string;
  /** 毫秒时间戳 */
  expiresAt: number;
  email: string;
  profile: CloudProfile;
}

export interface RemoteState {
  version: number;
  state: unknown;
  updatedAt: string | null;
  updatedBy: string | null;
}

export type CloudErrorCode =
  | 'INVALID_URL'
  | 'INVALID_KEY'
  | 'SERVICE_ROLE_KEY'
  | 'NETWORK'
  | 'AUTH_FAILED'
  | 'SESSION_EXPIRED'
  | 'NO_PROFILE'
  | 'VERSION_CONFLICT'
  | 'REMOTE_ERROR'
  | 'MALFORMED_RESPONSE';

export class CloudError extends Error {
  constructor(
    readonly code: CloudErrorCode,
    message?: string,
    readonly detail?: Record<string, unknown>
  ) {
    super(message ? `${code}: ${message}` : code);
    this.name = 'CloudError';
  }
}

/** 只依赖 fetch 的最小抽象，便于单测注入假实现 */
export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string }
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export const httpFetch: FetchLike = (url, init) => fetch(url, init);

export const CLOUD_CONFIG_KEY = 'chuncang-cloud';
export const CLOUD_SESSION_KEY = 'chuncang-cloud.session';
export const CLOUD_VERSION_KEY = 'chuncang-cloud.version';

const ROLES: readonly UserRole[] = ['boss', 'sales', 'warehouse', 'finance'];

/* ===== 纯函数：配置校验 ===== */

export function normalizeUrl(input: string): string | null {
  const raw = input.trim();
  if (!raw) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  // 生产必须 https，只有本机调试允许 http
  if (parsed.protocol === 'http:' && parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') return null;
  return `${parsed.protocol}//${parsed.host}`;
}

function base64UrlDecode(segment: string): string | null {
  try {
    const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    return atob(padded);
  } catch {
    return null;
  }
}

export interface AnonKeyInfo {
  role: string | null;
  projectRef: string | null;
}

/** 解析 anon key 的 JWT payload；无法解析即视为无效（占位符会解析失败） */
export function parseAnonKey(key: string): AnonKeyInfo | null {
  const parts = key.trim().split('.');
  if (parts.length !== 3) return null;
  const payload = parts[1];
  if (!payload) return null;
  const decoded = base64UrlDecode(payload);
  if (!decoded) return null;
  const parsed = parseJson(decoded);
  const record = asRecord(parsed);
  if (!record) return null;
  const role = typeof record.role === 'string' ? record.role : null;
  const ref = typeof record.ref === 'string' ? record.ref : null;
  if (!role) return null;
  return { role, projectRef: ref };
}

export type ConfigProblem = 'INVALID_URL' | 'INVALID_KEY' | 'SERVICE_ROLE_KEY';

export function validateConfig(url: string, anonKey: string): { ok: true; config: CloudConfig } | { ok: false; problem: ConfigProblem } {
  const normalized = normalizeUrl(url);
  if (!normalized) return { ok: false, problem: 'INVALID_URL' };
  const key = anonKey.trim();
  const info = parseAnonKey(key);
  if (!info) return { ok: false, problem: 'INVALID_KEY' };
  if (info.role === 'service_role') return { ok: false, problem: 'SERVICE_ROLE_KEY' };
  if (info.role !== 'anon' && info.role !== 'authenticated') return { ok: false, problem: 'INVALID_KEY' };
  return { ok: true, config: { url: normalized, anonKey: key } };
}

export function loadConfig(storage: StorageLike | null): CloudConfig | null {
  if (!storage) return null;
  const raw = storage.getItem(CLOUD_CONFIG_KEY);
  if (!raw) return null;
  const record = asRecord(parseJson(raw));
  if (!record) return null;
  const url = typeof record.url === 'string' ? record.url : '';
  const anonKey = typeof record.anonKey === 'string' ? record.anonKey : '';
  const checked = validateConfig(url, anonKey);
  return checked.ok ? checked.config : null;
}

export function saveConfig(storage: StorageLike | null, config: CloudConfig): void {
  if (!storage) return;
  storage.setItem(CLOUD_CONFIG_KEY, JSON.stringify({ url: config.url, anonKey: config.anonKey }));
}

export function clearConfig(storage: StorageLike | null): void {
  if (!storage) return;
  storage.removeItem(CLOUD_CONFIG_KEY);
  storage.removeItem(CLOUD_SESSION_KEY);
  storage.removeItem(CLOUD_VERSION_KEY);
}

/* ===== 纯函数：同步判定 ===== */

export interface PushPlan {
  kind: 'insert' | 'update';
  nextVersion: number;
}

/** 乐观锁：只有本地版本与云端一致才允许写，否则必须重新拉取 */
export function planPush(baseVersion: number, remoteVersion: number | null): PushPlan {
  if (!Number.isSafeInteger(baseVersion) || baseVersion < 0) {
    throw new CloudError('VERSION_CONFLICT', 'invalid local version', { baseVersion });
  }
  if (remoteVersion === null) return { kind: 'insert', nextVersion: baseVersion + 1 };
  if (remoteVersion === baseVersion) return { kind: 'update', nextVersion: baseVersion + 1 };
  throw new CloudError('VERSION_CONFLICT', 'remote version changed', { baseVersion, remoteVersion });
}

export function sessionIsFresh(session: CloudSession, now: number): boolean {
  return session.expiresAt - now > 60_000;
}

export function parseRole(value: unknown): UserRole | null {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value) ? (value as UserRole) : null;
}

export function parseProfile(value: unknown): CloudProfile | null {
  const record = asRecord(value);
  if (!record) return null;
  const id = typeof record.id === 'string' ? record.id : '';
  const storeId = typeof record.store_id === 'string' ? record.store_id : '';
  const role = parseRole(record.role);
  if (!id || !storeId || !role) return null;
  return {
    id,
    storeId,
    role,
    displayName: typeof record.display_name === 'string' ? record.display_name : ''
  };
}

export function parseRemoteState(value: unknown): RemoteState | null {
  const record = asRecord(value);
  if (!record) return null;
  const version = typeof record.version === 'number' ? record.version : Number(record.version);
  if (!Number.isSafeInteger(version) || version < 0) return null;
  return {
    version,
    state: record.state,
    updatedAt: typeof record.updated_at === 'string' ? record.updated_at : null,
    updatedBy: typeof record.updated_by === 'string' ? record.updated_by : null
  };
}

/* ===== 会话持久化 ===== */

export function saveSession(storage: StorageLike | null, session: CloudSession): void {
  if (!storage) return;
  storage.setItem(CLOUD_SESSION_KEY, JSON.stringify(session));
}

export function loadSession(storage: StorageLike | null): CloudSession | null {
  if (!storage) return null;
  const record = asRecord(parseJson(storage.getItem(CLOUD_SESSION_KEY) ?? ''));
  if (!record) return null;
  const profile = parseProfile({
    id: asRecord(record.profile)?.id,
    store_id: asRecord(record.profile)?.storeId,
    role: asRecord(record.profile)?.role,
    display_name: asRecord(record.profile)?.displayName
  });
  const accessToken = typeof record.accessToken === 'string' ? record.accessToken : '';
  const refreshToken = typeof record.refreshToken === 'string' ? record.refreshToken : '';
  const expiresAt = typeof record.expiresAt === 'number' ? record.expiresAt : 0;
  const email = typeof record.email === 'string' ? record.email : '';
  if (!accessToken || !refreshToken || !profile) return null;
  return { accessToken, refreshToken, expiresAt, email, profile };
}

export function clearSession(storage: StorageLike | null): void {
  if (!storage) return;
  storage.removeItem(CLOUD_SESSION_KEY);
}

export function loadSyncedVersion(storage: StorageLike | null): number | null {
  if (!storage) return null;
  const raw = storage.getItem(CLOUD_VERSION_KEY);
  if (raw === null) return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

export function saveSyncedVersion(storage: StorageLike | null, version: number): void {
  if (!storage) return;
  storage.setItem(CLOUD_VERSION_KEY, String(version));
}

/* ===== 网络调用 ===== */

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function publicHeaders(config: CloudConfig): Record<string, string> {
  return { apikey: config.anonKey, 'Content-Type': 'application/json', Accept: 'application/json' };
}

function sessionHeaders(config: CloudConfig, session: CloudSession): Record<string, string> {
  return {
    apikey: config.anonKey,
    Authorization: `Bearer ${session.accessToken}`,
    'Content-Type': 'application/json',
    Accept: 'application/json'
  };
}

async function call(
  fetchImpl: FetchLike,
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string }
): Promise<{ status: number; ok: boolean; text: string }> {
  let response: { ok: boolean; status: number; text(): Promise<string> };
  try {
    response = await fetchImpl(url, init);
  } catch (error) {
    throw new CloudError('NETWORK', error instanceof Error ? error.message : 'request failed');
  }
  const text = await response.text();
  return { status: response.status, ok: response.ok, text };
}

function errorMessage(text: string, status: number): string {
  const record = asRecord(parseJson(text));
  for (const key of ['msg', 'message', 'error_description', 'error', 'hint']) {
    const value = record?.[key];
    if (typeof value === 'string' && value) return value;
  }
  return `HTTP ${status}`;
}

function tokenPayload(record: Record<string, unknown>): { accessToken: string; refreshToken: string; expiresIn: number; userId: string; email: string } | null {
  const accessToken = typeof record.access_token === 'string' ? record.access_token : '';
  const refreshToken = typeof record.refresh_token === 'string' ? record.refresh_token : '';
  const expiresIn = typeof record.expires_in === 'number' ? record.expires_in : 3600;
  const user = asRecord(record.user);
  const userId = typeof user?.id === 'string' ? user.id : '';
  const email = typeof user?.email === 'string' ? user.email : '';
  if (!accessToken || !refreshToken || !userId) return null;
  return { accessToken, refreshToken, expiresIn, userId, email };
}

export async function fetchProfile(
  fetchImpl: FetchLike,
  config: CloudConfig,
  accessToken: string,
  userId: string,
  email: string
): Promise<CloudProfile> {
  const url = `${config.url}/rest/v1/profiles?select=id,store_id,role,display_name&id=eq.${encodeURIComponent(userId)}`;
  const response = await call(fetchImpl, url, {
    method: 'GET',
    headers: {
      apikey: config.anonKey,
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json'
    }
  });
  if (!response.ok) {
    throw new CloudError('NO_PROFILE', errorMessage(response.text, response.status), { status: response.status });
  }
  const rows = parseJson(response.text);
  if (!Array.isArray(rows)) throw new CloudError('MALFORMED_RESPONSE', 'profiles is not an array');
  const first = rows[0];
  const profile = parseProfile({ ...(asRecord(first) ?? {}), id: asRecord(first)?.id ?? userId });
  if (!profile) {
    throw new CloudError('NO_PROFILE', email || userId);
  }
  return profile.displayName ? profile : { ...profile, displayName: email };
}

export async function signIn(
  fetchImpl: FetchLike,
  config: CloudConfig,
  email: string,
  password: string,
  now = Date.now()
): Promise<CloudSession> {
  const response = await call(fetchImpl, `${config.url}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: publicHeaders(config),
    body: JSON.stringify({ email: email.trim(), password })
  });
  if (!response.ok) {
    throw new CloudError('AUTH_FAILED', errorMessage(response.text, response.status), { status: response.status });
  }
  const payload = tokenPayload(asRecord(parseJson(response.text)) ?? {});
  if (!payload) throw new CloudError('MALFORMED_RESPONSE', 'token response missing fields');
  const profile = await fetchProfile(fetchImpl, config, payload.accessToken, payload.userId, payload.email);
  return {
    accessToken: payload.accessToken,
    refreshToken: payload.refreshToken,
    expiresAt: now + payload.expiresIn * 1000,
    email: payload.email || email.trim(),
    profile
  };
}

export async function refreshSession(
  fetchImpl: FetchLike,
  config: CloudConfig,
  session: CloudSession,
  now = Date.now()
): Promise<CloudSession> {
  const response = await call(fetchImpl, `${config.url}/auth/v1/token?grant_type=refresh_token`, {
    method: 'POST',
    headers: publicHeaders(config),
    body: JSON.stringify({ refresh_token: session.refreshToken })
  });
  if (!response.ok) {
    throw new CloudError('SESSION_EXPIRED', errorMessage(response.text, response.status), { status: response.status });
  }
  const payload = tokenPayload(asRecord(parseJson(response.text)) ?? {});
  if (!payload) throw new CloudError('MALFORMED_RESPONSE', 'refresh response missing fields');
  return {
    accessToken: payload.accessToken,
    refreshToken: payload.refreshToken,
    expiresAt: now + payload.expiresIn * 1000,
    email: session.email,
    profile: session.profile
  };
}

export async function ensureSession(
  fetchImpl: FetchLike,
  config: CloudConfig,
  session: CloudSession,
  now = Date.now()
): Promise<CloudSession> {
  if (sessionIsFresh(session, now)) return session;
  return refreshSession(fetchImpl, config, session, now);
}

export async function readRemoteVersion(
  fetchImpl: FetchLike,
  config: CloudConfig,
  session: CloudSession,
  storeId: string
): Promise<number | null> {
  const url = `${config.url}/rest/v1/app_state?select=version&store_id=eq.${encodeURIComponent(storeId)}`;
  const response = await call(fetchImpl, url, { method: 'GET', headers: sessionHeaders(config, session) });
  if (!response.ok) {
    throw new CloudError('REMOTE_ERROR', errorMessage(response.text, response.status), { status: response.status });
  }
  const rows = parseJson(response.text);
  if (!Array.isArray(rows)) throw new CloudError('MALFORMED_RESPONSE', 'app_state is not an array');
  if (rows.length === 0) return null;
  const version = asRecord(rows[0])?.version;
  const parsed = typeof version === 'number' ? version : Number(version);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export async function pullState(
  fetchImpl: FetchLike,
  config: CloudConfig,
  session: CloudSession,
  storeId: string
): Promise<RemoteState | null> {
  const url = `${config.url}/rest/v1/app_state?select=version,state,updated_at,updated_by&store_id=eq.${encodeURIComponent(storeId)}`;
  const response = await call(fetchImpl, url, { method: 'GET', headers: sessionHeaders(config, session) });
  if (!response.ok) {
    throw new CloudError('REMOTE_ERROR', errorMessage(response.text, response.status), { status: response.status });
  }
  const rows = parseJson(response.text);
  if (!Array.isArray(rows)) throw new CloudError('MALFORMED_RESPONSE', 'app_state is not an array');
  if (rows.length === 0) return null;
  const remote = parseRemoteState(rows[0]);
  if (!remote) throw new CloudError('MALFORMED_RESPONSE', 'app_state row invalid');
  return remote;
}

export async function pushState(
  fetchImpl: FetchLike,
  config: CloudConfig,
  session: CloudSession,
  storeId: string,
  state: unknown,
  baseVersion: number,
  now = Date.now()
): Promise<{ version: number; previousVersion: number | null }> {
  const remoteVersion = await readRemoteVersion(fetchImpl, config, session, storeId);
  const plan = planPush(baseVersion, remoteVersion);
  const body = JSON.stringify({
    store_id: storeId,
    version: plan.nextVersion,
    state,
    updated_at: new Date(now).toISOString(),
    updated_by: session.profile.id
  });
  const base = `${config.url}/rest/v1/app_state`;
  const headers = { ...sessionHeaders(config, session), Prefer: 'return=representation' };

  if (plan.kind === 'insert') {
    const response = await call(fetchImpl, base, { method: 'POST', headers, body });
    if (response.status === 409) {
      throw new CloudError('VERSION_CONFLICT', 'row already exists', { baseVersion, remoteVersion: null });
    }
    if (!response.ok) {
      throw new CloudError('REMOTE_ERROR', errorMessage(response.text, response.status), { status: response.status });
    }
    return { version: plan.nextVersion, previousVersion: null };
  }

  const url = `${base}?store_id=eq.${encodeURIComponent(storeId)}&version=eq.${baseVersion}`;
  const response = await call(fetchImpl, url, { method: 'PATCH', headers, body });
  if (!response.ok) {
    throw new CloudError('REMOTE_ERROR', errorMessage(response.text, response.status), { status: response.status });
  }
  const rows = parseJson(response.text);
  if (Array.isArray(rows) && rows.length === 0) {
    const latest = await readRemoteVersion(fetchImpl, config, session, storeId);
    throw new CloudError('VERSION_CONFLICT', 'no row updated', { baseVersion, remoteVersion: latest });
  }
  return { version: plan.nextVersion, previousVersion: remoteVersion };
}

/** 审计日志尽力而为：失败不影响主流程，返回是否写入成功 */
export async function writeAudit(
  fetchImpl: FetchLike,
  config: CloudConfig,
  session: CloudSession,
  storeId: string,
  action: string,
  detail?: string
): Promise<boolean> {
  try {
    const response = await call(fetchImpl, `${config.url}/rest/v1/audit_logs`, {
      method: 'POST',
      headers: { ...sessionHeaders(config, session), Prefer: 'return=minimal' },
      body: JSON.stringify({
        store_id: storeId,
        actor: session.profile.id,
        action,
        detail: detail ?? null
      })
    });
    return response.ok;
  } catch {
    return false;
  }
}
