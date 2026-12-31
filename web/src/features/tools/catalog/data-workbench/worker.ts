import { infer, type Suggestion } from './infer';
import { MAX_BYTES, normalize, parseSheet, type Sheet } from './table';

export type Job =
  | { type: 'parse'; raw: string; format: string }
  | { type: 'infer'; rows: Sheet; col: number }
  | {
      type: 'replace';
      rows: Sheet;
      left: number;
      right: number;
      search: string;
      replace: string;
      regex: boolean;
    };
export type Answer = { rows: Sheet } | { suggestions: Suggestion[] } | { error: string };

// 不可信正则只在可终止的 Worker 中执行。限制单次扩展，避免替换模式放大输入。
self.onmessage = ({ data }: MessageEvent<Job>) => {
  try {
    if (data.type === 'parse') self.postMessage({ rows: parseSheet(data.raw, data.format) });
    else if (data.type === 'infer') self.postMessage({ suggestions: infer(data.rows, data.col) });
    else {
      const re = data.regex ? new RegExp(data.search, 'gu') : null;
      let budget = MAX_BYTES;
      for (const row of data.rows) {
        for (let i = data.left; i <= data.right; i++) {
          const value = row[i];
          if (re) {
            let count = 0;
            for (const match of value.matchAll(re)) {
              if (++count * (data.replace.length + 1) > MAX_BYTES || match.length > 256)
                throw Error('limit');
            }
            if (
              count * data.replace.length * Math.max(1, value.length) > MAX_BYTES &&
              /\$[&`'\d<]/.test(data.replace)
            )
              throw Error('limit');
            row[i] = value.replace(re, data.replace);
          } else {
            if ((value.split(data.search).length - 1) * data.replace.length > MAX_BYTES)
              throw Error('limit');
            row[i] = value.replaceAll(data.search, () => data.replace);
          }
          budget -= row[i].length;
          if (budget < 0) throw Error('limit');
        }
      }
      self.postMessage({ rows: normalize(data.rows) });
    }
  } catch (e) {
    const key = e instanceof Error ? e.message : '';
    self.postMessage({
      error: ['limit', 'examples'].includes(key)
        ? key
        : data.type === 'replace'
          ? 'regexError'
          : 'wrong',
    });
  }
};
