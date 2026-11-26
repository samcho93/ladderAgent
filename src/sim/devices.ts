// 시뮬레이션 패널의 2D 기구 모델 + I/O 할당표로부터 자동 구성
import type { IOEntry } from '../ladder/model';

export type DeviceType =
  | 'pushbutton' | 'selector' | 'estop' | 'sensor'          // 조작/검출 → 입력 X
  | 'lamp' | 'buzzer' | 'motor' | 'display'                  // 표시/구동 ← 출력 Y, D
  | 'cylinder_single' | 'cylinder_double';                   // 출력 Y 로 구동, 끝단 센서 → 입력 X

export type LampColor = 'red' | 'green' | 'yellow' | 'white' | 'blue';

export interface Device {
  id: string;
  type: DeviceType;
  label: string;
  x: string;       // 조작 기구의 입력 주소
  y: string;       // 램프·부저·모터(정회전)·실린더 전진 솔레노이드
  y2: string;      // 모터 역회전 · 복동 실린더 후진 솔레노이드
  x_fwd: string;   // 실린더 전진 끝 센서
  x_back: string;  // 실린더 후진 끝 센서
  d: string;       // 숫자 표시기 데이터 레지스터
  nc: boolean;     // b접점 배선: 누르지 않았을 때 입력 ON
  color: LampColor;
  stroke?: number; // 실린더 행정 시간(초)
  px?: number;     // 패널 위 위치(px). 없으면 자동 배치
  py?: number;
}

export const DEVICE_TYPES: { type: DeviceType; label: string }[] = [
  { type: 'pushbutton', label: '푸시버튼' },
  { type: 'selector', label: '셀렉터 스위치' },
  { type: 'estop', label: '비상정지' },
  { type: 'sensor', label: '센서(수동)' },
  { type: 'lamp', label: '램프' },
  { type: 'buzzer', label: '부저' },
  { type: 'motor', label: '모터' },
  { type: 'display', label: '숫자 표시기' },
  { type: 'cylinder_single', label: '단동 실린더' },
  { type: 'cylinder_double', label: '복동 실린더' },
];

let n = 0;
export const devId = () => `d${Date.now().toString(36)}${(n++).toString(36)}`;

export function newDevice(type: DeviceType, patch: Partial<Device> = {}): Device {
  return { id: devId(), type, label: DEVICE_TYPES.find((t) => t.type === type)?.label || type, x: '', y: '', y2: '', x_fwd: '', x_back: '', d: '', nc: type === 'estop', color: 'green', stroke: 1, ...patch };
}

export function normalizeDevices(list: Partial<Device>[] | undefined): Device[] {
  return (list || []).map((d) => newDevice((d.type || 'lamp') as DeviceType, {
    ...d,
    id: d.id || devId(),
    x: (d.x || '').toUpperCase(), y: (d.y || '').toUpperCase(), y2: (d.y2 || '').toUpperCase(),
    x_fwd: (d.x_fwd || '').toUpperCase(), x_back: (d.x_back || '').toUpperCase(), d: (d.d || '').toUpperCase(),
    nc: !!d.nc, color: (d.color || 'green') as LampColor,
  }));
}

/** 기구가 사용하는 입력(X) 주소 */
export function deviceInputs(d: Device): string[] {
  if (d.type.startsWith('cylinder')) return [d.x_fwd, d.x_back].filter(Boolean);
  return ['pushbutton', 'selector', 'estop', 'sensor'].includes(d.type) && d.x ? [d.x] : [];
}

function colorOf(name: string, fallback: LampColor = 'green'): LampColor {
  if (/적|빨|red|고장|이상|경보|비상|정지|알람|fault/i.test(name)) return 'red';
  if (/황|노랑|yellow|주의|대기/i.test(name)) return 'yellow';
  if (/청|파랑|blue/i.test(name)) return 'blue';
  if (/백|흰|white|전원/i.test(name)) return 'white';
  if (/녹|초록|green|운전|동작|run/i.test(name)) return 'green';
  return fallback;
}

/** 실린더 이름(A, B, 1 …)을 이름에서 추출 */
function cylKey(name: string): string | null {
  // "B 실린더", "실린더A", "실린더 1", "A 전진", "CYL2" 형태. 전/후 같은 한글은 이름으로 보지 않는다.
  const m = /(?:^|[^A-Z0-9])([A-Z0-9])\s*실린더/i.exec(name)
    || /실린더\s*([A-Z0-9])(?![A-Z0-9])/i.exec(name)
    || /CYL\s*([A-Z0-9])/i.exec(name)
    || /(?:^|[^A-Z0-9])([A-Z])\s*(?:전진|후진|[+-])/.exec(name);
  return m ? m[1].toUpperCase() : /실린더|cyl/i.test(name) ? '_' : null;
}

/** I/O 할당표 → 기구 자동 구성 (규칙 기반) */
export function autoDevices(io: IOEntry[]): Device[] {
  const ins = io.filter((e) => e.type === 'IN');
  const outs = io.filter((e) => e.type === 'OUT');
  const used = new Set<string>();
  const devs: Device[] = [];
  const text = (e: IOEntry) => `${e.name} ${e.comment}`;

  // 실린더: 솔레노이드 출력 묶기
  const cylOuts = outs.filter((e) => /실린더|솔레노이드|SOL|cyl|전진|후진/i.test(text(e)));
  const groups = new Map<string, { fwd?: IOEntry; back?: IOEntry }>();
  for (const e of cylOuts) {
    const k = cylKey(text(e)) || e.addr;
    const g = groups.get(k) || {};
    if (/후진|복귀|retract|-\s*$|\bB-|back/i.test(text(e)) && !/전진/.test(e.name)) g.back = e; else g.fwd = g.fwd || e;
    groups.set(k, g);
  }
  for (const [k, g] of groups) {
    const fwd = g.fwd || g.back!;
    const sens = ins.filter((e) => (cylKey(text(e)) === k || (k === '_' && /실린더/.test(e.name))) && /끝|단|LS|리밋|센서|감지|limit|end/i.test(text(e)));
    const xf = sens.find((e) => /전진|fwd|\+/i.test(text(e)));
    const xb = sens.find((e) => /후진|back|-|원점/i.test(text(e)));
    const label = k === '_' ? '실린더' : `실린더 ${k}`;
    devs.push(newDevice(g.back && g.fwd ? 'cylinder_double' : 'cylinder_single', { label, y: fwd.addr, y2: g.back && g.fwd ? g.back.addr : '', x_fwd: xf?.addr || '', x_back: xb?.addr || '', stroke: 1 }));
    [g.fwd, g.back, xf, xb].forEach((e) => e && used.add(e.addr));
  }

  // 모터 (정/역 묶기)
  const motors = outs.filter((e) => !used.has(e.addr) && /모터|MC|컨베이어|motor|펌프|팬/i.test(text(e)));
  const rev = motors.filter((e) => /역|reverse|REV|후진/i.test(text(e)));
  for (const m of motors.filter((e) => !rev.includes(e))) {
    const r = rev.find((e) => !used.has(e.addr));
    devs.push(newDevice('motor', { label: m.name.replace(/\s*(정회전|정전|정)\s*/, ' ').trim() || '모터', y: m.addr, y2: r?.addr || '' }));
    used.add(m.addr); if (r) used.add(r.addr);
  }
  for (const r of rev) if (!used.has(r.addr)) { devs.push(newDevice('motor', { label: r.name, y: '', y2: r.addr })); used.add(r.addr); }

  // 나머지 출력: 부저 / 램프
  for (const e of outs) {
    if (used.has(e.addr)) continue;
    devs.push(/부저|buzzer|경보음|사이렌/i.test(text(e)) ? newDevice('buzzer', { label: e.name, y: e.addr }) : newDevice('lamp', { label: e.name || e.addr, y: e.addr, color: colorOf(text(e)) }));
    used.add(e.addr);
  }

  // 입력 조작 기구
  for (const e of ins) {
    if (used.has(e.addr)) continue;
    const t = text(e);
    const nc = /b\s*접점|NC|평상시\s*ON/i.test(e.comment);
    if (/비상|EMG|E-?STOP|emergency/i.test(t)) devs.push(newDevice('estop', { label: e.name, x: e.addr, nc: /a\s*접점/i.test(e.comment) ? false : true }));
    else if (/셀렉터|선택|SS|자동|수동|토글|전환|스위치|SW/i.test(t) && !/PB|버튼|푸시/i.test(t)) devs.push(newDevice('selector', { label: e.name, x: e.addr, nc }));
    else if (/센서|감지|LS|리밋|근접|광전|limit|THR|과부하|검출|레벨|플로트/i.test(t)) devs.push(newDevice('sensor', { label: e.name, x: e.addr, nc }));
    else devs.push(newDevice('pushbutton', { label: e.name || e.addr, x: e.addr, nc, color: /정지|stop|off|리셋/i.test(t) ? 'red' : /시작|기동|start|운전|on/i.test(t) ? 'green' : 'yellow' }));
    used.add(e.addr);
  }

  // 데이터 표시
  for (const e of io.filter((x) => x.type === 'D' || x.type === 'C')) devs.push(newDevice('display', { label: e.name || e.addr, d: e.addr }));
  return devs;
}
