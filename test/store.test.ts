import { describe, expect, it, vi } from 'vitest';
import { StorageSchemaError, createMemoryStorage, createStore, type StorageLike } from '../src/index.js';
import { defaults, prefsSchema } from './helpers.js';

const make = (storage: StorageLike, extra: object = {}) =>
  createStore({ key: 'prefs', schema: prefsSchema, defaultValue: defaults, storage, ...extra });

describe('basic read/write', () => {
  it('returns the default when empty and round-trips values in an envelope', () => {
    const storage = createMemoryStorage();
    const store = make(storage);
    expect(store.get()).toEqual(defaults);
    expect(store.set({ theme: 'dark', fontSize: 16 })).toEqual({ ok: true, value: { theme: 'dark', fontSize: 16 } });
    expect(JSON.parse(storage.getItem('prefs') as string)).toEqual({ v: 1, d: { theme: 'dark', fontSize: 16 } });
    expect(store.get()).toEqual({ theme: 'dark', fontSize: 16 });
  });

  it('supports functional updates', () => {
    const store = make(createMemoryStorage());
    store.set((p) => ({ ...p, fontSize: p.fontSize + 2 }));
    expect(store.get().fontSize).toBe(16);
  });

  it('refuses to write values that fail validation', () => {
    const storage = createMemoryStorage();
    const r = make(storage).set({ theme: 'neon', fontSize: 1 } as never);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error.code).toBe('validation');
    expect(storage.getItem('prefs')).toBeNull();
  });

  it('remove() clears the key', () => {
    const storage = createMemoryStorage();
    const store = make(storage);
    store.set({ theme: 'dark', fontSize: 1 });
    store.remove();
    expect(storage.getItem('prefs')).toBeNull();
    expect(store.get()).toEqual(defaults);
  });
});

describe('invalid data behavior', () => {
  it('reports malformed JSON as a typed parse error', () => {
    const r = make(createMemoryStorage({ prefs: '{oops' })).read();
    expect(!r.ok && r.error).toBeInstanceOf(StorageSchemaError);
    expect(!r.ok && r.error.code).toBe('parse');
  });

  it("'default' returns the default without touching storage", () => {
    const storage = createMemoryStorage({ prefs: '{oops' });
    expect(make(storage).get()).toEqual(defaults);
    expect(storage.getItem('prefs')).toBe('{oops');
  });

  it("'reset' removes the bad value", () => {
    const storage = createMemoryStorage({ prefs: JSON.stringify({ v: 1, d: { theme: 'x' } }) });
    expect(make(storage, { onInvalid: 'reset' }).get()).toEqual(defaults);
    expect(storage.getItem('prefs')).toBeNull();
  });

  it("'error' throws the typed error", () => {
    const store = make(createMemoryStorage({ prefs: '[]' }), { onInvalid: 'error' });
    expect(() => store.get()).toThrow(StorageSchemaError);
  });

  it('a recovery callback receives the error', () => {
    const cb = vi.fn((_error: unknown) => ({ theme: 'dark' as const, fontSize: 99 }));
    expect(make(createMemoryStorage({ prefs: 'nope' }), { onInvalid: cb }).get().fontSize).toBe(99);
    expect(cb.mock.calls[0]?.[0]).toMatchObject({ code: 'parse' });
  });

  it('rejects data written by a newer version', () => {
    const r = make(createMemoryStorage({ prefs: JSON.stringify({ v: 5, d: defaults }) })).read();
    expect(!r.ok && r.error.code).toBe('future-version');
  });
});

describe('storage failures', () => {
  it('reports unavailable storage', () => {
    const store = createStore({ key: 'k', schema: prefsSchema, defaultValue: defaults, storage: () => undefined });
    const r = store.read();
    expect(!r.ok && r.error.code).toBe('unavailable');
    expect(store.get()).toEqual(defaults);
    const w = store.set(defaults);
    expect(!w.ok && w.error.code).toBe('unavailable');
  });

  it('classifies quota and security errors', () => {
    const quota: StorageLike = {
      getItem: () => null,
      removeItem: () => {},
      setItem: () => {
        throw Object.assign(new Error('full'), { name: 'QuotaExceededError' });
      },
    };
    const w = make(quota).set(defaults);
    expect(!w.ok && w.error.code).toBe('quota');

    const denied: StorageLike = {
      getItem: () => {
        throw Object.assign(new Error('denied'), { name: 'SecurityError' });
      },
      setItem: () => {
        throw Object.assign(new Error('denied'), { name: 'SecurityError' });
      },
      removeItem: () => {},
    };
    const r = make(denied).read();
    expect(!r.ok && r.error.code).toBe('security');
    const w2 = make(denied).set(defaults);
    expect(!w2.ok && w2.error.code).toBe('security');
  });

  it('works when the default localStorage is missing (Node/SSR)', () => {
    const store = createStore({ key: 'k', schema: prefsSchema, defaultValue: defaults });
    expect(store.get()).toEqual(defaults);
    expect(store.getServerSnapshot()).toEqual(defaults);
  });
});

describe('migrations', () => {
  const v3 = {
    version: 3,
    migrations: {
      0: (legacy: unknown) => ({ dark: legacy === 'dark' }),
      1: (d: unknown) => ({ theme: (d as { dark: boolean }).dark ? 'dark' : 'light' }),
      2: (d: unknown) => ({ ...(d as object), fontSize: 14 }),
    },
  };

  it('runs the full chain from legacy data and writes back once', () => {
    const storage = createMemoryStorage({ prefs: JSON.stringify('dark') });
    expect(make(storage, v3).get()).toEqual({ theme: 'dark', fontSize: 14 });
    expect(JSON.parse(storage.getItem('prefs') as string)).toEqual({ v: 3, d: { theme: 'dark', fontSize: 14 } });
  });

  it('starts from the stored version', () => {
    const storage = createMemoryStorage({ prefs: JSON.stringify({ v: 2, d: { theme: 'light' } }) });
    expect(make(storage, v3).get()).toEqual({ theme: 'light', fontSize: 14 });
  });

  it('does not overwrite stored data when a migration fails', () => {
    const original = JSON.stringify({ v: 1, d: { dark: true } });
    const storage = createMemoryStorage({ prefs: original });
    const failing = { version: 3, migrations: { ...v3.migrations, 2: () => { throw new Error('boom'); } } };
    const r = make(storage, failing).read();
    expect(!r.ok && r.error.code).toBe('migration');
    expect(storage.getItem('prefs')).toBe(original);
  });

  it('reports a missing migration step', () => {
    const r = make(createMemoryStorage({ prefs: JSON.stringify({ v: 1, d: {} }) }), { version: 2 }).read();
    expect(!r.ok && r.error.code).toBe('migration');
  });

  it('does not write back when the migrated value fails validation', () => {
    const original = JSON.stringify({ v: 1, d: { dark: true } });
    const storage = createMemoryStorage({ prefs: original });
    const bad = { version: 2, migrations: { 1: () => ({ theme: 'neon' }) } };
    expect(make(storage, bad).read().ok).toBe(false);
    expect(storage.getItem('prefs')).toBe(original);
  });

  it('is deterministic', () => {
    const a = make(createMemoryStorage({ prefs: JSON.stringify('dark') }), v3).get();
    const b = make(createMemoryStorage({ prefs: JSON.stringify('dark') }), v3).get();
    expect(a).toEqual(b);
  });

  it('validates the version option', () => {
    expect(() => make(createMemoryStorage(), { version: 0 })).toThrow(RangeError);
  });
});

describe('subscriptions and cross-tab sync', () => {
  function fakeWindow() {
    const target = new EventTarget();
    return {
      target,
      emit(key: string | null, storageArea: unknown) {
        const e = new Event('storage') as Event & { key: string | null; storageArea: unknown };
        Object.assign(e, { key, storageArea });
        target.dispatchEvent(e);
      },
    };
  }

  it('getSnapshot keeps identity until the value changes', () => {
    const store = make(createMemoryStorage());
    const a = store.getSnapshot();
    expect(store.getSnapshot()).toBe(a);
    store.set({ theme: 'dark', fontSize: 1 });
    expect(store.getSnapshot()).not.toBe(a);
  });

  it('notifies subscribers once per local write', () => {
    const store = make(createMemoryStorage());
    const l = vi.fn();
    store.subscribe(l);
    store.set({ theme: 'dark', fontSize: 1 });
    expect(l).toHaveBeenCalledTimes(1);
  });

  it('notifies once for a cross-tab change and ignores echoes and other keys', () => {
    const storage = createMemoryStorage();
    const w = fakeWindow();
    const store = make(storage, { crossTab: true, eventTarget: w.target });
    const l = vi.fn();
    store.subscribe(l);
    store.getSnapshot();

    storage.setItem('prefs', JSON.stringify({ v: 1, d: { theme: 'dark', fontSize: 20 } }));
    w.emit('prefs', storage);
    expect(l).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().fontSize).toBe(20);

    w.emit('prefs', storage); // same raw value: no echo
    w.emit('other', storage);
    w.emit('prefs', createMemoryStorage()); // different storage area
    expect(l).toHaveBeenCalledTimes(1);
  });

  it('dispose and unsubscribe remove the storage listener', () => {
    const w = fakeWindow();
    const add = vi.spyOn(w.target, 'addEventListener');
    const rm = vi.spyOn(w.target, 'removeEventListener');
    const store = make(createMemoryStorage(), { crossTab: true, eventTarget: w.target });
    const unsub = store.subscribe(() => {});
    expect(add).toHaveBeenCalledTimes(1);
    unsub();
    expect(rm).toHaveBeenCalledTimes(1);
    store.subscribe(() => {});
    store.dispose();
    expect(rm).toHaveBeenCalledTimes(2);
    const l = vi.fn();
    store.subscribe(l);
    store.set(defaults);
    expect(l).not.toHaveBeenCalled();
  });
});
