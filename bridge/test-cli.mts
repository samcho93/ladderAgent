// 브리지 수동 점검: `npm run bridge` 실행 후  node bridge/test-cli.mts   (MODE=api 로 서버 API 모드 점검)
import { runViaBridge, buildUserMessage, DEFAULT_BRIDGE_URL } from '../src/agent/claude.ts';
import { parseIL, programToIL } from '../src/ladder/model.ts';

const prompt = process.env.PROMPT || `[입력] X0 시작 PB, X1 정지 PB, X2 A실린더 후진끝, X3 A실린더 전진끝, X4 B실린더 후진끝, X5 B실린더 전진끝
[출력] Y20 A실린더 전진 SOL(단동), Y21 B실린더 전진 SOL, Y22 B실린더 후진 SOL, Y23 운전 램프
시작을 누르면 A+ → B+ → A- → B- 순서로 1사이클 동작. 정지는 사이클 종료 후 정지.`;
const t0 = Date.now();
const r = await runViaBridge({
  url: process.env.BRIDGE_URL || DEFAULT_BRIDGE_URL,
  mode: (process.env.MODE as 'cli' | 'api') || 'cli',
  history: [],
  userMessage: buildUserMessage(prompt, { cpu: 'Q03UDVCPU', io: [], il: '' }),
});
console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s  session=${r.sessionId}  $${r.costUsd}`);
console.log(r.result.reply);
console.table(r.result.io);
console.table(r.result.devices);
const p = parseIL(r.result.program_il);
console.log('parse errors:', p.errors, ' rungs:', p.rungs.length);
console.log(programToIL(p.rungs));
