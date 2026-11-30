import type { Schema } from '../src/index.js';

export interface Prefs {
  theme: 'light' | 'dark';
  fontSize: number;
}

export const prefsSchema: Schema<Prefs> = {
  parse(input) {
    const v = input as Prefs;
    if (typeof v !== 'object' || v === null) throw new TypeError('not an object');
    if (v.theme !== 'light' && v.theme !== 'dark') throw new TypeError('bad theme');
    if (typeof v.fontSize !== 'number') throw new TypeError('bad fontSize');
    return { theme: v.theme, fontSize: v.fontSize };
  },
};

export const defaults: Prefs = { theme: 'light', fontSize: 14 };
