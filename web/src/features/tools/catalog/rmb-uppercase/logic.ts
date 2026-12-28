// Lossless string-arithmetic RMB Chinese financial uppercase converter & reverse parser
// Complies with People's Bank of China settlement voucher rules (up to 9,999,999,999,999,999.99 CNY).

export type RmbUnitStyle = 'yuan' | 'traditional';
export type RmbDecimalMode = 'strict' | 'half-up';

export type RmbConversionError =
  | 'empty'
  | 'invalid_format'
  | 'too_many_decimals'
  | 'out_of_range';

export type RmbReverseError = 'empty' | 'invalid_uppercase' | 'out_of_range';

export type VoucherColumnGroup = 'wanyi' | 'yi' | 'wan' | 'yuan' | 'frac';

export interface VoucherCell {
  /** Column index from left to right */
  index: number;
  /** Short single-character column header in Chinese financial ledger order */
  header: string;
  /** Magnitude group used for subtle ledger divider styling */
  group: VoucherColumnGroup;
  /** Cell text: `'0'`..`'9'`, `'¥'`, `'-¥'`, or `''` */
  value: string;
  /** True when this cell holds the leading currency cap symbol (`¥` / `-¥`) */
  isCap: boolean;
}

export interface RmbConversionOptions {
  unitStyle?: RmbUnitStyle;
  decimalMode?: RmbDecimalMode;
}

export interface RmbConversionSuccess {
  ok: true;
  isNegative: boolean;
  integerDigits: string;
  jiao: number;
  fen: number;
  wasRounded: boolean;
  /** Pure financial uppercase without `人民币` prefix, e.g. `壹拾万零柒仟元伍角叁分` */
  uppercase: string;
  /** Voucher standard with `人民币` prefix, e.g. `人民币壹拾万零柒仟元伍角叁分` */
  prefixedUppercase: string;
  /** Dual contract phrasing, e.g. `人民币壹拾万零柒仟元伍角叁分（¥107,000.53）` */
  contractClause: string;
  /** Thousands-grouped currency string, e.g. `¥107,000.53` or `-¥325.04` */
  formattedCurrency: string;
  /** Normalized 2-decimal numeric string, e.g. `107000.53` */
  plainNumeric: string;
  /** Column-aligned accounting voucher cells (`亿 千 百 十 万 千 百 十 元 角 分`) */
  voucherCells: VoucherCell[];
}

export type RmbConversionResult =
  | RmbConversionSuccess
  | { ok: false; error: RmbConversionError };

export interface RmbReverseSuccess {
  ok: true;
  plainNumeric: string;
  /** False when input used simplified digits (`一二三十毛`), omitted `壹` before `拾`, etc. */
  isCanonicalPboc: boolean;
  conversion: RmbConversionSuccess;
}

export type RmbReverseResult =
  | RmbReverseSuccess
  | { ok: false; error: RmbReverseError };

const MAX_INTEGER_DIGITS = 16;

const CN_DIGITS = ['零', '壹', '贰', '叁', '肆', '伍', '陆', '柒', '捌', '玖'] as const;
const SMALL_UNITS = ['仟', '佰', '拾', ''] as const;

// Full 16 integer columns (from `仟万亿` 10^15 down to `元` 10^0) + 1 extra top cap slot + 2 fractional columns
const INTEGER_LEDGER_COLUMNS: ReadonlyArray<{ header: string; group: VoucherColumnGroup }> = [
  { header: '', group: 'wanyi' }, // Overflow cap column when all 16 integer digits are occupied
  { header: '仟', group: 'wanyi' },
  { header: '佰', group: 'wanyi' },
  { header: '拾', group: 'wanyi' },
  { header: '万', group: 'wanyi' },
  { header: '仟', group: 'yi' },
  { header: '佰', group: 'yi' },
  { header: '拾', group: 'yi' },
  { header: '亿', group: 'yi' },
  { header: '仟', group: 'wan' },
  { header: '佰', group: 'wan' },
  { header: '拾', group: 'wan' },
  { header: '万', group: 'wan' },
  { header: '仟', group: 'yuan' },
  { header: '佰', group: 'yuan' },
  { header: '拾', group: 'yuan' },
  { header: '元', group: 'yuan' },
];

function convertFourDigits(n: number): string {
  const d0 = Math.floor(n / 1000) % 10;
  const d1 = Math.floor(n / 100) % 10;
  const d2 = Math.floor(n / 10) % 10;
  const d3 = n % 10;
  const digits = [d0, d1, d2, d3];

  let out = '';
  let started = false;
  let pendingZero = false;

  for (let i = 0; i < 4; i += 1) {
    const d = digits[i]!;
    if (d === 0) {
      if (started) pendingZero = true;
    } else {
      if (pendingZero) {
        out += '零';
        pendingZero = false;
      }
      out += CN_DIGITS[d]! + SMALL_UNITS[i]!;
      started = true;
    }
  }
  return out;
}

function convertEightDigits(high4: number, low4: number): string {
  if (high4 === 0) return convertFourDigits(low4);
  if (low4 === 0) return `${convertFourDigits(high4)}万`;
  const needZero = high4 % 10 === 0 || low4 < 1000;
  return `${convertFourDigits(high4)}万${needZero ? '零' : ''}${convertFourDigits(low4)}`;
}

function formatIntegerChinese(intDigits: string): string {
  if (intDigits === '0') return '零';

  const padded = intDigits.padStart(MAX_INTEGER_DIGITS, '0');
  const g3 = Number(padded.slice(0, 4));
  const g2 = Number(padded.slice(4, 8));
  const g1 = Number(padded.slice(8, 12));
  const g0 = Number(padded.slice(12, 16));

  const hasYi = g3 > 0 || g2 > 0;
  const hasYuan = g1 > 0 || g0 > 0;

  if (hasYi && !hasYuan) {
    return `${convertEightDigits(g3, g2)}亿`;
  }
  if (!hasYi && hasYuan) {
    return convertEightDigits(g1, g0);
  }

  const yiPart = convertEightDigits(g3, g2);
  const yuanPart = convertEightDigits(g1, g0);
  const needZeroAfterYi = g2 % 10 === 0 || g1 < 1000;
  return `${yiPart}亿${needZeroAfterYi ? '零' : ''}${yuanPart}`;
}

export function formatThousandsCommas(intDigits: string): string {
  return intDigits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function buildVoucherCells(
  intDigits: string,
  jiao: number,
  fen: number,
  isNegative: boolean
): VoucherCell[] {
  // Minimum 9 integer columns (`亿 仟 佰 拾 万 仟 佰 拾 元`) matching standard Chinese vouchers,
  // automatically expanding leftward up to 16 integer columns + 1 cap column for larger amounts.
  const minIntCols = 9;
  const neededIntCols = Math.min(INTEGER_LEDGER_COLUMNS.length, Math.max(minIntCols, intDigits.length + 1));
  const startIdx = INTEGER_LEDGER_COLUMNS.length - neededIntCols;
  const activeIntCols = INTEGER_LEDGER_COLUMNS.slice(startIdx);

  const cells: VoucherCell[] = [];
  const digitStartOffset = activeIntCols.length - intDigits.length;
  const capOffset = digitStartOffset - 1;
  const capSymbol = isNegative ? '-¥' : '¥';

  for (let i = 0; i < activeIntCols.length; i += 1) {
    const col = activeIntCols[i]!;
    let value = '';
    let isCap = false;
    if (i === capOffset) {
      value = capSymbol;
      isCap = true;
    } else if (i >= digitStartOffset) {
      value = intDigits[i - digitStartOffset] ?? '';
    }
    cells.push({
      index: cells.length,
      header: col.header,
      group: col.group,
      value,
      isCap,
    });
  }

  cells.push({
    index: cells.length,
    header: '角',
    group: 'frac',
    value: String(jiao),
    isCap: false,
  });

  cells.push({
    index: cells.length,
    header: '分',
    group: 'frac',
    value: String(fen),
    isCap: false,
  });

  return cells;
}

interface ParsedPrefix {
  negative: boolean;
  body: string;
}

function stripSignAndCurrency(trimmed: string): ParsedPrefix | null {
  let rest = trimmed;
  let sawSign = false;
  let negative = false;
  let sawCurrency = false;

  // Allow at most one sign (`+`/`-`) and one currency prefix (`¥`/`￥`/`RMB`/`CNY`) in either order
  for (let step = 0; step < 2; step += 1) {
    rest = rest.trimStart();
    if (!sawSign && (rest.startsWith('-') || rest.startsWith('+'))) {
      sawSign = true;
      negative = rest.startsWith('-');
      rest = rest.slice(1);
      continue;
    }
    if (!sawCurrency) {
      const curMatch = rest.match(/^(?:[¥￥]|(?:RMB|CNY)(?![a-zA-Z]))/i);
      if (curMatch) {
        sawCurrency = true;
        rest = rest.slice(curMatch[0].length);
        continue;
      }
    }
    break;
  }

  rest = rest.trimStart();
  if (!rest) return null;
  // Reject duplicate signs or currency prefixes
  if (/^[+-]/.test(rest) || /^(?:[¥￥]|RMB|CNY)/i.test(rest)) {
    return null;
  }
  return { negative, body: rest };
}

function assembleConversion(
  isNegative: boolean,
  intDigits: string,
  jiao: number,
  fen: number,
  wasRounded: boolean,
  unitStyle: RmbUnitStyle
): RmbConversionSuccess {
  const yuanChar = unitStyle === 'traditional' ? '圆' : '元';
  const zhengChar = unitStyle === 'traditional' ? '正' : '整';
  const signPrefix = isNegative ? '负' : '';
  const intChinese = formatIntegerChinese(intDigits);

  let fracChinese = '';
  if (jiao === 0 && fen === 0) {
    fracChinese = zhengChar;
  } else if (jiao > 0 && fen === 0) {
    fracChinese = `${CN_DIGITS[jiao]}角`;
  } else if (jiao === 0 && fen > 0) {
    fracChinese = `零${CN_DIGITS[fen]}分`;
  } else {
    fracChinese = `${CN_DIGITS[jiao]}角${CN_DIGITS[fen]}分`;
  }

  const uppercase = `${signPrefix}${intChinese}${yuanChar}${fracChinese}`;
  const prefixedUppercase = `人民币${uppercase}`;
  const fracDigits = `${jiao}${fen}`;
  const plainNumeric = `${isNegative ? '-' : ''}${intDigits}.${fracDigits}`;
  const formattedCurrency = `${isNegative ? '-' : ''}¥${formatThousandsCommas(intDigits)}.${fracDigits}`;
  const contractClause = `${prefixedUppercase}（${formattedCurrency}）`;
  const voucherCells = buildVoucherCells(intDigits, jiao, fen, isNegative);

  return {
    ok: true,
    isNegative,
    integerDigits: intDigits,
    jiao,
    fen,
    wasRounded,
    uppercase,
    prefixedUppercase,
    contractClause,
    formattedCurrency,
    plainNumeric,
    voucherCells,
  };
}

/**
 * Converts an Arabic decimal amount string into PBOC-compliant RMB Chinese uppercase
 * using exact decimal string / BigInt arithmetic (never IEEE-754 floats).
 */
export function convertAmountToRmb(
  rawInput: string,
  options: RmbConversionOptions = {}
): RmbConversionResult {
  const unitStyle: RmbUnitStyle = options.unitStyle ?? 'yuan';
  const decimalMode: RmbDecimalMode = options.decimalMode ?? 'strict';

  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: false, error: 'empty' };
  }

  const prefixParsed = stripSignAndCurrency(trimmed);
  if (!prefixParsed) {
    return { ok: false, error: 'invalid_format' };
  }

  const { negative, body } = prefixParsed;
  if (/\s/.test(body)) {
    return { ok: false, error: 'invalid_format' };
  }

  const parts = body.split('.');
  if (parts.length > 2) {
    return { ok: false, error: 'invalid_format' };
  }

  const rawInt = parts[0] ?? '';
  const rawFrac = parts[1] ?? '';
  if (rawInt === '' && rawFrac === '') {
    return { ok: false, error: 'invalid_format' };
  }

  if (rawInt !== '') {
    if (rawInt.includes(',') && rawInt.includes('_')) {
      return { ok: false, error: 'invalid_format' };
    }
    if (rawInt.includes(',')) {
      // Accept standard 3-digit thousands (`1,234,567`) or Chinese 4-digit myriad (`1,2345,6789`) grouping;
      // reject ambiguous European comma decimals (`12,50`) or malformed commas.
      const validCommaGroup =
        /^\d{1,3}(?:,\d{3})+$/.test(rawInt) || /^\d{1,4}(?:,\d{4})+$/.test(rawInt);
      if (!validCommaGroup) {
        return { ok: false, error: 'invalid_format' };
      }
    } else if (rawInt.includes('_')) {
      if (!/^\d+(?:_\d+)+$/.test(rawInt)) {
        return { ok: false, error: 'invalid_format' };
      }
    } else if (!/^\d+$/.test(rawInt)) {
      return { ok: false, error: 'invalid_format' };
    }
  }

  if (rawFrac !== '' && !/^\d+$/.test(rawFrac)) {
    return { ok: false, error: 'invalid_format' };
  }

  let intDigits = rawInt.replace(/[,_]/g, '').replace(/^0+/, '') || '0';
  let jiao = Number(rawFrac[0] ?? '0');
  let fen = Number(rawFrac[1] ?? '0');
  const extraTail = rawFrac.slice(2);
  const hasExtraNonZero = /[1-9]/.test(extraTail);
  let wasRounded = false;

  if (hasExtraNonZero) {
    if (decimalMode === 'strict') {
      return { ok: false, error: 'too_many_decimals' };
    }
    // Pre-bound check before BigInt allocation to avoid parsing huge pathological strings
    if (intDigits.length > MAX_INTEGER_DIGITS + 1) {
      return { ok: false, error: 'out_of_range' };
    }
    const thirdDigit = Number(extraTail[0] ?? '0');
    let totalFen = BigInt(intDigits) * 100n + BigInt(jiao * 10 + fen);
    if (thirdDigit >= 5) {
      totalFen += 1n;
    }
    const intBig = totalFen / 100n;
    const rem = Number(totalFen % 100n);
    intDigits = intBig.toString();
    jiao = Math.floor(rem / 10);
    fen = rem % 10;
    wasRounded = true;
  }

  if (intDigits.length > MAX_INTEGER_DIGITS) {
    return { ok: false, error: 'out_of_range' };
  }

  const isZero = intDigits === '0' && jiao === 0 && fen === 0;
  const isNegative = negative && !isZero;

  return assembleConversion(isNegative, intDigits, jiao, fen, wasRounded, unitStyle);
}

// ---------------------------------------------------------------------------
// Reverse parser: Chinese RMB uppercase (and common colloquial variants) -> numeric
// ---------------------------------------------------------------------------

const STANDARD_DIGIT_MAP: Readonly<Record<string, number>> = {
  零: 0,
  壹: 1,
  贰: 2,
  叁: 3,
  肆: 4,
  伍: 5,
  陆: 6,
  柒: 7,
  捌: 8,
  玖: 9,
};

const VARIANT_CHAR_MAP: Readonly<Record<string, string>> = {
  〇: '零',
  一: '壹',
  二: '贰',
  两: '贰',
  貳: '贰',
  三: '叁',
  參: '叁',
  叄: '叁',
  四: '肆',
  五: '伍',
  六: '陆',
  陸: '陆',
  七: '柒',
  八: '捌',
  九: '玖',
  十: '拾',
  百: '佰',
  千: '仟',
  萬: '万',
  億: '亿',
  圓: '圆',
  块: '元',
  毛: '角',
};

const SMALL_UNIT_MAP: Readonly<Record<string, number>> = {
  仟: 1000,
  佰: 100,
  拾: 10,
};

interface FourGroupParse {
  value: number;
  nonStandard: boolean;
}

function parseFourDigitGroup(grp: string, isFirstGroup: boolean): FourGroupParse | null {
  if (!grp) return null;

  let nonStandard = false;
  let total = 0;
  let currentDigit: number | null = null;
  let lastUnit = 10000;
  let sawLeadingZero = false;
  let sawZeroSinceLastTerm = false;
  let termCount = 0;

  for (let i = 0; i < grp.length; i += 1) {
    const ch = grp[i]!;
    const digit = STANDARD_DIGIT_MAP[ch];

    if (digit === 0) {
      // Reject two consecutive `零零` or a pending unconsumed digit before `零` (e.g. `壹零`)
      if (currentDigit !== null || sawZeroSinceLastTerm) {
        return null;
      }
      if (termCount === 0) {
        if (isFirstGroup) return null;
        sawLeadingZero = true;
      }
      sawZeroSinceLastTerm = true;
      continue;
    }

    if (digit !== undefined) {
      // Reject two consecutive digits without an intervening unit (`壹贰`)
      if (currentDigit !== null) return null;
      currentDigit = digit;
      continue;
    }

    const unit = SMALL_UNIT_MAP[ch];
    if (unit !== undefined) {
      if (unit >= lastUnit) return null;
      if (currentDigit === null) {
        // Colloquial bare `拾` (`拾万元` / `拾贰元`) omits mandatory tamper-proof `壹`
        if (unit === 10 && termCount === 0) {
          currentDigit = 1;
          nonStandard = true;
        } else {
          return null;
        }
      }
      if (termCount === 0 && !isFirstGroup && !sawLeadingZero && unit < 1000) {
        nonStandard = true;
      }
      total += currentDigit * unit;
      currentDigit = null;
      lastUnit = unit;
      sawZeroSinceLastTerm = false;
      termCount += 1;
      continue;
    }

    return null;
  }

  // Trailing ones digit (`...叁拾肆` or `...零肆`)
  if (currentDigit !== null) {
    if (lastUnit <= 1) return null;
    // Reject colloquial unit-drop ambiguity like `壹仟贰` (1200 vs 1002) or `壹万贰` (12000 vs 10002)
    if (termCount > 0 && lastUnit >= 100 && !sawZeroSinceLastTerm) {
      return null;
    }
    if (termCount === 0 && !isFirstGroup && !sawLeadingZero) {
      return null;
    }
    total += currentDigit;
    currentDigit = null;
    sawZeroSinceLastTerm = false;
    termCount += 1;
  }

  // Reject dangling trailing `零` (`壹仟零` or bare `零`)
  if (sawZeroSinceLastTerm || termCount === 0 || total <= 0 || total > 9999) {
    return null;
  }

  return { value: total, nonStandard };
}

interface EightSectionParse {
  value: bigint;
  nonStandard: boolean;
}

function parseEightDigitSection(sec: string, isLeadingSection: boolean): EightSectionParse | null {
  if (!sec) return null;
  const parts = sec.split('万');
  if (parts.length > 2) return null;

  if (parts.length === 2) {
    const wanRaw = parts[0]!;
    const oneRaw = parts[1]!;
    const wanParsed = parseFourDigitGroup(wanRaw, isLeadingSection);
    if (!wanParsed) return null;
    if (!oneRaw) {
      return {
        value: BigInt(wanParsed.value) * 10000n,
        nonStandard: wanParsed.nonStandard,
      };
    }
    const oneParsed = parseFourDigitGroup(oneRaw, false);
    if (!oneParsed) return null;
    return {
      value: BigInt(wanParsed.value) * 10000n + BigInt(oneParsed.value),
      nonStandard: wanParsed.nonStandard || oneParsed.nonStandard,
    };
  }

  const singleParsed = parseFourDigitGroup(sec, isLeadingSection);
  if (!singleParsed) return null;
  return {
    value: BigInt(singleParsed.value),
    nonStandard: singleParsed.nonStandard,
  };
}

interface FracParse {
  jiao: number;
  fen: number;
  nonStandard: boolean;
}

function parseFractionalChinese(fracStr: string, hasIntegerPart: boolean): FracParse | null {
  if (!fracStr) {
    return { jiao: 0, fen: 0, nonStandard: false };
  }

  // Match optional leading `零`, optional `<D>角`, optional `零`, optional `<D>分`
  const m = fracStr.match(/^(零)?(?:([零壹贰叁肆伍陆柒捌玖])角)?(零)?(?:([零壹贰叁肆伍陆柒捌玖])分)?$/);
  if (!m) return null;

  const leadZero = Boolean(m[1]);
  const jiaoChar = m[2];
  const midZero = Boolean(m[3]);
  const fenChar = m[4];

  if (!jiaoChar && !fenChar) return null;
  if (leadZero && midZero) return null;

  let nonStandard = false;
  let jiao = 0;
  let fen = 0;

  if (jiaoChar) {
    jiao = STANDARD_DIGIT_MAP[jiaoChar] ?? 0;
    if (jiao === 0) {
      if (!fenChar || leadZero || midZero) return null;
      nonStandard = true;
    }
  }

  if (fenChar) {
    fen = STANDARD_DIGIT_MAP[fenChar] ?? 0;
    if (fen === 0) {
      if (!jiaoChar || midZero) return null;
      nonStandard = true;
    }
    if (!jiaoChar && hasIntegerPart && !leadZero) {
      // Missing mandatory `零` between `元` and `分` (e.g. `叁佰贰拾伍元肆分`)
      nonStandard = true;
    }
  } else if (midZero) {
    return null;
  }

  return { jiao, fen, nonStandard };
}

function isAcceptedPbocVariant(
  cleanedOriginal: string,
  convYuan: RmbConversionSuccess,
  convTrad: RmbConversionSuccess
): boolean {
  const candidates = new Set<string>();

  for (const conv of [convYuan, convTrad]) {
    const bases = [conv.uppercase, conv.prefixedUppercase];
    for (const b of bases) {
      candidates.add(b);
      // PBOC allows `整` / `正` after `角` when `分 === 0` (e.g. `壹仟肆佰零玖元伍角整`)
      if (conv.jiao > 0 && conv.fen === 0) {
        candidates.add(`${b}整`);
        candidates.add(`${b}正`);
      }
      // PBOC Article 4(3): when `万` or `元` digit is `0` and `仟` / `角` is non-zero,
      // `零` after `万` may be omitted and/or `零` after `元` before `角` may be included
      // (e.g. `壹拾万柒仟元零伍角叁分`, `壹仟陆佰捌拾元零叁角贰分`).
      const noWanZero = b.replace(/万零(?=[壹贰叁肆伍陆柒捌玖]仟)/g, '万');
      candidates.add(noWanZero);

      if (conv.integerDigits !== '0' && conv.integerDigits.endsWith('0') && conv.jiao > 0) {
        for (const variant of [b, noWanZero]) {
          const withYuanZero = variant.replace(/([元圆])(?=[壹贰叁肆伍陆柒捌玖]角)/, '$1零');
          candidates.add(withYuanZero);
          if (conv.fen === 0) {
            candidates.add(`${withYuanZero}整`);
            candidates.add(`${withYuanZero}正`);
          }
        }
      }
    }
  }

  return candidates.has(cleanedOriginal);
}

/**
 * Parses a Chinese RMB uppercase string back into exact numeric form and checks
 * whether the original phrasing conforms strictly to PBOC voucher rules.
 */
export function parseRmbUppercase(
  rawText: string,
  options: { unitStyle?: RmbUnitStyle } = {}
): RmbReverseResult {
  const unitStyle: RmbUnitStyle = options.unitStyle ?? 'yuan';
  const compact = rawText.replace(/\s+/g, '');
  if (!compact) {
    return { ok: false, error: 'empty' };
  }

  let usedVariantChar = false;
  let normalized = '';
  for (const ch of compact) {
    const mapped = VARIANT_CHAR_MAP[ch];
    if (mapped) {
      usedVariantChar = true;
      normalized += mapped;
    } else {
      normalized += ch;
    }
  }

  let body = normalized;
  if (body.startsWith('人民币')) {
    body = body.slice(3);
  }

  let isNegative = false;
  if (body.startsWith('负')) {
    isNegative = true;
    body = body.slice(1);
  }

  let hadTrailingZheng = false;
  if (body.endsWith('整') || body.endsWith('正')) {
    hadTrailingZheng = true;
    body = body.slice(0, -1);
  }

  if (!body) {
    return { ok: false, error: 'invalid_uppercase' };
  }

  const yuanMatches = [...body.matchAll(/[元圆]/g)];
  if (yuanMatches.length > 1) {
    return { ok: false, error: 'invalid_uppercase' };
  }

  let intVal = 0n;
  let fracStr = '';
  let structNonStandard = false;
  const hasYuan = yuanMatches.length === 1;

  if (hasYuan) {
    const yuanIdx = yuanMatches[0]!.index!;
    const intStr = body.slice(0, yuanIdx);
    fracStr = body.slice(yuanIdx + 1);
    if (!intStr) {
      return { ok: false, error: 'invalid_uppercase' };
    }

    if (intStr === '零') {
      intVal = 0n;
    } else {
      const yiParts = intStr.split('亿');
      if (yiParts.length > 2) {
        return { ok: false, error: 'invalid_uppercase' };
      }
      if (yiParts.length === 2) {
        const yiParsed = parseEightDigitSection(yiParts[0]!, true);
        if (!yiParsed) return { ok: false, error: 'invalid_uppercase' };
        let restVal = 0n;
        if (yiParts[1]!) {
          const restParsed = parseEightDigitSection(yiParts[1]!, false);
          if (!restParsed) return { ok: false, error: 'invalid_uppercase' };
          restVal = restParsed.value;
          if (restParsed.nonStandard) structNonStandard = true;
        }
        intVal = yiParsed.value * 1_0000_0000n + restVal;
        if (yiParsed.nonStandard) structNonStandard = true;
      } else {
        const secParsed = parseEightDigitSection(intStr, true);
        if (!secParsed) return { ok: false, error: 'invalid_uppercase' };
        intVal = secParsed.value;
        if (secParsed.nonStandard) structNonStandard = true;
      }
    }
  } else if (body.includes('角') || body.includes('分')) {
    // Sub-yuan voucher phrasing without `零元`, e.g. `伍角叁分` or `伍角整`
    if (/[拾佰仟万亿]/.test(body)) {
      return { ok: false, error: 'invalid_uppercase' };
    }
    intVal = 0n;
    fracStr = body;
  } else {
    // Pure integer uppercase omitting `元整`, e.g. `壹拾万零柒仟`
    structNonStandard = true;
    if (body === '零') {
      intVal = 0n;
    } else {
      const yiParts = body.split('亿');
      if (yiParts.length > 2) return { ok: false, error: 'invalid_uppercase' };
      if (yiParts.length === 2) {
        const yiParsed = parseEightDigitSection(yiParts[0]!, true);
        if (!yiParsed) return { ok: false, error: 'invalid_uppercase' };
        let restVal = 0n;
        if (yiParts[1]!) {
          const restParsed = parseEightDigitSection(yiParts[1]!, false);
          if (!restParsed) return { ok: false, error: 'invalid_uppercase' };
          restVal = restParsed.value;
        }
        intVal = yiParsed.value * 1_0000_0000n + restVal;
      } else {
        const secParsed = parseEightDigitSection(body, true);
        if (!secParsed) return { ok: false, error: 'invalid_uppercase' };
        intVal = secParsed.value;
      }
    }
  }

  const intDigits = intVal.toString();
  if (intDigits.length > MAX_INTEGER_DIGITS) {
    return { ok: false, error: 'out_of_range' };
  }

  const fracParsed = parseFractionalChinese(fracStr, hasYuan && intVal > 0n);
  if (!fracParsed) {
    return { ok: false, error: 'invalid_uppercase' };
  }

  const { jiao, fen } = fracParsed;
  if (fracParsed.nonStandard) structNonStandard = true;
  if (fen > 0 && hadTrailingZheng) structNonStandard = true;
  if (jiao === 0 && fen === 0 && hasYuan && !hadTrailingZheng) structNonStandard = true;

  const isZero = intVal === 0n && jiao === 0 && fen === 0;
  const effectiveNeg = isNegative && !isZero;
  const plainNumeric = `${effectiveNeg ? '-' : ''}${intDigits}.${jiao}${fen}`;

  const convPreferred = assembleConversion(effectiveNeg, intDigits, jiao, fen, false, unitStyle);
  const convYuan =
    unitStyle === 'yuan'
      ? convPreferred
      : assembleConversion(effectiveNeg, intDigits, jiao, fen, false, 'yuan');
  const convTrad =
    unitStyle === 'traditional'
      ? convPreferred
      : assembleConversion(effectiveNeg, intDigits, jiao, fen, false, 'traditional');

  const isCanonicalPboc =
    !usedVariantChar &&
    !structNonStandard &&
    isAcceptedPbocVariant(compact, convYuan, convTrad);

  return {
    ok: true,
    plainNumeric,
    isCanonicalPboc,
    conversion: convPreferred,
  };
}
