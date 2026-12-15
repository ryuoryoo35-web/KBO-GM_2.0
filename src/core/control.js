// v0.9: 구단 운영 주체 판정
// 사용자 구단은 기본적으로 사용자가 직접 운영한다. state.settings.autoGM 이 켜져 있으면(관전·장기 시뮬레이션)
// 사용자 구단도 AI 구단과 똑같은 규칙과 판단으로 운영된다. 화면 표시·중계 보관 등 "사용자 구단" 구분은 그대로 둔다.
export const humanGM = (state, teamId) => teamId === state.userTeamId && !state.settings?.autoGM;
