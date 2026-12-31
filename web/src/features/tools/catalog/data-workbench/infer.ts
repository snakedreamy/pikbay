import { column, MAX_BYTES, MAX_FIELD, type Sheet } from './table';

type Step = string | { col: string; part: string; op: string };
interface Piece {
  step: Step;
  cost: number;
  get: (row: string[]) => string | undefined;
}
export interface Suggestion {
  steps: Step[];
  values: (string | undefined)[];
}
const words = (s: string) => s.match(/\p{L}+|\d+/gu) ?? [];
const digits = (s: string) => s.match(/\d+/g) ?? [];

/** 以第一条示例构造投影候选，其他非空结果作为硬约束，不把示例行号当规则。 */
function projections(row: string[], target: number, example: string) {
  const pieces: Piece[] = [];
  row.forEach((text, index) => {
    if (index === target || !text || text.length > 2048) return;
    const source = column(index);
    function add(label: string, get: (s: string) => string | undefined, cost = 2) {
      const value = get(text);
      if (!value) return;
      const variants: [string, (s: string) => string][] = [['', (s) => s]];
      if (value.toUpperCase() !== value.toLowerCase())
        variants.push(
          ['↑', (s) => s.toUpperCase()],
          ['↓', (s) => s.toLowerCase()],
          ['Aa', (s) => s[0].toUpperCase() + s.slice(1).toLowerCase()]
        );
      if (/^\d+$/.test(value)) {
        for (const n of [2, 3, 4, 5, 6, 8])
          if (n > value.length) variants.push([`0×${n}`, (s) => s.padStart(n, '0')]);
      }
      // 第一行原本就可能是大写，不能在检查后续示例前合并同值的变换。
      for (const [op, transform] of variants) {
        const out = transform(value);
        if (!example.includes(out)) continue;
        pieces.push({
          step: { col: source, part: label, op },
          cost: cost + Number(!!op),
          get: (r) => {
            const s = r[index];
            if (!s || s.length > 2048) return;
            const v = get(s);
            return v ? transform(v) : undefined;
          },
        });
      }
    }
    add('', (s) => s, 1);
    if (text.trim() !== text) add('[trim]', (s) => s.trim());
    for (const [extract, key] of [
      [words, ''],
      [digits, '#'],
    ] as const) {
      const parts = extract(text);
      for (let i = 0; i < Math.min(parts.length, 24); i++) {
        add(`[${key}${i + 1}]`, (s) => extract(s)[i]);
        if (i === parts.length - 1 && i > 0) add(`[${key}-1]`, (s) => extract(s).at(-1), 3);
      }
    }
    if (/\d{8}/.test(text)) {
      add('[Y-M-D]', (s) =>
        s
          .match(/(?:^|\D)(\d{4})(\d\d)(\d\d)(?!\d)/)
          ?.slice(1)
          .join('-')
      );
      add('[h:m:s]', (s) =>
        s
          .match(/(?:^|\D)(\d\d)(\d\d)(\d\d)(?!\d)/)
          ?.slice(1)
          .join(':')
      );
    }
    const date = (s: string) => s.match(/^(\d{4})[年./-](\d{1,2})[月./-](\d{1,2})日?$/);
    if (date(text))
      for (const sep of ['-', '/', '.'])
        add(
          `[Y${sep}M${sep}D]`,
          (s) => {
            const d = date(s);
            if (
              !d ||
              +d[2] < 1 ||
              +d[2] > 12 ||
              +d[3] < 1 ||
              +d[3] > new Date(Date.UTC(+d[1], +d[2], 0)).getUTCDate()
            )
              return;
            return [d[1], d[2].padStart(2, '0'), d[3].padStart(2, '0')].join(sep);
          },
          1
        );
    const mask = example.match(/^([^*]+)(\*+)([^*]+)$/);
    if (mask)
      add(
        '[***]',
        (s) =>
          s.length === text.length && s.length > mask[1].length + mask[3].length
            ? s.slice(0, mask[1].length) + mask[2] + s.slice(-mask[3].length)
            : undefined,
        1
      );
    if (text.includes(example) && example.length >= 2 && text !== example) {
      const i = text.indexOf(example);
      add(
        `[${i + 1}:${i + example.length}]`,
        (s) => (s.length === text.length ? s.slice(i, i + example.length) : undefined),
        6
      );
    }
  });
  return pieces;
}

function evaluate(steps: Piece[], row: string[]) {
  let result = '';
  for (const step of steps) {
    const value = step.get(row);
    if (value === undefined || result.length + value.length > MAX_FIELD) return;
    result += value;
  }
  return result;
}

/** 有界最短路径搜索：优先整列和词段，常量只能与数据字段一起使用。 */
export function infer(rows: Sheet, target: number): Suggestion[] {
  const examples = rows.filter((r) => r[target] !== '');
  if (!examples.length || examples.length === rows.length) return [];
  const first = examples[0],
    expected = first[target];
  if (first.length > 33 || expected.length > 256) throw Error('examples');
  const pieces = projections(first, target, expected);
  const constraints = examples.slice(1, 5);
  type Path = { steps: Piece[]; score: number; fields: number };
  const paths: Path[][] = Array.from({ length: expected.length + 1 }, () => []);
  paths[0].push({ steps: [], score: 0, fields: 0 });
  const candidates = pieces.map((piece) => ({ piece, text: piece.get(first)! }));
  for (let i = 0; i < expected.length; i++) {
    const char = expected[i];
    const literal = {
      step: char,
      cost: /[\p{L}\d]/u.test(char) ? 5 : 1,
      get: () => char,
    };
    const choices = candidates.filter((c) => expected.startsWith(c.text, i));
    choices.push({ piece: literal, text: char });
    for (const path of paths[i]) {
      for (const { piece, text } of choices) {
        const fields = path.fields + Number(piece !== literal);
        if (fields > 12) continue;
        const dest = paths[i + text.length];
        const score = path.score + piece.cost;
        if (dest.length >= 16 && dest[15].score <= score) continue;
        const steps = [...path.steps, piece];
        if (
          constraints.some((row) => {
            const value = evaluate(steps, row);
            return value === undefined || !row[target].startsWith(value);
          })
        )
          continue;
        dest.push({ steps, fields, score });
        dest.sort((a, b) => a.score - b.score);
        dest.length = Math.min(16, dest.length);
      }
    }
  }
  const found: Suggestion[] = [];
  for (const path of paths[expected.length]) {
    if (!path.fields || !examples.every((row) => evaluate(path.steps, row) === row[target])) continue;
    let chars = 0;
    const values = rows.map((row) => {
      if (row[target]) return;
      const out = evaluate(path.steps, row);
      chars += out?.length ?? 0;
      if (chars > MAX_BYTES) throw Error('limit');
      return out;
    });
    if (!values.some(Boolean) || found.some((rule) => rule.values.every((v, i) => v === values[i])))
      continue;
    const steps: Step[] = [];
    for (const { step } of path.steps) {
      const last = steps.at(-1);
      if (typeof step === 'string' && typeof last === 'string') steps[steps.length - 1] = last + step;
      else steps.push(step);
    }
    found.push({ steps, values });
    if (found.length === 4) break;
  }
  return found;
}
