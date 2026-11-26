// 브리지 수동 점검: `npm run bridge` 실행 후  node bridge/test-cli.mts   (MODE=api 로 서버 API 모드 점검)
import { runViaBridge, buildUserMessage, DEFAULT_BRIDGE_URL } from '../src/agent/claude.ts';
import { parseIL, programToIL } from '../src/ladder/model.ts';

const prompt = '[입력] X0 정회전 PB, X1 역회전 PB, X2 정지 PB, X3 과부하(THR)\n[출력] Y20 정회전 MC, Y21 역회전 MC, Y22 고장 램프\n모터 정역 운전. 정/역 상호 인터록. 과부하 시 정지하고 고장 램프 1초 주기 점멸.';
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
const p = parseIL(r.result.program_il);
console.log('parse errors:', p.errors, ' rungs:', p.rungs.length);
console.log(programToIL(p.rungs));
