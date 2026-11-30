// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createMemoryStorage, createStore } from '../src/index.js';
import { useStore } from '../src/react.js';
import { defaults, prefsSchema } from './helpers.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('useStore', () => {
  it('renders the value and re-renders on set', async () => {
    const store = createStore({ key: 'prefs', schema: prefsSchema, defaultValue: defaults, storage: createMemoryStorage() });
    let setter: ReturnType<typeof useStore<typeof defaults>>[1] | undefined;
    function View() {
      const [prefs, set] = useStore(store);
      setter = set;
      return createElement('span', null, `${prefs.theme}:${prefs.fontSize}`);
    }
    const el = document.createElement('div');
    const root = createRoot(el);
    await act(async () => root.render(createElement(View)));
    expect(el.textContent).toBe('light:14');
    await act(async () => {
      setter?.({ theme: 'dark', fontSize: 18 });
    });
    expect(el.textContent).toBe('dark:18');
    await act(async () => root.unmount());
  });

  it('uses the default on the server', () => {
    const store = createStore({ key: 'prefs', schema: prefsSchema, defaultValue: defaults, storage: createMemoryStorage({ prefs: JSON.stringify({ v: 1, d: { theme: 'dark', fontSize: 1 } }) }) });
    function View() {
      const [prefs] = useStore(store);
      return createElement('span', null, prefs.theme);
    }
    expect(renderToString(createElement(View))).toBe('<span>light</span>');
  });
});
