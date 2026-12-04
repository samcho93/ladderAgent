// 내장 스캔 시뮬레이터 (MELSEC Q 계열 동작 근사: 타이머 100ms 단위, 카운터, SET/RST, 펄스, 기본 응용 명령)
import type { Node, Rung } from './model';
import { normDev } from './model';

export class Simulator {
  bits = new Map<string, boolean>();
  words = new Map<string, number>();
  timers = new Map<string, number>(); // 경과 ms
  inputs = new Map<string, boolean>();
  private edge = new Map<string, boolean>();
  private first = true;
  private clock = 0;
  scanCount = 0;
  errors: string[] = [];

  rungs: Rung[];
  /** FXCPU 이면 M8000 대의 특수 릴레이를 흉내 낸다 */
  fx = false;
  constructor(rungs: Rung[] = []) { this.rungs = rungs; }

  reset() {
    this.bits.clear(); this.words.clear(); this.timers.clear(); this.edge.clear();
    this.first = true; this.clock = 0; this.scanCount = 0; this.errors = [];
  }

  getBit(d: string): boolean {
    d = normDev(d);
    if (d === 'SM400') return true;
    if (d === 'SM401') return false;
    if (d === 'SM402') return this.first;
    if (d === 'SM403') return !this.first;
    const clk: Record<string, number> = { SM409: 10, SM410: 100, SM411: 200, SM412: 1000, SM413: 2000 };
    if (clk[d]) return (this.clock % clk[d]) >= clk[d] / 2;
    if (this.fx) { // FX 특수 릴레이
      if (d === 'M8000') return true;
      if (d === 'M8001') return false;
      if (d === 'M8002') return this.first;
      if (d === 'M8003') return !this.first;
      const fc: Record<string, number> = { M8011: 10, M8012: 100, M8013: 1000, M8014: 60000 };
      if (fc[d]) return (this.clock % fc[d]) >= fc[d] / 2;
    }
    if (d.startsWith('X')) return !!this.inputs.get(d);
    return !!this.bits.get(d);
  }
  setBit(d: string, v: boolean) { d = normDev(d); if (!d.startsWith('X')) this.bits.set(d, v); }

  getWord(s: string): number {
    s = normDev(s);
    if (/^K-?\d+$/.test(s)) return parseInt(s.slice(1), 10);
    if (/^H[0-9A-F]+$/.test(s)) return parseInt(s.slice(1), 16);
    if (/^T\d+$/.test(s)) return Math.floor((this.timers.get(s) || 0) / 100);
    return this.words.get(s) || 0;
  }
  setWord(d: string, v: number) {
    d = normDev(d);
    v = ((Math.trunc(v) + 32768) & 0xffff) - 32768; // 16비트 부호
    if (/^T\d+$/.test(d)) { this.timers.set(d, v * 100); return; }
    this.words.set(d, v);
  }

  private rising(key: string, v: boolean) { const p = !!this.edge.get(key); this.edge.set(key, v); return v && !p; }
  private falling(key: string, v: boolean) { const p = !!this.edge.get(key); this.edge.set(key, v); return !v && p; }

  private evalNode(n: Node | null, pin: boolean): boolean {
    if (!n) return pin;
    if (n.k === 's') { let p = pin; for (const it of n.items) p = this.evalNode(it, p); return p; }
    if (n.k === 'p') { let any = false; for (const it of n.items) if (this.evalNode(it, pin)) any = true; return any; }
    switch (n.kind) {
      case 'NO': return pin && this.getBit(n.dev);
      case 'NC': return pin && !this.getBit(n.dev);
      case 'P': return pin && this.rising(n.id, this.getBit(n.dev));
      case 'F': return pin && this.falling(n.id, this.getBit(n.dev));
      case 'INV': return !pin;
      case 'MEP': return this.rising(n.id, pin);
      case 'MEF': return this.falling(n.id, pin);
      case 'CMP': {
        const a = this.getWord(n.a || 'K0'), b = this.getWord(n.b || 'K0');
        const r = n.cmp === '=' ? a === b : n.cmp === '<>' ? a !== b : n.cmp === '>' ? a > b : n.cmp === '<' ? a < b : n.cmp === '>=' ? a >= b : a <= b;
        return pin && r;
      }
    }
    return pin;
  }

  private exec(key: string, op: string, args: string[], p: boolean, dt: number) {
    const pulse = op.length > 1 && op.endsWith('P') && !['PLS', 'LDP', 'ANDP', 'ORP'].includes(op);
    const base = pulse ? op.slice(0, -1) : op;
    const act = pulse ? this.rising(key + ':p', p) : p;
    const [a0, a1, a2] = args;
    switch (base) {
      case 'OUT': {
        const d = normDev(a0);
        if (/^T\d+$/.test(d)) {
          const k = this.getWord(a1 || 'K0') * 100;
          if (p) { const t = Math.min((this.timers.get(d) || 0) + dt, Math.max(k, 0)); this.timers.set(d, t); this.bits.set(d, t >= k); }
          else { this.timers.set(d, 0); this.bits.set(d, false); }
        } else if (/^C\d+$/.test(d)) {
          const k = this.getWord(a1 || 'K0');
          if (this.rising(key, p)) { const c = Math.min(this.getWord(d) + 1, 32767); this.words.set(d, c); }
          this.bits.set(d, this.getWord(d) >= k);
        } else this.setBit(d, p);
        return;
      }
      case 'SET': if (p) this.setBit(a0, true); return;
      case 'RST': if (p) {
        const d = normDev(a0);
        if (/^[TC]\d+$/.test(d)) { this.timers.set(d, 0); this.words.set(d, 0); this.bits.set(d, false); }
        else if (/^[DWR]\d+$/.test(d)) this.words.set(d, 0); else this.setBit(d, false);
      } return;
      case 'PLS': this.setBit(a0, this.rising(key, p)); return;
      case 'PLF': this.setBit(a0, this.falling(key, p)); return;
      case 'ALT': case 'FF': if (this.rising(key, p)) this.setBit(a0, !this.getBit(a0)); return;
      case 'MC': case 'MCR': case 'NOP': return;
    }
    if (!act) return;
    switch (base) {
      case 'MOV': this.setWord(a1, this.getWord(a0)); return;
      case 'INC': this.setWord(a0, this.getWord(a0) + 1); return;
      case 'DEC': this.setWord(a0, this.getWord(a0) - 1); return;
      case '+': case 'ADD': if (a2) this.setWord(a2, this.getWord(a0) + this.getWord(a1)); else this.setWord(a1, this.getWord(a1) + this.getWord(a0)); return;
      case '-': case 'SUB': if (a2) this.setWord(a2, this.getWord(a0) - this.getWord(a1)); else this.setWord(a1, this.getWord(a1) - this.getWord(a0)); return;
      case '*': case 'MUL': this.setWord(a2 || a1, this.getWord(a0) * this.getWord(a1)); return;
      case '/': case 'DIV': { const b = this.getWord(a1); if (b) this.setWord(a2 || a1, this.getWord(a0) / b); return; }
      case 'ZRST': {
        const m1 = /^([A-Z]+)(\d+)$/.exec(normDev(a0)), m2 = /^([A-Z]+)(\d+)$/.exec(normDev(a1));
        if (m1 && m2 && m1[1] === m2[1]) for (let i = +m1[2]; i <= +m2[2]; i++) {
          const d = m1[1] + i;
          if (/^[DWR]$/.test(m1[1])) this.words.set(d, 0); else { this.bits.set(d, false); this.timers.set(d, 0); if (m1[1] === 'C') this.words.set(d, 0); }
        }
        return;
      }
      case 'FMOV': { const m = /^([A-Z]+)(\d+)$/.exec(normDev(a1)); const n = this.getWord(a2 || 'K1'); if (m) for (let i = 0; i < n; i++) this.words.set(m[1] + (+m[2] + i), this.getWord(a0)); return; }
      default:
        if (!this.errors.includes(op)) this.errors.push(op);
    }
  }

  scan(dt = 10) {
    this.clock += dt;
    for (const r of this.rungs) {
      const p = this.evalNode(r.cond, true);
      for (const b of r.outs) {
        const pb = this.evalNode(b.cond, p);
        this.exec(b.id, b.out.op, b.out.args, pb, dt);
      }
    }
    this.first = false;
    this.scanCount++;
  }

  /** 모니터 표시용 스냅샷 */
  snapshot(): Record<string, boolean | number> {
    const o: Record<string, boolean | number> = {};
    for (const [k, v] of this.bits) o[k] = v;
    for (const [k, v] of this.inputs) o[k] = v;
    for (const [k, v] of this.words) o['#' + k] = v;
    for (const [k, v] of this.timers) o['#' + k] = Math.floor(v / 100);
    return o;
  }
}
