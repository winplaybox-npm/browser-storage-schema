# browser-storage-schema

[![CI](https://github.com/winplaybox-npm/browser-storage-schema/actions/workflows/ci.yml/badge.svg)](https://github.com/winplaybox-npm/browser-storage-schema/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/browser-storage-schema.svg)](https://www.npmjs.com/package/browser-storage-schema)

Typed, schema-validated, versioned `localStorage` / `sessionStorage` with ordered migrations, explicit invalid-data handling, cross-tab sync and SSR safety. Framework-free core, optional React hook, zero dependencies.

## Install

```sh
npm install browser-storage-schema
```

## Usage

```ts
import { createStore } from 'browser-storage-schema';
import { z } from 'zod'; // any object with parse(unknown): T works

const Prefs = z.object({ theme: z.enum(['light', 'dark']), fontSize: z.number() });

export const prefs = createStore({
  key: 'app:prefs',
  schema: Prefs,
  defaultValue: { theme: 'light', fontSize: 14 },
  version: 2,
  migrations: {
    1: (v1) => ({ ...(v1 as object), fontSize: 14 }), // v1 -> v2
  },
  onInvalid: 'reset',  // 'default' | 'reset' | 'error' | (error) => fallback
  crossTab: true,
});

prefs.get();                                  // typed value
prefs.set((p) => ({ ...p, theme: 'dark' }));  // Result<T>
const r = prefs.read();                       // { ok: true, value } | { ok: false, error }
const off = prefs.subscribe(() => console.log(prefs.getSnapshot()));
prefs.dispose();
```

### React

```tsx
import { useStore } from 'browser-storage-schema/react';

function ThemeToggle() {
  const [p, set] = useStore(prefs);
  return <button onClick={() => set({ ...p, theme: p.theme === 'dark' ? 'light' : 'dark' })}>{p.theme}</button>;
}
```

`useStore` uses `useSyncExternalStore`; on the server it renders `defaultValue`. React is an optional peer dependency and only used by the `/react` entry point.

## Behaviour

- **Storage format:** values are stored as `{"v": <version>, "d": <data>}`. Un-enveloped legacy values are treated as version `0`, so `migrations[0]` can adopt data written before this library.
- **Migrations:** `migrations[n]` upgrades version `n` to `n + 1`. The whole chain and the final schema validation must succeed before the upgraded value is written back; a failure never partially overwrites stored data.
- **Data from a newer app version** is reported as `future-version` and never overwritten implicitly (unless `onInvalid: 'reset'`).
- **Writes are validated** with the same schema; invalid values are rejected and not stored.
- **Errors** are `StorageSchemaError` with `code`: `unavailable`, `parse`, `validation`, `migration`, `future-version`, `quota`, `security`, `write`.
- **SSR:** importing the package never touches `window`, `document` or storage. Storage is resolved lazily on each operation; when it is missing, reads return the default and writes return `{ ok: false, error: { code: 'unavailable' } }`.
- **Cross-tab:** with `crossTab: true`, `storage` events for the same key and storage area notify subscribers once; unchanged raw values are ignored, so there are no echo loops. Listeners are attached on first subscribe and removed on last unsubscribe or `dispose()`.
- **Custom storage:** pass any `StorageLike` (`getItem`, `setItem`, `removeItem`). `createMemoryStorage()` is included for tests and non-browser environments.

## Security

Browser storage is **not** secure storage. Any script running on your origin (including injected XSS) can read and modify it, and values persist on shared devices. Never store tokens, passwords or personal data you would not want exposed. Treat stored data as untrusted input, which is why every read is validated.

## License

MIT
