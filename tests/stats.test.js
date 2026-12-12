import { describe, it, expect } from 'vitest';
import { avg, obp, slg, ops, era, whip, ipString, paFromParts } from '../src/core/stats.js';

describe('기록 계산 공식', () => {
  const s = { pa: 600, ab: 520, h: 150, d2: 30, d3: 3, hr: 25, bb: 60, hbp: 8, sf: 7, sh: 5 };
  it('타석 관계', () => expect(paFromParts(s)).toBe(600));
  it('타율', () => expect(avg(s)).toBeCloseTo(150 / 520, 10));
  it('출루율 = (H+BB+HBP)/(AB+BB+HBP+SF)', () => expect(obp(s)).toBeCloseTo(218 / 595, 10));
  it('장타율 = 루타/타수', () => expect(slg(s)).toBeCloseTo((92 + 60 + 9 + 100) / 520, 10));
  it('OPS', () => expect(ops(s)).toBeCloseTo(obp(s) + slg(s), 10));
  const p = { outs: 545, er: 60, h: 170, bb: 50 };
  it('ERA = 자책×9/이닝', () => expect(era(p)).toBeCloseTo(60 * 9 / (545 / 3), 10));
  it('WHIP = (피안타+볼넷)/이닝', () => expect(whip(p)).toBeCloseTo(220 / (545 / 3), 10));
  it('이닝 표기', () => { expect(ipString(545)).toBe('181.2'); expect(ipString(18)).toBe('6'); expect(ipString(1)).toBe('0.1'); });
  it('0 나누기 안전', () => { expect(avg({ ab: 0, h: 0 })).toBe(0); expect(era({ outs: 0, er: 0 })).toBe(0); });
});
