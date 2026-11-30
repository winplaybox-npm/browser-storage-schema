import { useCallback, useSyncExternalStore } from 'react';
import type { Result, Store } from './index.js';

/** Subscribes a component to a store. Returns `[value, set]`. */
export function useStore<T>(store: Store<T>): [T, (value: T | ((previous: T) => T)) => Result<T>] {
  const value = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getServerSnapshot);
  const set = useCallback((next: T | ((previous: T) => T)) => store.set(next), [store]);
  return [value, set];
}
