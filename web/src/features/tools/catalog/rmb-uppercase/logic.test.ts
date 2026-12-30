import { describe, expect, it } from 'vitest';
import {
  buildVoucherCells,
  convertAmountToRmb,
  parseRmbUppercase,
} from './logic';

describe('rmb-uppercase logic', () => {
  it('combines accepted wan and jiao variants under strict validation', () => {
    for (const input of ['壹拾万柒仟元伍角整', '壹拾万零柒仟元伍角整', '壹拾万柒仟圆伍角正']) {
      expect(parseRmbUppercase(input, { strictPboc: true })).toMatchObject({ ok: true, plainNumeric: '107000.50' });
    }
  });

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
    const trailingZero = convertAmountToRmb('128.5000');
    expect(trailingZero.ok && trailingZero.plainNumeric).toBe('128.50');

    expect(convertAmountToRmb('128.505')).toEqual({
      ok: false,
      error: 'too_many_decimals',
    });

    const rounded = convertAmountToRmb('1.005', { decimalMode: 'half-up' });
    expect(rounded.ok).toBe(true);
    if (rounded.ok) {
      expect(rounded.wasRounded).toBe(true);
      expect(rounded.plainNumeric).toBe('1.01');
      expect(rounded.uppercase).toBe('壹元零壹分');
    }

    const carryToHundred = convertAmountToRmb('99.995', { decimalMode: 'half-up' });
    expect(carryToHundred.ok && carryToHundred.uppercase).toBe('壹佰元整');

    expect(
      convertAmountToRmb('9999999999999999.995', { decimalMode: 'half-up' })
    ).toEqual({
      ok: false,
      error: 'out_of_range',
    });
  });

  it('rejects malformed commas, scientific notation, duplicate signs, and garbage input', () => {
    const invalidInputs = [
      '12,34',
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

  it('round-trips canonical & PBOC-variant uppercase strings with zero false-positive warnings', () => {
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

      const rev1 = parseRmbUppercase(fwd.uppercase, { strictPboc: true });
      expect(rev1.ok, `reverse failed for ${fwd.uppercase}`).toBe(true);
      if (rev1.ok) {
        expect(rev1.plainNumeric).toBe(amt);
        expect(rev1.isCanonicalPboc).toBe(true);
        expect(rev1.issues).toEqual([]);
      }

      const rev2 = parseRmbUppercase(fwd.prefixedUppercase, { strictPboc: true });
      expect(rev2.ok && rev2.plainNumeric).toBe(amt);
      expect(rev2.ok && rev2.isCanonicalPboc).toBe(true);
    }

    // PBOC Article 4(3) dual valid phrasings must pass strictPboc with zero issues
    for (const [phrasing, expected] of [
      ['人民币壹拾万柒仟元零伍角叁分', '107000.53'],
      ['人民币壹仟陆佰捌拾元零叁角贰分', '1680.32'],
      ['壹仟肆佰零玖圆伍角正', '1409.50'],
    ] as const) {
      const alt = parseRmbUppercase(phrasing, { strictPboc: true });
      expect(alt.ok).toBe(true);
      if (alt.ok) {
        expect(alt.plainNumeric).toBe(expected);
        expect(alt.isCanonicalPboc).toBe(true);
        expect(alt.issues).toEqual([]);
      }
    }
  });

  it('diagnoses specific PBOC voucher compliance issues and rejects them under strictPboc', () => {
    // 1. Missing mandatory anti-tampering `壹` before `拾`
    const noYi = parseRmbUppercase('人民币拾万元整');
    expect(noYi.ok).toBe(true);
    if (noYi.ok) {
      expect(noYi.plainNumeric).toBe('100000.00');
      expect(noYi.isCanonicalPboc).toBe(false);
      expect(noYi.issues.map((i) => i.code)).toContain('missing_yi_before_shi');
    }
    const noYiStrict = parseRmbUppercase('人民币拾万元整', { strictPboc: true });
    expect(noYiStrict.ok).toBe(false);
    if (!noYiStrict.ok) {
      expect(noYiStrict.error).toBe('strict_non_compliant');
      expect(noYiStrict.issues?.map((i) => i.code)).toContain('missing_yi_before_shi');
    }

    // 2. Simplified / colloquial characters + missing `零` before `分` + missing `整`
    const simp = parseRmbUppercase('三百二十五块四分');
    expect(simp.ok).toBe(true);
    if (simp.ok) {
      expect(simp.plainNumeric).toBe('325.04');
      expect(simp.issues.map((i) => i.code)).toEqual(
        expect.arrayContaining(['lowercase_or_variant_char', 'missing_zero_before_fen'])
      );
    }

    // 3. Forbidden `整` after `分`
    const zhengAfterFen = parseRmbUppercase('壹佰元伍角叁分整');
    expect(zhengAfterFen.ok).toBe(true);
    if (zhengAfterFen.ok) {
      expect(zhengAfterFen.plainNumeric).toBe('100.53');
      expect(zhengAfterFen.issues.map((i) => i.code)).toContain('trailing_zheng_after_fen');
    }

    // 4. Missing trailing `整` on whole-yuan integer + mixed `元…正`
    const noZheng = parseRmbUppercase('壹佰元');
    expect(noZheng.ok && noZheng.issues.map((i) => i.code)).toContain('missing_trailing_zheng');

    const mixedStyle = parseRmbUppercase('壹佰元正');
    expect(mixedStyle.ok && mixedStyle.issues.map((i) => i.code)).toContain('mixed_unit_zheng');

    // 5. Missing `零` across empty thousands place (`壹万贰佰元整`)
    const gap = parseRmbUppercase('壹万贰佰元整');
    expect(gap.ok && gap.plainNumeric).toBe('10200.00');
    expect(gap.ok && gap.issues.map((i) => i.code)).toContain('missing_zero_gap');
  });

  it('catches lookalike typos, sub-cent units, malformed zeros, inverted units, and colloquial ambiguities with targeted error codes', () => {
    const cases: ReadonlyArray<[string, string, string?]> = [
      ['壹拾万零柒仟园整', 'typo_character', '园'],
      ['壹佰貮拾元整', 'typo_character', '貮'],
      ['廿伍元整', 'typo_character', '廿'],
      ['壹佰另伍元整', 'typo_character', '另'],
      ['壹拾元伍角叁分贰厘', 'sub_cent_unit', '厘'],
      ['壹仟贰元整', 'colloquial_ambiguity', '仟贰'],
      ['壹万贰元整', 'colloquial_ambiguity', '万贰'],
      ['壹亿贰元整', 'colloquial_ambiguity', '亿贰'],
      ['壹贰元整', 'consecutive_digits', '壹贰'],
      ['壹佰贰仟元整', 'duplicate_or_inverted_unit', '佰仟'],
      ['壹万贰万元整', 'duplicate_or_inverted_unit', '万…万'],
      ['壹亿贰亿元整', 'duplicate_or_inverted_unit', '亿…亿'],
      ['壹拾元叁分伍角', 'duplicate_or_inverted_unit', '分…角'],
      ['壹仟零佰贰拾元整', 'malformed_zero', '零佰'],
      ['零拾伍元整', 'malformed_zero', '零拾'],
      ['零壹佰元整', 'malformed_zero', '零壹'],
      ['壹佰零元整', 'malformed_zero', '零元'],
      ['壹仟零万元整', 'malformed_zero', '零万'],
      ['壹仟零零伍元整', 'malformed_zero', '零零'],
      ['壹佰拾元整', 'missing_digit_before_unit', '佰拾'],
      ['壹佰元伍拾分', 'invalid_fraction', '伍拾分'],
      ['Hello', 'unknown_character', 'H'],
    ];

    for (const [input, expectedErr, expectedSnippet] of cases) {
      const res = parseRmbUppercase(input);
      expect(res.ok, `expected "${input}" to be rejected`).toBe(false);
      if (!res.ok) {
        expect(res.error, `wrong error code for "${input}"`).toBe(expectedErr);
        if (expectedSnippet) {
          expect(res.detail).toContain(expectedSnippet);
        }
      }
    }
  });
});
