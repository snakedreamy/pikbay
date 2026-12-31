export type Sheet = string[][];
export const MAX_BYTES = 4 * 1024 * 1024;
export const MAX_ROWS = 20_000;
export const MAX_COLS = 128;
export const MAX_CELLS = 200_000;
export const MAX_FIELD = 32_768;
const encoder = new TextEncoder();

/** 表格以文本为唯一存储形式，保留前导零、空字段及长整数。 */
export function normalize(rows: Sheet): Sheet {
  if (!rows.length) throw Error('wrong');
  let width = 1,
    length = 0;
  for (const row of rows) {
    width = Math.max(width, row.length);
    if (width > MAX_COLS || rows.length > MAX_ROWS || width * rows.length > MAX_CELLS)
      throw Error('limit');
    for (const field of row) {
      length += field.length;
      if (length > MAX_BYTES || field.length > MAX_FIELD) throw Error('limit');
    }
  }
  if (length * 3 > MAX_BYTES) {
    let bytes = 0;
    for (const row of rows) {
      bytes += encoder.encode(row.join('')).length;
      if (bytes > MAX_BYTES) throw Error('limit');
    }
  }
  return rows.map((row) =>
    row.length === width ? row : row.concat(Array(width - row.length).fill(''))
  );
}

/** 从 0 起算的列号转换为 A、B、…、AA。 */
export function column(index: number): string {
  return (
    (index >= 26 ? column(Math.floor(index / 26) - 1) : '') + String.fromCharCode(65 + (index % 26))
  );
}

function readDelimited(text: string, sep: string): Sheet {
  const rows: Sheet = [];
  let cells = 0;
  let row: string[] = [],
    field = '',
    quoted = false,
    ended = false;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') {
        quoted = false;
        ended = true;
      } else if (c === undefined) throw Error('wrong');
      else field += c;
    } else if (c === sep || c === '\n' || c === '\r' || c === undefined) {
      if (
        ++cells > MAX_CELLS ||
        row.length >= MAX_COLS ||
        rows.length >= MAX_ROWS ||
        field.length > MAX_FIELD
      )
        throw Error('limit');
      row.push(field);
      field = '';
      ended = false;
      if (c !== sep) {
        rows.push(row);
        row = [];
        if (c === '\r' && text[i + 1] === '\n') i++;
      }
    } else if (ended) throw Error('wrong');
    else if (c === '"' && !field) quoted = true;
    else field += c;
  }
  return rows;
}

// 数字 token 在解析前转为字符串；不对字符串内的内容或非法 JSON 做修正。
function readJson(text: string): Sheet {
  const parsed: unknown = JSON.parse(text);
  if (!Array.isArray(parsed) || !parsed.length || parsed.length > MAX_ROWS) throw Error('wrong');
  const values = JSON.parse(
    text.replace(/"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?/g, (token) =>
      token.startsWith('"') ? token : `"${token}"`
    )
  ) as unknown[];
  const scalar = (v: unknown) => {
    if (v && typeof v === 'object') throw Error('wrong');
    return v == null ? '' : String(v);
  };
  if (values.every(Array.isArray)) {
    if (values.some((row) => row.length > MAX_COLS || row.length * values.length > MAX_CELLS))
      throw Error('limit');
    return values.map((row) => row.map(scalar));
  }
  const fields = new Set<string>();
  for (const row of values) {
    if (typeof row !== 'object' || !row || Array.isArray(row)) throw Error('wrong');
    Object.keys(row).forEach((k) => fields.add(k));
    if (fields.size > MAX_COLS || fields.size * values.length > MAX_CELLS) throw Error('limit');
  }
  const keys = [...fields];
  if (!keys.length) throw Error('wrong');
  return [
    keys,
    ...values.map((row) =>
      keys.map((k) =>
        Object.hasOwn(row as object, k) ? scalar((row as Record<string, unknown>)[k]) : ''
      )
    ),
  ];
}

/** 依据跨行共享的空白带推断列，单个字段中的空格不单独分列。 */
function aligned(lines: string[]): Sheet {
  if (lines.length > MAX_ROWS) throw Error('limit');
  const widths = new Map<number, number>();
  const parts = lines.map((line) => {
    const parts: { start: number; text: string }[] = [];
    let pos = 0,
      spaces = 0;
    for (const c of line) {
      if (c === ' ' || c === '\t') {
        spaces++;
        pos += c === '\t' ? 8 - (pos % 8) : 1;
        continue;
      }
      if (!parts.length || spaces >= 2) {
        if (parts.length) widths.set(pos, (widths.get(pos) ?? 0) + 1);
        if (parts.length >= MAX_COLS) throw Error('limit');
        parts.push({ start: pos, text: '' });
      } else if (spaces) parts[parts.length - 1].text += ' ';
      parts[parts.length - 1].text += c;
      spaces = 0;
      pos += /[\u2e80-\u9fff\uff01-\uff60]|\p{Extended_Pictographic}/u.test(c) ? 2 : 1;
    }
    return parts;
  });
  const stops = [...widths]
    .filter(([, n]) => n >= Math.max(2, lines.length / 2))
    .map(([p]) => p)
    .sort((a, b) => a - b);
  if (stops.length >= MAX_COLS || stops.length * lines.length > MAX_CELLS) throw Error('limit');
  return parts.map((row) => {
    if (!stops.length || row.some((p, i) => i && !stops.includes(p.start)))
      return row.map((p) => p.text);
    const cells = Array<string>(stops.length + 1).fill('');
    for (const item of row) cells[stops.indexOf(item.start) + 1] = item.text;
    return cells;
  });
}

/** 解析外部数据；单列普通文本不解释引号或公式。 */
export function parseSheet(raw: string, format = 'auto'): Sheet {
  if (raw.includes('\0')) throw Error('wrong');
  if (raw.length > MAX_BYTES || new Blob([raw]).size > MAX_BYTES) throw Error('limit');
  const s = raw.replace(/^\uFEFF/, '').replace(/(?:\r\n?|\n)$/, '');
  if (format === 'auto') {
    const first = s.slice(0, 4096).split(/\r?\n/)[0];
    format = /^\s*\[\s*[[{]/.test(s)
      ? 'json'
      : first.includes('\t')
        ? 'tsv'
        : first.includes(',')
          ? 'csv'
          : /\S {2,}\S/.test(first) && s.includes('\n')
            ? 'fixed'
            : 'lines';
  }
  if (format === 'json') return normalize(readJson(s));
  if (format === 'csv' || format === 'tsv')
    return normalize(readDelimited(s, format === 'csv' ? ',' : '\t'));
  const lines = s.split(/\r\n?|\n/, MAX_ROWS + 1);
  if (lines.length > MAX_ROWS) throw Error('limit');
  return normalize(format === 'fixed' ? aligned(lines) : lines.map((x) => [x]));
}

/** 电子表格可以在带引号的字段中执行公式，不能只靠 CSV 引号保护。 */
export function encodeSheet(rows: Sheet, format: string) {
  if (format === 'json') return JSON.stringify(rows, null, 2);
  if (format === 'md') {
    const lines = rows.map(
      (row) =>
        '| ' + row.map((s) => s.replace(/[\\|<>]/g, '\\$&').replace(/[\r\n]+/g, ' ')).join(' | ') + ' |'
    );
    if (rows.length) lines.splice(1, 0, '|' + ' --- |'.repeat(rows[0].length));
    return lines.join('\n');
  }
  const sep = format === 'csv' ? ',' : '\t';
  return rows
    .map((row) =>
      row
        .map((value) => {
          const s =
            /^[\s\u0000-\u001f]*[=+@\-＝＋＠－]/.test(value) && !/^-\d+(?:\.\d+)?$/.test(value)
              ? "'" + value
              : value;
          return s.includes(sep) || /["\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
        })
        .join(sep)
    )
    .join('\r\n');
}

const MAX_DECIMAL = 100;
function decimal(s: string) {
  if (s.length > MAX_DECIMAL || !/^[+-]?\d+(?:\.\d+)?$/.test(s)) return;
  const places = s.includes('.') ? s.length - 1 - s.indexOf('.') : 0;
  return { value: BigInt(s.replace('.', '')), places };
}

/** 预计算定点数排序键，保留原文；文本自然排序，空值始终置底。 */
export function sortRows(rows: Sheet, col: number, descending: boolean): Sheet {
  const collator = new Intl.Collator(undefined, { numeric: true });
  const keys = rows.map((row) => {
    const text = row[col];
    const d = decimal(text);
    const number = d && d.value * 10n ** BigInt(MAX_DECIMAL - d.places);
    return { row, text, number };
  });
  keys.sort((a, b) => {
    if (!a.text || !b.text) return Number(!a.text) - Number(!b.text);
    const x = a.number,
      y = b.number;
    const diff =
      x !== undefined && y !== undefined
        ? x < y
          ? -1
          : x > y
            ? 1
            : 0
        : x !== y
          ? x === undefined
            ? 1
            : -1
          : collator.compare(a.text, b.text);
    return descending ? -diff : diff;
  });
  return keys.map(({ row }) => row);
}

/** 按十进制位数对齐，避免金额求和丢失精度。 */
export function totals(values: string[]) {
  let sum = 0n,
    count = 0,
    scale = 0;
  for (const s of values) {
    const d = decimal(s);
    if (!d) continue;
    if (d.places > scale) {
      sum *= 10n ** BigInt(d.places - scale);
      scale = d.places;
    }
    sum += d.value * 10n ** BigInt(scale - d.places);
    count++;
  }
  const digits = (sum < 0n ? -sum : sum).toString().padStart(scale + 1, '0');
  return {
    count,
    sum: (sum < 0n ? '-' : '') + (scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits),
  };
}
