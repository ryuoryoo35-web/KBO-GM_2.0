// v0.6 감독 · 코칭스태프 인물 관리: 인물(영구 ID·경력) · 시장(FA 지도자) · 계약/해임/영입 · 성장·노화·은퇴 · 은퇴 선수 지도자 전향
//   · 감독 평가 · 경질 압박 · AI 구단 지도자 인사 · 코치 → 선수 성장 효과 계산
// - 인물은 state.people[id] 에 영구 보관(은퇴해도 삭제하지 않음). 구단 계약은 v0.5 의 team.club.staff 항목(id = 인물 ID).
// - 난수를 쓰지 않는다(이름·능력·판단은 인물·연도 해시) → 경기·프런트 난수 흐름과 무관하고 같은 진행이면 같은 결과.
// - AI·사용자 구단 모두 같은 규칙(코칭스태프 예산·현금 안에서만 계약).
import { humanGM } from './control.js';
import { clamp } from './rng.js';
import { ROLE_DEFS, ROLE_KEYS, MANAGER_KEYS, COACH_KEYS, PERSONALITIES, PERSONALITY_KEYS, NATIONS } from '../data/manager-data.js';
import { h01, hnorm, personalityTactics, normalizeTactics } from '../engines/tactics.js';
import { FAMILY_NAMES, GIVEN_NAMES } from '../data/names.js';
import { fr, post, fiscalYear, spendingRoom } from '../engines/finance.js';
import { roundMoney } from '../engines/contracts.js';

const team = (state, id) => state.teams.find(t => t.id === id);
const r99 = v => Math.round(clamp(v, 1, 99));
const pickH = (arr, ...k) => arr[Math.floor(h01(...k) * arr.length) % arr.length];
const winPct = r => (r.w + r.l ? r.w / (r.w + r.l) : 0.5);

/** 직책 종합 능력(직책별 가중 평균) */
export function roleRating(person, role) {
  if (!person) return 35;
  if (role === 'manager') {
    const m = person.m;
    return Math.round(m.game * 0.2 + m.pitching * 0.15 + m.hitting * 0.15 + m.manage * 0.15 + m.leadership * 0.15 + m.develop * 0.1 + m.fieldRun * 0.1);
  }
  const w = ROLE_DEFS[role]?.w || {};
  let s = 0;
  for (const [k, v] of Object.entries(w)) s += (person.c[k] ?? 40) * v;
  return Math.round(s);
}
const roleBase = (state, role) => fr(state, 'staffSalary.base')?.[role] ?? ROLE_DEFS[role]?.base ?? 8000;
/** 요구 연봉: 직책 기준 연봉 × 2^((능력-50)/배가 점수) × 명성 */
export function askSalary(state, person, role) {
  const r = roleRating(person, role);
  return roundMoney(roleBase(state, role) * Math.pow(2, (r - 50) / fr(state, 'staffSalary.doublingPoints')) * (1 + ((person.reputation ?? 50) - 50) / 200));
}

// ---------------- 인물 생성 ----------------
const MANAGER_STYLE_BY_STRATEGY = {
  contend: ['aggressive', 'star', 'data', 'pitching', 'balanced'], balanced: ['balanced', 'defensive', 'data', 'smallball', 'autonomy', 'veteran'],
  rebuild: ['youth', 'balanced', 'data'], develop: ['youth', 'youth', 'smallball', 'balanced'], frugal: ['smallball', 'defensive', 'balanced', 'pitching']
};
/**
 * 인물 생성. spec: 전문 직책(능력 생성 방향), q: 전문 분야 평균 능력, from: 은퇴 선수(선수 시절 능력·성격 반영)
 */
export function makePerson(state, { spec = 'hitting', q = 50, age = null, key = '', from = null, style = null, year = null } = {}) {
  state.peopleSeq = (state.peopleSeq || 0) + 1;
  const id = `CO-${String(state.peopleSeq).padStart(5, '0')}`;
  const k = `${id}|${key}`;
  const c = {}, m = {};
  const specW = spec === 'manager' ? {} : ROLE_DEFS[spec]?.w || {};
  for (const a of COACH_KEYS) c[a] = r99((specW[a] ? q : 41) + hnorm(k, 'c', a) * (specW[a] ? 6 : 8));
  for (const a of MANAGER_KEYS) m[a] = r99((spec === 'manager' ? q : spec === 'head' ? q - 6 : 42) + hnorm(k, 'm', a) * 7);
  let name = pickH(FAMILY_NAMES, k, 'f') + pickH(GIVEN_NAMES, k, 'g');
  let player = null, nation = pickH(NATIONS, k, 'n');
  if (from) {
    // 은퇴 선수의 지도자 전향: 선수 시절 능력이 지도 분야 능력의 바탕
    name = from.name; nation = from.foreign ? (from.nation || '외국') : '한국';
    player = { playerId: from.id, pos: from.pos, years: from.serviceYears || 0, lastTeam: from.teamId || null, retiredYear: from.retiredYear ?? null };
    const half = (a, v) => { c[a] = r99(c[a] * 0.5 + v * 0.5); };
    if (from.isPitcher) {
      const t = from.pitch;
      half('pitching', (t.stuff + t.control + t.movement) / 3 + 4); half('command', t.control + 3); half('stuff', t.stuff + 2); half('breaking', t.movement + 2);
      half('arsenal', 38 + t.pitches.length * 5);
    } else {
      const b = from.bat, f = from.field;
      half('hitting', (b.contact + b.power + b.eye) / 3 + 4); half('fielding', (f.range + f.glove + f.arm) / 3 + 2); half('running', (b.speed + b.baserun) / 2);
      if (from.pos === 'C') half('catching', (f.framing + f.glove + f.arm) / 3 + 4);
    }
    const per = from.personality;
    if (per === '리더') { c.management = r99(c.management + 8); m.leadership = r99(m.leadership + 8); m.control = r99(m.control + 5); }
    if (per === '성실') { c.development = r99(c.development + 5); m.develop = r99(m.develop + 4); }
    if (per === '침착') { c.tactics = r99(c.tactics + 4); m.game = r99(m.game + 3); }
    if (per === '예민' || per === '까다로움') { c.management = r99(c.management - 4); m.media = r99(m.media - 5); }
  }
  const p = {
    id, name, age: age ?? 40 + Math.floor(h01(k, 'age') * 18), nation, player,
    style: style || PERSONALITY_KEYS[Math.floor(h01(k, 'style') * PERSONALITY_KEYS.length)],
    spec, c, m,
    reputation: r99(q - 8 + hnorm(k, 'rep') * 8 + (player ? Math.min(10, (player.years || 0) * 0.6) : 0)),
    exp: from ? 0 : Math.max(0, Math.floor(h01(k, 'exp') * 14)),
    teamId: null, role: null, status: 'free', since: year ?? state.year, career: [], retiredYear: null
  };
  state.people ||= {};
  state.people[id] = p;
  return p;
}

/** 직책 능력을 목표값에 맞춤(기존 v0.5 코치 능력 보존용) */
function tuneTo(person, role, target) {
  for (let i = 0; i < 3; i++) {
    const d = target - roleRating(person, role);
    if (Math.abs(d) < 0.5) break;
    if (role === 'manager') for (const a of MANAGER_KEYS) person.m[a] = r99(person.m[a] + d);
    else for (const a of Object.keys(ROLE_DEFS[role].w)) person.c[a] = r99(person.c[a] + d);
  }
}

function staffEntry(state, person, role, salary, startYear, endYear, extra = {}) {
  return { id: person.id, role, name: person.name, rating: roleRating(person, role), salary, startYear, endYear, ...extra };
}

/** 인물 상태를 구단 계약에 맞춤 */
function attach(state, t, person, role, year) {
  person.teamId = t.id; person.role = role; person.status = 'active';
  person.career.push({ year, teamId: t.id, role, event: '선임' });
}
function detach(state, person, event, year) {
  if (!person) return;
  const last = person.career.at(-1);
  person.career.push({ year, teamId: person.teamId, role: person.role, event });
  person.teamId = null; person.role = null; person.status = 'free'; person.since = year;
  void last;
}

/**
 * v0.6 초기화(새 게임 · v7 세이브 변환): 기존 코치 계약을 인물로 바꾸고(능력·연봉 유지), 새 직책(배터리·2군 투수/타격)을 채우고,
 * 감독 성향에 맞춰 AI 구단 전술을 정한다. 기존 투수 교체 성향(hook)은 그대로 둔다.
 */
export function initPeople(state) {
  if (state.people && state.teams.every(t => t.club?.staff?.every(s => state.people[s.id]))) return state;
  state.people ||= {};
  state.peopleSeq ||= 0;
  const year = fiscalYear(state);
  for (const t of state.teams) {
    if (!t.club) continue;
    const c = t.club;
    for (const s of c.staff) {
      if (state.people[s.id]) continue;
      const style = s.role === 'manager' ? managerStyleFor(t) : null;
      const p = makePerson(state, { spec: s.role, q: s.rating, key: `${t.id}|${s.role}|init`, style, year });
      tuneTo(p, s.role, s.rating);
      p.age = s.role === 'manager' ? 46 + Math.floor(h01(p.id, 'ma') * 16) : p.age;
      s.id = p.id; s.name = p.name; s.rating = roleRating(p, s.role);
      attach(state, t, p, s.role, s.startYear ?? year);
    }
    const q0 = t.wealth === 'HIGH' ? 53 : t.wealth === 'LOW' ? 46 : 50;
    for (const role of ROLE_KEYS) {
      if (c.staff.some(s => s.role === role)) continue;
      const p = makePerson(state, { spec: role, q: q0 + hnorm(t.id, role, 'q') * 5, key: `${t.id}|${role}|new`, year });
      const sal = askSalary(state, p, role);
      c.staff.push(staffEntry(state, p, role, sal, year, year + Math.floor(h01(t.id, role, 'y') * 3)));
      attach(state, t, p, role, year);
    }
    const b = c.budgets?.[year];
    const pay = staffPayroll(state, t);
    if (b && b.coaching < pay) b.coaching = roundMoney(pay);
    const mgr = personOf(state, t, 'manager');
    // 감독 성향 → 전술(AI 구단). 사용자 구단도 같은 출발점(이후 사용자가 바꿈). 투수 교체 성향(hook)은 유지
    const hook = t.tactics?.hook ?? 50;
    t.tactics = { ...personalityTactics(mgr?.style || 'balanced', { hook }, 0.6), hook };
    t.mgrSeat ||= { pressure: 0, warned: false, demand: false, since: year };
    t.clubhouse ||= { morale: 60, cohesion: 55, mgrTrust: 55, staffTrust: 55, competition: 50 };
  }
  // FA 지도자 시장
  if (!Object.values(state.people).some(p => p.status === 'free')) seedMarket(state, 36, year);
  return state;
}
function managerStyleFor(t) {
  const hook = t.tactics?.hook ?? 50;
  if (hook >= 68) return 'pitching';
  if (hook <= 30) return pickH(['autonomy', 'star', 'veteran'], t.id, 'lowhook');
  return pickH(MANAGER_STYLE_BY_STRATEGY[t.strategy] || PERSONALITY_KEYS, t.id, 'style');
}
function seedMarket(state, n, year) {
  const roles = ROLE_KEYS;
  for (let i = 0; i < n; i++) {
    const spec = i < Math.ceil(n / 6) ? 'manager' : roles[1 + (i % (roles.length - 1))];
    makePerson(state, { spec, q: 42 + h01('mk', year, i) * 18, key: `mk|${year}|${i}`, year });
  }
}

export const personOf = (state, t, role) => { const s = t?.club?.staff?.find(x => x.role === role); return s ? state.people?.[s.id] || null : null; };
export const managerOf = (state, t) => personOf(state, t, 'manager');
export const freePeople = state => Object.values(state.people || {}).filter(p => p.status === 'free');

// ---------------- 시장 · 계약 ----------------
/** 직책별 영입 후보: FA 지도자(능력 높은 순) + (감독직) 다른 구단 수석코치의 승격 영입 */
export function marketFor(state, t, role, { limit = 8, includeEmployed = false } = {}) {
  const year = fiscalYear(state);
  const list = freePeople(state).map(p => ({ p, r: roleRating(p, role) }));
  if (includeEmployed) for (const p of Object.values(state.people)) if (p.status === 'active' && p.teamId !== t.id) list.push({ p, r: roleRating(p, role), employed: true });
  list.sort((a, b) => b.r - a.r);
  return list.slice(0, limit).map(({ p, r, employed }) => ({
    id: p.id, role, name: p.name, rating: r, salary: askSalary(state, p, role), startYear: year,
    endYear: year + 1 + Math.floor(h01(p.id, role, year) * 2), age: p.age, style: p.style, reputation: p.reputation, employed: !!employed, teamId: p.teamId, curRole: p.role
  }));
}

function severanceOf(state, cur) {
  const year = fiscalYear(state);
  return cur ? roundMoney(cur.salary * Math.max(0, cur.endYear - year + (state.phase === 'offseason' ? 1 : 0.5))) : 0;
}
const budgetOf = (t, year) => t.club?.budgets?.[year] || null;
const staffPayroll = (state, t) => t.club.staff.reduce((a, s) => a + s.salary, 0) + fr(state, 'staff.assistants');

/**
 * 선임: 시장의 지도자(또는 다른 구단 인물 — 오프시즌에 영입 조건을 만족할 때)를 직책에 앉힌다.
 * 현 직책자는 해임(잔여 연봉 보상) 후 FA 시장으로. 코칭스태프 예산·현금 안에서만.
 */
export function hirePerson(state, teamId, role, personId, { years = null, salary = null, skipBudget = false, interim = false, event = '선임' } = {}) {
  const t = team(state, teamId);
  const c = t.club;
  const p = state.people?.[personId];
  if (!p || p.status === 'retired') throw new Error('지도자를 찾을 수 없습니다.');
  if (!ROLE_DEFS[role]) throw new Error('알 수 없는 직책입니다.');
  const year = fiscalYear(state);
  if (p.teamId === t.id && p.role === role) throw new Error('이미 이 직책을 맡고 있습니다.');
  const fromTeam = p.teamId && p.teamId !== t.id ? team(state, p.teamId) : null;
  const ask = askSalary(state, p, role);
  const sal = roundMoney(Math.max(salary ?? ask, ask * (fromTeam ? 1 : 0.9)));
  if (fromTeam) {
    // 다른 구단 지도자 영입: 오프시즌에만, 승격(코치 → 수석/감독)이거나 현 연봉의 125% 이상일 때 수락
    if (state.phase !== 'offseason') throw new Error('다른 구단 지도자 영입은 오프시즌에만 할 수 있습니다.');
    const curEntry = fromTeam.club.staff.find(s => s.id === p.id);
    const promo = (role === 'manager' && p.role !== 'manager') || (role === 'head' && !['manager', 'head'].includes(p.role));
    if (!promo && sal < (curEntry?.salary || 0) * 1.25) throw new Error(`${p.name}: 승격이 아니면 현재 연봉의 125% 이상을 제시해야 합니다.`);
  }
  const cur = c.staff.find(s => s.role === role);
  const curSamePerson = c.staff.find(s => s.id === p.id); // 내부 승격(같은 구단 다른 직책)
  const severance = cur && !interim ? severanceOf(state, cur) : 0;
  const b = budgetOf(t, year);
  const newPayroll = staffPayroll(state, t) - (cur?.salary || 0) - (curSamePerson?.salary || 0) + sal;
  if (!skipBudget && b && newPayroll > b.coaching) throw new Error(`코칭스태프 예산(${b.coaching.toLocaleString()}만원)을 넘습니다. 예산 관리에서 코칭스태프 예산을 늘리세요.`);
  if (severance > spendingRoom(state, t)) throw new Error('해지 보상금을 낼 자금이 부족합니다.');
  if (cur) {
    if (severance) post(state, t, 'staff', severance, `${ROLE_DEFS[role].label} ${cur.name} 계약 해지 보상`);
    c.staffHistory.push({ year, role, name: cur.name, rating: cur.rating, salary: cur.salary, event: '해임', severance });
    c.staff = c.staff.filter(s => s !== cur);
    const cp = state.people[cur.id];
    if (cp && cp.id !== p.id) detach(state, cp, cur.interim ? '대행 종료' : '해임', year);
  }
  if (curSamePerson) { c.staff = c.staff.filter(s => s !== curSamePerson); c.staffHistory.push({ year, role: curSamePerson.role, name: p.name, event: `${ROLE_DEFS[role].label} 승격` }); }
  if (fromTeam) {
    fromTeam.club.staff = fromTeam.club.staff.filter(s => s.id !== p.id);
    fromTeam.club.staffHistory.push({ year, role: p.role, name: p.name, event: `${t.name}로 이적` });
    p.career.push({ year, teamId: fromTeam.id, role: p.role, event: `${t.short || t.name} 이적` });
  }
  const yrs = years ?? (role === 'manager' ? 2 + Math.floor(h01(p.id, year, 'my') * 2) : 1 + Math.floor(h01(p.id, year, 'cy') * 3));
  const entry = staffEntry(state, p, role, sal, year, year + yrs - 1, role === 'manager' ? { options: { postseasonBonus: roundMoney(sal * 0.1) }, interim: interim || undefined } : interim ? { interim: true } : {});
  c.staff.push(entry);
  c.staffHistory.push({ year, role, name: p.name, rating: entry.rating, salary: sal, event: interim ? '감독 대행' : event, endYear: entry.endYear });
  p.teamId = t.id; p.role = role; p.status = 'active';
  p.career.push({ year, teamId: t.id, role, event: interim ? '감독 대행' : event });
  if (role === 'manager') onManagerChange(state, t, p, interim);
  if (fromTeam) aiFillVacancies(state, fromTeam);
  syncAfterStaffChange(state, t);
  return entry;
}

/** 해임(후임 없이): 감독이면 수석코치가 대행, 다른 직책은 공석(효과는 '코치 없음' 수준으로 낮아짐) */
export function firePerson(state, teamId, role) {
  const t = team(state, teamId);
  const c = t.club;
  const cur = c.staff.find(s => s.role === role);
  if (!cur) throw new Error('공석입니다.');
  const year = fiscalYear(state);
  const severance = severanceOf(state, cur);
  if (severance > spendingRoom(state, t)) throw new Error('해지 보상금을 낼 자금이 부족합니다.');
  if (severance) post(state, t, 'staff', severance, `${ROLE_DEFS[role].label} ${cur.name} 계약 해지 보상`);
  c.staffHistory.push({ year, role, name: cur.name, rating: cur.rating, salary: cur.salary, event: '해임', severance });
  c.staff = c.staff.filter(s => s !== cur);
  detach(state, state.people[cur.id], '해임', year);
  if (role === 'manager') appointInterim(state, t, year);
  if (!humanGM(state, t.id)) aiFillVacancies(state, t);
  syncAfterStaffChange(state, t);
  return severance;
}

/** 감독 대행: 수석코치가 감독 직무(연봉은 그대로, 수석코치 자리는 공석) */
function appointInterim(state, t, year) {
  const c = t.club;
  const head = c.staff.find(s => s.role === 'head');
  if (!head || c.staff.some(s => s.role === 'manager')) return null;
  const hp = state.people[head.id];
  c.staff = c.staff.filter(s => s !== head);
  c.staff.push({ ...staffEntry(state, hp, 'manager', head.salary, head.startYear, head.endYear), interim: true });
  c.staffHistory.push({ year, role: 'manager', name: hp.name, event: '감독 대행' });
  hp.role = 'manager'; hp.career.push({ year, teamId: t.id, role: 'manager', event: '감독 대행' });
  onManagerChange(state, t, hp, true);
  return hp;
}

/**
 * 개막 직전(사용자 구단): 오프시즌 동안 채우지 않은 공석은 구단 프런트가 시장에서 임시로 채운다(감독은 수석코치 대행 우선).
 * 단장이 아무것도 하지 않아도 코칭스태프 없이 시즌을 치르는 일은 없게 하되, 소식으로 알린다.
 */
export function staffSeasonStart(state) {
  if (!state.people) return;
  const t = team(state, state.userTeamId);
  if (!t?.club) return;
  const year = fiscalYear(state);
  if (!t.club.staff.some(s => s.role === 'manager')) {
    const hp = appointInterim(state, t, year);
    if (hp) newsLine(state, `[코칭스태프] 감독이 공석이라 수석코치 ${hp.name}이(가) 감독 대행을 맡습니다. 감독·전술 화면에서 감독을 선임할 수 있습니다.`, t.id);
  }
  const before = new Set(t.club.staff.map(s => s.role));
  aiFillVacancies(state, t);
  for (const s of t.club.staff) if (!before.has(s.role)) newsLine(state, `[코칭스태프] 공석이던 ${ROLE_DEFS[s.role].label} 자리에 구단 프런트가 ${s.name}을(를) 임시 선임했습니다(${s.startYear}~${s.endYear}). 바꾸려면 감독·전술 화면에서 선임하세요.`, t.id);
}

function onManagerChange(state, t, p, interim) {
  t.mgrSeat = { pressure: interim ? 20 : 0, warned: false, demand: false, since: fiscalYear(state), interim: !!interim };
  // AI 구단: 새 감독 성향으로 전술 재설정(투수 교체 성향 포함). 사용자 구단은 사용자가 정한 전술 유지
  if (!humanGM(state, t.id)) {
    const hook = clamp(50 + (PERSONALITIES[p.style]?.tilt?.hook ?? 0) + hnorm(p.id, 'hook') * 12, 15, 85);
    t.tactics = { ...personalityTactics(p.style, { hook: Math.round(hook) }, 0.6) };
  }
  if (t.clubhouse) t.clubhouse.mgrTrust = Math.round(clamp(45 + (p.m.leadership - 50) * 0.3 + (p.reputation - 50) * 0.2, 25, 75));
}

let syncHook = null;
/** club.js 가 등록: 코치 변경 후 v0.5 효과(team.coaches 등) 동기화 */
export function setStaffSyncHook(fn) { syncHook = fn; }
function syncAfterStaffChange(state, t) {
  for (const s of t.club.staff) { const p = state.people[s.id]; if (p) { s.rating = roleRating(p, s.role); s.name = p.name; } }
  if (syncHook) syncHook(t, state);
}

/** AI: 공석 채우기(예산·현금 안에서 능력 대비 연봉이 좋은 지도자). 감독은 구단주 성향에 맞는 인물 */
export function aiFillVacancies(state, t) {
  if (!t.club) return;
  const year = fiscalYear(state);
  for (const role of ROLE_KEYS) {
    if (t.club.staff.some(s => s.role === role)) continue;
    const b = budgetOf(t, year);
    const room = (b?.coaching ?? Infinity) - staffPayroll(state, t);
    const cands = marketFor(state, t, role, { limit: 12 });
    const scoreOf = x => x.rating - x.salary / roleBase(state, role) * 4 + (role === 'manager' ? managerFit(state, t, state.people[x.id]) : 0);
    const best = cands.filter(x => x.salary <= Math.max(room, roleBase(state, role) * 0.8)).sort((a, b2) => scoreOf(b2) - scoreOf(a))[0] || cands.sort((a, b2) => a.salary - b2.salary)[0];
    if (!best) continue;
    hirePerson(state, t.id, role, best.id, { skipBudget: true });
  }
}
/** 구단주 성향과 감독 성향의 궁합(AI 감독 선임 기준) */
function managerFit(state, t, p) {
  const o = t.club.owner?.type;
  const fit = { win_now: ['aggressive', 'star', 'data', 'pitching'], star: ['star', 'aggressive'], stable: ['balanced', 'defensive', 'pitching'], youth: ['youth', 'balanced'], long_term: ['youth', 'data', 'balanced'] }[o] || [];
  return (fit.includes(p.style) ? 4 : 0) + (p.reputation - 50) * 0.1;
}

// ---------------- 시즌 평가 · 경질 압박 ----------------
/** 시즌 전 기대 승률(1군 평균 능력 순위 기준) */
export function expectedPct(state, t) {
  const str = x => { const ps = x.roster.map(id => state.players[id]).filter(p => p && p.squad === '1군'); return ps.reduce((a, p) => a + p.ovr, 0) / Math.max(1, ps.length); };
  const vals = state.teams.map(x => ({ id: x.id, v: str(x) })).sort((a, b) => b.v - a.v);
  const rank = vals.findIndex(x => x.id === t.id);
  return 0.58 - rank * (0.16 / Math.max(1, vals.length - 1));
}

/** 시즌 중 매주: 기대 대비 성적으로 경질 압박. AI는 60경기 이후 기대보다 크게 못하고 압박이 높을 때만 시즌 중 경질(단기 연패만으로는 경질하지 않음) */
export function staffWeekly(state) {
  if (!state.people) return;
  const year = state.year;
  for (const t of state.teams) {
    const seat = t.mgrSeat ||= { pressure: 0 };
    const r = t.record, g = r.w + r.l;
    if (seat.expYear !== year) { seat.exp = expectedPct(state, t); seat.expYear = year; }
    if (g < 20) continue;
    const gap = winPct(r) - seat.exp;
    const patience = t.club ? ({ win_now: 1.3, star: 1.15, stable: 1, youth: 0.75, long_term: 0.7 }[t.club.owner.type] ?? 1) : 1;
    // 주간 압박: 기대보다 0.1 낮은 성적이 이어지면 약 60에 수렴(구단주 성향 배율), 기대 이상이면 줄어든다
    seat.pressure = Math.round(clamp(seat.pressure * 0.9 + Math.max(0, -gap) * 60 * patience * Math.min(1, g / 60) - Math.max(0, gap) * 15, 0, 100));
    const ai = !humanGM(state, t.id);
    const mgr = managerOf(state, t);
    const entry = t.club?.staff.find(s => s.role === 'manager');
    if (ai && mgr && !entry?.interim && g >= 60 && gap <= -0.1 && seat.pressure >= 70 && seat.firedYear !== year && (fiscalYear(state) - (seat.since ?? 0)) >= 1) {
      seat.firedYear = year;
      const name = mgr.name;
      firePerson(state, t.id, 'manager');
      newsLine(state, `[${t.short}] ${name} 감독 경질 — 시즌 ${r.w}승 ${r.l}패(기대 승률 ${(seat.exp * 1000 | 0) / 1000}). 수석코치 감독 대행 체제`, t.id);
    }
    if (!ai && seat.pressure >= 70 && !seat.warned) {
      seat.warned = true;
      newsLine(state, `[구단주] 감독 경질 압박이 커지고 있습니다(압박 ${seat.pressure}/100). 성적이 기대에 못 미칩니다.`, t.id);
    }
  }
}
function newsLine(state, text, teamId) {
  const d = state.schedule?.[Math.min(state.dayIndex || 0, (state.schedule?.length || 1) - 1)]?.date || `${state.year}-12-01`;
  state.news?.unshift({ date: d, text, teamId });
  if (state.news?.length > 200) state.news.length = 200;
}

/**
 * 감독 성과 평가(시즌 종료): 승률·순위·포스트시즌·한국시리즈·선수단 관리·유망주 육성·구단주 목표·연봉 대비 성과·분위기·팬 만족
 * 반환 { score, parts } — 명성·구단주 신뢰·경질 압박에 반영
 */
export function evaluateManager(state, t) {
  const r = t.record;
  const st = state.teams.slice().sort((a, b) => winPct(b.record) - winPct(a.record));
  const rank = st.findIndex(x => x.id === t.id) + 1;
  const ps = state.postseason;
  const made = !!ps?.seeds?.includes(t.id);
  const champ = ps?.champion === t.id;
  const ks = ps?.series?.[3];
  const ru = ks && ks.done && !champ && (ks.high === t.id || ks.low === t.id);
  const exp = t.mgrSeat?.exp ?? expectedPct(state, t);
  const ch = t.clubhouse || {};
  const young = t.roster.map(id => state.players[id]).filter(p => p && p.age <= 25 && p.devHistory?.length);
  const growth = young.length ? young.reduce((a, p) => a + (p.devHistory.at(-1).ovr[1] - p.devHistory.at(-1).ovr[0]), 0) / young.length : 0;
  const goals = t.club?.owner?.history?.at?.(-1)?.goals || null;
  const goalPct = Array.isArray(goals) && goals.length ? goals.filter(g => g.done || g.achieved).length / goals.length : null;
  const mEntry = t.club?.staff.find(s => s.role === 'manager');
  const parts = {
    winPct: clamp(50 + (winPct(r) - 0.5) * 300, 0, 100),
    vsExpect: clamp(50 + (winPct(r) - exp) * 400, 0, 100),
    rank: clamp((11 - rank) * 10, 0, 100),
    postseason: champ ? 100 : ru ? 85 : made ? 65 : 30,
    squad: clamp(ch.mgrTrust ?? 55, 0, 100),
    prospects: clamp(50 + growth * 12, 0, 100),
    ownerGoals: goalPct == null ? 50 : goalPct * 100,
    value: clamp(50 + (winPct(r) - 0.5) * 200 - ((mEntry?.salary ?? 30000) / 30000 - 1) * 15, 0, 100),
    morale: clamp(ch.morale ?? 60, 0, 100),
    fans: clamp(t.club?.fanSatisfaction ?? 55, 0, 100)
  };
  const W = { winPct: 0.14, vsExpect: 0.18, rank: 0.1, postseason: 0.14, squad: 0.08, prospects: 0.08, ownerGoals: 0.1, value: 0.06, morale: 0.06, fans: 0.06 };
  const score = Math.round(Object.entries(W).reduce((a, [k, w]) => a + parts[k] * w, 0));
  return { score, parts: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, Math.round(v)])), rank, made, champ, w: r.w, l: r.l };
}

/** 시즌 종료: 감독 평가 · 명성 · 압박 · 포스트시즌 보너스(계약 옵션) · 지도자 경력 기록 */
export function staffSeasonEnd(state) {
  if (!state.people || state.staffEvalYear === state.year) return;
  state.staffEvalYear = state.year;
  const year = state.year;
  for (const t of state.teams) {
    if (!t.club) continue;
    const ev = evaluateManager(state, t);
    (t.mgrEvals ||= []).push({ year, ...ev, manager: managerOf(state, t)?.id || null });
    if (t.mgrEvals.length > 15) t.mgrEvals.shift();
    const seat = t.mgrSeat ||= { pressure: 0 };
    const patience = ({ win_now: 1.3, star: 1.15, stable: 1, youth: 0.75, long_term: 0.7 }[t.club.owner.type] ?? 1);
    seat.pressure = Math.round(clamp(seat.pressure * 0.5 + (55 - ev.score) * 1.6 * patience, 0, 100));
    seat.lastScore = ev.score;
    t.club.owner.trust = Math.round(clamp(t.club.owner.trust + (ev.score - 50) * 0.04, 0, 100));
    for (const s of t.club.staff) {
      const p = state.people[s.id];
      if (!p) continue;
      const rec = { year, teamId: t.id, role: s.role, w: t.record.w, l: t.record.l, rank: ev.rank, ps: ev.made, champ: ev.champ };
      if (s.role === 'manager') { rec.eval = ev.score; if (s.interim) rec.interim = true; }
      p.career.push(rec);
      // 명성: 감독은 평가 점수, 코치는 팀 성적과 담당 분야
      const d = s.role === 'manager' ? (ev.score - 50) * 0.15 + (ev.champ ? 6 : ev.made ? 1.5 : 0) : (ev.score - 50) * 0.04 + (ev.champ ? 2 : 0);
      p.reputation = r99(p.reputation + d);
      if (s.role === 'manager' && ev.made && s.options?.postseasonBonus) post(state, t, 'staff', s.options.postseasonBonus, `감독 ${p.name} 포스트시즌 보너스(계약 옵션)`);
    }
  }
}

/**
 * 오프시즌 지도자 처리(성장·은퇴 직후, 새 회계 연도 전): 나이·경험·능력 변화, 은퇴, 은퇴 선수 전향, AI 감독 교체, 공석 채우기
 */
export function staffOffseason(state) {
  if (!state.people || state.staffOffYear === state.year) return;
  state.staffOffYear = state.year;
  const year = state.year + 1;
  // 1) 나이·경험·능력
  for (const p of Object.values(state.people)) {
    if (p.status === 'retired') continue;
    p.age += 1;
    const working = p.status === 'active';
    if (working) p.exp += 1;
    const learn = working ? (p.age < 45 ? 1.1 : p.age < 55 ? 0.6 : 0.2) : 0;
    const decay = p.age >= 60 ? 0.6 + (p.age - 60) * 0.15 : 0;
    const specKeys = p.role && p.role !== 'manager' ? Object.keys(ROLE_DEFS[p.role].w) : [];
    for (const a of COACH_KEYS) p.c[a] = r99(p.c[a] + (specKeys.includes(a) ? learn : learn * 0.2) - decay + hnorm(p.id, year, a) * 0.8);
    const mgrLearn = p.role === 'manager' ? learn : p.role === 'head' ? learn * 0.6 : learn * 0.15;
    for (const a of MANAGER_KEYS) p.m[a] = r99(p.m[a] + mgrLearn * (['game', 'pitching', 'hitting', 'media'].includes(a) ? 1 : 0.5) - decay + hnorm(p.id, year, 'm', a) * 0.7);
    if (!working) p.reputation = r99(p.reputation - 1);
  }
  // 2) 은퇴(구단 소속이면 계약 해지 후 공석)
  for (const p of Object.values(state.people)) {
    if (p.status === 'retired') continue;
    const idle = p.status === 'free' ? year - (p.since ?? year) : 0;
    const pr = p.age >= 63 ? (p.age - 62) * 0.15 : 0;
    const prIdle = p.status === 'free' && p.age >= 55 && idle >= 2 ? 0.35 : p.status === 'free' && idle >= 4 ? 0.5 : 0;
    if (h01(p.id, 'ret', year) < Math.max(pr, prIdle)) {
      if (p.teamId) {
        const t = team(state, p.teamId);
        t.club.staff = t.club.staff.filter(s => s.id !== p.id);
        t.club.staffHistory.push({ year, role: p.role, name: p.name, event: '은퇴' });
      }
      p.career.push({ year, teamId: p.teamId, role: p.role, event: '은퇴' });
      p.status = 'retired'; p.retiredYear = year; p.teamId = null; p.role = null;
    }
  }
  // 3) 은퇴 선수의 지도자 전향(경력·성격) + 새 지도자(아마추어·해외 연수)
  const retirees = (state.history?.retired || []).filter(x => x.year === state.year);
  for (const x of retirees) {
    const pl = state.players[x.id];
    if (!pl || pl.coachId) continue;
    const chance = 0.1 + Math.min(0.25, (pl.serviceYears || 0) * 0.02) + (pl.personality === '리더' ? 0.2 : pl.personality === '성실' ? 0.1 : 0);
    const pk = `${pl.name}|${pl.age}|${pl.pos}`;
    if (h01(pk, 'coach', state.year) >= chance) continue;
    const spec = pl.isPitcher ? (h01(pk, 'sp') < 0.5 ? 'farmPitching' : 'pitching') : pl.pos === 'C' ? 'battery' : pickH(['farmHitting', 'hitting', 'fielding', 'running'], pk, 'spec');
    const per = makePerson(state, { spec, q: 40 + h01(pk, 'q') * 12, age: pl.age, key: pk, from: pl, year });
    pl.coachId = per.id;
    per.career.push({ year, teamId: null, role: null, event: '지도자 전향' });
  }
  const free = freePeople(state);
  const need = Math.max(2, 30 - free.length);
  for (let i = 0; i < need; i++) {
    const spec = i % 7 === 0 ? 'manager' : ROLE_KEYS[1 + Math.floor(h01('new', year, i) * (ROLE_KEYS.length - 1))];
    makePerson(state, { spec, q: 40 + h01('nq', year, i) * 16, key: `new|${year}|${i}`, year });
  }
  // 4) AI 감독 인사: 압박이 높거나 대행이면 교체(내부 승격·다른 구단 수석코치 승격 영입 포함), 사용자 구단은 구단주 요구만
  for (const t of state.teams) {
    if (!t.club) continue;
    const seat = t.mgrSeat ||= { pressure: 0 };
    const entry = t.club.staff.find(s => s.role === 'manager');
    const ai = !humanGM(state, t.id);
    if (!ai) {
      for (const role of ROLE_KEYS) if (!t.club.staff.some(s => s.role === role)) newsLine(state, `[코칭스태프] ${ROLE_DEFS[role].label} 자리가 비었습니다(은퇴·계약 종료). 개막 전까지 선임하지 않으면 구단 프런트가 임시로 채웁니다.`, t.id);
      if (seat.pressure >= 70 && entry && !entry.interim) {
        if (seat.demand) { t.club.owner.trust = Math.round(clamp(t.club.owner.trust - 5, 0, 100)); newsLine(state, '[구단주] 감독 교체 요구가 받아들여지지 않아 단장에 대한 신뢰가 떨어졌습니다.', t.id); }
        seat.demand = true;
        newsLine(state, `[구단주] 감독 교체를 요구합니다(경질 압박 ${seat.pressure}/100). 감독 관리 화면에서 결정하세요.`, t.id);
      } else seat.demand = false;
      continue;
    }
    const tenure = year - (seat.since ?? year);
    if (!entry || entry.interim || (seat.pressure >= 60 && tenure >= 1)) {
      const old = entry ? state.people[entry.id] : null;
      const cands = marketFor(state, t, 'manager', { limit: 10, includeEmployed: true })
        .filter(x => !x.employed || ['head', 'farm'].includes(x.curRole))
        .filter(x => x.id !== old?.id || entry?.interim);
      const own = t.club.staff.find(s => s.role === 'head');
      if (own) cands.push({ ...marketFor(state, t, 'manager', { limit: 0 })[0], id: own.id, rating: roleRating(state.people[own.id], 'manager'), salary: askSalary(state, state.people[own.id], 'manager'), employed: false });
      const sc = x => x.rating + managerFit(state, t, state.people[x.id]) - x.salary / 30000 * 3;
      const best = cands.filter(x => x && x.id && state.people[x.id]).sort((a, b) => sc(b) - sc(a))[0];
      if (best && (!entry || best.id !== entry.id)) {
        try {
          if (entry) newsLine(state, `[${t.short}] ${old?.name || ''} 감독${entry.interim ? ' 대행' : ''} 교체`, t.id);
          hirePerson(state, t.id, 'manager', best.id, { skipBudget: true, event: best.employed ? '감독 선임(타 구단)' : '감독 선임' });
          newsLine(state, `[${t.short}] 새 감독 ${state.people[best.id].name} 선임 (${PERSONALITIES[state.people[best.id].style].label})`, t.id);
        } catch { /* 자금 부족이면 대행 유지 */ }
      } else if (entry?.interim) { entry.interim = undefined; t.mgrSeat.interim = false; }
    }
    aiFillVacancies(state, t);
  }
}

// ---------------- 코치 → 선수 성장 ----------------
/**
 * 선수 성장에 쓰는 코치 효과(능력치별 배율). 1군 선수는 1군 코치, 2군·육성 선수는 2군 코치(1군 코치 30%).
 * 효과 크기는 나이(젊을수록)·훈련 프로그램 일치(맞는 코치가 맡는 훈련이면 1.4배)에 따라 달라지고,
 * 성장량 자체가 잠재력 여유·출전 시간에 비례하므로(성장 모델) 코치가 좋아도 성장 여지가 없는 선수는 크게 오르지 않는다.
 */
export function coachGrowthContext(state, t, p) {
  if (!state?.people || !t?.club) return null;
  const ab = (role, key) => personOf(state, t, role)?.c?.[key] ?? 35;
  const farm = p.squad !== '1군' || t.devRoster?.includes(p.id);
  const mix = (main, farmV) => (farm ? farmV * 0.7 + main * 0.3 : main);
  const mgr = managerOf(state, t);
  const ageF = p.age <= 24 ? 1 : p.age <= 27 ? 0.8 : p.age <= 31 ? 0.5 : 0.25;
  const prog = p.training || 'balanced';
  const W = (c, aligned) => ({ up: 1 + ((c - 50) / 30) * 0.25 * ageF * (aligned ? 1.4 : 1), down: 1 - ((c - 50) / 30) * 0.12, c: Math.round(c) });
  const w = {};
  if (p.isPitcher) {
    const pit = k => mix(ab('pitching', k), ab('farmPitching', k));
    w.stuff = W((pit('stuff') + pit('pitching')) / 2, ['velocity', 'stuff'].includes(prog));
    w.movement = W((pit('breaking') + pit('pitching')) / 2, ['stuff', 'breaking'].includes(prog));
    w.control = W((pit('command') + pit('pitching')) / 2, prog === 'command');
    w.clutch = W(pit('pitching'), false);
  } else {
    const hit = k => mix(ab('hitting', k), ab('farmHitting', k));
    const hv = hit('hitting'), dv = mix(ab('head', 'data'), ab('farmHitting', 'data'));
    for (const k of ['contact', 'gap']) w[k] = W(hv, prog === 'batting');
    w.power = W(hv, prog === 'power');
    for (const k of ['eye', 'avoidK']) w[k] = W(hv * 0.75 + dv * 0.25, prog === 'discipline');
    const catcher = p.pos === 'C';
    const fv = catcher ? (ab('battery', 'catching') * 0.6 + ab('fielding', 'fielding') * 0.4) : mix(ab('fielding', 'fielding'), ab('farm', 'development') * 0.5 + ab('fielding', 'fielding') * 0.5);
    for (const k of ['range', 'glove', 'arm', 'dpTurn']) w[k] = W(fv, prog === 'defense');
  }
  const devBase = farm ? ab('farm', 'development') * 0.6 + (mgr?.m.develop ?? 50) * 0.2 + ab('head', 'development') * 0.2 : (mgr?.m.develop ?? 50) * 0.5 + ab('head', 'development') * 0.5;
  return {
    w,
    development: Math.round(clamp(devBase + (mgr?.style === 'youth' && p.age <= 25 ? 4 : 0), 20, 85)),
    running: mix(ab('running', 'running'), ab('farm', 'development')),
    arsenal: p.isPitcher ? mix((ab('pitching', 'arsenal') + ab('pitching', 'breaking')) / 2, (ab('farmPitching', 'pitching') + ab('farmPitching', 'development')) / 2) : 50,
    catching: p.pos === 'C' ? ab('battery', 'catching') : 50,
    ageF
  };
}
