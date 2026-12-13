// 원인 분석: node scripts/analyze.js [시즌수=10] [시드=2027]
// 1) 시즌 내 구간(초반/중반/후반)별 리그 지표  2) 시즌별 능력치·나이·피로 추이  3) 세이브 기회·블론세이브 상세
import { createNewGame } from '../src/core/game-state.js';
import { simDay, simPostseasonGame, startNextSeason } from '../src/core/season.js';

const SEASONS = Number(process.argv[2] || 10), SEED = Number(process.argv[3] || 2027);
const s = createNewGame({ seed: SEED, userTeamId: 'TWI' });
const f = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '-');
const phaseAgg = () => ({ g: 0, r: 0, ab: 0, h: 0, d2: 0, d3: 0, hr: 0, bb: 0, hbp: 0, sf: 0, so: 0, pa: 0, er: 0, outs: 0, fat: 0, fatN: 0 });
const total = { 초반: phaseAgg(), 중반: phaseAgg(), 후반: phaseAgg() };
const save = { svo: 0, sv: 0, bs: 0, byInn: {}, byLead: {}, closer: { svo: 0, sv: 0, bs: 0 }, closerErSum: 0, closerOuts: 0, holdBs: 0, perPitcher: {} };
const rows = [];
const tac = { g: 0, ph: 0, pr: 0, hnr: {} };

function addPhase(a, box) {
  a.g += 2;
  for (const side of [box.home, box.away]) {
    a.r += side.runs;
    for (const b of side.batters) for (const k of ['ab', 'h', 'd2', 'd3', 'hr', 'bb', 'hbp', 'sf', 'so', 'pa']) a[k] += b[k];
    for (const p of side.pitchers) { a.er += p.er; a.outs += p.outs; }
  }
}
const line = (n, a) => {
  const obp = (a.h + a.bb + a.hbp) / (a.ab + a.bb + a.hbp + a.sf), slg = (a.h + a.d2 + 2 * a.d3 + 3 * a.hr) / a.ab;
  return `${n}: 득점 ${f(a.r / a.g)} 타율 ${f(a.h / a.ab, 3)} OPS ${f(obp + slg, 3)} ERA ${f(a.er * 27 / a.outs)} HR ${f(a.hr / a.g)} BB ${f(a.bb / a.g)} K ${f(a.so / a.g)}${a.fatN ? ` 1군 투수 평균 피로 ${f(a.fat / a.fatN, 1)}` : ''}`;
};

for (let y = 0; y < SEASONS; y++) {
  const ph = { 초반: phaseAgg(), 중반: phaseAgg(), 후반: phaseAgg() };
  const nDays = s.schedule.length;
  while (s.phase === 'regular') {
    const d = s.dayIndex;
    const key = d < nDays / 3 ? '초반' : d < (nDays * 2) / 3 ? '중반' : '후반';
    const before = new Set(Object.keys(s.boxes));
    simDay(s);
    for (const [id, box] of Object.entries(s.boxes)) if (!before.has(id)) { addPhase(ph[key], box); addPhase(total[key], box); scanSaves(box); scanTactics(box); }
    for (const t of s.teams) for (const id of t.roster) { const p = s.players[id]; if (p.isPitcher && p.squad === '1군') { ph[key].fat += p.fatigue || 0; ph[key].fatN++; total[key].fat += p.fatigue || 0; total[key].fatN++; } }
  }
  // 시즌별 선수층 지표
  const act = Object.values(s.players).filter(p => !p.retired && p.squad === '1군');
  const hit = act.filter(p => !p.isPitcher), pit = act.filter(p => p.isPitcher);
  const m = (arr, fn) => arr.reduce((a, p) => a + fn(p), 0) / arr.length;
  rows.push({ year: s.year, ph,
    hitOvr: m(hit, p => p.ovr), pitOvr: m(pit, p => p.ovr), hitAge: m(hit, p => p.age), pitAge: m(pit, p => p.age),
    contact: m(hit, p => p.bat.contact), power: m(hit, p => p.bat.power), eye: m(hit, p => p.bat.eye), avoidK: m(hit, p => p.bat.avoidK),
    stuff: m(pit, p => p.pitch.stuff), control: m(pit, p => p.pitch.control), velo: m(pit, p => p.pitch.velocity), mov: m(pit, p => p.pitch.movement),
    pPow: m(pit, p => p.pitch.pitches.reduce((a, x) => a + x.power * x.usage, 0) / 100), defense: m(hit, p => (p.field.range + p.field.glove + p.field.arm) / 3) });
  let g = 0; while (s.phase === 'postseason' && g++ < 40) simPostseasonGame(s);
  if (y < SEASONS - 1) startNextSeason(s);
}

function scanTactics(box) {
  tac.g += 2;
  for (const side of [box.home, box.away]) {
    for (const x of side.subs || []) tac[x.type === 'PH' ? 'ph' : 'pr']++;
    for (const [k, v] of Object.entries(side.hnr || {})) tac.hnr[k] = (tac.hnr[k] || 0) + v;
  }
}
function scanSaves(box) {
  for (const side of [box.home, box.away]) {
    const team = s.teams.find(t => t.id === side.teamId);
    for (const p of side.pitchers) {
      if (!p.sv && !p.bs) continue;
      save.svo++; if (p.sv) save.sv++; if (p.bs) save.bs++;
      const inn = p.ent ? Math.min(p.ent[0], 10) : '선발';
      const lead = p.ent ? p.ent[1] : '-';
      (save.byInn[inn] ||= { svo: 0, bs: 0 }).svo++; if (p.bs) save.byInn[inn].bs++;
      (save.byLead[lead] ||= { svo: 0, bs: 0 }).svo++; if (p.bs) save.byLead[lead].bs++;
      if (team.depth?.closer === p.id) { save.closer.svo++; if (p.sv) save.closer.sv++; if (p.bs) save.closer.bs++; }
      const pp = (save.perPitcher[p.id] ||= { svo: 0, sv: 0, bs: 0 }); pp.svo++; if (p.sv) pp.sv++; if (p.bs) pp.bs++;
    }
    for (const p of side.pitchers) if (team.depth?.closer === p.id && p.ent) { save.closerErSum += p.er; save.closerOuts += p.outs; }
  }
}

console.log('== 시즌 내 구간별 (전체 시즌 합산)');
for (const k of Object.keys(total)) console.log(line(k, total[k]));
const all = Object.values(total).reduce((a, x) => { for (const k of Object.keys(a)) a[k] += x[k]; return a; }, phaseAgg());
console.log(line('전체', all));
console.log('\n== 시즌별 구간 득점 / 1군 평균 능력치');
for (const r of rows) console.log(`${r.year}: 득점 초반 ${f(r.ph.초반.r / r.ph.초반.g)} 중반 ${f(r.ph.중반.r / r.ph.중반.g)} 후반 ${f(r.ph.후반.r / r.ph.후반.g)} | 타자 OVR ${f(r.hitOvr, 1)} 나이 ${f(r.hitAge, 1)} 컨택 ${f(r.contact, 1)} 파워 ${f(r.power, 1)} 선구 ${f(r.eye, 1)} 삼진억제 ${f(r.avoidK, 1)} 수비 ${f(r.defense, 1)} | 투수 OVR ${f(r.pitOvr, 1)} 나이 ${f(r.pitAge, 1)} 구위 ${f(r.stuff, 1)} 제구 ${f(r.control, 1)} 무브 ${f(r.mov, 1)} 구속 ${f(r.velo, 1)} 구종위력 ${f(r.pPow, 1)}`);
console.log('\n== 세이브 기회(SV+BS)');
console.log(`세이브 기회 ${save.svo}, 세이브 ${save.sv}, 블론 ${save.bs}, 성공률 ${f(save.sv / save.svo * 100, 1)}%`);
console.log(`지정 마무리: 기회 ${save.closer.svo}, 세이브 ${save.closer.sv}, 블론 ${save.closer.bs}, 성공률 ${f(save.closer.sv / save.closer.svo * 100, 1)}%, 마무리 ERA ${f(save.closerErSum * 27 / save.closerOuts)}`);
const closers = Object.entries(save.perPitcher).filter(([, v]) => v.svo >= 40).sort((a, b) => b[1].svo - a[1].svo);
console.log(`투수별(세이브 기회 40회 이상 ${closers.length}명): 성공률 ${closers.length ? f(Math.min(...closers.map(([, v]) => v.sv / v.svo * 100)), 1) : '-'}% ~ ${closers.length ? f(Math.max(...closers.map(([, v]) => v.sv / v.svo * 100)), 1) : '-'}%, 상위 5명: ${closers.slice(0, 5).map(([id, v]) => `${s.players[id].name} ${v.sv}/${v.svo}(${f(v.sv / v.svo * 100, 1)}%)`).join(', ')}`);
console.log(`경기당(양 팀 합) 블론세이브 ${f(save.bs / (all.g / 2), 3)}`);
if (tac.g) console.log(`작전: 팀·경기당 대타 ${f(tac.ph / tac.g)} 대주자 ${f(tac.pr / tac.g)} 히트앤런 ${f((tac.hnr.att || 0) / tac.g)} 결과 ${JSON.stringify(tac.hnr)}`);
console.log('등판 이닝별:', Object.entries(save.byInn).map(([k, v]) => `${k}회 ${v.svo}기회/${v.bs}블론(${f(v.bs / v.svo * 100, 0)}%)`).join(' · '));
console.log('등판 시 리드별:', Object.entries(save.byLead).map(([k, v]) => `+${k} ${v.svo}/${v.bs}(${f(v.bs / v.svo * 100, 0)}%)`).join(' · '));
