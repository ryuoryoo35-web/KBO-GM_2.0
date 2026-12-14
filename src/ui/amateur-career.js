// 아마추어 경력 표시 (드래프트 선수 상세 · 프로 선수 화면 공용)
import { esc, table } from './dom.js';
import { AMATEUR_TYPES } from '../data/amateur.js';
import { careerTypeOf } from '../engines/amateur.js';

export const LEVEL_KO = { high_school: '고교', junior_college: '2년제 대학', college: '4년제 대학', independent: '독립리그', international: '해외' };
export const GRAD_KO = { enrolled: '재학', expected: '졸업 예정', graduated: '졸업', left_early: '중퇴(조기 프로 진출)', not_applicable: '해당 없음' };
export const ENTRY_KO = { regular: '졸업 예정자(자동 대상)', early: '얼리 드래프트(신청)', open: '신청 참가' };
export const EARLY_KO = { applied: '신청함', not_applied: '신청 안 함', drafted: '신청 → 지명', signed: '신청 → 입단', undrafted_returned: '신청 → 미지명, 대학 복귀', refused_returned: '지명 후 계약 거부, 대학 복귀', closed: '종료' };
export const EARLY_OUTCOME_KO = { applied: '신청', drafted: '지명', signed: '입단', refused: '계약 거부', undrafted_returned: '미지명 → 대학 복귀', refused_returned: '계약 거부 → 대학 복귀', undrafted_left: '미지명 → 대학 이탈', refused_left: '계약 거부 → 대학 이탈' };
export const typeLabel = t => (t ? AMATEUR_TYPES[t]?.label || t : '-');

/** 학교·학년·졸업·신청 요약 (짧은 한 줄) */
export function schoolLine(p) {
  const a = p.amateur;
  if (!a) return '';
  const yrs = (a.level === 'college' || a.level === 'junior_college') ? ` ${a.grade}학년` : a.level === 'high_school' ? ` ${a.grade}학년` : '';
  const flags = [];
  if (a.graduationStatus === 'expected') flags.push('졸업 예정');
  if (a.earlyApplication?.status === 'applied' || a.earlyApplication?.status === 'drafted') flags.push('얼리 신청');
  return `${esc(a.schoolName)}${yrs}${flags.length ? ` · ${flags.join(' · ')}` : ''}`;
}

/** 경력 필드 + 유형(레벨)별 통산 기록 */
export function careerBlock(p) {
  const a = p.amateur;
  if (!a) return `<p class="small muted">아마추어 기록이 없는 선수입니다(초기 생성 선수). 경력 유형은 학력으로 추정: ${esc(typeLabel(careerTypeOf(p)))}</p>`;
  const kv = [
    ['경력 유형', typeLabel(a.amateurCareerType)],
    ['학교 구분 · 학교', `${a.schoolType || '-'} · ${a.schoolName || '-'}`],
    ['출신 고교', a.highSchool || (a.level === 'high_school' ? a.schoolName : '-')],
    ...(a.juniorCollege ? [['2년제 대학', `${a.juniorCollege.schoolName} (${a.juniorCollege.enrollYear ?? '-'}년 입학, ${a.juniorCollege.graduated}년 졸업)`]] : []),
    ['대학 입학 연도', a.collegeEnrollmentYear ?? '-'],
    ['대학 이수 연수', a.collegeYearsCompleted ? `${a.collegeYearsCompleted}년` : '-'],
    ['졸업 상태', GRAD_KO[a.graduationStatus] || '-'],
    ['드래프트 참가 구분', ENTRY_KO[a.draftEntryType] || (a.status === 'active' ? '올해 대상 아님' : '-')],
    ['드래프트 자격 연도', a.draftEligibilityYear ?? '-'],
    ['얼리 드래프트 신청', a.earlyApplication ? `${a.earlyApplication.year} · ${EARLY_KO[a.earlyApplication.status] || a.earlyApplication.status}` : '해당 없음'],
    ['아마추어 통산 경기', a.amateurGamesPlayed ?? 0]
  ];
  const by = a.amateurCareerStats?.byLevel || {};
  const rows = Object.entries(by).map(([lv, x]) => p.isPitcher
    ? [LEVEL_KO[lv] || lv, x.g || 0, ((x.outs || 0) / 3).toFixed(1), x.outs ? ((x.er || 0) * 27 / x.outs).toFixed(2) : '-', x.so || 0, x.bb || 0, x.w || 0]
    : [LEVEL_KO[lv] || lv, x.g || 0, x.pa || 0, x.ab ? ((x.h || 0) / x.ab).toFixed(3) : '-', x.hr || 0, x.bb || 0, x.so || 0, x.sb || 0]);
  const apps = a.earlyDraft?.applications || [];
  const earlyRows = apps.map(x => [x.year, esc(`${x.school || '-'} ${x.grade}학년`), `${x.collegeSeasons}시즌 · ${x.collegeGames}경기`, esc(EARLY_OUTCOME_KO[x.outcome] || x.outcome), x.round ? `${x.round}라운드 ${x.pickNo}순위` : x.dev ? '육성' : '-']);
  return `${table(['항목', '내용'], kv.map(([k, v]) => [esc(k), esc(String(v))]))}
    ${earlyRows.length ? `<h4>얼리 드래프트 신청 이력</h4>${table(['연도', '신청 당시 학교·학년', '신청 당시 대학 경력', '결과', '지명'], earlyRows, 'num-tbl')}` : ''}
    <h4>유형별 통산 기록 <small class="muted">(가상 기록)</small></h4>
    ${rows.length ? table(p.isPitcher ? ['소속', '경기', '이닝', 'ERA', '삼진', '볼넷', '승'] : ['소속', '경기', '타석', '타율', '홈런', '볼넷', '삼진', '도루'], rows, 'num-tbl') : '<p class="muted small">기록 없음</p>'}`;
}
