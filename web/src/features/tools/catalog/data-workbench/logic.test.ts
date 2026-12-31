import { describe, expect, it } from 'vitest';
import { infer } from './infer';
import { column, encodeSheet, normalize, parseSheet, sortRows, totals } from './table';

it('把负数、小数、长整数按精确数值排序，保留原行、前导零和尾部空格', () => {
  const rows = ['1.2', '-2', '', '1.10', '-9', '9007199254740993', '9007199254740992', '01.1'].map(
    (s) => [s]
  );
  expect(sortRows(rows, 0, false).flat()).toEqual([
    '-9',
    '-2',
    '1.10',
    '01.1',
    '1.2',
    '9007199254740992',
    '9007199254740993',
    '',
  ]);
  expect(sortRows(rows, 0, true).at(-1)).toEqual(['']);
  expect(rows[0]).toEqual(['1.2']);
});

it('允许首条示例已经符合目标大小写，后续示例仍能确定规则', () => {
  const rows = [
    ['ABC', 'ABC'],
    ['ab', 'AB'],
    ['xY', ''],
  ];
  expect(infer(rows, 1)[0].values).toEqual([undefined, undefined, 'XY']);
});

it('接近行数上限时仍可推导，超出字节预算拒绝写入', () => {
  const rows = Array.from({ length: 20_000 }, (_, i) => [`ID-${i}`, i ? '' : '0']);
  expect(infer(rows, 1)[0].values.at(-1)).toBe('19999');
  const field = '中'.repeat(32768);
  expect(() => normalize(Array.from({ length: 48 }, () => [field]))).toThrow('limit');
});

describe('示例填充', () => {
  it.each([
    ['订单号：202612300001', '202612300001', '订单号：202612300002', '202612300002'],
    ['server-beijing-001.local', 'Beijing', 'server-shanghai-002.local', 'Shanghai'],
    ['server-beijing-001.local', 'BEIJING_001', 'server-shanghai-002.local', 'SHANGHAI_002'],
    ['2026年1月3日', '2026-01-03', '2025年12月8日', '2025-12-08'],
    ['13812345678', '138****5678', '13998765432', '139****5432'],
    ['IMG_20261230_153024.jpg', '2026-12-30 15:30:24', 'IMG_20251128_092311.png', '2025-11-28 09:23:11'],
  ])('从 %s 推导 %s', (a, result, b, want) => {
    expect(
      infer(
        [
          [a, result],
          [b, ''],
        ],
        1
      )[0]?.values
    ).toEqual([undefined, want]);
  });
  it('使用多列，空源值不能冒充匹配，已有结果不能被覆盖', () => {
    expect(
      infer(
        [
          ['张三', '技术部', '技术部-张三'],
          ['李四', '财务部', ''],
          ['王五', '', ''],
        ],
        2
      )[0].values
    ).toEqual([undefined, '财务部-李四', undefined]);
    expect(
      infer(
        [
          ['192.168.1.10', '8080', 'http://192.168.1.10:8080'],
          ['10.10.1.2', '8888', ''],
        ],
        2
      )[0].values[1]
    ).toBe('http://10.10.1.2:8888');
    expect(
      infer(
        [
          ['A', 'X'],
          ['B', 'Y'],
          ['C', ''],
        ],
        1
      )
    ).toHaveLength(0);
    expect(
      infer(
        [
          ['a', 'a', 'a'],
          ['b', 'c', 'c'],
          ['d', 'e', ''],
        ],
        2
      )[0].values[2]
    ).toBe('e');
  });
});

describe('表格输入输出', () => {
  it('保留尾空字段、引号、空行、换行、数值原文与中文字段', () => {
    const table = [
      ['00019', '"Hello, world"', 'x\ny'],
      ['9007199254740993', '', ''],
    ];
    for (const format of ['csv', 'tsv', 'json'])
      expect(parseSheet(encodeSheet(table, format), format)).toEqual(table);
    expect(parseSheet('[{"__proto__":"abc","订单":9007199254740993,"金额":1.00000}]')).toEqual([
      ['__proto__', '订单', '金额'],
      ['abc', '9007199254740993', '1.00000'],
    ]);
    expect(
      parseSheet('产品名称     数量   单价\n西部 18TB    2      1999\nSSD          1      999')
    ).toEqual([
      ['产品名称', '数量', '单价'],
      ['西部 18TB', '2', '1999'],
      ['SSD', '1', '999'],
    ]);
  });
  it('拒绝非法输入，保护公式并精确求和', () => {
    expect(() => parseSheet('a,"b', 'csv')).toThrow();
    expect(() => parseSheet('a,'.repeat(150))).toThrow();
    expect(encodeSheet([['=1+2', ' @foo', '-123', '+CMD']], 'csv')).toBe("'=1+2,' @foo,-123,'+CMD");
    expect(totals(['1.090', '9007199254740993', '-0.1', 'hello'])).toEqual({
      sum: '9007199254740993.990',
      count: 3,
    });
    expect(column(26)).toBe('AA');
  });
});
