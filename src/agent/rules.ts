// API 키가 없을 때 쓰는 간단한 규칙 기반 생성기 (오프라인 데모용)
//   - 프롬프트에 니모닉이 있으면 그대로 사용
//   - "X0 시작 버튼", "Y20: 모터" 같은 I/O 정의를 추출
//   - 시작/정지 + 출력 → 자기유지 회로, "N초 후" → 타이머 지연 출력
import type { AgentResult } from './claude';
import { parseIL } from '../ladder/model';

const IO_RE = /\b([XY][0-9A-F]{1,3})\s*[:：=\-)]?\s*([^\n,;/()]{1,24})/gi;

export function ruleAgent(prompt: string, current: { cpu: string; io: AgentResult['io']; il: string }): AgentResult {
  const notes: string[] = ['규칙 기반 간이 생성기로 만들었습니다. 설정(⚙)에서 Claude API 또는 Claude CLI 로 연결하면 복잡한 동작도 생성할 수 있습니다.'];
  // 1) 니모닉 직접 입력
  const ilLines = prompt.split(/\r?\n/).filter((l) => /^\s*(\d+\s+)?(LD|LDI|LDP|LDF|AND|ANI|OR|ORI|OUT|SET|RST|ANB|ORB|MPS|MRD|MPP|MOV|END|\*)/i.test(l));
  if (ilLines.length >= 2) {
    const il = ilLines.join('\n');
    const { errors } = parseIL(il);
    return {
      reply: errors.length ? `니모닉을 불러왔지만 오류가 있습니다: ${errors.map((e) => `${e.line}행 ${e.message}`).join(', ')}` : '입력한 니모닉을 래더로 변환했습니다.',
      cpu: current.cpu, io: current.io, devices: [], program_il: /END\s*$/i.test(il.trim()) ? il : il + '\nEND', notes,
    };
  }

  // 2) I/O 추출
  const io = new Map(current.io.map((e) => [e.addr, e]));
  for (const m of prompt.matchAll(IO_RE)) {
    const addr = m[1].toUpperCase();
    const name = m[2].replace(/(은|는|이|가|을|를|으로|로|에|이고|이며)$/, '').trim();
    if (!name) continue;
    io.set(addr, { addr, type: addr.startsWith('X') ? 'IN' : 'OUT', name, comment: '' });
  }
  const list = [...io.values()];
  const ins = list.filter((e) => e.type === 'IN');
  const outs = list.filter((e) => e.type === 'OUT');
  if (!ins.length || !outs.length) {
    return { reply: '입력(X)과 출력(Y)을 찾지 못했습니다. 예: "X0 시작 버튼, X1 정지 버튼, Y20 모터. 시작을 누르면 모터가 돌고 정지를 누르면 멈춤"', cpu: current.cpu, io: list, devices: [], program_il: current.il || 'END', notes };
  }
  const start = ins.find((e) => /시작|기동|start|운전|on/i.test(e.name)) || ins[0];
  const stop = ins.find((e) => e !== start && /정지|stop|off|비상/i.test(e.name));
  const lines: string[] = [];
  const delay = /(\d+(?:\.\d+)?)\s*초/.exec(prompt);
  const selfHold = /자기\s*유지|유지|누르면|정지/.test(prompt) && !!stop;
  const first = outs[0];
  lines.push(`* ${first.name} ${selfHold ? '자기유지 운전' : '운전'}`);
  lines.push(`LD ${start.addr}`);
  if (selfHold) lines.push(`OR ${first.addr}`);
  if (stop) lines.push(`ANI ${stop.addr}`);
  lines.push(`OUT ${first.addr}`);
  if (delay && outs[1]) {
    const k = Math.round(parseFloat(delay[1]) * 10);
    lines.push(`* ${first.name} 후 ${delay[1]}초 지연`, `LD ${first.addr}`, `OUT T0 K${k}`, `* ${outs[1].name} 지연 출력`, `LD T0`, `OUT ${outs[1].addr}`);
    list.push({ addr: 'T0', type: 'T', name: `${delay[1]}초 지연`, comment: `K${k} (100ms 단위)` });
  } else {
    const others = ins.filter((x) => x !== start && x !== stop);
    const follow: string[] = [];
    outs.slice(1).forEach((o, i) => {
      const inp = others[i];
      if (inp) lines.push(`* ${o.name}`, `LD ${inp.addr}`, `OUT ${o.addr}`);
      else follow.push(o.addr); // 대응 입력이 없으면 첫 출력과 함께 동작 (예: 운전 램프)
    });
    if (follow.length) lines.splice(lines.indexOf(`OUT ${first.addr}`) + 1, 0, ...follow.map((a) => `OUT ${a}`));
  }
  lines.push('END');
  return {
    reply: `${start.name}(${start.addr})${selfHold ? '을 누르면 ' + first.name + '(' + first.addr + ')가 자기유지되고' : '이 켜지면 ' + first.name + '이(가) 동작하고'}${stop ? `, ${stop.name}(${stop.addr})로 정지합니다` : ''}.`,
    cpu: current.cpu, io: list, devices: [], program_il: lines.join('\n'), notes,
  };
}
