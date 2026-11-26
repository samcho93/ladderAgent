// SamPLC 시뮬레이터 플러그인 (iframe + postMessage 브리지)
//   https://github.com/samcho93/samPLC  js/bridge.js 프로토콜:
//   호스트 → samPLC: { target:'samPLC', type, id, ... }  (getConfig, setInputs, clearInputs, run, stop, reset, subscribe, loadIL ...)
//   samPLC → 호스트: { source:'samPLC', type:'ready'|'reply'|'state'|'event', ... }

export const DEFAULT_SAMPLC_URL = 'https://samcho93.github.io/samPLC/';

export interface SamPLCState { running: boolean; x: Record<string, boolean>; y: Record<string, boolean>; scan: number }
export interface SamPLCConfig { vendor: string; cpu: string; cpuName: string; slots: { slot: string | number; type: string; name: string; kind: string; x: string[]; y: string[] }[] }

export class SamPLCBridge {
  private frame: HTMLIFrameElement | null = null;
  private seq = 0;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void; t: number }>();
  ready = false;
  onState?: (s: SamPLCState) => void;
  onReady?: () => void;
  onEvent?: (ev: string) => void;
  private handler = (e: MessageEvent) => {
    const m = e.data;
    if (!m || m.source !== 'samPLC' || !this.frame || e.source !== this.frame.contentWindow) return;
    if (m.type === 'ready') { this.ready = true; this.onReady?.(); return; }
    if (m.type === 'state') { this.onState?.(m.state); return; }
    if (m.type === 'event') { this.onEvent?.(m.event); return; }
    if (m.type === 'reply') {
      const p = this.pending.get(m.id); if (!p) return;
      this.pending.delete(m.id); window.clearTimeout(p.t);
      if (m.ok) p.resolve(m); else p.reject(new Error(m.error || 'SamPLC 오류'));
    }
  };

  attach(frame: HTMLIFrameElement) {
    this.detach();
    this.frame = frame; this.ready = false;
    window.addEventListener('message', this.handler);
  }
  detach() {
    window.removeEventListener('message', this.handler);
    for (const p of this.pending.values()) { window.clearTimeout(p.t); p.reject(new Error('연결 해제')); }
    this.pending.clear(); this.frame = null; this.ready = false;
  }

  request<T = any>(type: string, data: Record<string, unknown> = {}, timeout = 15000): Promise<T> {
    return new Promise((resolve, reject) => {
      if (!this.frame?.contentWindow) { reject(new Error('SamPLC 가 연결되지 않았습니다')); return; }
      const id = ++this.seq;
      const t = window.setTimeout(() => { this.pending.delete(id); reject(new Error(`SamPLC 응답 시간 초과 (${type})`)); }, timeout);
      this.pending.set(id, { resolve, reject, t });
      this.frame.contentWindow.postMessage({ target: 'samPLC', type, id, ...data }, '*');
    });
  }

  getConfig() { return this.request<{ config: SamPLCConfig }>('getConfig').then((r) => r.config); }
  loadIL(text: string, name = 'LadderAgent') { return this.request('loadIL', { text, name }); }
  setInputs(inputs: Record<string, boolean>) { return this.request('setInputs', { inputs }); }
  clearInputs() { return this.request('clearInputs'); }
  run() { return this.request('run'); }
  stop() { return this.request('stop'); }
  reset() { return this.request('reset'); }
  subscribe(interval = 100) { return this.request('subscribe', { interval }); }
}

export function samplcEmbedUrl(base: string) {
  const u = new URL(base, location.href);
  u.searchParams.set('embed', '1');
  u.searchParams.set('mode', 'ladder');
  u.searchParams.set('vendor', 'melsec');
  return u.toString();
}
