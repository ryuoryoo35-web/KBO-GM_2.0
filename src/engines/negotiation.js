// 연봉 협상 · FA 선택 로직
// 선수마다 성격에서 나온 선호(돈·안정성·우승·출전 기회·의리·연고지)가 달라, 같은 금액이라도 결과가 달라진다.
// 금액만 높인다고 무조건 계약되지 않도록 효용(utility)에 비금전 요소와 인내심(patience)을 함께 둔다.
import { clamp } from '../core/rng.js';
import { marketValue, reserveSalary, contractOf, salaryIn, faEligible, roundMoney, minSalary, rulesOf, financeSummary } from './contracts.js';
import { ruleValue } from '../data/league-rules.js';

// 성격 → 선호 가중치 (1 = 보통)
const PERSONALITY_PREFS = {
  성실: { money: 0.9, security: 1.1, winning: 1.0, playing: 1.1, loyalty: 1.3 },
  리더: { money: 0.9, security: 1.0, winning: 1.3, playing: 1.0, loyalty: 1.3 },
  침착: { money: 1.0, security: 1.25, winning: 1.0, playing: 1.0, loyalty: 1.0 },
  승부욕: { money: 0.9, security: 0.8, winning: 1.7, playing: 1.2, loyalty: 0.8 },
  자유분방: { money: 1.1, security: 0.75, winning: 0.9, playing: 1.1, loyalty: 0.6 },
  예민: { money: 1.05, security: 1.25, winning: 1.0, playing: 1.4, loyalty: 0.9 },
  까다로움: { money: 1.4, security: 1.1, winning: 0.9, playing: 1.0, loyalty: 0.6 },
  평범: { money: 1.0, security: 1.0, winning: 1.0, playing: 1.0, loyalty: 1.0 }
};

/** 선수 선호 생성 (rng 사용 — 새 게임·신인 생성 시) */
export function makePrefs(rng, p, homeCity) {
  const base = PERSONALITY_PREFS[p.personality] || PERSONALITY_PREFS['평범'];
  const j = () => Math.round(clamp(rng.normal(1, 0.12), 0.7, 1.3) * 100) / 100;
  return {
    money: round2(base.money * j()), security: round2(base.security * j()), winning: round2(base.winning * j()),
    playing: round2(base.playing * j()), loyalty: round2(base.loyalty * j()),
    region: round2(clamp(rng.normal(0.5, 0.25), 0, 1)), homeCity,
    wantsMarket: rng.chance(p.personality === '까다로움' || p.personality === '자유분방' ? 0.7 : 0.35),
    patience: rng.int(3, 5) - (p.personality === '예민' || p.personality === '까다로움' ? 1 : 0)
  };
}
/** rng 없이 결정적으로 선호 생성 (세이브 마이그레이션용) */
export function prefsFromHash(p, homeCity) {
  const h = [...String(p.id)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 11);
  const base = PERSONALITY_PREFS[p.personality] || PERSONALITY_PREFS['평범'];
  const j = k => 0.85 + ((h >> k) % 31) / 100;
  return {
    money: round2(base.money * j(1)), security: round2(base.security * j(3)), winning: round2(base.winning * j(5)),
    playing: round2(base.playing * j(7)), loyalty: round2(base.loyalty * j(9)), region: round2(((h >> 11) % 100) / 100), homeCity,
    wantsMarket: (h >> 13) % 100 < 40, patience: 3 + ((h >> 15) % 3)
  };
}
const round2 = v => Math.round(v * 100) / 100;

// ---------------- 팀 상황 ----------------

/** 구단 전력(0~1, 리그 내 순위 기반): 주요 선수 OVR 평균 */
export function teamPower(state, teamId, extra = null) {
  const score = id => {
    const t = state.teams.find(x => x.id === id);
    const ps = t.roster.map(x => state.players[x]).filter(p => p && !p.retired);
    if (extra && id === teamId) ps.push(extra);
    const pit = ps.filter(p => p.isPitcher).map(p => p.ovr).sort((a, b) => b - a).slice(0, 11);
    const hit = ps.filter(p => !p.isPitcher).map(p => p.ovr).sort((a, b) => b - a).slice(0, 11);
    const avg = a => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
    return avg(pit) * 0.48 + avg(hit) * 0.52;
  };
  const mine = score(teamId);
  const others = state.teams.filter(t => t.id !== teamId).map(t => score(t.id));
  const below = others.filter(s => s < mine).length;
  return { score: mine, rank01: others.length ? below / others.length : 0.5 };
}

/** 예상 출전 기회(0~1): 같은 포지션에서 몇 번째 선수가 되는지 */
export function expectedRole(state, p, teamId) {
  const t = state.teams.find(x => x.id === teamId);
  const mates = t.roster.map(x => state.players[x]).filter(q => q && !q.retired && q.id !== p.id);
  if (p.isPitcher) {
    if (p.pos === 'SP') { const better = mates.filter(q => q.pos === 'SP' && q.ovr > p.ovr).length; return better < 5 ? 1 : better < 7 ? 0.5 : 0.2; }
    const better = mates.filter(q => q.isPitcher && q.pos !== 'SP' && q.ovr > p.ovr).length;
    return better < 4 ? 1 : better < 8 ? 0.7 : 0.3;
  }
  const better = mates.filter(q => !q.isPitcher && (q.pos === p.pos || q.field?.positions?.[p.pos] >= 0.85) && q.ovr > p.ovr).length;
  return better === 0 ? 1 : better === 1 ? 0.55 : 0.25;
}

// ---------------- 요구 조건 ----------------

/** 희망 계약 기간 */
export function wantedYears(state, p, kind) {
  if (kind === 'renewal') return 1;
  if (p.foreign) return p.age <= 29 && p.ovr >= 62 ? 2 : 1;
  const maxY = ruleValue(rulesOf(state).fa.maxYears);
  const sec = p.prefs?.security ?? 1;
  let y = p.age <= 29 ? 4 : p.age <= 31 ? 3 : p.age <= 33 ? 2 : 1;
  if (sec >= 1.15 && y < maxY && p.age <= 34) y += 1;
  if (sec <= 0.85 && y > 1 && p.age <= 28) y -= 1; // 짧게 계약하고 다시 FA를 노리는 유형
  return clamp(y, 1, maxY);
}

/**
 * 선수 요구 조건
 * kind: 'renewal'(보류 선수 연봉 협상) | 'fa'(FA 시장) | 'foreign'
 */
export function playerAsk(state, p, teamId, kind = 'renewal') {
  const prefs = p.prefs || {};
  const mv = marketValue(state, p);
  const reasons = [];
  let aav;
  if (kind === 'renewal') {
    aav = reserveSalary(state, p, mv);
    const cur = salaryIn(contractOf(state, p), state.year) || p.salary || minSalary(state);
    // 보류 선수 연봉은 직전 연봉에서 크게 깎이지 않는다(게임 기본 규칙: 최대 25% 삭감)
    aav = Math.max(aav, cur * 0.75);
    if (aav > cur * 1.05) reasons.push('성적·연차 상승으로 인상 요구');
    else if (aav < cur * 0.95) reasons.push('부진으로 삭감 수용 가능');
  } else if (kind === 'foreign') {
    aav = p.askUsd ? p.askUsd * ruleValue(rulesOf(state).foreign.usdToManwon) : mv;
  } else {
    aav = mv;
  }
  let mult = 1 + ((prefs.money ?? 1) - 1) * 0.5;
  const team = teamId && state.teams.find(t => t.id === teamId);
  if (team && kind !== 'foreign') {
    // 구단 재정: 부자 구단에는 더 요구
    if (team.wealth === 'HIGH') { mult += 0.04; reasons.push('재정이 넉넉한 구단'); }
    if (team.wealth === 'LOW') mult -= 0.03;
    // 팀 성적: 좋은 성적을 낸 팀의 선수는 보상(인상)을 기대
    const rec = team.record; const pct = rec.w + rec.l ? rec.w / (rec.w + rec.l) : 0.5;
    if (kind === 'renewal' && pct >= 0.55) { mult += 0.04; reasons.push('팀 호성적 기여 보상 기대'); }
    // 만족도·의리: 현 소속팀에는 덜 요구
    if (p.teamId === teamId) {
      const sat = p.satisfaction ?? 60;
      mult += (60 - sat) / 400;
      if (sat < 45) reasons.push('구단에 대한 불만');
      mult -= ((prefs.loyalty ?? 1) - 1) * 0.08;
    }
  }
  aav = roundMoney(Math.max(minSalary(state), aav * mult));
  const years = wantedYears(state, p, kind);
  return { aav, years, marketValue: mv, reasons, floor: roundMoney(aav * (kind === 'renewal' ? 0.9 : 0.85)) };
}

// ---------------- 제안 평가 ----------------

/** 제안의 연평균 실질 가치: 보장 연봉 + 계약금 안분 + 옵션 기대값(50%) */
export function offerValue(offer) {
  const yrs = Math.max(1, offer.years || 1);
  const opt = (offer.options || []).reduce((a, o) => a + o.amount, 0) * 0.5 + (offer.incentives || []).reduce((a, o) => a + o.amount, 0) * 0.3;
  return (offer.aav || 0) + (offer.signingBonus || 0) / yrs + opt;
}

/**
 * 선수 입장의 제안 효용. 1.0 이상이면 만족할 만한 조건.
 * 반환: { u, parts } — parts 는 화면에 협상 근거로 보여준다.
 */
export function offerUtility(state, p, teamId, offer, ask, ctx = {}) {
  const prefs = p.prefs || {};
  const team = state.teams.find(t => t.id === teamId);
  const parts = {};
  const val = offerValue(offer);
  parts.money = clamp(val / Math.max(1, ask.aav), 0, 1.6) - 1;
  parts.money *= 0.8 + (prefs.money ?? 1) * 0.2;
  // 안정성: 희망 기간보다 짧으면 감점, 보장 비중이 높으면 가점
  const dy = (offer.years || 1) - ask.years;
  const sec = prefs.security ?? 1;
  parts.years = dy < 0 ? dy * 0.05 * sec : Math.min(dy, 2) * (p.age >= 31 ? 0.02 : -0.01) * sec;
  const gShare = (offer.aav * offer.years + (offer.signingBonus || 0)) / Math.max(1, (offerValue(offer)) * offer.years);
  parts.guarantee = (clamp(gShare, 0.5, 1) - 0.9) * 0.25 * sec;
  if (ctx.kind !== 'renewal') {
    const pw = ctx.power?.[teamId] ?? teamPower(state, teamId).rank01;
    parts.winning = (pw - 0.5) * 0.14 * (prefs.winning ?? 1);
    parts.playing = (expectedRole(state, p, teamId) - 0.6) * 0.12 * (prefs.playing ?? 1);
    parts.loyalty = p.lastTeamId === teamId || p.teamId === teamId ? 0.05 * (prefs.loyalty ?? 1) : 0;
    if (p.releasedBy === teamId) parts.loyalty = -0.15;
    parts.region = team && prefs.homeCity === team.city ? 0.05 * (prefs.region ?? 0.5) : 0;
  } else {
    parts.satisfaction = ((p.satisfaction ?? 60) - 60) / 600;
  }
  const u = 1 + Object.values(parts).reduce((a, b) => a + b, 0);
  return { u, parts };
}

/**
 * 협상 한 라운드 처리.
 * neg: { round, patience, ask, log[] } (state.market.negotiations[pid] 에 저장)
 * 결과: accept | counter | counterYears | reject | walk | declareFA
 */
export function respondToOffer(state, p, teamId, offer, neg, ctx = {}) {
  const kind = ctx.kind || 'renewal';
  const ask = neg.ask;
  const { u, parts } = offerUtility(state, p, teamId, offer, ask, ctx);
  const val = offerValue(offer);
  neg.round = (neg.round || 0) + 1;
  // 라운드마다 요구가 조금씩 내려간다(협상 진전). 단 최저선(floor) 아래로는 내려가지 않음.
  const softened = Math.max(ask.floor, roundMoney(ask.aav * (1 - 0.025 * (neg.round - 1))));
  const threshold = 1 + (ctx.extraThreshold || 0);
  let result, counter = null;
  const ratio = val / Math.max(1, ask.aav);
  if (u >= threshold && val >= ask.floor) result = 'accept';
  else if (kind === 'renewal' && p.prefs?.wantsMarket && faEligible(state, p) && neg.round >= 2) result = 'declareFA';
  else if (ratio >= 0.97 && parts.years < -0.04) { result = 'counterYears'; counter = { ...offer, years: ask.years }; }
  else if (ratio < 0.75) { result = 'reject'; neg.patience -= 2; }
  else { result = 'counter'; neg.patience -= 1; counter = { ...offer, aav: softened, years: offer.years }; }
  if (result !== 'accept' && result !== 'declareFA' && neg.patience <= 0) { result = kind === 'renewal' && faEligible(state, p) ? 'declareFA' : 'walk'; counter = null; }
  if (result === 'counter' || result === 'counterYears') neg.ask = { ...ask, aav: softened };
  const entry = { round: neg.round, offer: { years: offer.years, aav: offer.aav, signingBonus: offer.signingBonus || 0 }, result, u: Math.round(u * 1000) / 1000, counter: counter && { years: counter.years, aav: counter.aav } };
  (neg.log ||= []).push(entry);
  return { result, counter, u, parts, ask: neg.ask };
}

export const RESULT_KO = {
  accept: '수락', counter: '재협상 요구', counterYears: '계약 기간 변경 제안', reject: '거절', walk: '협상 결렬', declareFA: 'FA 선언'
};

/**
 * FA 선택: 여러 구단의 제안 중 효용이 가장 높은 제안을 고른다(최저 기준 미달이면 아무도 고르지 않음).
 * 시장이 열린 지 오래될수록 기대치가 내려간다(cooling).
 */
export function chooseOffer(state, p, offers, ask, { day = 0, kind = 'fa' } = {}) {
  if (!offers.length) return null;
  const power = {};
  for (const t of state.teams) power[t.id] = teamPower(state, t.id).rank01;
  const cooling = Math.min(0.12, day * 0.006);
  const scored = offers.map(o => ({ o, ...offerUtility(state, p, o.teamId, o, ask, { kind, power }) }));
  scored.sort((a, b) => b.u - a.u);
  const best = scored[0];
  if (best.u >= 1 - cooling && offerValue(best.o) >= ask.floor * (1 - cooling)) return { offer: best.o, u: best.u, ranking: scored.map(s => ({ teamId: s.o.teamId, u: Math.round(s.u * 1000) / 1000 })) };
  return null;
}

/** 구단 재정 여유로 감당 가능한지 (AI·사용자 공통 검증) */
export function affordable(state, teamId, aav, signingBonus = 0) {
  const f = financeSummary(state, teamId);
  return f.available >= aav + signingBonus;
}
