// Lossless string-arithmetic RMB Chinese financial uppercase converter, reverse parser & PBOC compliance validator
// Complies with People's Bank of China《正确填写票据和结算凭证的基本规定》 (up to 9,999,999,999,999,999.99 CNY).

export type RmbUnitStyle = 'yuan' | 'traditional';
export type RmbDecimalMode = 'strict' | 'half-up';

export type RmbConversionError =
  | 'empty'
  | 'invalid_format'
  | 'too_many_decimals'
  | 'out_of_range';

export type RmbReverseError =
  | 'empty'
  | 'out_of_range'
  | 'typo_character'
  | 'sub_cent_unit'
  | 'unknown_character'
  | 'colloquial_ambiguity'
  | 'duplicate_or_inverted_unit'
  | 'consecutive_digits'
  | 'missing_digit_before_unit'
  | 'malformed_zero'
  | 'invalid_fraction'
  | 'strict_non_compliant'
  | 'invalid_uppercase';

export type RmbComplianceIssueCode =
  | 'lowercase_or_variant_char'
  | 'missing_yi_before_shi'
  | 'missing_zero_gap'
  | 'missing_zero_before_fen'
  | 'redundant_zero_fraction'
  | 'trailing_zheng_after_fen'
  | 'missing_trailing_zheng'
  | 'missing_yuan_unit'
  | 'mixed_unit_zheng';

export interface RmbComplianceIssue {
  code: RmbComplianceIssueCode;
  detail?: string;
}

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
  /** Column-aligned accounting voucher cells (`亿 仟 佰 拾 万 仟 佰 拾 元 角 分`) */
  voucherCells: VoucherCell[];
}

export type RmbConversionResult =
  | RmbConversionSuccess
  | { ok: false; error: RmbConversionError };

export interface RmbReverseOptions {
  unitStyle?: RmbUnitStyle;
  /** When true, any PBOC non-standard issue causes `parseRmbUppercase` to reject with `strict_non_compliant`. */
  strictPboc?: boolean;
}

export interface RmbReverseSuccess {
  ok: true;
  plainNumeric: string;
  /** False when input violated any PBOC voucher rule (colloquial digits, missing `壹`, bad `整`, missing `零`, etc.) */
  isCanonicalPboc: boolean;
  /** Specific PBOC voucher compliance findings discovered while parsing */
  issues: RmbComplianceIssue[];
  conversion: RmbConversionSuccess;
}

export interface RmbReverseFailure {
  ok: false;
  error: RmbReverseError;
  /** Exact offending character or token snippet for targeted user feedback */
  detail?: string;
  /** Populated when `strictPboc` rejected an otherwise decodable non-standard input */
  issues?: RmbComplianceIssue[];
}

export type RmbReverseResult = RmbReverseSuccess | RmbReverseFailure;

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
  const minIntCols = 9;
  const neededIntCols = Math.min(
    INTEGER_LEDGER_COLUMNS.length,
    Math.max(minIntCols, intDigits.length + 1)
  );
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
// Reverse parser & strict PBOC compliance validator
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

// Lookalike misspellings & forbidden shorthand characters -> hard rejection to prevent voucher typos
const FORBIDDEN_TYPO_SUGGESTIONS: Readonly<Record<string, string>> = {
  园: '元 / 圆',
  貮: '贰',
  弍: '贰',
  念: '贰拾',
  廿: '贰拾',
  卅: '叁拾',
  卌: '肆拾',
  另: '零',
  洞: '零',
  什: '拾',
  陌: '佰',
  阡: '仟',
  份: '分',
  脚: '角',
  政: '正 / 整',
  真: '整',
};

const SUB_CENT_UNITS = new Set(['厘', '毫', '丝']);

// Colloquial lowercase / traditional characters -> flagged as non-standard compliance issue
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

const ALLOWED_NORMALIZED_CHARS = new Set([
  '零',
  '壹',
  '贰',
  '叁',
  '肆',
  '伍',
  '陆',
  '柒',
  '捌',
  '玖',
  '拾',
  '佰',
  '仟',
  '万',
  '亿',
  '元',
  '圆',
  '角',
  '分',
  '整',
  '正',
  '负',
]);

type GroupParseOutcome =
  | {
      ok: true;
      value: number;
      missingYiBeforeShi: boolean;
      missingZeroGap: boolean;
    }
  | {
      ok: false;
      error: RmbReverseError;
      detail?: string;
    };

function parseFourDigitGroup(
  grp: string,
  isFirstGroup: boolean,
  trailingUnitLabel: string
): GroupParseOutcome {
  if (!grp) {
    return { ok: false, error: 'duplicate_or_inverted_unit', detail: trailingUnitLabel };
  }

  let missingYiBeforeShi = false;
  let missingZeroGap = false;
  let total = 0;
  let currentDigit: number | null = null;
  let currentDigitChar = '';
  let lastUnit = 10000;
  let lastUnitChar = '';
  let sawLeadingZero = false;
  let sawZeroSinceLastTerm = false;
  let termCount = 0;

  for (let i = 0; i < grp.length; i += 1) {
    const ch = grp[i]!;
    const digit = STANDARD_DIGIT_MAP[ch];

    if (digit === 0) {
      if (sawZeroSinceLastTerm) {
        return { ok: false, error: 'malformed_zero', detail: '零零' };
      }
      if (currentDigit !== null) {
        return { ok: false, error: 'malformed_zero', detail: `${currentDigitChar}零` };
      }
      if (termCount === 0) {
        if (isFirstGroup) {
          const nextCh = grp[i + 1] ?? trailingUnitLabel;
          return { ok: false, error: 'malformed_zero', detail: `零${nextCh}` };
        }
        sawLeadingZero = true;
      }
      sawZeroSinceLastTerm = true;
      continue;
    }

    if (digit !== undefined) {
      if (currentDigit !== null) {
        return {
          ok: false,
          error: 'consecutive_digits',
          detail: `${currentDigitChar}${ch}`,
        };
      }
      currentDigit = digit;
      currentDigitChar = ch;
      continue;
    }

    const unit = SMALL_UNIT_MAP[ch];
    if (unit !== undefined) {
      if (unit >= lastUnit) {
        return {
          ok: false,
          error: 'duplicate_or_inverted_unit',
          detail: `${lastUnitChar}${ch}`,
        };
      }
      // `零仟` / `零佰` / `零拾` without an intervening non-zero digit is illegal
      if (currentDigit === null && sawZeroSinceLastTerm) {
        return { ok: false, error: 'malformed_zero', detail: `零${ch}` };
      }
      if (currentDigit === null) {
        if (unit === 10 && termCount === 0) {
          currentDigit = 1;
          missingYiBeforeShi = true;
        } else {
          const prevCh = grp[i - 1] ?? '';
          return {
            ok: false,
            error: 'missing_digit_before_unit',
            detail: `${prevCh}${ch}`,
          };
        }
      }
      if (termCount === 0 && !isFirstGroup && !sawLeadingZero && unit < 1000) {
        missingZeroGap = true;
      }
      total += currentDigit * unit;
      currentDigit = null;
      currentDigitChar = '';
      lastUnit = unit;
      lastUnitChar = ch;
      sawZeroSinceLastTerm = false;
      termCount += 1;
      continue;
    }

    return { ok: false, error: 'unknown_character', detail: ch };
  }

  // Trailing ones digit (`...叁拾肆` or `...零肆`)
  if (currentDigit !== null) {
    if (lastUnit <= 1) {
      return { ok: false, error: 'consecutive_digits', detail: currentDigitChar };
    }
    // Reject colloquial unit-drop ambiguity like `壹仟贰` (1200 vs 1002) or `叁佰陆` (360 vs 306)
    if (termCount > 0 && lastUnit >= 100 && !sawZeroSinceLastTerm) {
      return {
        ok: false,
        error: 'colloquial_ambiguity',
        detail: `${lastUnitChar}${currentDigitChar}`,
      };
    }
    // Reject `壹万贰` / `壹亿贰` where trailing section starts with a bare ones digit without `零`
    if (termCount === 0 && !isFirstGroup && !sawLeadingZero) {
      return {
        ok: false,
        error: 'colloquial_ambiguity',
        detail: currentDigitChar,
      };
    }
    total += currentDigit;
    currentDigit = null;
    sawZeroSinceLastTerm = false;
    termCount += 1;
  }

  if (sawZeroSinceLastTerm) {
    return {
      ok: false,
      error: 'malformed_zero',
      detail: `零${trailingUnitLabel}`,
    };
  }

  if (termCount === 0 || total <= 0 || total > 9999) {
    return { ok: false, error: 'invalid_uppercase' };
  }

  return {
    ok: true,
    value: total,
    missingYiBeforeShi,
    missingZeroGap,
  };
}

type EightSectionOutcome =
  | {
      ok: true;
      value: bigint;
      missingYiBeforeShi: boolean;
      missingZeroGap: boolean;
    }
  | {
      ok: false;
      error: RmbReverseError;
      detail?: string;
    };

function parseEightDigitSection(
  sec: string,
  isLeadingSection: boolean,
  sectionEndUnit: string
): EightSectionOutcome {
  if (!sec) {
    return { ok: false, error: 'duplicate_or_inverted_unit', detail: sectionEndUnit };
  }
  const parts = sec.split('万');
  if (parts.length > 2) {
    return { ok: false, error: 'duplicate_or_inverted_unit', detail: '万…万' };
  }

  if (parts.length === 2) {
    const wanRaw = parts[0]!;
    const oneRaw = parts[1]!;
    if (!wanRaw) {
      return { ok: false, error: 'missing_digit_before_unit', detail: '万' };
    }
    const wanParsed = parseFourDigitGroup(wanRaw, isLeadingSection, '万');
    if (!wanParsed.ok) return wanParsed;
    if (!oneRaw) {
      return {
        ok: true,
        value: BigInt(wanParsed.value) * 10000n,
        missingYiBeforeShi: wanParsed.missingYiBeforeShi,
        missingZeroGap: wanParsed.missingZeroGap,
      };
    }
    const oneParsed = parseFourDigitGroup(oneRaw, false, sectionEndUnit);
    if (!oneParsed.ok) {
      if (oneParsed.error === 'colloquial_ambiguity' && oneRaw.length === 1) {
        return {
          ok: false,
          error: 'colloquial_ambiguity',
          detail: `万${oneRaw}`,
        };
      }
      return oneParsed;
    }
    return {
      ok: true,
      value: BigInt(wanParsed.value) * 10000n + BigInt(oneParsed.value),
      missingYiBeforeShi: wanParsed.missingYiBeforeShi || oneParsed.missingYiBeforeShi,
      missingZeroGap: wanParsed.missingZeroGap || oneParsed.missingZeroGap,
    };
  }

  const singleParsed = parseFourDigitGroup(sec, isLeadingSection, sectionEndUnit);
  if (!singleParsed.ok) return singleParsed;
  return {
    ok: true,
    value: BigInt(singleParsed.value),
    missingYiBeforeShi: singleParsed.missingYiBeforeShi,
    missingZeroGap: singleParsed.missingZeroGap,
  };
}

type FracParseOutcome =
  | {
      ok: true;
      jiao: number;
      fen: number;
      missingZeroBeforeFen: boolean;
      redundantZeroFraction: boolean;
    }
  | {
      ok: false;
      error: RmbReverseError;
      detail?: string;
    };

function parseFractionalChinese(fracStr: string, hasNonZeroIntegerYuan: boolean): FracParseOutcome {
  if (!fracStr) {
    return {
      ok: true,
      jiao: 0,
      fen: 0,
      missingZeroBeforeFen: false,
      redundantZeroFraction: false,
    };
  }

  // Detect inverted `分...角` or duplicate `角`/`分`
  const jiaoCount = (fracStr.match(/角/g) ?? []).length;
  const fenCount = (fracStr.match(/分/g) ?? []).length;
  if (jiaoCount > 1) {
    return { ok: false, error: 'duplicate_or_inverted_unit', detail: '角…角' };
  }
  if (fenCount > 1) {
    return { ok: false, error: 'duplicate_or_inverted_unit', detail: '分…分' };
  }
  if (jiaoCount === 1 && fenCount === 1 && fracStr.indexOf('分') < fracStr.indexOf('角')) {
    return { ok: false, error: 'duplicate_or_inverted_unit', detail: '分…角' };
  }
  if (/[拾佰仟万亿]/.test(fracStr)) {
    return { ok: false, error: 'invalid_fraction', detail: fracStr };
  }

  const m = fracStr.match(
    /^(零)?(?:([零壹贰叁肆伍陆柒捌玖])角)?(零)?(?:([零壹贰叁肆伍陆柒捌玖])分)?$/
  );
  if (!m) {
    return { ok: false, error: 'invalid_fraction', detail: fracStr };
  }

  const leadZero = Boolean(m[1]);
  const jiaoChar = m[2];
  const midZero = Boolean(m[3]);
  const fenChar = m[4];

  if (!jiaoChar && !fenChar) {
    return { ok: false, error: 'malformed_zero', detail: fracStr };
  }
  if (leadZero && midZero) {
    return { ok: false, error: 'malformed_zero', detail: fracStr };
  }

  let missingZeroBeforeFen = false;
  let redundantZeroFraction = false;
  let jiao = 0;
  let fen = 0;

  if (jiaoChar) {
    jiao = STANDARD_DIGIT_MAP[jiaoChar] ?? 0;
    if (jiao === 0) {
      if (!fenChar || leadZero || midZero) {
        return { ok: false, error: 'malformed_zero', detail: fracStr };
      }
      redundantZeroFraction = true;
    }
  }

  if (fenChar) {
    fen = STANDARD_DIGIT_MAP[fenChar] ?? 0;
    if (fen === 0) {
      if (!jiaoChar || midZero) {
        return { ok: false, error: 'malformed_zero', detail: fracStr };
      }
      redundantZeroFraction = true;
    }
    if (!jiaoChar && hasNonZeroIntegerYuan && !leadZero) {
      missingZeroBeforeFen = true;
    }
  } else if (midZero) {
    return { ok: false, error: 'malformed_zero', detail: fracStr };
  }

  return {
    ok: true,
    jiao,
    fen,
    missingZeroBeforeFen,
    redundantZeroFraction,
  };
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
      if (conv.jiao > 0 && conv.fen === 0) {
        candidates.add(`${b}整`);
        candidates.add(`${b}正`);
      }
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
 * Parses a Chinese RMB uppercase string back into exact numeric form and performs
 * a comprehensive PBOC settlement-voucher compliance & anti-tampering audit.
 */
export function parseRmbUppercase(
  rawText: string,
  options: RmbReverseOptions = {}
): RmbReverseResult {
  const unitStyle: RmbUnitStyle = options.unitStyle ?? 'yuan';
  const strictPboc = options.strictPboc ?? false;
  const compact = rawText.replace(/\s+/g, '');
  if (!compact) {
    return { ok: false, error: 'empty' };
  }

  // Strip optional leading `人民币` before character-by-character vocabulary inspection
  const withoutPrefix = compact.startsWith('人民币') ? compact.slice(3) : compact;
  if (!withoutPrefix) {
    return { ok: false, error: 'invalid_uppercase' };
  }

  const variantReplacements: string[] = [];
  let normalized = '';

  for (const ch of withoutPrefix) {
    const typoTarget = FORBIDDEN_TYPO_SUGGESTIONS[ch];
    if (typoTarget) {
      return {
        ok: false,
        error: 'typo_character',
        detail: `${ch} → ${typoTarget}`,
      };
    }
    if (SUB_CENT_UNITS.has(ch)) {
      return {
        ok: false,
        error: 'sub_cent_unit',
        detail: ch,
      };
    }
    const mapped = VARIANT_CHAR_MAP[ch];
    if (mapped) {
      const pair = `${ch}→${mapped}`;
      if (!variantReplacements.includes(pair)) {
        variantReplacements.push(pair);
      }
      normalized += mapped;
    } else if (ALLOWED_NORMALIZED_CHARS.has(ch)) {
      normalized += ch;
    } else {
      return {
        ok: false,
        error: 'unknown_character',
        detail: ch,
      };
    }
  }

  let body = normalized;
  let isNegative = false;
  if (body.startsWith('负')) {
    isNegative = true;
    body = body.slice(1);
  }
  if (body.includes('负')) {
    return { ok: false, error: 'unknown_character', detail: '负' };
  }

  let trailingZhengChar: '整' | '正' | null = null;
  if (body.endsWith('整') || body.endsWith('正')) {
    trailingZhengChar = body.slice(-1) as '整' | '正';
    body = body.slice(0, -1);
  }
  if (body.includes('整') || body.includes('正')) {
    return {
      ok: false,
      error: 'duplicate_or_inverted_unit',
      detail: body.includes('整') ? '整' : '正',
    };
  }

  if (!body) {
    return { ok: false, error: 'invalid_uppercase' };
  }

  const yuanMatches = [...body.matchAll(/[元圆]/g)];
  if (yuanMatches.length > 1) {
    return { ok: false, error: 'duplicate_or_inverted_unit', detail: '元…元' };
  }

  const issues: RmbComplianceIssue[] = [];
  if (variantReplacements.length > 0) {
    issues.push({
      code: 'lowercase_or_variant_char',
      detail: variantReplacements.join('、'),
    });
  }

  let intVal = 0n;
  let fracStr = '';
  let missingYiBeforeShi = false;
  let missingZeroGap = false;
  const hasYuan = yuanMatches.length === 1;
  const usedYuanChar = hasYuan ? (yuanMatches[0]![0] as '元' | '圆') : null;

  if (usedYuanChar && trailingZhengChar) {
    if (
      (usedYuanChar === '元' && trailingZhengChar === '正') ||
      (usedYuanChar === '圆' && trailingZhengChar === '整')
    ) {
      issues.push({
        code: 'mixed_unit_zheng',
        detail: `${usedYuanChar}…${trailingZhengChar}`,
      });
    }
  }

  if (hasYuan) {
    const yuanIdx = yuanMatches[0]!.index!;
    const intStr = body.slice(0, yuanIdx);
    fracStr = body.slice(yuanIdx + 1);
    if (!intStr) {
      return { ok: false, error: 'missing_digit_before_unit', detail: usedYuanChar ?? '元' };
    }

    if (intStr === '零') {
      intVal = 0n;
    } else {
      const yiParts = intStr.split('亿');
      if (yiParts.length > 2) {
        return { ok: false, error: 'duplicate_or_inverted_unit', detail: '亿…亿' };
      }
      if (yiParts.length === 2) {
        if (!yiParts[0]) {
          return { ok: false, error: 'missing_digit_before_unit', detail: '亿' };
        }
        const yiParsed = parseEightDigitSection(yiParts[0], true, '亿');
        if (!yiParsed.ok) return yiParsed;
        let restVal = 0n;
        if (yiParts[1]) {
          const restParsed = parseEightDigitSection(yiParts[1], false, usedYuanChar ?? '元');
          if (!restParsed.ok) {
            if (restParsed.error === 'colloquial_ambiguity' && yiParts[1].length === 1) {
              return {
                ok: false,
                error: 'colloquial_ambiguity',
                detail: `亿${yiParts[1]}`,
              };
            }
            return restParsed;
          }
          restVal = restParsed.value;
          if (restParsed.missingYiBeforeShi) missingYiBeforeShi = true;
          // If restVal < 10_000_000 (千万 place is empty) and yiParts[1] did not start with `零`
          if (restVal > 0n && restVal < 10_000_000n && !yiParts[1].startsWith('零')) {
            missingZeroGap = true;
          }
          if (restParsed.missingZeroGap) missingZeroGap = true;
        }
        intVal = yiParsed.value * 1_0000_0000n + restVal;
        if (yiParsed.missingYiBeforeShi) missingYiBeforeShi = true;
        if (yiParsed.missingZeroGap) missingZeroGap = true;
      } else {
        const secParsed = parseEightDigitSection(intStr, true, usedYuanChar ?? '元');
        if (!secParsed.ok) return secParsed;
        intVal = secParsed.value;
        if (secParsed.missingYiBeforeShi) missingYiBeforeShi = true;
        if (secParsed.missingZeroGap) missingZeroGap = true;
      }
    }
  } else if (body.includes('角') || body.includes('分')) {
    if (/[拾佰仟万亿]/.test(body)) {
      return { ok: false, error: 'invalid_fraction', detail: body };
    }
    intVal = 0n;
    fracStr = body;
  } else {
    issues.push({ code: 'missing_yuan_unit' });
    if (body === '零') {
      intVal = 0n;
    } else {
      const yiParts = body.split('亿');
      if (yiParts.length > 2) {
        return { ok: false, error: 'duplicate_or_inverted_unit', detail: '亿…亿' };
      }
      if (yiParts.length === 2) {
        if (!yiParts[0]) {
          return { ok: false, error: 'missing_digit_before_unit', detail: '亿' };
        }
        const yiParsed = parseEightDigitSection(yiParts[0], true, '亿');
        if (!yiParsed.ok) return yiParsed;
        let restVal = 0n;
        if (yiParts[1]) {
          const restParsed = parseEightDigitSection(yiParts[1], false, '元');
          if (!restParsed.ok) return restParsed;
          restVal = restParsed.value;
          if (restParsed.missingYiBeforeShi) missingYiBeforeShi = true;
          if (restVal > 0n && restVal < 10_000_000n && !yiParts[1].startsWith('零')) {
            missingZeroGap = true;
          }
          if (restParsed.missingZeroGap) missingZeroGap = true;
        }
        intVal = yiParsed.value * 1_0000_0000n + restVal;
        if (yiParsed.missingYiBeforeShi) missingYiBeforeShi = true;
        if (yiParsed.missingZeroGap) missingZeroGap = true;
      } else {
        const secParsed = parseEightDigitSection(body, true, '元');
        if (!secParsed.ok) return secParsed;
        intVal = secParsed.value;
        if (secParsed.missingYiBeforeShi) missingYiBeforeShi = true;
        if (secParsed.missingZeroGap) missingZeroGap = true;
      }
    }
  }

  const intDigits = intVal.toString();
  if (intDigits.length > MAX_INTEGER_DIGITS) {
    return { ok: false, error: 'out_of_range' };
  }

  const fracParsed = parseFractionalChinese(fracStr, hasYuan && intVal > 0n);
  if (!fracParsed.ok) {
    return fracParsed;
  }

  const { jiao, fen } = fracParsed;
  if (missingYiBeforeShi) {
    issues.push({ code: 'missing_yi_before_shi' });
  }
  if (missingZeroGap) {
    issues.push({ code: 'missing_zero_gap' });
  }
  if (fracParsed.missingZeroBeforeFen) {
    issues.push({ code: 'missing_zero_before_fen' });
  }
  if (fracParsed.redundantZeroFraction) {
    issues.push({ code: 'redundant_zero_fraction' });
  }
  if (fen > 0 && trailingZhengChar !== null) {
    issues.push({ code: 'trailing_zheng_after_fen', detail: trailingZhengChar });
  }
  if (jiao === 0 && fen === 0 && hasYuan && trailingZhengChar === null) {
    issues.push({ code: 'missing_trailing_zheng' });
  }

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

  const matchesCanonicalSet = isAcceptedPbocVariant(compact, convYuan, convTrad);
  // Catch any residual structural deviation (such as sub-yuan `伍角叁分` omitting `零元` when compared to canonical)
  if (!matchesCanonicalSet && issues.length === 0) {
    if (!hasYuan && (jiao > 0 || fen > 0)) {
      issues.push({ code: 'missing_yuan_unit' });
    } else {
      issues.push({ code: 'missing_zero_gap' });
    }
  }

  const isCanonicalPboc = issues.length === 0 && matchesCanonicalSet;

  if (strictPboc && !isCanonicalPboc) {
    return {
      ok: false,
      error: 'strict_non_compliant',
      issues,
    };
  }

  return {
    ok: true,
    plainNumeric,
    isCanonicalPboc,
    issues,
    conversion: convPreferred,
  };
}
