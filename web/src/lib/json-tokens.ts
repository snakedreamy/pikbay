/**
 * Reformats whitespace directly over raw lexical tokens after `JSON.parse` validates syntax,
 * preserving 64-bit Snowflake IDs / `u64` integers (e.g. `9007199254740993`) and exact decimal mantissas
 * without IEEE 754 `Number` 53-bit precision loss.
 */
export function reformatValidJsonTokens(s: string, indentUnit: string | null): string {
  let i = 0;
  const n = s.length;

  const skipWs = () => {
    while (i < n) {
      const c = s[i];
      if (c === ' ' || c === '\t' || c === '\r' || c === '\n') i += 1;
      else break;
    }
  };

  const readStringRaw = (): string => {
    const start = i;
    i += 1;
    while (i < n) {
      const ch = s[i];
      if (ch === '\\') {
        i += 2;
      } else if (ch === '"') {
        i += 1;
        break;
      } else {
        i += 1;
      }
    }
    return s.slice(start, i);
  };

  const readScalarRaw = (): string => {
    const start = i;
    while (i < n) {
      const ch = s[i];
      if (
        ch === ' ' ||
        ch === '\t' ||
        ch === '\r' ||
        ch === '\n' ||
        ch === ',' ||
        ch === ']' ||
        ch === '}' ||
        ch === ':'
      ) {
        break;
      }
      i += 1;
    }
    return s.slice(start, i);
  };

  const emitValue = (depth: number): string => {
    skipWs();
    const ch = s[i];
    if (ch === '"') {
      return readStringRaw();
    }
    if (ch === '[') {
      i += 1;
      skipWs();
      if (s[i] === ']') {
        i += 1;
        return '[]';
      }
      const items: string[] = [];
      while (i < n) {
        items.push(emitValue(depth + 1));
        skipWs();
        if (s[i] === ',') {
          i += 1;
          continue;
        }
        if (s[i] === ']') {
          i += 1;
          break;
        }
      }
      if (indentUnit === null) {
        return `[${items.join(',')}]`;
      }
      const innerPad = `\n${indentUnit.repeat(depth + 1)}`;
      const outerPad = `\n${indentUnit.repeat(depth)}`;
      return `[${innerPad}${items.join(`,${innerPad}`)}${outerPad}]`;
    }
    if (ch === '{') {
      i += 1;
      skipWs();
      if (s[i] === '}') {
        i += 1;
        return '{}';
      }
      const pairs: string[] = [];
      while (i < n) {
        skipWs();
        const keyRaw = readStringRaw();
        skipWs();
        i += 1; // ':'
        const valRaw = emitValue(depth + 1);
        pairs.push(indentUnit === null ? `${keyRaw}:${valRaw}` : `${keyRaw}: ${valRaw}`);
        skipWs();
        if (s[i] === ',') {
          i += 1;
          continue;
        }
        if (s[i] === '}') {
          i += 1;
          break;
        }
      }
      if (indentUnit === null) {
        return `{${pairs.join(',')}}`;
      }
      const innerPad = `\n${indentUnit.repeat(depth + 1)}`;
      const outerPad = `\n${indentUnit.repeat(depth)}`;
      return `{${innerPad}${pairs.join(`,${innerPad}`)}${outerPad}}`;
    }
    return readScalarRaw();
  };

  return emitValue(0);
}
