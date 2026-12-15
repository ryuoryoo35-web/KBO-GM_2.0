// 세이브 데이터 버전 관리. 저장 형식이 바뀌면 SAVE_VERSION 을 올리고 아래에 변환 함수를 추가한다.
import { SAVE_VERSION } from '../core/game-state.js';
import { upgradePlayerToV2 } from '../engines/player.js';
import { buildDepth } from '../engines/ai.js';
import { initFrontOffice } from '../core/front-office.js';
import { initYouthSystem } from '../core/youth.js';
import { initClubs, syncStaffEffects } from '../core/club.js';
import { initPeople } from '../core/coaching.js';
import { ensureHistory, backfillSeason, compactArchive } from '../core/league-history.js';
import { DEFAULT_RULES } from '../data/league-rules.js';
import { amRng, saveAmRng, generateAmateur, addSeasonLine, amateurSeasonLine, syncAmateurFields, migrateAmateurFields } from '../engines/amateur.js';

/** MIGRATIONS[n] : 버전 n → n+1 변환 */
export const MIGRATIONS = {
  // 0: 버전 정보가 없던 초기 개발 세이브 → 1
  0: s => ({ ...s, version: 1, settings: s.settings || { autosave: true }, history: s.history || { seasons: [], retired: [] } }),
  // 1 → 2: 선수 데이터 확장(좌우 상대 능력, 구종별 구속·위력·제구·구사율, 견제·주자 억제, 보직 적성, 병살 처리, 성장 유형, 부상 이력),
  //        구단 코치 능력, 누적 날짜(dayNo)
  1: s => {
    for (const p of Object.values(s.players || {})) {
      upgradePlayerToV2(p);
      if (p.injury) { p.injury.part = p.injury.part || '근육'; p.injury.phase = p.injury.phase || '치료'; }
    }
    for (const t of s.teams || []) {
      if (!t.coaches) t.coaches = { hitting: 50, pitching: 50, fielding: 50, development: 50 };
      t.depth = buildDepth(t, s.players); // 1·2군 배정은 유지하고 보직(로테이션·필승조·마무리)만 새 적성 기준으로 재구성
    }
    return { ...s, version: 2, dayNo: s.dayNo ?? (s.dayIndex || 0) };
  },
  // 2 → 3: 감독 투수 운용 성향(tactics.hook)이 모든 구단 50으로 같던 세이브에 구단별 성향 부여 (구단 ID로 정해지는 결정적 값)
  2: s => {
    for (const t of s.teams || []) {
      t.tactics = t.tactics || { style: 'balanced', steal: 50, bunt: 50, hook: 50 };
      if (t.tactics.hook == null || t.tactics.hook === 50) {
        const h = [...String(t.id)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 17);
        t.tactics.hook = 20 + (h % 61); // 20~80
      }
    }
    return { ...s, version: 3 };
  },
  // 3 → 4: 계약·재정·이적 시장 (v0.3). 기존 선수의 연봉(salary)·외국인 여부를 바탕으로 계약을 만들고,
  //        구단 재정·리그 규정 설정·시장 데이터를 추가한다. 세이브의 seed 로 정해지는 결정적 변환.
  3: s => {
    for (const t of s.teams || []) {
      if (t.id === 'GIA' && t.strategy === 'balanced') t.strategy = 'frugal'; // v0.3에서 재정 안정형 구단 추가
      t.strategy = t.strategy || 'balanced';
      t.wealth = t.wealth || 'MID';
    }
    s.seed = s.seed ?? 1;
    initFrontOffice(s);
    // 시즌 도중 세이브: 지금까지의 1군 등록일수 추정(1군 선수는 경과 일정 × 평균 간격 1.3일)
    if (s.phase === 'regular') for (const p of Object.values(s.players)) if (p.teamId && p.squad === '1군') p.regDays = Math.round((s.dayIndex || 0) * 1.3);
    for (const p of Object.values(s.players)) p.career = p.career || [];
    return { ...s, version: 4 };
  },
  // 4 → 5: 신인 드래프트·아마추어 DB·스카우팅·2군·육성 (v0.4). 기존 선수 id·계약·통산 기록은 건드리지 않고 새 데이터만 추가한다.
  //        규정: 최저 연봉·보유 한도가 v0.3 기본값 그대로일 때만 새 확인값(2027 최저연봉 3,300만·보유 68명)으로 갱신(사용자가 바꾼 값은 유지).
  4: s => {
    s.rules ||= JSON.parse(JSON.stringify(DEFAULT_RULES));
    const r = s.rules;
    if (r.minSalary && typeof r.minSalary === 'object' && !r.minSalary.byYear && r.minSalary.value === 3000 && !r.minSalary.verified) r.minSalary = JSON.parse(JSON.stringify(DEFAULT_RULES.minSalary));
    if (r.rosterMax && typeof r.rosterMax === 'object' && r.rosterMax.value === 58 && !r.rosterMax.verified) r.rosterMax = JSON.parse(JSON.stringify(DEFAULT_RULES.rosterMax));
    for (const k of ['draft', 'development', 'amateur']) if (!r[k]) r[k] = JSON.parse(JSON.stringify(DEFAULT_RULES[k]));
    initYouthSystem(s);
    // 이미 드래프트 일자가 지난 시즌 도중 세이브: 다음 진행일에 드래프트가 열린다. 포스트시즌·오프시즌 세이브는 오프시즌 처리 때 자동 진행.
    return { ...s, version: 5 };
  },
  // v5 → v6: 드래프트 대상 유형 확장(2년제 대학 · 얼리드래프트 신청 상태 · 아마추어 경력 필드). 기존 선수 ID·계약·기록은 그대로
  5: s => {
    s.rules ||= JSON.parse(JSON.stringify(DEFAULT_RULES));
    const r = s.rules;
    r.draft ||= JSON.parse(JSON.stringify(DEFAULT_RULES.draft));
    r.amateur ||= JSON.parse(JSON.stringify(DEFAULT_RULES.amateur));
    for (const k of ['juniorCollege', 'juniorCollegeFaAs']) if (!r.draft[k]) r.draft[k] = JSON.parse(JSON.stringify(DEFAULT_RULES.draft[k]));
    for (const k of ['jcPerGrade', 'jcRate', 'jcTransferRate']) if (!r.amateur[k]) r.amateur[k] = JSON.parse(JSON.stringify(DEFAULT_RULES.amateur[k]));
    if (s.amateurs) {
      // 2년제 대학 선수가 없는 세이브: 1·2학년 코호트를 아마추어 전용 난수로 만든다(1군 경기 난수에는 영향 없음)
      if (!Object.values(s.amateurs).some(p => p.amateur?.level === 'junior_college')) {
        const rng = amRng(s);
        const n = r.amateur.jcPerGrade?.value ?? 20;
        const year = s.phase === 'offseason' ? s.year + 1 : s.year;
        for (let g = 1; g <= (r.draft.juniorCollege.years ?? 2); g++) for (let i = 0; i < n; i++) {
          const p = generateAmateur(s, rng, { level: 'junior_college', grade: g, year });
          addSeasonLine(p, amateurSeasonLine(rng, p, year - 1));
          syncAmateurFields(s, p, year);
        }
        saveAmRng(s, rng);
      }
      migrateAmateurFields(s);
    }
    return { ...s, version: 6 };
  },
  // v6 → v7: 구단 재정·시설 8종·코칭스태프·구단주·팬·스폰서. 기존 선수 ID·계약·v0.3 재정 기록(team.finance)은 그대로 두고,
  // 기존 코치 능력치·시설 수치를 같은 효과가 나는 코치·시설 레벨로 옮긴다. 난수를 쓰지 않는다.
  6: s => {
    initClubs(s);
    return { ...s, version: 7 };
  },
  // v7 → v8: 감독·코칭스태프 인물(영구 ID·능력·성향·경력), 새 직책(배터리·2군 투수/타격코치), 팀 전술 항목, 선수단 분위기.
  // 기존 코치 계약의 능력·연봉·기간과 투수 교체 성향(hook)은 그대로 옮긴다. 선수·구단 ID·계약·기록은 건드리지 않는다. 난수를 쓰지 않는다.
  7: s => {
    initPeople(s);
    for (const t of s.teams) if (t.club) syncStaffEffects(t);
    return { ...s, version: 8 };
  },
  // v8 → v9: 리그 역사 영구 보관. 시즌 기록에 정규시즌 1위·우승 감독(v0.6 평가 기록이 있으면)·수상자 이름을 보충하고,
  // 남아 있는 트레이드 기록(전부)과 FA·외국인 계약 로그(최근 3,000건 안에 남은 것)를 영구 이적 역사로 옮긴다.
  // 명예의 전당은 다음 시즌 마감부터 투표(대기 기간이 지난 은퇴 선수는 첫 투표에 후보). 은퇴 선수·만료 계약 압축. 난수 없음.
  8: s => {
    const h = ensureHistory(s);
    for (const e of h.seasons) backfillSeason(s, e);
    if (!h.moves.length) {
      const short = id => s.teams.find(t => t.id === id)?.short || id || null;
      const pl = id => { const p = s.players[id]; return p ? { id, name: p.name, pos: p.pos, age: null, ovr: null, foreign: !!p.foreign } : { id, name: id }; };
      const items = [];
      for (const tr of s.tradeHistory || []) items.push({ year: tr.year, date: tr.date || null, kind: 'trade', big: [...tr.aGives, ...tr.bGives].length >= 4, teamId: tr.a, teamShort: short(tr.a), otherTeamId: tr.b, otherShort: short(tr.b), aGives: tr.aGives.map(id => ({ ...pl(id), name: tr.names?.[id] || pl(id).name })), bGives: tr.bGives.map(id => ({ ...pl(id), name: tr.names?.[id] || pl(id).name })), tradeId: tr.id, migrated: true });
      for (const tx of s.transactions || []) {
        if (tx.type !== 'fa-sign' && tx.type !== 'foreign-sign') continue;
        const total = tx.amount || 0;
        items.push({ year: tx.year, date: tx.date || null, kind: tx.type === 'fa-sign' ? 'fa' : 'foreign', big: total >= 300000, teamId: tx.teamId, teamShort: short(tx.teamId), player: pl(tx.pids[0]), fromTeamId: tx.otherTeamId || null, fromShort: short(tx.otherTeamId), years: null, total, note: tx.note, migrated: true });
      }
      items.sort((a, b) => a.year - b.year);
      items.forEach((x, i) => { h.moves.push({ id: `M${i + 1}`, ...x }); });
    }
    compactArchive(s);
    return { ...s, version: 9 };
  }
};

export function migrate(data) {
  if (!data || typeof data !== 'object') throw new Error('세이브 데이터 형식이 올바르지 않습니다.');
  let s = data;
  let v = Number.isInteger(s.version) ? s.version : 0;
  if (v > SAVE_VERSION) throw new Error(`이 세이브는 더 새로운 버전(v${v})의 게임에서 만들어졌습니다.`);
  while (v < SAVE_VERSION) {
    const step = MIGRATIONS[v];
    if (!step) throw new Error(`v${v} → v${v + 1} 변환 방법이 없습니다.`);
    s = step(s);
    v = s.version;
  }
  return s;
}

/** 필수 필드 검사 (손상된 세이브 차단) */
export function validateState(s) {
  const errs = [];
  if (!s || typeof s !== 'object') return ['데이터 없음'];
  if (!Array.isArray(s.teams) || s.teams.length !== 10) errs.push('구단 정보 손상');
  if (!s.players || typeof s.players !== 'object') errs.push('선수 정보 손상');
  if (!Array.isArray(s.schedule)) errs.push('일정 정보 손상');
  if (!s.userTeamId || !s.teams?.some(t => t.id === s.userTeamId)) errs.push('내 구단 정보 손상');
  if (s.teams && s.players) for (const t of s.teams) for (const id of t.roster || []) if (!s.players[id]) { errs.push(`${t.name} 로스터에 없는 선수`); break; }
  return errs;
}
