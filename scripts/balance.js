// 장기 시뮬레이션 밸런싱: node scripts/balance.js [시즌수=10] [시드=2027] [--write]
// 10개 구단 리그를 여러 시즌 자동 진행(포스트시즌·성장·노화·은퇴 포함)하고 리그 통계·능력치 영향·능력치 분포 변화를 집계한다.
// --write 를 주면 docs/BALANCE_REPORT.md 를 생성한다.
import { writeFileSync } from 'node:fs';
import { createNewGame } from '../src/core/game-state.js';
import { simDay, simPostseasonGame, startNextSeason, leaders } from '../src/core/season.js';
import { leagueTotals } from '../src/core/league-report.js';
import { avg, obp, slg, era } from '../src/core/stats.js';
import { CAL } from '../src/engines/match.js';

const args = process.argv.slice(2).filter(a => !a.startsWith('--'));
const SEASONS = Number(args[0] || 10);
const SEED = Number(args[1] || 2027);
const WRITE = process.argv.includes('--write');

function corr(xs, ys) {
  const n = xs.length; if (n < 3) return 0;
  const mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; syy += (ys[i] - my) ** 2; }
  return sxy / Math.sqrt(sxx * syy || 1);
}
function quintiles(rows, key, metric) {
  const s = rows.slice().sort((a, b) => a[key] - b[key]);
  const q = Math.floor(s.length / 5);
  const m = arr => arr.reduce((a, r) => a + r[metric], 0) / Math.max(1, arr.length);
  return { low: m(s.slice(0, q)), high: m(s.slice(-q)), r: corr(rows.map(r => r[key]), rows.map(r => r[metric])) };
}

const state = createNewGame({ seed: SEED, userTeamId: 'TWI' });
const seasons = [];
const impactRows = { hit: [], pit: [] };
const t0 = Date.now();
for (let y = 0; y < SEASONS; y++) {
  while (state.phase === 'regular') simDay(state);
  const L = leagueTotals(state);
  const tg = L.teamGames;
  let spOuts = 0, gs = 0, rpOuts = 0, bs = 0, sv = 0, hld = 0;
  for (const b of Object.values(state.boxes)) for (const side of [b.home, b.away]) {
    spOuts += side.pitchers[0].outs; gs += 1;
    for (const p of side.pitchers.slice(1)) rpOuts += p.outs;
    for (const p of side.pitchers) { bs += p.bs; sv += p.sv; hld += p.hld; }
  }
  const ld = leaders(state);
  const wp = state.teams.map(t => t.record.w / Math.max(1, t.record.w + t.record.l)).sort((a, b) => b - a);
  const lobPerTeamGame = state.teams.reduce((a, t) => a + (t.record.lob || 0), 0) / tg;
  const first = Object.values(state.players).filter(p => !p.retired && p.squad === '1군');
  const avgOvr = first.reduce((a, p) => a + p.ovr, 0) / first.length;
  const allActive = Object.values(state.players).filter(p => !p.retired);
  const injuredNow = allActive.filter(p => p.injury).length;
  const injuriesThisSeason = allActive.reduce((a, p) => a + (p.injuryHistory || []).filter(h => h.year === state.year).length, 0);
  seasons.push({
    year: state.year, ...L,
    ops: L.obp + L.slg,
    hPerTeamGame: L.bat.h / tg, bbPerTeamGame: L.bat.bb / tg, soPerTeamGame: L.bat.so / tg,
    spIP: spOuts / gs / 3, rpIPperTeamGame: rpOuts / tg / 3, sv, hld, bs,
    maxHR: ld.hr[0]?.bat.hr ?? 0, maxAVG: ld.avg[0] ? avg(ld.avg[0].bat) : 0, maxSB: ld.sb[0]?.bat.sb ?? 0, maxW: ld.w[0]?.pit.w ?? 0, maxSO: ld.so[0]?.pit.so ?? 0, maxSV: ld.sv[0]?.pit.sv ?? 0, minERA: ld.era[0] ? era(ld.era[0].pit) : 0,
    avgOvr, injuriesThisSeason, injuredNow, bestWp: wp[0], worstWp: wp[wp.length - 1], lobPerTeamGame
  });
  for (const [id, s] of Object.entries(state.seasonStats)) {
    const p = state.players[id];
    if (!p.isPitcher && s.bat.pa >= 300) {
      const b = s.bat;
      impactRows.hit.push({ contact: p.bat.contact, power: p.bat.power, eye: p.bat.eye, avoidK: p.bat.avoidK, speed: p.bat.speed, steal: p.bat.steal,
        AVG: avg(b), HRpct: b.hr / b.pa * 100, BBpct: b.bb / b.pa * 100, Kpct: b.so / b.pa * 100, SB: b.sb, ISO: slg(b) - avg(b), OPS: obp(b) + slg(b) });
    }
    if (p.isPitcher && s.pit.outs >= 180) {
      const t = s.pit;
      impactRows.pit.push({ stuff: p.pitch.stuff, control: p.pitch.control, velocity: p.pitch.velocity, movement: p.pitch.movement,
        Kpct: t.so / t.bf * 100, BBpct: t.bb / t.bf * 100, HR9: t.hr * 27 / t.outs, ERA: era(t) });
    }
  }
  console.log(`${state.year}: 득점 ${L.runsPerTeamGame.toFixed(2)} 타율 ${L.avg.toFixed(3)} OPS ${(L.obp + L.slg).toFixed(3)} HR ${L.hrPerTeamGame.toFixed(2)} K ${(L.kPct * 100).toFixed(1)}% BB ${(L.bbPct * 100).toFixed(1)}% ERA ${L.era.toFixed(2)} 선발IP ${(spOuts / gs / 3).toFixed(2)} | 홈런왕 ${seasons.at(-1).maxHR} 타율1위 ${seasons.at(-1).maxAVG.toFixed(3)} 도루왕 ${seasons.at(-1).maxSB} 세이브 ${seasons.at(-1).maxSV} | 승률 ${wp[0].toFixed(3)}~${wp[wp.length - 1].toFixed(3)} | 1군 OVR ${avgOvr.toFixed(1)} 부상 ${injuriesThisSeason}`);
  let guard = 0;
  while (state.phase === 'postseason' && guard++ < 40) simPostseasonGame(state);
  if (y < SEASONS - 1) startNextSeason(state);
}
const elapsed = ((Date.now() - t0) / 1000).toFixed(1);

const mean = k => seasons.reduce((a, s) => a + s[k], 0) / seasons.length;
const range = (k, d = 3) => `${Math.min(...seasons.map(s => s[k])).toFixed(d)} ~ ${Math.max(...seasons.map(s => s[k])).toFixed(d)}`;
const H = impactRows.hit, Pp = impactRows.pit;
const imp = [
  ['컨택 → 타율', quintiles(H, 'contact', 'AVG'), 3], ['파워 → 홈런/타석(%)', quintiles(H, 'power', 'HRpct'), 2], ['파워 → 순장타율(ISO)', quintiles(H, 'power', 'ISO'), 3],
  ['선구안 → 볼넷률(%)', quintiles(H, 'eye', 'BBpct'), 1], ['삼진 억제 → 삼진율(%)', quintiles(H, 'avoidK', 'Kpct'), 1], ['도루 → 도루 수', quintiles(H, 'steal', 'SB'), 1],
  ['구위 → 탈삼진율(%)', quintiles(Pp, 'stuff', 'Kpct'), 1], ['구속 → 탈삼진율(%)', quintiles(Pp, 'velocity', 'Kpct'), 1], ['제구 → 볼넷률(%)', quintiles(Pp, 'control', 'BBpct'), 1],
  ['무브먼트 → 9이닝당 피홈런', quintiles(Pp, 'movement', 'HR9'), 2], ['구위 → 평균자책', quintiles(Pp, 'stuff', 'ERA'), 2]
];
console.log(`\n${SEASONS}시즌 ${elapsed}초 · 능력치 영향 (하위 20% → 상위 20%, 상관계수)`);
for (const [n, q, d] of imp) console.log(`  ${n}: ${q.low.toFixed(d)} → ${q.high.toFixed(d)} (r=${q.r.toFixed(2)})`);

if (WRITE) {
  const row = s => `| ${s.year} | ${s.runsPerTeamGame.toFixed(2)} | ${s.hPerTeamGame.toFixed(2)} | ${s.avg.toFixed(3)} | ${s.obp.toFixed(3)} | ${s.slg.toFixed(3)} | ${s.ops.toFixed(3)} | ${s.hrPerTeamGame.toFixed(2)} | ${s.bbPerTeamGame.toFixed(2)} | ${s.soPerTeamGame.toFixed(2)} | ${s.era.toFixed(2)} | ${s.spIP.toFixed(2)} | ${s.rpIPperTeamGame.toFixed(2)} |`;
  const lead = s => `| ${s.year} | ${s.maxHR} | ${s.maxAVG.toFixed(3)} | ${s.maxSB} | ${s.maxW} | ${s.maxSO} | ${s.maxSV} | ${s.minERA.toFixed(2)} | ${s.sv} | ${s.hld} | ${s.bs} | ${s.bestWp.toFixed(3)} / ${s.worstWp.toFixed(3)} | ${s.avgOvr.toFixed(1)} | ${s.injuriesThisSeason} |`;
  const md = `# 장기 시뮬레이션 밸런싱 보고서

> 이 문서는 \`npm run balance -- ${SEASONS} ${SEED} --write\` 로 자동 생성되었습니다. (생성: ${new Date().toISOString().slice(0, 10)}, 소요 ${elapsed}초)
> 10개 구단 · 팀당 144경기 · ${SEASONS}시즌 연속 진행(포스트시즌·성장·노화·은퇴·신인 보충 포함) · 시드 ${SEED}

## 1. 시즌별 리그 평균 (팀·경기당)

| 시즌 | 득점 | 안타 | 타율 | 출루율 | 장타율 | OPS | 홈런 | 볼넷 | 삼진 | ERA | 선발 평균 이닝 | 불펜 이닝(팀·경기당) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
${seasons.map(row).join('\n')}
| **평균** | **${mean('runsPerTeamGame').toFixed(2)}** | **${mean('hPerTeamGame').toFixed(2)}** | **${mean('avg').toFixed(3)}** | **${mean('obp').toFixed(3)}** | **${mean('slg').toFixed(3)}** | **${mean('ops').toFixed(3)}** | **${mean('hrPerTeamGame').toFixed(2)}** | **${mean('bbPerTeamGame').toFixed(2)}** | **${mean('soPerTeamGame').toFixed(2)}** | **${mean('era').toFixed(2)}** | **${mean('spIP').toFixed(2)}** | **${mean('rpIPperTeamGame').toFixed(2)}** |

기타 평균: 삼진율 ${(mean('kPct') * 100).toFixed(1)}%, 볼넷율 ${(mean('bbPct') * 100).toFixed(1)}%, BABIP ${mean('babip').toFixed(3)}, WHIP ${mean('whip').toFixed(2)}, 도루 ${mean('sbPerTeamGame').toFixed(2)}개(성공률 ${(mean('sbPct') * 100).toFixed(0)}%), 실책 ${mean('errPerTeamGame').toFixed(2)}개, 잔루 ${mean('lobPerTeamGame').toFixed(2)}개, 팀당 투구수 ${mean('pitchesPerTeamGame').toFixed(0)}, 무승부 ${(mean('tieRate') * 100).toFixed(1)}%.
시즌 간 범위: 득점 ${range('runsPerTeamGame', 2)}, 타율 ${range('avg')}, OPS ${range('ops')}, ERA ${range('era', 2)}.

## 2. 개인 기록 상위값 · 투수 기록 · 선수층

| 시즌 | 홈런 1위 | 타율 1위 | 도루 1위 | 다승 1위 | 탈삼진 1위 | 세이브 1위 | ERA 1위 | 리그 세이브 | 리그 홀드 | 리그 블론세이브 | 최고/최저 승률 | 1군 평균 OVR | 부상 발생 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
${seasons.map(lead).join('\n')}

1군 평균 OVR이 시즌마다 크게 오르거나 떨어지지 않으면 성장·노화·은퇴·신인 보충이 균형을 이룬다는 뜻입니다.

## 3. 능력치가 결과에 주는 영향

규정 수준 출전 선수(타자 300타석 이상 ${H.length}명·시즌, 투수 60이닝 이상 ${Pp.length}명·시즌)를 능력치 하위 20%와 상위 20%로 나눠 비교했습니다. r은 능력치와 결과의 상관계수입니다(삼진율·볼넷률·피홈런·ERA는 음의 상관이 정상).

| 능력치 → 결과 | 하위 20% | 상위 20% | r |
|---|---|---|---|
${imp.map(([n, q, d]) => `| ${n} | ${q.low.toFixed(d)} | ${q.high.toFixed(d)} | ${q.r.toFixed(2)} |`).join('\n')}

판단 기준: |r|이 0.3 미만이면 능력치가 결과에 거의 반영되지 않는 것이고, 0.9를 넘거나 상·하위 차이가 실제 리그의 개인 편차보다 크게 벌어지면 한 능력치가 결과를 지나치게 좌우한다고 봅니다. 해석은 아래 4절을 보세요.

## 4. 목표 범위와 참고 자료

경기 엔진 보정 목표는 다음과 같습니다. **아래 범위는 개발용 목표치이며 공식 KBO 리그 합계 기록이 아닙니다.** 이번 작업에서 공식 리그 합계(리그 타율·OPS·경기당 득점 등)를 1차 출처에서 확인하지 못했기 때문에, 실제 KBO 기록이라고 주장하지 않습니다.

| 항목 | 개발 목표 범위 |
|---|---|
| 팀·경기당 득점 | 4.3 ~ 5.3 |
| 리그 타율 | .255 ~ .280 |
| 리그 OPS | .700 ~ .780 |
| 팀·경기당 홈런 | 0.7 ~ 1.1 |
| 삼진율 / 볼넷율 | 17 ~ 21% / 8 ~ 10.5% |
| 리그 ERA | 3.9 ~ 5.0 |
| 선발 평균 이닝 | 5.0 ~ 6.0 |

확인한 참고 자료(부분):
- 2024 정규시즌 개인 타이틀: 타율 1위 .360, 홈런 1위 46개, 도루 1위 64개, 다승 1위 15승, 평균자책 1위 2.53, 탈삼진 1위 182개, 세이브 1위 31개, 홀드 1위 38개 — 스타뉴스 2024-10-02 기사 (https://www.starnewskorea.com/sports/2024/10/02/2024100208364439975)
- 2024 시즌 리그 평균자책점: 6월까지 4.86, 7월 4.68 — 스포츠경향 2024-08-01 기사 (https://sports.khan.co.kr/article/202408011432003)

개인 타이틀 상위값은 위 2024 자료와 비교해 범위를 점검했습니다(시뮬레이션 상위값이 이보다 지나치게 높거나 낮으면 조정 대상).

## 5. 2차 개발 중 발견·수정한 문제 (기록용)

| 발견 | 원인 | 수정 |
|---|---|---|
| 컨택 능력과 타율 상관 r≈0 | 컨택이 헛스윙에만 쓰이고 타구 질에는 반영 안 됨 | 컨택이 타구 속도·발사각 안정성·안타 확률에 반영 (r≈0.45) |
| 무브먼트와 피홈런 상관 r≈0 | 무브먼트가 타구에 반영 안 됨 | 무브먼트가 타구 속도↓·발사각↓ (r≈-0.3) |
| 시즌이 지날수록 공격력 상승, 홈런왕 60개 이상·타율 1위 .45 이상 | 구종 위력만 빠르게 하락, 좌우 상대 능력 상승 누적, 수비 노화, 상위권 성장 과다 | 구종 능력을 구위·제구 변화에 연동, 좌우 능력 평균 회귀, 수비 성장/노화 비대칭, 72 이상 성장 체감 |
| 비거리가 발사각 45°에서 최대 | 진공 포물선 공식 사용 | 28° 부근 최대가 되도록 공기 저항 근사 곡선으로 교체, 파워 75 이상 구간 타구 속도 증가 완화 |
| 병살·주루사로 3아웃이 되면 남은 주자가 잔루로 집계되지 않음 | 이닝 종료 시 누상을 비움 | 남은 주자를 잔루로 집계 (타석 = 득점 + 잔루 + 아웃 검증 테스트 추가) |
| 특정 팀 승률 .234까지 하락 | 트레이드·드래프트가 없어 약팀이 계속 약해짐 | 드래프트(5단계) 전 임시 조치: 직전 시즌 하위 팀일수록 신인 기량 보정 |
| (v0.2.1) 시즌이 지날수록 득점 증가 | 초기 선수 생성이 나이와 무관하게 전성기 수준이라 32세 이상 투수가 성장 모델의 정상 상태보다 강했고, 이들이 노화·은퇴하며 투수력이 타격보다 빨리 떨어짐 | 초기 선수를 21세로 만든 뒤 성장·노화 모델로 나이만큼 진행해 생성 (자세한 비교: docs/V0.2.1_REPORT.md) |
| (v0.2.1) 블론세이브 | 판정 규칙은 공식과 일치. 단 6회 이전 등판은 세이브 기회에서 빠져 있었음. 운용상 3점 리드에 추격조 등판, 실점 중인 구원 방치 | 공식 규칙대로 이닝 제한 제거, 세이브 상황에는 가장 좋은 투수, 리드 위기 교체, 구원 짧은 이닝 전력투구 반영 |

## 6. 현재 보정 상수 (src/engines/match.js \`CAL\`)

\`\`\`json
${JSON.stringify(CAL, null, 2)}
\`\`\`
`;
  writeFileSync(new URL('../docs/BALANCE_REPORT.md', import.meta.url), md);
  console.log('docs/BALANCE_REPORT.md 작성');
}
