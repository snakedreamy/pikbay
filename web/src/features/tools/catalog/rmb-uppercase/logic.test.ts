import { describe, expect, it } from 'vitest';
import {
  buildVoucherCells,
  convertAmountToRmb,
  parseRmbUppercase,
} from './logic';

describe('rmb-uppercase logic', () => {
  it('matches all 6 official PBOC settlement voucher examples & VAT e-invoice cases', () => {
    const cases: ReadonlyArray<[string, string]> = [
      ['1409.50', '壹仟肆佰零玖元伍角'],
      ['6007.14', '陆仟零柒元壹角肆分'],
      ['1680.32', '壹仟陆佰捌拾元叁角贰分'],
      ['107000.53', '壹拾万零柒仟元伍角叁分'],
      ['16409.02', '壹万陆仟肆佰零玖元零贰分'],
      ['325.04', '叁佰贰拾伍元零肆分'],
      ['0', '零元整'],
      ['0.00', '零元整'],
      ['0.50', '零元伍角'],
      ['0.53', '零元伍角叁分'],
      ['0.05', '零元零伍分'],
      ['10', '壹拾元整'],
      ['100000', '壹拾万元整'],
    ];

    for (const [amount, expected] of cases) {
      const res = convertAmountToRmb(amount);
      expect(res.ok, `failed for ${amount}`).toBe(true);
      if (res.ok) {
        expect(res.uppercase).toBe(expected);
        expect(res.prefixedUppercase).toBe(`人民币${expected}`);
      }
    }
  });

  it('preserves full 16-digit precision beyond IEEE-754 MAX_SAFE_INTEGER without float drift', () => {
    // 9,007,199,254,740,993.07 exceeds Number.MAX_SAFE_INTEGER (9,007,199,254,740,991)
    const unsafeFloatAmount = '9007199254740993.07';
    const res = convertAmountToRmb(unsafeFloatAmount);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.plainNumeric).toBe('9007199254740993.07');
      expect(res.uppercase).toBe(
        '玖仟零柒万壹仟玖佰玖拾贰亿伍仟肆佰柒拾肆万零玖佰玖拾叁元零柒分'
      );
    }

    const maxAmount = '9999999999999999.99';
    const maxRes = convertAmountToRmb(maxAmount);
    expect(maxRes.ok).toBe(true);
    if (maxRes.ok) {
      expect(maxRes.uppercase).toBe(
        '玖仟玖佰玖拾玖万玖仟玖佰玖拾玖亿玖仟玖佰玖拾玖万玖仟玖佰玖拾玖元玖角玖分'
      );
      expect(maxRes.formattedCurrency).toBe('¥9,999,999,999,999,999.99');
    }

    expect(convertAmountToRmb('10000000000000000.00')).toEqual({
      ok: false,
      error: 'out_of_range',
    });
  });

  it('handles multi-group zero compression across 万, 亿, and 万亿 boundaries accurately', () => {
    const cases: ReadonlyArray<[string, string]> = [
      ['100000000', '壹亿元整'],
      ['100000001', '壹亿零壹元整'],
      ['100010001', '壹亿零壹万零壹元整'],
      ['1020000000', '壹拾亿零贰仟万元整'],
      ['1000000000000', '壹万亿元整'],
      ['1000000000001', '壹万亿零壹元整'],
      ['1000020000000', '壹万亿零贰仟万元整'],
      ['1000120000000', '壹万零壹亿贰仟万元整'],
      ['1000200030004', '壹万零贰亿零叁万零肆元整'],
    ];

    for (const [amount, expected] of cases) {
      const res = convertAmountToRmb(amount);
      expect(res.ok, `failed for ${amount}`).toBe(true);
      if (res.ok) {
        expect(res.uppercase).toBe(expected);
      }
    }
  });

  it('normalizes currency prefixes, negative credit-note amounts, -0.00, and grouping separators', () => {
    const res1 = convertAmountToRmb('￥1,234,567.89');
    expect(res1.ok && res1.uppercase).toBe('壹佰贰拾叁万肆仟伍佰陆拾柒元捌角玖分');

    const resMyriad = convertAmountToRmb('CNY 1,0000,0000.00');
    expect(resMyriad.ok && resMyriad.uppercase).toBe('壹亿元整');

    const resNeg = convertAmountToRmb('-¥325.04');
    expect(resNeg.ok).toBe(true);
    if (resNeg.ok) {
      expect(resNeg.isNegative).toBe(true);
      expect(resNeg.uppercase).toBe('负叁佰贰拾伍元零肆分');
      expect(resNeg.prefixedUppercase).toBe('人民币负叁佰贰拾伍元零肆分');
      expect(resNeg.formattedCurrency).toBe('-¥325.04');
      expect(resNeg.contractClause).toBe('人民币负叁佰贰拾伍元零肆分（-¥325.04）');
    }

    const negZero = convertAmountToRmb('-0.000');
    expect(negZero.ok).toBe(true);
    if (negZero.ok) {
      expect(negZero.isNegative).toBe(false);
      expect(negZero.uppercase).toBe('零元整');
      expect(negZero.plainNumeric).toBe('0.00');
    }

    const trad = convertAmountToRmb('500', { unitStyle: 'traditional' });
    expect(trad.ok && trad.uppercase).toBe('伍佰圆正');
  });

  it('enforces strict 2-decimal validation by default and supports exact half-up string rounding', () => {
    // Trailing zeros beyond 2 decimal places lose no precision
    const trailingZero = convertAmountToRmb('128.5000');
    expect(trailingZero.ok && trailingZero.plainNumeric).toBe('128.50');

    // Non-zero 3rd decimal is rejected in strict mode so invoice mismatches are never silent
    expect(convertAmountToRmb('128.505')).toEqual({
      ok: false,
      error: 'too_many_decimals',
    });

    // Half-up rounding mode performs exact decimal carry without IEEE-754 float errors (e.g. 1.005 -> 1.01)
    const rounded = convertAmountToRmb('1.005', { decimalMode: 'half-up' });
    expect(rounded.ok).toBe(true);
    if (rounded.ok) {
      expect(rounded.wasRounded).toBe(true);
      expect(rounded.plainNumeric).toBe('1.01');
      expect(rounded.uppercase).toBe('壹元零壹分');
    }

    const carryToHundred = convertAmountToRmb('99.995', { decimalMode: 'half-up' });
    expect(carryToHundred.ok && carryToHundred.uppercase).toBe('壹佰元整');

    // Rounding carry pushing 16 nines into 17 digits must trigger out_of_range
    expect(
      convertAmountToRmb('9999999999999999.995', { decimalMode: 'half-up' })
    ).toEqual({
      ok: false,
      error: 'out_of_range',
    });
  });

  it('rejects malformed commas, scientific notation, duplicate signs, and garbage input', () => {
    const invalidInputs = [
      '12,34', // European decimal comma / invalid 2-digit comma grouping
      ',123',
      '123,',
      '1,,234',
      '12.3,4',
      '1e5',
      '--100',
      '¥RMB100',
      '.',
      '12.34.56',
      '12 34',
      'abc',
    ];

    for (const bad of invalidInputs) {
      expect(convertAmountToRmb(bad), `expected ${bad} to fail`).toEqual({
        ok: false,
        error: 'invalid_format',
      });
    }
  });

  it('builds accounting voucher cells with leading ¥ cap symbol and mandatory 元/角/分 digits', () => {
    const smallCells = buildVoucherCells('0', 0, 5, false);
    // Minimum 9 integer columns + 2 fractional = 11 columns
    expect(smallCells).toHaveLength(11);
    const values = smallCells.map((c) => c.value);
    expect(values.slice(-4)).toEqual(['¥', '0', '0', '5']);
    expect(smallCells[7]?.isCap).toBe(true);

    const negCells = buildVoucherCells('107000', 5, 3, true);
    expect(negCells).toHaveLength(11);
    expect(negCells.map((c) => c.value)).toEqual([
      '',
      '',
      '-¥',
      '1',
      '0',
      '7',
      '0',
      '0',
      '0',
      '5',
      '3',
    ]);
  });

  it('round-trips canonical & PBOC-variant uppercase strings and flags non-standard phrasing', () => {
    const roundTripAmounts = [
      '0.00',
      '0.05',
      '0.50',
      '0.53',
      '10.00',
      '325.04',
      '1409.50',
      '1680.32',
      '6007.14',
      '16409.02',
      '107000.53',
      '100000000.00',
      '1000200030004.56',
      '-98765.43',
      '9999999999999999.99',
    ];

    for (const amt of roundTripAmounts) {
      const fwd = convertAmountToRmb(amt);
      expect(fwd.ok).toBe(true);
      if (!fwd.ok) continue;

      const rev1 = parseRmbUppercase(fwd.uppercase);
      expect(rev1.ok, `reverse failed for ${fwd.uppercase}`).toBe(true);
      if (rev1.ok) {
        expect(rev1.plainNumeric).toBe(amt);
        expect(rev1.isCanonicalPboc).toBe(true);
      }

      const rev2 = parseRmbUppercase(fwd.prefixedUppercase);
      expect(rev2.ok && rev2.plainNumeric).toBe(amt);
      expect(rev2.ok && rev2.isCanonicalPboc).toBe(true);
    }

    // PBOC Article 4(3) dual valid phrasings must both be accepted as canonical
    const alt1 = parseRmbUppercase('人民币壹拾万柒仟元零伍角叁分');
    expect(alt1.ok && alt1.plainNumeric).toBe('107000.53');
    expect(alt1.ok && alt1.isCanonicalPboc).toBe(true);

    const alt2 = parseRmbUppercase('人民币壹仟陆佰捌拾元零叁角贰分');
    expect(alt2.ok && alt2.plainNumeric).toBe('1680.32');
    expect(alt2.ok && alt2.isCanonicalPboc).toBe(true);

    const alt3 = parseRmbUppercase('壹仟肆佰零玖圆伍角正');
    expect(alt3.ok && alt3.plainNumeric).toBe('1409.50');
    expect(alt3.ok && alt3.isCanonicalPboc).toBe(true);

    // Colloquial / non-compliant inputs parse to exact value AND flag `isCanonicalPboc = false`
    const nonStd1 = parseRmbUppercase('人民币拾万元整'); // Missing `壹` before `拾`
    expect(nonStd1.ok).toBe(true);
    if (nonStd1.ok) {
      expect(nonStd1.plainNumeric).toBe('100000.00');
      expect(nonStd1.isCanonicalPboc).toBe(false);
      expect(nonStd1.conversion.uppercase).toBe('壹拾万元整');
    }

    const nonStd2 = parseRmbUppercase('三百二十五块零四分');
    expect(nonStd2.ok).toBe(true);
    if (nonStd2.ok) {
      expect(nonStd2.plainNumeric).toBe('325.04');
      expect(nonStd2.isCanonicalPboc).toBe(false);
    }

    const nonStd3 = parseRmbUppercase('壹佰元伍角叁分整'); // Trailing `整` after `分`
    expect(nonStd3.ok).toBe(true);
    if (nonStd3.ok) {
      expect(nonStd3.plainNumeric).toBe('100.53');
      expect(nonStd3.isCanonicalPboc).toBe(false);
    }

    // Genuinely invalid / ambiguous uppercase strings must be rejected
    const badUpper = [
      '人民币',
      '壹贰元整',
      '壹佰贰仟元整',
      '壹仟贰元整', // Ambiguous colloquial "一千二" (1200 vs 1002)
      '壹万贰元整', // Ambiguous colloquial "一万二" (12000 vs 10002)
      '壹亿贰亿元整',
      '壹佰元伍拾分',
      'Hello',
    ];
    for (const bad of badUpper) {
      expect(parseRmbUppercase(bad), `expected ${bad} to fail`).toEqual({
        ok: false,
        error: 'invalid_uppercase',
      });
    }
  });
});
