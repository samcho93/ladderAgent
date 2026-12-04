// 프롬프트 → 래더 생성 에이전트 (Claude API, 브라우저에서 사용자 API 키로 직접 호출)
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import type { IOEntry } from '../ladder/model';

export const MODEL = 'claude-opus-5-5';

export const AgentResult = z.object({
  reply: z.string(),
  cpu: z.string(),
  io: z.array(z.object({
    addr: z.string(),
    type: z.enum(['IN', 'OUT', 'M', 'T', 'C', 'D']),
    name: z.string(),
    comment: z.string(),
  })),
  program_il: z.string(),
  devices: z.array(z.object({
    type: z.enum(['pushbutton', 'selector', 'estop', 'sensor', 'lamp', 'buzzer', 'motor', 'display', 'cylinder_single', 'cylinder_double']),
    label: z.string(),
    x: z.string(), y: z.string(), y2: z.string(), x_fwd: z.string(), x_back: z.string(), d: z.string(),
    nc: z.boolean(),
    color: z.enum(['red', 'green', 'yellow', 'white', 'blue']),
  })).default([]),
  notes: z.array(z.string()),
});
export type AgentResult = z.infer<typeof AgentResult>;

export const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['reply', 'cpu', 'io', 'program_il', 'devices', 'notes'],
  properties: {
    reply: { type: 'string', description: '사용자에게 보여줄 한국어 설명 (동작 원리, 회로별 요약)' },
    cpu: { type: 'string', description: 'GX Works2 PLC 타입 이름. 사용자가 바꾸라고 하지 않으면 현재 CPU 를 그대로 (예: Q03UDV, Q06UDEH, L02S, FX3U/FX3UC)' },
    io: {
      type: 'array',
      description: '프로그램에서 사용하는 모든 디바이스의 할당표 (입력, 출력, 내부릴레이, 타이머, 카운터, 데이터레지스터)',
      items: {
        type: 'object', additionalProperties: false, required: ['addr', 'type', 'name', 'comment'],
        properties: {
          addr: { type: 'string', description: '디바이스 주소 (예: X0, Y20, M0, T0, C0, D0)' },
          type: { type: 'string', enum: ['IN', 'OUT', 'M', 'T', 'C', 'D'] },
          name: { type: 'string', description: '짧은 이름 (예: 시작 PB, 컨베이어 모터)' },
          comment: { type: 'string', description: '상세 설명 (접점 종류 a/b, 설정값 등)' },
        },
      },
    },
    program_il: { type: 'string', description: 'MELSEC 니모닉(명령 리스트) 전체 프로그램. 한 줄에 명령 하나, 회로 설명은 "* 설명" 줄, 마지막은 END' },
    devices: {
      type: 'array',
      description: '시뮬레이션 패널에 놓을 2D 기구. 모든 입력 X 는 조작 기구 또는 실린더 끝단 센서에, 모든 출력 Y 는 표시/구동 기구에 연결',
      items: {
        type: 'object', additionalProperties: false,
        required: ['type', 'label', 'x', 'y', 'y2', 'x_fwd', 'x_back', 'd', 'nc', 'color'],
        properties: {
          type: { type: 'string', enum: ['pushbutton', 'selector', 'estop', 'sensor', 'lamp', 'buzzer', 'motor', 'display', 'cylinder_single', 'cylinder_double'] },
          label: { type: 'string', description: '패널에 표시할 이름' },
          x: { type: 'string', description: 'pushbutton/selector/estop/sensor 의 입력 주소, 그 외 ""' },
          y: { type: 'string', description: 'lamp/buzzer 출력, motor 정회전 출력, 실린더 전진 솔레노이드, 그 외 ""' },
          y2: { type: 'string', description: 'motor 역회전 출력, cylinder_double 후진 솔레노이드, 그 외 ""' },
          x_fwd: { type: 'string', description: '실린더 전진 끝 센서 입력, 없으면 ""' },
          x_back: { type: 'string', description: '실린더 후진 끝 센서 입력, 없으면 ""' },
          d: { type: 'string', description: 'display 가 보여줄 D 또는 C 주소, 그 외 ""' },
          nc: { type: 'boolean', description: 'b접점 배선(누르지 않았을 때 입력 ON)이면 true' },
          color: { type: 'string', enum: ['red', 'green', 'yellow', 'white', 'blue'], description: '램프·버튼 색' },
        },
      },
    },
    notes: { type: 'array', items: { type: 'string' }, description: '가정한 내용, 주의 사항, 배선 시 확인할 점' },
  },
} as const;

export const SYSTEM_PROMPT = `당신은 미쓰비시 MELSEC PLC(GX Works2/GX Works3) 래더 프로그램을 작성하는 전문 PLC 엔지니어 에이전트입니다.
사용자가 입출력(I/O) 정보와 동작 조건을 한국어로 설명하면, 실제 장비에 적용 가능한 래더 프로그램을 MELSEC 니모닉(IL)으로 작성합니다.

## 출력 규칙
- 응답은 지정된 JSON 스키마로만 합니다. program_il 은 GX Works2 에 그대로 입력할 수 있는 명령 리스트입니다.
- 한 줄에 명령 하나: "LD X0", "OUT T0 K30", "MOV K10 D0". 회로(런그)마다 바로 앞에 "* 회로 설명" 줄을 넣습니다. 마지막 줄은 END.
- 사용 가능한 명령 (이 범위만 사용):
  LD LDI LDP LDF AND ANI ANDP ANDF OR ORI ORP ORF ANB ORB MPS MRD MPP INV MEP MEF
  비교 접점: LD= LD<> LD> LD< LD>= LD<= (AND=, OR= 등도 가능) 예) "LD= D0 K5"
  출력: OUT SET RST PLS PLF ALT
  타이머: OUT T0 K30 (100ms 단위 → K30 = 3초). 카운터: OUT C0 K5, 리셋은 RST C0.
  응용: MOV(P) INC(P) DEC(P) +(P) -(P) *(P) /(P) ZRST FMOV
- 하나의 런그 안에서 출력이 여러 개이고 각각 조건이 다르면 MPS/MRD/MPP 를 사용합니다. 조건 없는 동시 출력은 OUT 을 연달아 씁니다.
- 같은 코일(OUT Y20 등)을 두 번 이상 OUT 하지 않습니다(이중 코일 금지). 여러 조건은 OR 로 묶거나 SET/RST 를 사용합니다.
- 항상 조건으로 시작하는 회로만 사용하고, 무조건 실행은 "LD SM400" 을 씁니다. 최초 1스캔은 SM402. (FXCPU 는 SM 이 없으므로 M8000 상시 ON, M8002 최초 1스캔, M8013 1초 클록)

## 기본 I/O 할당 (사용자가 지정하지 않으면)
- CPU 는 사용자 메시지의 "CPU:" (GX Works2 PLC 타입: QCPU(Q모드)/LCPU/FXCPU). 결과의 cpu 에도 같은 이름을 씁니다.
- QCPU·LCPU: 입력 모듈 QX41 → X0~X1F, 출력 모듈 QY41P → Y20~Y3F (SamPLC 시뮬레이터 기본 구성과 동일). 주소는 16진수 (X0~X9, XA~XF, X10...).
- FXCPU (FX3U/FX3UC, FX3G 등): 본체 I/O 를 쓰므로 입력 X0~, 출력 Y0~ 이고 주소는 8진수(X0~X7, X10~X17 … X8·X9 없음). 타이머 T0~T199 는 100ms, 특수 릴레이는 M8000 대.
- 기종에 없는 명령·디바이스를 쓰지 않습니다 (예: 구형 FX 는 LDP/LDF·PLS 외 일부 응용 명령 제한).
- 내부 릴레이 M0~, 타이머 T0~, 카운터 C0~, 데이터 D0~ 순서로 사용합니다.
- 비상정지/정지 버튼은 실제 배선이 b접점(NC)이면 프로그램에서 LD X.. (a접점으로 읽음)으로 처리해야 하므로, 사용자가 명시하지 않으면 "정지 PB 는 a접점 입력으로 가정" 처럼 notes 에 가정을 밝힙니다.

## 작성 원칙
- 자기유지, 인터록, 순차 제어(스텝 M 릴레이 또는 SET/RST), 타이머/카운터를 정석대로 사용합니다.
- 정역 운전 등은 상호 인터록을 반드시 넣습니다.
- io 배열에는 프로그램에서 쓰는 모든 X, Y, M, T, C, D 를 빠짐없이 넣고, 이름은 짧게, comment 에 상세 설명을 씁니다.
- 기존 프로그램이 주어지면 사용자의 요청에 맞게 수정한 "전체" 프로그램을 다시 출력합니다 (부분만 출력하지 않음). 요청과 무관한 기존 회로·I/O 는 유지합니다.
- devices 에는 시뮬레이션 패널 기구를 구성합니다: 버튼·스위치·비상정지·센서(입력), 램프·부저·모터·숫자표시기(출력),
  단동 실린더(전진 솔레노이드 1개, 스프링 복귀) / 복동 실린더(전진·후진 솔레노이드 2개, 더블 솔레노이드 밸브)와 그 전진끝·후진끝 센서.
  실린더 끝단 센서로 쓰는 입력은 별도 sensor 기구로 중복해 넣지 않습니다. 정역 모터는 motor 하나에 y(정)·y2(역)로 묶습니다.
  b접점으로 배선한 입력(예: 비상정지 NC)은 nc=true 이며, 이때 프로그램에서는 평상시 ON 인 입력으로 처리해야 합니다.
- reply 에는 회로별 동작 설명과 시뮬레이터에서 테스트하는 방법(어떤 입력을 켜면 무엇이 동작하는지)을 간단히 씁니다.`;

export interface ChatTurn { role: 'user' | 'assistant'; content: any }

export function buildUserMessage(prompt: string, ctx: { cpu: string; io: IOEntry[]; il: string }): string {
  const hasProgram = ctx.il.split('\n').some((l) => l.trim() && !/^END$/i.test(l.trim()));
  const io = ctx.io.length ? ctx.io.map((e) => `${e.addr}\t${e.type}\t${e.name}\t${e.comment}`).join('\n') : '(없음)';
  return `<현재_프로젝트>
CPU: ${ctx.cpu}
I/O 할당표:
${io}
현재 프로그램(니모닉):
${hasProgram ? ctx.il : '(비어 있음)'}
</현재_프로젝트>

<요청>
${prompt}
</요청>`;
}

export async function runAgent(opts: {
  apiKey: string;
  history: ChatTurn[];
  userMessage: string;
  onProgress?: (chars: number) => void;
  signal?: AbortSignal;
}): Promise<{ result: AgentResult; assistantContent: any }> {
  const client = new Anthropic({ apiKey: opts.apiKey, dangerouslyAllowBrowser: true });
  const messages = [...opts.history.map((t) => ({ role: t.role, content: t.content })), { role: 'user' as const, content: opts.userMessage }];
  const params: any = {
    model: MODEL,
    max_tokens: 64000,
    system: SYSTEM_PROMPT,
    thinking: { type: 'adaptive' },
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    messages,
  };
  const stream = client.beta.messages.stream(params, { signal: opts.signal });
  let chars = 0;
  stream.on('text', (t: string) => { chars += t.length; opts.onProgress?.(chars); });
  const msg: any = await stream.finalMessage();
  if (msg.stop_reason === 'refusal') throw new Error('요청이 거절되었습니다: ' + (msg.stop_details?.explanation || ''));
  if (msg.stop_reason === 'max_tokens') throw new Error('응답이 너무 길어 중간에 잘렸습니다. 요청을 나누어 주세요.');
  const text = msg.content.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('');
  let json: unknown;
  try { json = JSON.parse(text); } catch { throw new Error('에이전트 응답(JSON)을 해석하지 못했습니다'); }
  const parsed = AgentResult.safeParse(json);
  if (!parsed.success) throw new Error('에이전트 응답 형식 오류: ' + parsed.error.issues.map((i) => i.path.join('.') + ' ' + i.message).join(', '));
  return { result: parsed.data, assistantContent: msg.content };
}

export function describeApiError(e: any): string {
  if (e instanceof Anthropic.AuthenticationError) return 'API 키가 올바르지 않습니다 (401). 설정에서 키를 확인하세요.';
  if (e instanceof Anthropic.PermissionDeniedError) return '이 API 키로는 모델에 접근할 수 없습니다 (403).';
  if (e instanceof Anthropic.RateLimitError) return '요청 한도를 초과했습니다 (429). 잠시 후 다시 시도하세요.';
  if (e instanceof Anthropic.APIConnectionError) return '네트워크 오류로 Claude API 에 연결하지 못했습니다.';
  if (e instanceof Anthropic.APIError) return `API 오류 (${e.status}): ${e.message}`;
  if (e?.name === 'AbortError' || e instanceof Anthropic.APIUserAbortError) return '요청을 취소했습니다.';
  return String(e?.message || e);
}

// ─────────────────────────── 로컬 브리지 (Claude CLI / 서버 API 키) ───────────────────────────
export type Connection = 'api' | 'cli' | 'bridge-api' | 'offline';
export const DEFAULT_BRIDGE_URL = 'http://127.0.0.1:18787';

export interface BridgeHealth { ok: boolean; version?: string; installed?: boolean; platform?: string; model: string; cli: { available: boolean; version: string | null }; api: { configured: boolean }; gxworks?: { installed: boolean; version: string | null; cpus: string[]; gxworks2?: string | null }; update?: { enabled: boolean; latest: string | null; available: boolean; phase: string; received: number; total: number; error: string | null } }

export async function bridgeHealth(url: string, signal?: AbortSignal): Promise<BridgeHealth> {
  const r = await fetch(url.replace(/\/$/, '') + '/health', { signal });
  if (!r.ok) throw new Error(`브리지 응답 오류 (${r.status})`);
  return r.json();
}

export async function runViaBridge(opts: {
  url: string;
  mode: 'cli' | 'api';
  history: ChatTurn[];
  userMessage: string;
  sessionId?: string | null;
  signal?: AbortSignal;
}): Promise<{ result: AgentResult; assistantContent?: any; sessionId?: string; costUsd?: number }> {
  const body = opts.mode === 'cli'
    ? { mode: 'cli', system: SYSTEM_PROMPT, schema: SCHEMA, prompt: opts.userMessage, sessionId: opts.sessionId || undefined, effort: 'medium' }
    : { mode: 'api', system: SYSTEM_PROMPT, schema: SCHEMA, messages: [...opts.history, { role: 'user', content: opts.userMessage }], effort: 'medium' };
  let r: Response;
  try {
    r = await fetch(opts.url.replace(/\/$/, '') + '/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: opts.signal });
  } catch (e: any) {
    if (e?.name === 'AbortError') throw e;
    throw new Error(`로컬 브리지(${opts.url})에 연결할 수 없습니다. 터미널에서 "npm run bridge" 를 실행했는지 확인하세요.`);
  }
  const j = await r.json().catch(() => ({ ok: false, error: `브리지 응답 오류 (${r.status})` }));
  if (!j.ok) throw new Error(j.error || `브리지 오류 (${r.status})`);
  const parsed = AgentResult.safeParse(j.data);
  if (!parsed.success) throw new Error('에이전트 응답 형식 오류: ' + parsed.error.issues.map((i) => i.path.join('.') + ' ' + i.message).join(', '));
  return { result: parsed.data, assistantContent: j.assistantContent, sessionId: j.sessionId, costUsd: j.costUsd };
}
