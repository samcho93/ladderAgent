// 래더 데이터 모델 + MELSEC 니모닉(IL) ⇄ 런그 트리 변환
//   런그 = 조건 트리(직렬/병렬) + 출력 분기들(각 분기는 추가 조건을 가질 수 있음 → MPS/MRD/MPP)

export type ContactKind = 'NO' | 'NC' | 'P' | 'F' | 'CMP' | 'INV' | 'MEP' | 'MEF';
export interface Leaf { k: 'c'; id: string; kind: ContactKind; dev: string; cmp?: string; a?: string; b?: string }
export interface Series { k: 's'; items: Node[] }
export interface Parallel { k: 'p'; items: Node[] }
export type Node = Leaf | Series | Parallel;
export interface Coil { op: string; args: string[] }
export interface Branch { id: string; cond: Node | null; out: Coil }
export interface Rung { id: string; comment: string; cond: Node | null; outs: Branch[] }

export type IOType = 'IN' | 'OUT' | 'M' | 'T' | 'C' | 'D';
export interface IOEntry { addr: string; type: IOType; name: string; comment: string }
export interface Project { name: string; cpu: string; io: IOEntry[]; rungs: Rung[]; devices?: import('../sim/devices').Device[] }

let seq = 0;
export const uid = (p = 'n') => `${p}${Date.now().toString(36)}${(seq++).toString(36)}`;

export function leaf(kind: ContactKind, dev: string, extra: Partial<Leaf> = {}): Leaf {
  return { k: 'c', id: uid('c'), kind, dev: dev.toUpperCase(), ...extra };
}

export function series(...xs: (Node | null | undefined)[]): Node | null {
  const items: Node[] = [];
  for (const x of xs) { if (!x) continue; if (x.k === 's') items.push(...x.items); else items.push(x); }
  return items.length === 0 ? null : items.length === 1 ? items[0] : { k: 's', items };
}
export function parallel(...xs: (Node | null | undefined)[]): Node | null {
  const items: Node[] = [];
  for (const x of xs) { if (!x) continue; if (x.k === 'p') items.push(...x.items); else items.push(x); }
  return items.length === 0 ? null : items.length === 1 ? items[0] : { k: 'p', items };
}

// ─────────────────────────── 디바이스 ───────────────────────────
const DEV_RE = /^(SM|SD|X|Y|M|L|B|F|T|C|D|W|R|Z|K|H)([0-9A-F]+)$/;
export function normDev(s: string): string { return String(s || '').trim().toUpperCase(); }
export function isBitDevice(d: string) { return /^(SM|X|Y|M|L|B|F|T|C)[0-9A-F]+$/.test(normDev(d)); }
export function validDevice(d: string) { return DEV_RE.test(normDev(d)) || /^K-?\d+$/.test(normDev(d)); }
export function devType(d: string): string { const m = /^(SM|SD|[A-Z])/.exec(normDev(d)); return m ? m[1] : ''; }

// ─────────────────────────── IL 파싱 ───────────────────────────
type Expr = Node | typeof RAIL;
const RAIL = { rail: true } as const;
const isRail = (e: Expr | undefined): e is typeof RAIL => !!e && (e as any).rail === true;

const LD_OPS: Record<string, ContactKind> = { LD: 'NO', LDI: 'NC', LDP: 'P', LDF: 'F' };
const AND_OPS: Record<string, ContactKind> = { AND: 'NO', ANI: 'NC', ANDP: 'P', ANDF: 'F' };
const OR_OPS: Record<string, ContactKind> = { OR: 'NO', ORI: 'NC', ORP: 'P', ORF: 'F' };
const CMP_RE = /^(LD|AND|OR)(=|<>|>=|<=|>|<)$/;

export interface ParseError { line: number; message: string }

export function parseIL(text: string): { rungs: Rung[]; errors: ParseError[] } {
  const rungs: Rung[] = [];
  const errors: ParseError[] = [];
  let stack: Expr[] = [];
  let rung: Rung | null = null;      // 조건 확정 이후의 현재 런그
  let prefix: Node | null = null;    // MPS 로 분기된 조건
  let mps: (Node | null)[] = [];
  let comment = '';
  let lastWasOut = false;

  const finish = () => {
    if (rung) rungs.push(rung);
    rung = null; stack = []; prefix = null; mps = [];
  };
  const top = (): Node | null => { const t = stack[stack.length - 1]; return !t || isRail(t) ? null : t; };
  const commit = (line: number) => {
    if (rung) return;
    if (stack.length > 1) errors.push({ line, message: 'ANB/ORB 가 부족합니다 (블록이 닫히지 않음)' });
    rung = { id: uid('r'), comment, cond: top(), outs: [] }; comment = '';
    stack = [RAIL]; prefix = null; mps = [];
  };
  const curBranchCond = () => series(prefix, top());
  const pushToTop = (fn: (t: Node | null) => Node | null, line: number) => {
    if (!stack.length) { errors.push({ line, message: 'LD 없이 AND/OR 를 사용했습니다' }); return; }
    const t = stack[stack.length - 1];
    stack[stack.length - 1] = fn(isRail(t) ? null : t) as Node;
  };

  const lines = String(text).split(/\r?\n/);
  lines.forEach((raw, i) => {
    const ln = i + 1;
    const note = /^\s*(\*|\/\/|#)\s?(.*)$/.exec(raw);
    if (note) {
      const c = note[2].trim();
      if (!c) return;
      if (rung && stack.length <= 1 && mps.length === 0) finish();
      comment = comment ? `${comment} / ${c}` : c;
      return;
    }
    let s = raw.replace(/;.*$/, '').trim();
    if (!s) return;
    s = s.replace(/^\d+\s+/, '');
    const parts = s.split(/[\s,]+/).filter(Boolean).map((x) => x.toUpperCase());
    const [op, ...args] = parts;
    const wasOut = lastWasOut; lastWasOut = false; void wasOut;
    try {
      if (op === 'END' || op === 'FEND') { finish(); return; }
      if (op === 'NOP') return;
      const cm = CMP_RE.exec(op);
      const kindOf = LD_OPS[op] ? 'LD' : AND_OPS[op] ? 'AND' : OR_OPS[op] ? 'OR' : cm ? cm[1] : null;
      if (kindOf) {
        let lf: Leaf;
        if (cm) {
          if (args.length < 2) throw new Error(`${op}: 비교 대상 2개가 필요합니다`);
          lf = leaf('CMP', '', { cmp: cm[2], a: args[0], b: args[1] });
        } else {
          if (!args[0]) throw new Error(`${op}: 디바이스가 필요합니다`);
          if (!validDevice(args[0])) throw new Error(`${args[0]}: 알 수 없는 디바이스`);
          lf = leaf((LD_OPS[op] || AND_OPS[op] || OR_OPS[op]) as ContactKind, args[0]);
        }
        if (kindOf === 'LD') {
          // 이전 런그의 출력 직후(MPS 밖)의 LD → 새 런그
          if (rung && wasOut && mps.length === 0) finish();
          stack.push(lf);
        } else if (kindOf === 'AND') pushToTop((t) => series(t, lf), ln);
        else {
          const t = stack[stack.length - 1];
          if (isRail(t)) throw new Error('분기 직후 OR 는 지원하지 않습니다');
          pushToTop((t2) => parallel(t2, lf), ln);
        }
        return;
      }
      if (op === 'ANB' || op === 'ORB') {
        if (stack.length < 2) throw new Error(`${op}: 블록이 부족합니다`);
        const b = stack.pop()!, a = stack.pop()!;
        const an = isRail(a) ? null : a, bn = isRail(b) ? null : b;
        stack.push((op === 'ANB' ? series(an, bn) : parallel(an, bn)) ?? RAIL);
        return;
      }
      if (op === 'INV' || op === 'MEP' || op === 'MEF') { pushToTop((t) => series(t, leaf(op as ContactKind, '')), ln); return; }
      if (op === 'MPS') {
        if (!rung) commit(ln);
        else { prefix = curBranchCond(); }
        mps.push(prefix); stack = [RAIL];
        return;
      }
      if (op === 'MRD') { if (!mps.length) throw new Error('MRD: MPS 가 없습니다'); prefix = mps[mps.length - 1]; stack = [RAIL]; return; }
      if (op === 'MPP') { if (!mps.length) throw new Error('MPP: MPS 가 없습니다'); prefix = mps.pop()!; stack = [RAIL]; return; }
      // ── 출력 / 응용 명령 ──
      if (!stack.length && !rung) throw new Error(`${op}: 조건(LD) 없이 출력 명령이 있습니다`);
      if ((op === 'OUT') && /^[TC]/.test(args[0] || '') && args.length < 2) throw new Error(`${args[0]}: 설정값(K)이 필요합니다`);
      if (!rung) { commit(ln); }
      const r = rung as unknown as Rung;
      r.outs.push({ id: uid('b'), cond: curBranchCond(), out: { op, args } });
      lastWasOut = true;
    } catch (e: any) {
      errors.push({ line: ln, message: e?.message || String(e) });
    }
  });
  if (rung) finish();
  else if (stack.length && stack.some((x) => !isRail(x))) errors.push({ line: lines.length, message: '출력 명령이 없는 회로가 있습니다' });
  return { rungs, errors };
}

// ─────────────────────────── IL 생성 ───────────────────────────
const CMP_PREFIX = { LD: 'LD', AND: 'AND', OR: 'OR' } as const;
function leafIL(l: Leaf, mode: 'LD' | 'AND' | 'OR'): string {
  if (l.kind === 'INV' || l.kind === 'MEP' || l.kind === 'MEF') return l.kind;
  if (l.kind === 'CMP') return `${CMP_PREFIX[mode]}${l.cmp} ${l.a} ${l.b}`;
  const tbl = { LD: { NO: 'LD', NC: 'LDI', P: 'LDP', F: 'LDF' }, AND: { NO: 'AND', NC: 'ANI', P: 'ANDP', F: 'ANDF' }, OR: { NO: 'OR', NC: 'ORI', P: 'ORP', F: 'ORF' } } as const;
  return `${(tbl[mode] as any)[l.kind]} ${l.dev}`;
}

function genFirst(n: Node, out: string[]) {
  if (n.k === 'c') { out.push(leafIL(n, 'LD')); return; }
  if (n.k === 's') { genFirst(n.items[0], out); for (const it of n.items.slice(1)) genAnd(it, out); return; }
  genFirst(n.items[0], out);
  for (const it of n.items.slice(1)) {
    if (it.k === 'c' && it.kind !== 'INV' && it.kind !== 'MEP' && it.kind !== 'MEF') out.push(leafIL(it, 'OR'));
    else { genFirst(it, out); out.push('ORB'); }
  }
}
function genAnd(n: Node, out: string[]) {
  if (n.k === 'c') { out.push(leafIL(n, 'AND')); return; }
  if (n.k === 's') { for (const it of n.items) genAnd(it, out); return; }
  genFirst(n, out); out.push('ANB');
}
const coilIL = (c: Coil) => [c.op, ...c.args].join(' ');

export function rungToIL(r: Rung): string[] {
  const out: string[] = [];
  if (r.comment) out.push(`* ${r.comment}`);
  if (r.cond) genFirst(r.cond, out); else out.push('LD SM400');
  const withCond = r.outs.filter((b) => b.cond);
  if (!withCond.length) { for (const b of r.outs) out.push(coilIL(b.out)); return out; }
  if (r.outs.length === 1) { genAnd(r.outs[0].cond!, out); out.push(coilIL(r.outs[0].out)); return out; }
  r.outs.forEach((b, i) => {
    out.push(i === 0 ? 'MPS' : i === r.outs.length - 1 ? 'MPP' : 'MRD');
    if (b.cond) genAnd(b.cond, out);
    out.push(coilIL(b.out));
  });
  return out;
}

export function programToIL(rungs: Rung[], withEnd = true): string {
  const lines: string[] = [];
  for (const r of rungs) lines.push(...rungToIL(r));
  if (withEnd) lines.push('END');
  return lines.join('\n');
}

// ─────────────────────────── 스텝 수 / GX Works2 CSV ───────────────────────────
function ilSteps(line: string): number {
  const [op, ...args] = line.split(/\s+/);
  if (/^(OUT)$/.test(op) && /^[TC]/.test(args[0] || '')) return 4;
  if (/^(LD|AND|OR|ANB|ORB|MPS|MRD|MPP|INV|MEP|MEF|LDI|ANI|ORI|OUT|SET|RST)$/.test(op)) return 1;
  if (/^(LDP|LDF|ANDP|ANDF|ORP|ORF|PLS|PLF)$/.test(op)) return 2;
  return 1 + args.length;
}

/** GX Works2 [프로젝트 → 읽기(CSV)] 호환 명령 리스트 (UTF-16LE, 탭 구분) */
export function programToGxCsv(p: Project): string {
  const q = (s: string) => `"${String(s).replace(/"/g, '""')}"`;
  const rows: string[][] = [[p.name || 'MAIN'], ['PLC 정보:', p.cpu], ['스텝 번호', '행간 스테이트먼트', '명령', 'I/O(디바이스)', '공백', 'PI 스테이트먼트', '노트']];
  let step = 0;
  for (const line of programToIL(p.rungs, false).split('\n')) {
    if (line.startsWith('*')) { rows.push(['', line.replace(/^\*\s?/, ''), '', '', '', '', '']); continue; }
    const [op, ...args] = line.split(/\s+/);
    rows.push([String(step), '', op, args[0] || '', '', '', '']);
    for (const a of args.slice(1)) rows.push(['', '', '', a, '', '', '']);
    step += ilSteps(line);
  }
  rows.push([String(step), '', 'END', '', '', '', '']);
  return rows.map((r) => r.map(q).join('\t')).join('\r\n');
}

/** GX Works2 디바이스 코멘트 CSV */
export function commentsToGxCsv(io: IOEntry[]): string {
  const q = (s: string) => `"${String(s).replace(/"/g, '""')}"`;
  const rows = [['COMMENT'], ['디바이스명', '코멘트']];
  for (const e of io) rows.push([e.addr, e.name + (e.comment ? ` ${e.comment}` : '')]);
  return rows.map((r) => r.map(q).join('\t')).join('\r\n');
}

export function programSteps(rungs: Rung[]): number {
  return programToIL(rungs, false).split('\n').filter((l) => l && !l.startsWith('*')).reduce((a, l) => a + ilSteps(l), 0) + 1;
}

// ─────────────────────────── 트리 편집 유틸 ───────────────────────────
export function clone<T>(x: T): T { return JSON.parse(JSON.stringify(x)); }

/** 노드 트리에서 id 를 가진 리프를 fn 결과로 치환 (null 이면 삭제) */
export function mapLeaf(n: Node | null, id: string, fn: (l: Leaf) => Node | null): Node | null {
  if (!n) return null;
  if (n.k === 'c') return n.id === id ? fn(n) : n;
  const items = n.items.map((it) => mapLeaf(it, id, fn));
  return n.k === 's' ? series(...items) : parallel(...items);
}
export function findLeaf(n: Node | null, id: string): Leaf | null {
  if (!n) return null;
  if (n.k === 'c') return n.id === id ? n : null;
  for (const it of n.items) { const f = findLeaf(it, id); if (f) return f; }
  return null;
}
export function leavesOf(n: Node | null, acc: Leaf[] = []): Leaf[] {
  if (!n) return acc;
  if (n.k === 'c') acc.push(n); else n.items.forEach((x) => leavesOf(x, acc));
  return acc;
}

/** 런그에서 사용 중인 디바이스 목록 */
export function usedDevices(rungs: Rung[]): Set<string> {
  const s = new Set<string>();
  const add = (d?: string) => { if (d && /^[A-Z]/.test(d) && !/^[KH]/.test(d)) s.add(normDev(d)); };
  for (const r of rungs) {
    for (const l of leavesOf(r.cond)) { add(l.dev); add(l.a); add(l.b); }
    for (const b of r.outs) { for (const l of leavesOf(b.cond)) { add(l.dev); add(l.a); add(l.b); } b.out.args.forEach(add); }
  }
  return s;
}

export function parseCoil(text: string): Coil {
  const parts = text.trim().toUpperCase().split(/[\s,]+/).filter(Boolean);
  return { op: parts[0] || 'OUT', args: parts.slice(1) };
}
export function contactText(l: Leaf): string {
  if (l.kind === 'CMP') return `[${l.cmp} ${l.a} ${l.b}]`;
  if (l.kind === 'INV' || l.kind === 'MEP' || l.kind === 'MEF') return l.kind;
  return l.dev;
}
