import { parseRange, RANGE_UNSATISFIABLE } from './range.util';

describe('parseRange', () => {
  const size = 1000;

  it.each([
    ['bytes=0-99', { start: 0, end: 99 }],
    ['bytes=500-', { start: 500, end: 999 }],
    ['bytes=-100', { start: 900, end: 999 }],
    ['bytes=900-5000', { start: 900, end: 999 }],
    ['bytes=-5000', { start: 0, end: 999 }],
  ])('should parse %s', (header, expected) => {
    expect(parseRange(header, size)).toEqual(expected);
  });

  it.each([
    [undefined],
    [''],
    ['bytes=0-1,5-9'],
    ['items=0-9'],
    ['bytes=-'],
    ['bytes=50-10'],
  ])('should ignore %p and serve the full body', (header) => {
    expect(parseRange(header, size)).toBeUndefined();
  });

  it.each([['bytes=1000-'], ['bytes=2000-3000'], ['bytes=-0']])(
    'should flag %s as unsatisfiable',
    (header) => {
      expect(parseRange(header, size)).toBe(RANGE_UNSATISFIABLE);
    },
  );
});
