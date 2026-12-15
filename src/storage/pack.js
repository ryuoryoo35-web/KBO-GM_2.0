// v0.7 저장용 압축(무손실): 은퇴 선수의 시즌 기록(1군 career · 2군 farmCareer)에서 0인 항목을 빼고 저장한다.
// 메모리의 게임 상태는 그대로 두고, 저장(JSON) 직전에만 줄이며 불러올 때 원래 모양으로 되돌린다.
// 기준 틀(emptyBatStats · emptyPitStats)에 없는 항목은 0이어도 남기고, 틀에 있는데 원본에 없던 항목은 _x 로 기록해 정확히 복원한다.
import { emptyBatStats, emptyPitStats } from '../engines/player.js';

const TPL = { bat: Object.keys(emptyBatStats()), pit: Object.keys(emptyPitStats()) };

function packStats(obj, kind) {
  if (!obj || typeof obj !== 'object') return obj;
  const out = {};
  const tpl = TPL[kind];
  for (const [k, v] of Object.entries(obj)) if (v !== 0 || !tpl.includes(k)) out[k] = v;
  const missing = tpl.filter(k => !(k in obj));
  if (missing.length) out._x = missing;
  return out;
}
function unpackStats(obj, kind) {
  if (!obj || typeof obj !== 'object') return obj;
  const out = {};
  const missing = new Set(obj._x || []);
  for (const k of TPL[kind]) if (!missing.has(k)) out[k] = 0;
  for (const [k, v] of Object.entries(obj)) if (k !== '_x') out[k] = v;
  return out;
}
const packLine = l => ({ ...l, ...(l.bat !== undefined ? { bat: packStats(l.bat, 'bat') } : {}), ...(l.pit !== undefined ? { pit: packStats(l.pit, 'pit') } : {}) });
const unpackLine = l => ({ ...l, ...(l.bat !== undefined ? { bat: unpackStats(l.bat, 'bat') } : {}), ...(l.pit !== undefined ? { pit: unpackStats(l.pit, 'pit') } : {}) });

/** 저장용 사본(원본 state 는 바꾸지 않음) */
export function packState(state) {
  if (!state?.players) return state;
  let any = false;
  const players = {};
  for (const [id, p] of Object.entries(state.players)) {
    if (!p.retired) { players[id] = p; continue; }
    any = true;
    players[id] = { ...p, _pk: 1, career: (p.career || []).map(packLine), ...(p.farmCareer ? { farmCareer: p.farmCareer.map(packLine) } : {}) };
    if (!('career' in p)) delete players[id].career;
  }
  return any ? { ...state, players, _packed: 1 } : state;
}
/** 불러온 데이터 복원(제자리 변경) */
export function unpackState(data) {
  if (!data?._packed || !data.players) return data;
  for (const p of Object.values(data.players)) {
    if (!p._pk) continue;
    if (p.career) p.career = p.career.map(unpackLine);
    if (p.farmCareer) p.farmCareer = p.farmCareer.map(unpackLine);
    delete p._pk;
  }
  delete data._packed;
  return data;
}
