/** Anything with a `parse(unknown): T` method that throws on invalid input (zod, valibot wrappers, hand-written codecs). */
export interface Schema<T> {
  parse(input: unknown): T;
}

/** Minimal Web Storage interface, so tests and non-browser environments can inject their own. */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type StorageErrorCode =
  | 'unavailable'
  | 'parse'
  | 'validation'
  | 'migration'
  | 'future-version'
  | 'quota'
  | 'security'
  | 'write';

export class StorageSchemaError extends Error {
  readonly code: StorageErrorCode;
  readonly key: string;
  constructor(code: StorageErrorCode, key: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'StorageSchemaError';
    this.code = code;
    this.key = key;
  }
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: StorageSchemaError };

export type InvalidBehavior<T> = 'default' | 'reset' | 'error' | ((error: StorageSchemaError) => T);

export type Migration = (previous: unknown) => unknown;

export interface StoreOptions<T> {
  key: string;
  schema: Schema<T>;
  defaultValue: T | (() => T);
  /** Current schema version (integer >= 1). Default 1. */
  version?: number;
  /** `migrations[n]` upgrades data stored at version `n` to version `n + 1`. Version 0 means legacy, un-enveloped data. */
  migrations?: Readonly<Record<number, Migration>>;
  /** 'local' (default), 'session', a StorageLike, or a resolver. Resolved lazily, never at import time. */
  storage?: 'local' | 'session' | StorageLike | (() => StorageLike | undefined);
  /** What `get()` / `getSnapshot()` do when stored data is unreadable. Default 'default'. */
  onInvalid?: InvalidBehavior<T>;
  /** Listen to `storage` events from other tabs. Default false. */
  crossTab?: boolean;
  /** Event target for cross-tab events. Defaults to `globalThis` when it has addEventListener. */
  eventTarget?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
}

export interface Store<T> {
  readonly key: string;
  /** Reads, migrates and validates without side effects except writing back successful migrations. */
  read(): Result<T>;
  /** Returns the stored value, applying `onInvalid` when it cannot be read. */
  get(): T;
  set(value: T | ((previous: T) => T)): Result<T>;
  remove(): Result<void>;
  subscribe(listener: () => void): () => void;
  /** Cached snapshot with stable identity until the stored value changes (for useSyncExternalStore). */
  getSnapshot(): T;
  getServerSnapshot(): T;
  dispose(): void;
}

interface Envelope {
  v: number;
  d: unknown;
}

function isEnvelope(value: unknown): value is Envelope {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.keys(value).length === 2 &&
    typeof (value as Envelope).v === 'number' &&
    'd' in value
  );
}

function resolveWebStorage(kind: 'local' | 'session'): StorageLike | undefined {
  try {
    const s = (globalThis as Record<string, unknown>)[kind === 'local' ? 'localStorage' : 'sessionStorage'];
    return s as StorageLike | undefined;
  } catch {
    return undefined; // e.g. SecurityError when storage is disabled
  }
}

function classifyWriteError(key: string, err: unknown): StorageSchemaError {
  const name = (err as { name?: string } | null)?.name;
  if (name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED') {
    return new StorageSchemaError('quota', key, `Storage quota exceeded while writing "${key}"`, { cause: err });
  }
  if (name === 'SecurityError') {
    return new StorageSchemaError('security', key, `Storage access denied for "${key}"`, { cause: err });
  }
  return new StorageSchemaError('write', key, `Failed to write "${key}"`, { cause: err });
}

export function createStore<T>(options: StoreOptions<T>): Store<T> {
  const { key, schema } = options;
  const version = options.version ?? 1;
  if (!Number.isInteger(version) || version < 1) throw new RangeError('version must be an integer >= 1');
  const migrations = options.migrations ?? {};
  const onInvalid = options.onInvalid ?? 'default';
  const listeners = new Set<() => void>();
  let disposed = false;
  let cache: { raw: string | null; value: T } | undefined;
  let detach: (() => void) | undefined;

  const defaultValue = (): T =>
    typeof options.defaultValue === 'function' ? (options.defaultValue as () => T)() : options.defaultValue;

  const storage = (): StorageLike | undefined => {
    const s = options.storage ?? 'local';
    if (s === 'local' || s === 'session') return resolveWebStorage(s);
    if (typeof s === 'function') {
      try {
        return s();
      } catch {
        return undefined;
      }
    }
    return s;
  };

  const unavailable = (): StorageSchemaError =>
    new StorageSchemaError('unavailable', key, `Storage is not available for "${key}"`);

  function readRaw(): Result<string | null> {
    const s = storage();
    if (!s) return { ok: false, error: unavailable() };
    try {
      return { ok: true, value: s.getItem(key) };
    } catch (err) {
      return { ok: false, error: new StorageSchemaError('security', key, `Storage access denied for "${key}"`, { cause: err }) };
    }
  }

  function decode(raw: string): Result<{ value: T; migrated: boolean }> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      return { ok: false, error: new StorageSchemaError('parse', key, `Stored value for "${key}" is not valid JSON`, { cause: err }) };
    }
    let from = 0;
    let data: unknown = parsed;
    if (isEnvelope(parsed)) {
      from = parsed.v;
      data = parsed.d;
    }
    if (from > version) {
      return { ok: false, error: new StorageSchemaError('future-version', key, `Stored version ${from} for "${key}" is newer than ${version}`) };
    }
    for (let v = from; v < version; v++) {
      const step = migrations[v];
      if (!step) {
        return { ok: false, error: new StorageSchemaError('migration', key, `No migration from version ${v} for "${key}"`) };
      }
      try {
        data = step(data);
      } catch (err) {
        return { ok: false, error: new StorageSchemaError('migration', key, `Migration from version ${v} failed for "${key}"`, { cause: err }) };
      }
    }
    try {
      return { ok: true, value: { value: schema.parse(data), migrated: from !== version } };
    } catch (err) {
      return { ok: false, error: new StorageSchemaError('validation', key, `Stored value for "${key}" failed validation`, { cause: err }) };
    }
  }

  function encode(value: T): string {
    return JSON.stringify({ v: version, d: value } satisfies Envelope);
  }

  function writeRaw(raw: string): Result<void> {
    const s = storage();
    if (!s) return { ok: false, error: unavailable() };
    try {
      s.setItem(key, raw);
      return { ok: true, value: undefined };
    } catch (err) {
      return { ok: false, error: classifyWriteError(key, err) };
    }
  }

  function read(): Result<T> {
    const raw = readRaw();
    if (!raw.ok) return raw;
    if (raw.value === null) return { ok: true, value: defaultValue() };
    const decoded = decode(raw.value);
    if (!decoded.ok) return decoded;
    if (decoded.value.migrated) writeRaw(encode(decoded.value.value)); // write back only after the full chain succeeded
    return { ok: true, value: decoded.value.value };
  }

  function recover(error: StorageSchemaError): T {
    if (onInvalid === 'error') throw error;
    if (typeof onInvalid === 'function') return onInvalid(error);
    if (onInvalid === 'reset' && error.code !== 'unavailable' && error.code !== 'security') {
      const s = storage();
      try {
        s?.removeItem(key);
      } catch {
        // ignore: falling back to the default value anyway
      }
    }
    return defaultValue();
  }

  function get(): T {
    const r = read();
    return r.ok ? r.value : recover(r.error);
  }

  function currentRaw(): string | null {
    const r = readRaw();
    return r.ok ? r.value : null;
  }

  function notify(): void {
    for (const l of [...listeners]) l();
  }

  function refresh(): void {
    const raw = currentRaw();
    if (cache && cache.raw === raw) return;
    cache = undefined;
    notify();
  }

  function set(value: T | ((previous: T) => T)): Result<T> {
    let next: T;
    try {
      next = typeof value === 'function' ? (value as (p: T) => T)(get()) : value;
    } catch (err) {
      if (err instanceof StorageSchemaError) return { ok: false, error: err };
      throw err;
    }
    try {
      next = schema.parse(next);
    } catch (err) {
      return { ok: false, error: new StorageSchemaError('validation', key, `Refusing to write invalid value for "${key}"`, { cause: err }) };
    }
    const raw = encode(next);
    const w = writeRaw(raw);
    if (!w.ok) return w;
    cache = { raw, value: next };
    notify();
    return { ok: true, value: next };
  }

  function remove(): Result<void> {
    const s = storage();
    if (!s) return { ok: false, error: unavailable() };
    try {
      s.removeItem(key);
    } catch (err) {
      return { ok: false, error: classifyWriteError(key, err) };
    }
    refresh();
    return { ok: true, value: undefined };
  }

  function attach(): void {
    if (!options.crossTab || detach || disposed) return;
    const target =
      options.eventTarget ??
      (typeof (globalThis as { addEventListener?: unknown }).addEventListener === 'function'
        ? (globalThis as unknown as EventTarget)
        : undefined);
    if (!target) return;
    const handler = (event: Event): void => {
      const e = event as StorageEvent;
      if (e.key !== null && e.key !== key) return;
      const s = storage();
      if (e.storageArea && s && e.storageArea !== (s as unknown)) return;
      refresh();
    };
    target.addEventListener('storage', handler);
    detach = () => target.removeEventListener('storage', handler);
  }

  return {
    key,
    read,
    get,
    set,
    remove,
    subscribe(listener) {
      if (disposed) return () => {};
      listeners.add(listener);
      attach();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && detach) {
          detach();
          detach = undefined;
        }
      };
    },
    getSnapshot() {
      const raw = currentRaw();
      if (cache && cache.raw === raw) return cache.value;
      cache = { raw, value: get() };
      return cache.value;
    },
    getServerSnapshot: defaultValue,
    dispose() {
      disposed = true;
      listeners.clear();
      detach?.();
      detach = undefined;
      cache = undefined;
    },
  };
}

/** In-memory StorageLike for tests, SSR and environments without Web Storage. */
export function createMemoryStorage(initial: Record<string, string> = {}): StorageLike & { clear(): void; readonly size: number } {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
    clear: () => map.clear(),
    get size() {
      return map.size;
    },
  };
}
