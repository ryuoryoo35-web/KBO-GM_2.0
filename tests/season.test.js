import { describe, it, expect } from 'vitest';
import { seasonState } from './helpers.js';
import { standings, simPostseasonGame, startNextSeason, SEASON_GAMES, applyBoxToStats } from '../src/core/season.js';
import { createNewGame } from '../src/core/game-state.js';
import { simDay } from '../src/core/season.js';
import { leagueTotals } from '../src/core/league-report.js';
import { emptyBatStats, emptyPitStats } from '../src/engines/player.js';

describe('시즌 — 일정과 순위', () => {
  const s = seasonState();

  it('팀당 144경기, 팀 간 16경기(홈 8·원정 8)', () => {
    const cnt = {}, pair = {};
    for (const d of s.schedule) for (const g of d.games) {
      cnt[g.home] = (cnt[g.home] || 0) + 1; cnt[g.away] = (cnt[g.away] || 0) + 1;
      const k = `${g.home}>${g.away}`; pair[k] = (pair[k] || 0) + 1;
    }
    for (const t of s.teams) expect(cnt[t.id]).toBe(SEASON_GAMES);
    for (const a of s.teams) for (const b of s.teams) if (a !== b) expect(pair[`${a.id}>${b.id}`]).toBe(8);
  });

  it('하루에 한 팀은 최대 한 경기', () => {
    for (const d of s.schedule) {
      const ids = d.games.flatMap(g => [g.home, g.away]);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  it('경기 결과와 순위표가 일치 (승+패+무 = 144, 리그 전체 승 = 패)', () => {
    const rows = standings(s);
    let w = 0, l = 0;
    for (const r of rows) { expect(r.w + r.l + r.t).toBe(SEASON_GAMES); w += r.w; l += r.l; }
    expect(w).toBe(l);
    // 결과 기록에서 다시 계산
    for (const t of s.teams) {
      let ww = 0, ll = 0, tt = 0, rs = 0, ra = 0;
      for (const g of Object.values(s.results)) {
        if (g.home !== t.id && g.away !== t.id) continue;
        const my = g.home === t.id ? g.hs : g.as, op = g.home === t.id ? g.as : g.hs;
        rs += my; ra += op;
        if (my > op) ww++; else if (my < op) ll++; else tt++;
      }
      expect([ww, ll, tt, rs, ra]).toEqual([t.record.w, t.record.l, t.record.t, t.record.rs, t.record.ra]);
    }
  });

  it('선수 기록과 팀 기록 일치: 팀 득점 합 = 소속 선수 득점 합 = 박스스코어 합', () => {
    // 박스스코어에서 재집계한 기록 = 누적 시즌 기록
    const re = {};
    for (const b of Object.values(s.boxes)) applyBoxToStats(s, b, re);
    for (const [id, st] of Object.entries(s.seasonStats)) {
      expect(re[id].bat).toEqual(st.bat);
      expect(re[id].pit).toEqual(st.pit);
    }
    const totalRuns = s.teams.reduce((a, t) => a + t.record.rs, 0);
    const playerRuns = Object.values(s.seasonStats).reduce((a, x) => a + x.bat.r, 0);
    const pitcherRuns = Object.values(s.seasonStats).reduce((a, x) => a + x.pit.r, 0);
    expect(playerRuns).toBe(totalRuns);
    expect(pitcherRuns).toBe(totalRuns);
  });

  it('리그 승리투수 수 = 승부가 난 경기 수, 패전 수와 동일', () => {
    const decided = Object.values(s.results).filter(g => g.hs !== g.as).length;
    const w = Object.values(s.seasonStats).reduce((a, x) => a + x.pit.w, 0);
    const l = Object.values(s.seasonStats).reduce((a, x) => a + x.pit.l, 0);
    expect(w).toBe(decided);
    expect(l).toBe(decided);
  });
});

describe('시즌 — KBO 통계 분포 (1시즌)', () => {
  const r = leagueTotals(seasonState());
  it('팀당 경기 득점 4.0~5.6', () => { expect(r.runsPerTeamGame).toBeGreaterThan(4.0); expect(r.runsPerTeamGame).toBeLessThan(5.6); });
  it('리그 타율 .245~.285', () => { expect(r.avg).toBeGreaterThan(0.245); expect(r.avg).toBeLessThan(0.285); });
  it('삼진율 16~22%, 볼넷율 7.5~11%', () => {
    expect(r.kPct).toBeGreaterThan(0.16); expect(r.kPct).toBeLessThan(0.22);
    expect(r.bbPct).toBeGreaterThan(0.075); expect(r.bbPct).toBeLessThan(0.11);
  });
  it('팀당 경기 홈런 0.6~1.2', () => { expect(r.hrPerTeamGame).toBeGreaterThan(0.6); expect(r.hrPerTeamGame).toBeLessThan(1.2); });
  it('리그 ERA 3.6~5.2, 도루 성공률 60~85%', () => {
    expect(r.era).toBeGreaterThan(3.6); expect(r.era).toBeLessThan(5.2);
    expect(r.sbPct).toBeGreaterThan(0.6); expect(r.sbPct).toBeLessThan(0.85);
  });
  it('팀당 투구수 130~160, 무승부 6% 미만', () => {
    expect(r.pitchesPerTeamGame).toBeGreaterThan(130); expect(r.pitchesPerTeamGame).toBeLessThan(160);
    expect(r.tieRate).toBeLessThan(0.06);
  });
  it('승률 분포: 최고 .720 미만, 최저 .280 초과', () => {
    const rows = standings(seasonState());
    expect(rows[0].pct).toBeLessThan(0.72);
    expect(rows[rows.length - 1].pct).toBeGreaterThan(0.28);
  });
});

describe('포스트시즌과 다년 진행', () => {
  it('포스트시즌 → 우승팀 결정 → 다음 시즌, 3시즌 동안 기록이 비정상적으로 치우치지 않음', () => {
    const s = createNewGame({ seed: 99 });
    const reports = [];
    for (let y = 0; y < 3; y++) {
      while (s.phase === 'regular') simDay(s);
      reports.push(leagueTotals(s));
      const seeds = s.postseason.seeds;
      expect(seeds.length).toBe(5);
      let guard = 0;
      while (s.phase === 'postseason' && guard++ < 40) simPostseasonGame(s);
      expect(s.phase).toBe('offseason');
      const hist = s.history.seasons[s.history.seasons.length - 1];
      expect(seeds).toContain(hist.champion);
      expect(hist.awards.mvp).toBeTruthy();
      if (y < 2) startNextSeason(s);
    }
    expect(s.year).toBe(2029);
    for (const r of reports) {
      expect(r.runsPerTeamGame).toBeGreaterThan(3.8); expect(r.runsPerTeamGame).toBeLessThan(5.8);
      expect(r.avg).toBeGreaterThan(0.24); expect(r.avg).toBeLessThan(0.29);
    }
    // 로스터 유지, 은퇴 선수 커리어 보존
    // v0.3: 오프시즌에는 FA 이적·방출로 인원이 줄 수 있고, 다음 시즌 시작 시 신인 입단으로 다시 채워진다
    startNextSeason(s);
    for (const t of s.teams) expect(t.roster.length).toBeGreaterThanOrEqual(50);
    expect(s.history.retired.length).toBeGreaterThan(0);
    for (const r of s.history.retired) expect(s.players[r.id].retired).toBe(true);
    expect(s.history.retired.some(r => s.players[r.id].career.length > 0)).toBe(true);
  });

  it('와일드카드: 4위가 1승을 안고 시작', () => {
    const s = createNewGame({ seed: 5 });
    while (s.phase === 'regular') simDay(s);
    const wc = s.postseason.series[0];
    expect(wc.highWins).toBe(1);
    expect(wc.need).toBe(2);
  });
});
