import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ChatPanel, { type ChatMsg } from './components/ChatPanel';
import LadderEditor, { type Monitor, type Selection } from './components/LadderEditor';
import IOTable from './components/IOTable';
import DevicePanel from './components/DevicePanel';
import { autoDevices, normalizeDevices } from './sim/devices';
import { DEFAULT_CPU, normalizeCpu, isFx } from './ladder/cpus';
import type { IOEntry, Project, Rung } from './ladder/model';
import { parseIL, programToIL, programToGxCsv, commentsToGxCsv, usedDevices, uid, programSteps, validDevice } from './ladder/model';
import { Simulator } from './ladder/sim';
import type { ChatTurn, AgentResult, Connection, BridgeHealth } from './agent/claude';
import { ruleAgent } from './agent/rules';
import { SamPLCBridge, DEFAULT_SAMPLC_URL, samplcEmbedUrl, type SamPLCState } from './sim/samplc';

const LS_PROJECT = 'ladderAgent.project.v1';
const LS_CHAT = 'ladderAgent.chat.v1';
const LS_KEY = 'ladderAgent.apiKey';
const LS_SAMPLC = 'ladderAgent.samplcUrl';
const LS_CONN = 'ladderAgent.connection';
const LS_BRIDGE = 'ladderAgent.bridgeUrl';
const DEFAULT_BRIDGE_URL = 'http://127.0.0.1:18787';
const LS_BRIDGE_INSTALLED = 'ladderAgent.bridgeInstalled';
const LS_AUTOSYNC = 'ladderAgent.samplcAutoSync';
const IS_WINDOWS = typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent);
const DL_EXE = './download/LadderAgentBridge.exe';
const DL_CJS = './download/ladderagent-bridge.cjs';
/** 브리지 상태 확인 (Claude SDK 를 불러오지 않는 가벼운 fetch) */
async function fetchBridgeHealth(url: string, ms: number): Promise<BridgeHealth> {
  const r = await fetch(url.replace(/\/$/, '') + '/health', { signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`브리지 응답 오류 (${r.status})`);
  const j = await r.json();
  if (j?.name !== 'ladderagent-bridge') throw new Error('LadderAgent 브리지가 아닙니다');
  return j;
}
const CONN_LABEL: Record<Connection, string> = { api: 'Claude API', cli: 'Claude CLI', 'bridge-api': 'API(브리지)', offline: '오프라인' };

const emptyProject = (): Project => ({ name: 'MAIN', cpu: DEFAULT_CPU, io: [], rungs: [] });
const load = <T,>(k: string, d: T): T => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } };
const save = (k: string, v: unknown) => { try { localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v)); } catch { /* 저장 불가 */ } };

function download(name: string, data: BlobPart, type = 'text/plain;charset=utf-8') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const verLess = (a: string | undefined, b: string) => { const x = (a || '0').split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0); } return false; };

function utf16(text: string): Uint8Array<ArrayBuffer> {
  const buf = new Uint8Array(2 + text.length * 2); buf[0] = 0xff; buf[1] = 0xfe;
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); buf[2 + i * 2] = c & 0xff; buf[3 + i * 2] = c >> 8; }
  return buf;
}

/** 생성된 프로그램 정적 검사: 파싱 오류, 이중 코일, 잘못된 디바이스 */
function checkProgram(il: string, cpu = ''): { rungs: Rung[]; issues: string[] } {
  const { rungs, errors } = parseIL(il);
  const issues = errors.map((e) => `${e.line}행: ${e.message}`);
  if (isFx(cpu)) { // FX 의 X/Y 는 8진수, SM 디바이스 없음
    const toks = il.split(/\r?\n/).filter((l) => !l.trim().startsWith('*')).flatMap((l) => l.trim().split(/\s+/).slice(1));
    const bad = [...new Set(toks.map((t) => t.toUpperCase()).filter((t) => /^[XY][0-9A-F]+$/.test(t) ? !/^[XY][0-7]+$/.test(t) : /^SM\d+$/.test(t)))];
    if (bad.length) issues.push(`${cpu} 에서 쓸 수 없는 디바이스: ${bad.join(', ')} (FX 의 X/Y 는 8진수, 특수 릴레이는 M8000 대)`);
  }
  const outs = new Map<string, number>();
  for (const r of rungs) for (const b of r.outs) {
    if (b.out.op === 'OUT' && b.out.args[0]) outs.set(b.out.args[0], (outs.get(b.out.args[0]) || 0) + 1);
    for (const a of b.out.args) if (/^[A-Z]/.test(a) && !/^[KH]/.test(a) && !validDevice(a)) issues.push(`${b.out.op} ${b.out.args.join(' ')}: 잘못된 디바이스 ${a}`);
  }
  for (const [d, n] of outs) if (n > 1) issues.push(`이중 코일: OUT ${d} 가 ${n}번 사용됨`);
  if (!rungs.length && !errors.length) issues.push('회로가 하나도 없습니다');
  return { rungs, issues };
}

function samplcPlc(cpu: string) {
  const c = cpu.toUpperCase();
  if (c.startsWith('FX5U')) return { cpu: 'FX5U32', slots: [] };
  if (c.startsWith('FX')) return { cpu: 'FX3U32', slots: [] };          // SamPLC 의 FX 는 FX3U 로 시험
  const key = /^Q(06|10|13|20|26|50|100|12|25)/.test(c) ? 'Q06UDV' : c.startsWith('L') ? 'L02S' : c.startsWith('R04') ? 'R04' : 'Q03UDV';
  return { cpu: key, base: 'Q38B', power: 'Q61P', slots: [{ module: 'QX41' }, { module: 'QY41P' }, { module: 'none' }, { module: 'none' }] };
}

export default function App() {
  const [project, setProject] = useState<Project>(() => { const p = load(LS_PROJECT, emptyProject()); return { ...p, cpu: normalizeCpu(p.cpu) }; });
  const [undo, setUndo] = useState<{ p: Project; label: string }[]>([]);
  const [redo, setRedo] = useState<{ p: Project; label: string }[]>([]);
  const [messages, setMessages] = useState<ChatMsg[]>(() => load(LS_CHAT, { messages: [] as ChatMsg[] }).messages);
  const [apiHistory, setApiHistory] = useState<ChatTurn[]>(() => load(LS_CHAT, { api: [] as ChatTurn[] }).api || []);
  const [apiKey, setApiKey] = useState(() => { try { return localStorage.getItem(LS_KEY) || ''; } catch { return ''; } });
  const [samplcUrl, setSamplcUrl] = useState(() => { try { return localStorage.getItem(LS_SAMPLC) || DEFAULT_SAMPLC_URL; } catch { return DEFAULT_SAMPLC_URL; } });
  const [conn, setConn] = useState<Connection>(() => { try { return (localStorage.getItem(LS_CONN) as Connection) || (localStorage.getItem(LS_KEY) ? 'api' : 'offline'); } catch { return 'offline'; } });
  const [bridgeUrl, setBridgeUrl] = useState(() => { try { return localStorage.getItem(LS_BRIDGE) || DEFAULT_BRIDGE_URL; } catch { return DEFAULT_BRIDGE_URL; } });
  const [cliSession, setCliSession] = useState<string | null>(() => load(LS_CHAT, { cli: null as string | null }).cli || null);
  const [health, setHealth] = useState<{ state: 'idle' | 'checking' | 'ok' | 'fail'; info?: BridgeHealth; error?: string }>({ state: 'idle' });
  const [bridgeSt, setBridgeSt] = useState<{ state: 'unknown' | 'running' | 'missing'; info?: BridgeHealth }>({ state: 'unknown' });
  const [bridgeWait, setBridgeWait] = useState<'' | 'install' | 'launch'>('');
  /** 배포 사이트의 최신 브리지 버전 (download/version.json) */
  const [latestBridge, setLatestBridge] = useState('');
  const latestRef = useRef(''); latestRef.current = latestBridge;
  const [bridgeUpdating, setBridgeUpdating] = useState('');
  const [bannerHidden, setBannerHidden] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const [selection, setSelection] = useState<Selection>(null);
  const [tab, setTab] = useState<'ladder' | 'il' | 'samplc'>('ladder');
  const [ilText, setIlText] = useState('');
  const [ilErr, setIlErr] = useState<string[]>([]);

  // 시뮬레이션
  const [engine, setEngine] = useState<'builtin' | 'samplc'>('builtin');
  const [running, setRunning] = useState(false);
  const [monitor, setMonitor] = useState<Monitor | null>(null);
  const [inputs, setInputs] = useState<Record<string, boolean>>({});
  const simRef = useRef(new Simulator());
  const bridgeRef = useRef(new SamPLCBridge());
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [samplcReady, setSamplcReady] = useState(false);
  const [resetKey, setResetKey] = useState(0);
  const [autoSync, setAutoSync] = useState(() => { try { return localStorage.getItem(LS_AUTOSYNC) !== '0'; } catch { return true; } });
  const [syncState, setSyncState] = useState<'' | 'pending' | 'syncing' | 'done' | 'error'>('');
  const [samplcInfo, setSamplcInfo] = useState('');
  const [toast, setToast] = useState('');
  const [gxBusy, setGxBusy] = useState('');

  useEffect(() => { save(LS_PROJECT, project); }, [project]);
  useEffect(() => { save(LS_CHAT, { messages: messages.filter((m) => !m.pending), api: apiHistory, cli: cliSession }); }, [messages, apiHistory, cliSession]);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(''), 2600); return () => clearTimeout(t); }, [toast]);

  const commit = useCallback((next: Project, label: string) => {
    setProject((prev) => { setUndo((u) => [...u.slice(-49), { p: prev, label }]); setRedo([]); return next; });
  }, []);
  const doUndo = () => { const last = undo[undo.length - 1]; if (!last) return; setRedo((r) => [...r, { p: project, label: last.label }]); setUndo(undo.slice(0, -1)); setProject(last.p); setToast('실행 취소: ' + last.label); };
  const doRedo = () => { const last = redo[redo.length - 1]; if (!last) return; setUndo((u) => [...u, { p: project, label: last.label }]); setRedo(redo.slice(0, -1)); setProject(last.p); };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) doRedo(); else doUndo(); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); doRedo(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const il = useMemo(() => programToIL(project.rungs), [project.rungs]);
  const used = useMemo(() => usedDevices(project.rungs), [project.rungs]);
  const steps = useMemo(() => programSteps(project.rungs), [project.rungs]);
  useEffect(() => { if (tab === 'il') { setIlText(il); setIlErr([]); } }, [tab, il]);

  // ───────── 에이전트 ─────────
  const applyResult = (r: AgentResult, rungs: Rung[]) => {
    const io: IOEntry[] = r.io.map((e) => ({ ...e, addr: e.addr.toUpperCase() }));
    // 시뮬레이션 패널: 에이전트가 구성한 기구, 없으면 I/O 이름으로 자동 구성
    const devices = r.devices && r.devices.length ? normalizeDevices(r.devices) : autoDevices(io);
    commit({ ...project, cpu: normalizeCpu(r.cpu || project.cpu), io, rungs, devices }, '에이전트 생성');
    setResetKey((k) => k + 1);
    setSelection(null);
    if (running) simRef.current.rungs = rungs;
  };

  const onSend = async (text: string) => {
    const userMsg: ChatMsg = { id: uid('m'), role: 'user', text };
    setMessages((m) => [...m, userMsg]);
    const ctx = { cpu: project.cpu, io: project.io, il };
    const offline = conn === 'offline' || (conn === 'api' && !apiKey);
    if (offline) {
      const r = ruleAgent(text, ctx);
      const { rungs, issues } = checkProgram(r.program_il, r.cpu || project.cpu);
      applyResult(r, rungs);
      setMessages((m) => [...m, { id: uid('m'), role: 'agent', text: r.reply, notes: r.notes, errors: issues }]);
      return;
    }
    setBusy(true); setProgress('');
    const ac = new AbortController(); abortRef.current = ac;
    const t0 = Date.now();
    const tick = conn === 'api' ? 0 : window.setInterval(() => setProgress(`${Math.round((Date.now() - t0) / 1000)}초 경과`), 1000);
    let history = apiHistory;
    let session = cliSession;
    // Claude SDK 는 처음 사용할 때 불러온다 (초기 로딩 경량화)
    const { runAgent, runViaBridge, buildUserMessage, describeApiError } = await import('./agent/claude');
    let message = buildUserMessage(text, ctx);
    const call = async (msg: string): Promise<{ result: AgentResult; assistantContent?: any; sessionId?: string; costUsd?: number }> => {
      if (conn === 'api') return runAgent({ apiKey, history, userMessage: msg, onProgress: (n) => setProgress(`${n}자`), signal: ac.signal });
      return runViaBridge({ url: bridgeUrl, mode: conn === 'cli' ? 'cli' : 'api', history, userMessage: msg, sessionId: session, signal: ac.signal });
    };
    let cost = 0;
    try {
      for (let attempt = 0; ; attempt++) {
        const r = await call(message);
        if (r.sessionId) session = r.sessionId;
        if (r.costUsd) cost += r.costUsd;
        if (r.assistantContent) history = [...history, { role: 'user', content: message }, { role: 'assistant', content: r.assistantContent }];
        const { result } = r;
        const { rungs, issues } = checkProgram(result.program_il, result.cpu || project.cpu);
        if (issues.length && attempt < 2) {
          setMessages((m) => [...m, { id: uid('m'), role: 'system', text: `자동 검증에서 문제 ${issues.length}건을 발견해 에이전트에게 수정을 요청합니다.`, errors: issues }]);
          message = `생성한 니모닉을 검사한 결과 다음 문제가 있습니다. 문제를 고친 전체 결과를 다시 출력하세요.\n${issues.map((x) => '- ' + x).join('\n')}`;
          if (conn === 'cli' && !session) message = buildUserMessage(text, ctx) + '\n\n' + message;
          continue;
        }
        applyResult(result, rungs);
        const meta = conn === 'api' ? '' : `\n\n— ${CONN_LABEL[conn]} · ${Math.round((Date.now() - t0) / 1000)}초${cost ? ` · $${cost.toFixed(3)}` : ''}`;
        setMessages((m) => [...m, { id: uid('m'), role: 'agent', text: result.reply + meta, notes: result.notes, errors: issues }]);
        break;
      }
      setApiHistory(history.slice(-24));
      setCliSession(session);
    } catch (e) {
      setMessages((m) => [...m, { id: uid('m'), role: 'system', text: describeApiError(e) }]);
    } finally {
      window.clearInterval(tick);
      setBusy(false); abortRef.current = null;
    }
  };

  const checkBridge = async () => {
    setHealth({ state: 'checking' });
    try {
      const info = await fetchBridgeHealth(bridgeUrl, 90000);
      setHealth({ state: 'ok', info }); setBridgeSt({ state: 'running', info });
    } catch (e: any) {
      setHealth({ state: 'fail', error: e?.name === 'TimeoutError' ? '응답 시간 초과' : `연결 실패: ${bridgeUrl} 에서 브리지가 실행 중이 아닙니다` });
      setBridgeSt({ state: 'missing' });
    }
  };
  useEffect(() => { if (showSettings && (conn === 'cli' || conn === 'bridge-api') && health.state === 'idle') checkBridge(); }, [showSettings, conn]); // eslint-disable-line

  // ───────── 로컬 브리지 자동 감지 ─────────
  //   사이트를 열면 브리지를 찾고, 있으면 (API 키가 없을 때) Claude CLI 로 자동 연결한다.
  //   없으면 설치(다운로드) / 실행(ladderagent:// 링크) 배너를 보여 주고, 연결될 때까지 확인한다.
  const connRef = useRef({ conn, apiKey }); connRef.current = { conn, apiKey };
  const bridgeInfoRef = useRef<BridgeHealth | undefined>(undefined); bridgeInfoRef.current = bridgeSt.info;
  const probeBridge = useCallback(async (autoSwitch: boolean): Promise<boolean> => {
    try {
      const info = await fetchBridgeHealth(bridgeUrl, 4000);
      setBridgeSt({ state: 'running', info }); setHealth({ state: 'ok', info }); bridgeInfoRef.current = info;
      save(LS_BRIDGE_INSTALLED, '1');
      const { conn: c, apiKey: k } = connRef.current;
      if (autoSwitch && (c === 'offline' || (c === 'api' && !k))) {
        const next: Connection | null = info.cli.available ? 'cli' : info.api.configured ? 'bridge-api' : null;
        if (next) { setConn(next); save(LS_CONN, next); setToast(`로컬 브리지 연결됨 → ${CONN_LABEL[next]} 사용`); }
      }
      return true;
    } catch {
      setBridgeSt((s) => (s.state === 'running' ? { state: 'missing' } : { ...s, state: 'missing' }));
      return false;
    }
  }, [bridgeUrl]);
  useEffect(() => { probeBridge(true); }, [probeBridge]);
  useEffect(() => {
    if (!bridgeWait) return;
    const t0 = Date.now();
    const id = window.setInterval(async () => {
      // 설치 대기 중에는 구버전이 아직 응답해도 새 버전으로 바뀔 때까지 기다린다
      if ((await probeBridge(true)) && (bridgeWait !== 'install' || !latestRef.current || !verLess(bridgeInfoRef.current?.version, latestRef.current))) setBridgeWait('');
      else if (Date.now() - t0 > 300000) setBridgeWait('');
    }, 2000);
    return () => window.clearInterval(id);
  }, [bridgeWait, probeBridge]);
  useEffect(() => {
    const onFocus = () => { if (bridgeSt.state !== 'running') probeBridge(true); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [bridgeSt.state, probeBridge]);
  // ───────── 브리지 자동 업데이트 ─────────
  //   1.6.0 이상: 브리지에 /update 를 요청하면 스스로 새 exe 를 받아 교체한다.
  //   그 이전 버전: 자동 업데이트 기능이 없으므로 새 설치 파일을 한 번 받아 실행하도록 안내한다.
  useEffect(() => {
    fetch('./download/version.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then((m) => { if (m?.version) setLatestBridge(m.version); }).catch(() => {});
  }, []);
  const bridgeOutdated = bridgeSt.state === 'running' && !!latestBridge && verLess(bridgeSt.info?.version, latestBridge);
  const canSelfUpdate = !!bridgeSt.info?.update?.enabled;
  useEffect(() => {
    if (!bridgeOutdated || !canSelfUpdate || bridgeUpdating) return;
    const from = bridgeSt.info?.version, to = latestBridge, base = bridgeUrl.replace(/\/$/, '');
    setBridgeUpdating(`브리지 업데이트 중 v${from} → v${to}…`);
    let stop = false;
    (async () => {
      try { await fetch(base + '/update', { method: 'POST' }); } catch { /* */ }
      const t0 = Date.now();
      while (!stop && Date.now() - t0 < 300000) {
        await new Promise((r) => setTimeout(r, 3000));
        try {
          const info = await fetchBridgeHealth(bridgeUrl, 3000);
          if (!verLess(info.version, to)) { setBridgeSt({ state: 'running', info }); setHealth({ state: 'ok', info }); setToast(`브리지를 v${info.version} 로 업데이트했습니다`); break; }
          const u = info.update;
          if (u?.error) { setToast('브리지 업데이트 실패: ' + u.error); break; }
          if (u?.total) setBridgeUpdating(`브리지 업데이트 중 v${from} → v${to} — ${u.phase} ${Math.round((u.received / u.total) * 100)}%`);
        } catch { /* 교체 중에는 잠시 응답이 없다 */ }
      }
      if (!stop) setBridgeUpdating('');
    })();
    return () => { stop = true; setBridgeUpdating(''); };
  }, [bridgeOutdated, canSelfUpdate]); // eslint-disable-line

  /** GX Works2 프로젝트(.gxw) — 브리지가 GXWorks Agent 로 템플릿에 프로그램·코멘트를 써 넣는다.
   *  download: 브라우저로 내려받기 · open: 문서\LadderAgent 에 저장하고 GX Works2 로 열기 */
  const exportGxw = async (mode: 'download' | 'open' = 'download') => {
    const need = mode === 'open' ? '1.5.0' : '1.4.0';
    const what = mode === 'open' ? 'GX Works2 에서 열기' : '.gxw 내보내기';
    if (gxBusy) return;
    const base = bridgeUrl.replace(/\/$/, '');
    let info: BridgeHealth;
    try { info = await fetchBridgeHealth(bridgeUrl, 4000); } catch {
      alert('GX Works2 프로젝트(.gxw)는 로컬 브리지가 만듭니다. 브리지를 설치하거나 실행한 뒤 다시 시도하세요.'); return;
    }
    if (!info.gxworks || verLess(info.version, need)) {
      if (confirm(`설치된 브리지(v${info.version || '?'})는 ${what}를 지원하지 않습니다. 새 브리지(${need} 이상)를 내려받을까요? 받은 파일을 실행하면 기존 브리지를 자동으로 교체합니다.`)) window.location.href = DL_EXE;
      return;
    }
    // 1.7.0 이상은 템플릿이 없는 기종도 브리지가 처리한다 (같은 계열 템플릿 또는 GX Works2 새 프로젝트)
    const exact = info.gxworks.cpus.some((c) => project.cpu.toUpperCase().startsWith(c.split('/')[0]));
    if (!exact && verLess(info.version, '1.7.0')) {
      alert(`설치된 브리지(v${info.version})는 ${project.cpu} 용 .gxw 를 만들 수 없습니다 (템플릿: ${info.gxworks.cpus.join(', ')}). 브리지가 자동 업데이트되면 다시 시도하세요.`); return;
    }
    try {
      if (!info.gxworks.installed) {
        if (!confirm('.gxw 를 만들려면 GXWorks Agent(Arienax, AGPL-3.0)를 한 번 내려받아야 합니다.\n\n· 크기: 약 371MB (GitHub 공식 릴리스)\n· 설치 위치: %LOCALAPPDATA%\\LadderAgent\\gxworks-agent\n\n지금 내려받을까요?')) return;
        setGxBusy('GXWorks Agent 내려받는 중…');
        await fetch(base + '/gxworks/install', { method: 'POST' });
        for (;;) {
          await new Promise((r) => setTimeout(r, 1000));
          const st = await (await fetch(base + '/gxworks/status')).json();
          if (st.error) throw new Error('GXWorks Agent 설치 실패: ' + st.error);
          if (st.installed && !st.installing) break;
          setGxBusy(st.total ? `GXWorks Agent ${st.phase} ${Math.round((st.received / st.total) * 100)}% (${Math.round(st.received / 1048576)}/${Math.round(st.total / 1048576)}MB)` : `GXWorks Agent ${st.phase || '준비 중'}…`);
        }
      }
      const slow = !exact && info.gxworks.gxworks2 ? ' — 처음 쓰는 기종은 GX Works2 로 새 프로젝트를 만드느라 1~2분 걸릴 수 있습니다' : ' (20초 정도)';
      setGxBusy((mode === 'open' ? 'GX Works2 프로젝트를 만들어 여는 중…' : 'GX Works2 프로젝트 만드는 중…') + slow);
      const comments: Record<string, string> = {};
      for (const e of project.io) if (e.name || e.comment) comments[e.addr] = e.name || e.comment;
      const r = await fetch(base + (mode === 'open' ? '/gxworks/open' : '/gxworks/export'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ il, comments, cpu: project.cpu, name: project.name }) });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error || `브리지 오류 (${r.status})`);
      // 같은 계열 템플릿으로 만든 경우: GX Works2 에서 PLC 타입을 바꾸도록 안내
      const typeNote = j.source === 'family' && j.requested
        ? `${j.requested} 용 빈 프로젝트가 없어 같은 계열(${j.family}) ${j.cpu} 프로젝트로 만들었습니다.\nGX Works2 에서 [프로젝트] → [PLC 타입 변경] → ${j.requested} 를 선택하면 프로그램과 코멘트가 그대로 옮겨집니다.` + (j.genError ? `\n\n(GX Works2 새 프로젝트 생성 실패: ${j.genError})` : '')
        : '';
      if (mode === 'open') {
        if (j.opened === 'explorer') alert(`이 PC 에서 GX Works2 를 찾지 못해 파일 위치를 열었습니다.\n\n${j.path}\n\nGX Works2 가 설치되어 있다면 이 파일을 직접 열거나, 브리지 환경 변수 GXWORKS2_EXE 에 GD2.exe 경로를 지정하세요.` + (typeNote ? '\n\n' + typeNote : ''));
        else { setToast(`GX Works2 로 여는 중 — ${j.path}`); if (typeNote) alert(typeNote); }
        return;
      }
      const bin = Uint8Array.from(atob(j.gxw), (c) => c.charCodeAt(0));
      download(`${project.name || 'ladder'}.gxw`, bin, 'application/octet-stream');
      const compiled = j.native?.gx_compile && j.native.gx_compile !== 'not_run';
      setToast(`${project.name}.gxw 저장 — ${j.cpu}, ${j.steps ?? '?'}스텝, 코멘트 ${j.comments}개${compiled ? '' : ' (GX Works2 컴파일 확인 안 함)'}`);
      if (typeNote) alert(typeNote);
    } catch (e: any) {
      alert(what + ' 실패: ' + (e?.message || e));
    } finally { setGxBusy(''); }
  };

  const launchBridge = () => { setBridgeWait('launch'); window.location.href = 'ladderagent://start'; };
  const stopBridge = async () => {
    try { await fetch(bridgeUrl.replace(/\/$/, '') + '/shutdown', { method: 'POST' }); } catch { /* */ }
    setBridgeSt({ state: 'missing' }); setHealth({ state: 'idle' }); setToast('브리지를 종료했습니다');
  };
  const uninstallBridge = () => {
    if (!confirm('이 PC 에서 LadderAgent 브리지를 제거할까요? (자동 실행·링크 등록 해제, 실행 파일 삭제)')) return;
    window.location.href = 'ladderagent://uninstall';
    try { localStorage.removeItem(LS_BRIDGE_INSTALLED); } catch { /* */ }
    setBridgeSt({ state: 'missing' }); setHealth({ state: 'idle' });
  };
  const usesBridge = conn === 'cli' || conn === 'bridge-api' || conn === 'offline' || (conn === 'api' && !apiKey);
  const bridgeInstalled = (() => { try { return !!localStorage.getItem(LS_BRIDGE_INSTALLED); } catch { return false; } })();
  const banner = bannerHidden || !usesBridge ? null
    : bridgeWait ? (
      <div className="bridge-banner wait">
        <span className="spinner" /> 브리지 연결을 기다리는 중…
        {bridgeWait === 'install' && <small>다운로드한 <b>LadderAgentBridge.exe</b> 를 실행하세요. "Windows의 PC 보호" 창이 뜨면 <b>추가 정보 → 실행</b>을 누릅니다.</small>}
        {bridgeWait === 'launch' && <small>브라우저가 "LadderAgent Bridge 열기"를 물으면 허용하세요. (항상 허용을 체크하면 다음부터 묻지 않습니다)</small>}
        <button className="link" onClick={() => setBridgeWait('')}>취소</button>
      </div>
    )
    : bridgeOutdated && !canSelfUpdate ? (
      <div className="bridge-banner">
        <b>새 브리지 v{latestBridge} 가 있습니다 (현재 v{bridgeSt.info?.version || '?'}).</b>
        <small>이번 한 번만 새 설치 파일을 받아 실행하면 기존 브리지를 교체하고, 이후로는 브리지가 스스로 업데이트합니다.</small>
        <div className="row">
          <a className="btn primary" href={DL_EXE} download onClick={() => setBridgeWait('install')}>⬇ 브리지 업데이트 (Windows)</a>
          <button className="link" onClick={() => setBannerHidden(true)}>닫기</button>
        </div>
      </div>
    )
    : bridgeSt.state === 'missing' ? (
      <div className="bridge-banner">
        <b>Claude CLI 로 래더를 만들려면 이 PC 에 LadderAgent 브리지가 필요합니다.</b>
        <small>{bridgeInstalled ? '브리지가 실행 중이 아닙니다.' : '한 번 설치하면 Windows 를 켤 때 자동으로 실행되고, 사이트를 열면 바로 연결됩니다.'} Claude Code 가 설치·로그인되어 있어야 합니다.</small>
        <div className="row">
          {bridgeInstalled && <button className="primary" onClick={launchBridge}>▶ 브리지 실행</button>}
          {IS_WINDOWS
            ? <a className={'btn' + (bridgeInstalled ? '' : ' primary')} href={DL_EXE} download onClick={() => setBridgeWait('install')}>⬇ {bridgeInstalled ? '다시 설치' : '브리지 설치'} (Windows)</a>
            : <a className="btn primary" href={DL_CJS} download onClick={() => setBridgeWait('install')}>⬇ 브리지 받기 (Node.js 필요)</a>}
          <button className="link" onClick={() => setBannerHidden(true)}>닫기</button>
        </div>
        {!IS_WINDOWS && <small>받은 뒤 터미널에서 <code>node ladderagent-bridge.cjs</code> 를 실행하세요.</small>}
      </div>
    )
    : bridgeSt.state === 'running' && bridgeSt.info && !bridgeSt.info.cli.available && conn === 'cli' ? (
      <div className="bridge-banner">
        <b>브리지는 실행 중이지만 이 PC 에서 Claude Code CLI 를 찾지 못했습니다.</b>
        <small>PowerShell 에서 <code>irm https://claude.ai/install.ps1 | iex</code> 로 설치한 뒤 <code>claude</code> 를 실행해 로그인하세요.</small>
        <div className="row"><button onClick={() => probeBridge(true)}>다시 확인</button><button className="link" onClick={() => setBannerHidden(true)}>닫기</button></div>
      </div>
    ) : null;

  // ───────── 시뮬레이션 ─────────
  useEffect(() => { simRef.current.rungs = project.rungs; }, [project.rungs]);
  useEffect(() => { simRef.current.fx = isFx(project.cpu); }, [project.cpu]);

  useEffect(() => {
    if (!running || engine !== 'builtin') return;
    const sim = simRef.current;
    let last = performance.now();
    const scanT = window.setInterval(() => {
      const now = performance.now(); let dt = now - last; last = now;
      dt = Math.min(dt, 200);
      while (dt > 0) { sim.scan(Math.min(dt, 10)); dt -= 10; }
    }, 10);
    const uiT = window.setInterval(() => setMonitor(sim.snapshot()), 80);
    return () => { window.clearInterval(scanT); window.clearInterval(uiT); };
  }, [running, engine]);

  const setInput = (addr: string, v: boolean) => {
    setInputs((s) => ({ ...s, [addr]: v }));
    simRef.current.inputs.set(addr, v);
    if (engine === 'samplc' && running) bridgeRef.current.setInputs({ [addr]: v }).catch(() => {});
  };

  const bridge = bridgeRef.current;
  useEffect(() => {
    bridge.onReady = () => { setSamplcReady(true); bridge.getConfig().then((c) => setSamplcInfo(`${c.cpuName} · ${c.slots.map((s) => s.type).join(', ')}`)).catch(() => {}); };
    bridge.onState = (s: SamPLCState) => setMonitor({ ...s.x, ...s.y, ...Object.fromEntries(Object.entries(inputs)) });
    bridge.onEvent = (ev) => { if (ev === 'stop') setRunning(false); };
  });

  const sendToSamPLC = async () => {
    if (!bridge.ready) { setToast('SamPLC 가 아직 준비되지 않았습니다'); return false; }
    const want = samplcPlc(project.cpu);
    const cur = await bridge.getConfig().catch(() => null);
    if (!cur || cur.cpu !== want.cpu) await bridge.request('setConfig', { plc: want }).catch(() => {});
    await bridge.loadIL(il, project.name || 'LadderAgent');
    const c = cur && cur.cpu === want.cpu ? cur : await bridge.getConfig().catch(() => null);
    if (c) setSamplcInfo(`${c.cpuName} · ${c.slots.map((s) => s.type).join(', ')}`);
    return true;
  };

  const run = async () => {
    if (!project.rungs.length) { setToast('실행할 회로가 없습니다'); return; }
    if (engine === 'builtin') {
      simRef.current.reset();
      for (const [k, v] of Object.entries(inputs)) simRef.current.inputs.set(k, v);
      setRunning(true);
    } else {
      try {
        setToast('SamPLC 로 래더를 전송하는 중…');
        if (!(await sendToSamPLC())) return;
        await bridge.clearInputs(); await bridge.reset();
        if (Object.keys(inputs).length) await bridge.setInputs(inputs);
        await bridge.run(); await bridge.subscribe(100);
        setRunning(true); setToast('SamPLC 에서 실행 중');
      } catch (e: any) { setToast('SamPLC 오류: ' + e.message); }
    }
  };
  const stop = () => {
    setRunning(false);
    if (engine === 'samplc') bridge.stop().catch(() => {});
  };
  const reset = () => {
    setInputs({}); simRef.current.reset(); simRef.current.inputs.clear(); setMonitor(null); setResetKey((k) => k + 1);
    if (engine === 'samplc') { bridge.clearInputs().catch(() => {}); bridge.reset().catch(() => {}); }
  };
  // ───────── SamPLC 자동 적용: 래더가 바뀌면 (생성·편집) 잠시 뒤 SamPLC 래더에도 반영 ─────────
  const syncBusy = useRef(false);
  useEffect(() => {
    if (!autoSync || !samplcReady || !project.rungs.length) return;
    setSyncState('pending');
    const t = window.setTimeout(async () => {
      if (syncBusy.current) return;
      syncBusy.current = true; setSyncState('syncing');
      try {
        if (await sendToSamPLC()) {
          // SamPLC 에서 실행 중이었다면 새 래더로 다시 실행하고 현재 입력을 유지
          if (engine === 'samplc' && running) { await bridge.run(); if (Object.keys(inputs).length) await bridge.setInputs(inputs); }
          setSyncState('done');
        }
      } catch { setSyncState('error'); } finally { syncBusy.current = false; }
    }, 700);
    return () => window.clearTimeout(t);
  }, [il, project.cpu, samplcReady, autoSync]); // eslint-disable-line react-hooks/exhaustive-deps

  // 기구 정보가 없는 예전 프로젝트는 I/O 이름으로 패널을 자동 구성
  useEffect(() => { if (project.devices === undefined && project.io.length) setProject((p) => ({ ...p, devices: autoDevices(p.io) })); }, [project.devices, project.io]);

  const switchEngine = (e: 'builtin' | 'samplc') => { if (running) stop(); setMonitor(null); setEngine(e); };

  // ───────── 파일 ─────────
  const fileRef = useRef<HTMLInputElement>(null);
  const openFile = (f: File) => {
    const rd = new FileReader();
    rd.onload = () => {
      const text = String(rd.result);
      try {
        if (/\.json$/i.test(f.name)) {
          const p = JSON.parse(text) as Project;
          if (!Array.isArray(p.rungs)) throw new Error('형식 오류');
          commit({ ...emptyProject(), ...p, cpu: normalizeCpu(p.cpu) }, '파일 열기');
        } else {
          const { rungs, errors } = parseIL(text);
          if (errors.length) setToast(`니모닉 오류 ${errors.length}건: ${errors[0].line}행 ${errors[0].message}`);
          commit({ ...project, rungs }, '니모닉 불러오기');
        }
      } catch (e: any) { setToast('열기 실패: ' + e.message); }
    };
    rd.readAsText(f);
  };

  const frameSrc = useMemo(() => samplcEmbedUrl(samplcUrl), [samplcUrl]);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand"><span className="logo">⏚</span> LadderAgent <small>MELSEC 래더 생성 에이전트</small></div>
        <input className="pname" value={project.name} onChange={(e) => setProject({ ...project, name: e.target.value })} title="프로그램 이름" />
        <div className="tb-group">
          <button onClick={() => { if (confirm('새 프로젝트를 만들까요? (현재 내용은 실행 취소로 되돌릴 수 있습니다)')) { commit(emptyProject(), '새 프로젝트'); setMessages([]); setApiHistory([]); setCliSession(null); } }}>새로</button>
          <button onClick={() => fileRef.current?.click()}>열기</button>
          <input ref={fileRef} type="file" accept=".json,.txt,.il" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) openFile(f); e.target.value = ''; }} />
          <button onClick={() => download(`${project.name || 'ladder'}.ladder.json`, JSON.stringify(project, null, 2), 'application/json')}>저장</button>
          <button onClick={() => exportGxw('open')} disabled={!!gxBusy || !project.rungs.length} title="로컬 브리지가 .gxw 를 만들어 문서\LadderAgent 에 저장하고 GX Works2 로 엽니다">GX Works2에서 열기</button>
          <div className="dropdown">
            <button>내보내기 ▾</button>
            <div className="menu">
              <button onClick={() => exportGxw('download')} disabled={!!gxBusy} title="로컬 브리지 + GXWorks Agent 로 GX Works2 프로젝트 파일을 만듭니다">GX Works2 프로젝트 (.gxw)</button>
              <button onClick={() => download(`${project.name}.csv`, utf16(programToGxCsv(project)), 'text/csv')}>GX Works2 명령 리스트 CSV</button>
              <button onClick={() => download(`${project.name}_comment.csv`, utf16(commentsToGxCsv(project.io)), 'text/csv')}>GX Works2 디바이스 코멘트 CSV</button>
              <button onClick={() => download(`${project.name}.txt`, il)}>니모닉 텍스트 (.txt)</button>
              <button onClick={() => download(`${project.name}_io.csv`, '﻿주소,구분,이름,설명\r\n' + project.io.map((e) => [e.addr, e.type, e.name, e.comment].map((s) => `"${s.replace(/"/g, '""')}"`).join(',')).join('\r\n'), 'text/csv;charset=utf-8')}>I/O 할당표 CSV (엑셀)</button>
              <button onClick={() => { navigator.clipboard.writeText(il).then(() => setToast('니모닉을 복사했습니다')); }}>니모닉 클립보드 복사</button>
            </div>
          </div>
          <button onClick={doUndo} disabled={!undo.length} title="실행 취소 (Ctrl+Z)">↶</button>
          <button onClick={doRedo} disabled={!redo.length} title="다시 실행 (Ctrl+Y)">↷</button>
        </div>
        <div className="tb-group sim">
          <select value={engine} onChange={(e) => switchEngine(e.target.value as any)} title="시뮬레이터">
            <option value="builtin">내장 시뮬레이터</option>
            <option value="samplc">SamPLC 시뮬레이터</option>
          </select>
          {!running ? <button className="run" onClick={run}>▶ RUN</button> : <button className="stop" onClick={stop}>■ STOP</button>}
          <button onClick={reset} title="입력 해제 + 메모리 초기화">⟲ RESET</button>
          <span className={'led' + (running ? ' on' : '')} />
        </div>
      </header>

      <main className="cols">
        <ChatPanel banner={banner} messages={messages} busy={busy} progress={progress} connLabel={conn === 'api' && !apiKey ? '오프라인' : CONN_LABEL[conn]} online={conn !== 'offline' && !(conn === 'api' && !apiKey)}
          onSend={onSend} onCancel={() => abortRef.current?.abort()} onSettings={() => setShowSettings(true)}
          onClear={() => { setMessages([]); setApiHistory([]); setCliSession(null); }} />

        <section className="center">
          <div className="tabs">
            <button className={tab === 'ladder' ? 'on' : ''} onClick={() => setTab('ladder')}>래더</button>
            <button className={tab === 'il' ? 'on' : ''} onClick={() => setTab('il')}>니모닉</button>
            <button className={tab === 'samplc' ? 'on' : ''} onClick={() => setTab('samplc')} title={autoSync ? 'SamPLC 자동 적용 켜짐' : 'SamPLC 자동 적용 꺼짐'}>SamPLC {samplcReady ? '●' : '○'}{autoSync && samplcReady ? (syncState === 'syncing' || syncState === 'pending' ? ' ⟳' : syncState === 'done' ? ' ✓' : syncState === 'error' ? ' ⚠' : '') : ''}</button>
            <span className="spacer" />
            <span className="muted">{project.cpu} · {project.rungs.length}회로 · {steps}스텝{running ? ` · ${engine === 'builtin' ? '내장' : 'SamPLC'} 모니터 중` : ''}</span>
          </div>
          <div className="tab-body" hidden={tab !== 'ladder'}>
            <LadderEditor rungs={project.rungs} io={project.io} monitor={monitor} selection={selection} setSelection={setSelection}
              onChange={(rungs, label) => commit({ ...project, rungs }, label)} />
          </div>
          <div className="tab-body il-tab" hidden={tab !== 'il'}>
            <div className="il-bar">
              <span className="muted">GX Works2 니모닉 형식. 직접 수정 후 [래더로 변환]을 누르세요. "* 설명" 줄은 회로 설명이 됩니다.</span>
              <button onClick={() => { setIlText(il); setIlErr([]); }}>되돌리기</button>
              <button className="primary" onClick={() => { const { rungs, issues } = checkProgram(ilText, project.cpu); setIlErr(issues); if (!parseIL(ilText).errors.length) { commit({ ...project, rungs }, '니모닉 편집'); setToast('래더로 변환했습니다'); } }}>래더로 변환</button>
            </div>
            <textarea className="mono il-edit" spellCheck={false} value={ilText} onChange={(e) => setIlText(e.target.value)} />
            {ilErr.length > 0 && <pre className="err">{ilErr.join('\n')}</pre>}
          </div>
          <div className="tab-body samplc-tab" hidden={tab !== 'samplc'}>
            <div className="il-bar">
              <span className="muted">{samplcReady ? `연결됨 · ${samplcInfo}` : 'SamPLC 로딩 중… (브리지 응답 대기)'}</span>
              <label className="chk" title="래더가 생성·편집되면 SamPLC 래더에도 자동으로 적용"><input type="checkbox" checked={autoSync} onChange={(e) => { setAutoSync(e.target.checked); save(LS_AUTOSYNC, e.target.checked ? '1' : '0'); }} /> 자동 적용</label>
              <button onClick={async () => { try { if (await sendToSamPLC()) setToast('SamPLC 로 래더를 전송했습니다'); } catch (e: any) { setToast('전송 실패: ' + e.message); } }} disabled={!samplcReady}>래더 전송</button>
              <button onClick={() => { setSamplcReady(false); if (frameRef.current) { bridge.attach(frameRef.current); frameRef.current.src = frameSrc; } }}>다시 연결</button>
              <a href={samplcUrl} target="_blank" rel="noreferrer">새 창 ↗</a>
            </div>
            <iframe ref={frameRef} src={frameSrc} title="SamPLC" className="samplc-frame"
              onLoad={() => { if (frameRef.current && !bridge.ready) bridge.attach(frameRef.current); }} />
          </div>
          <DevicePanel devices={project.devices || []} io={project.io} monitor={monitor} running={running} setInput={setInput} resetKey={resetKey}
            onChange={(devices, label) => commit({ ...project, devices }, label)} />
        </section>

        <IOTable io={project.io} used={used} monitor={monitor} running={running} inputs={inputs} setInput={setInput}
          onChange={(io, label) => commit({ ...project, io }, label)} cpu={project.cpu} setCpu={(cpu) => commit({ ...project, cpu }, 'CPU 변경')} />
      </main>

      {showSettings && (
        <div className="modal-bg" onClick={() => setShowSettings(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>설정</h3>
            <label>Claude 연결 방식</label>
            <div className="conn-list">
              {([
                ['api', 'Claude API (브라우저)', 'API 키를 이 브라우저에 저장하고 Anthropic API 를 직접 호출합니다. 생성 중인 글자 수가 실시간으로 표시됩니다.'],
                ['cli', 'Claude CLI (로컬 브리지)', '이 PC 에 설치된 Claude Code CLI(claude -p)를 사용합니다. Claude 구독 로그인을 그대로 쓰며 API 키가 필요 없습니다.'],
                ['bridge-api', 'Claude API (로컬 브리지)', '브리지를 실행한 PC 의 ANTHROPIC_API_KEY 또는 ant 로그인으로 호출합니다. 브라우저에 키를 저장하지 않습니다.'],
                ['offline', '오프라인 (규칙 기반)', '네트워크 없이 자기유지·지연 타이머 같은 간단한 회로만 생성합니다.'],
              ] as [Connection, string, string][]).map(([k, t, d]) => (
                <label key={k} className={'conn' + (conn === k ? ' on' : '')}>
                  <input type="radio" name="conn" checked={conn === k} onChange={() => { setConn(k); save(LS_CONN, k); setHealth({ state: 'idle' }); }} />
                  <span><b>{t}</b><small>{d}</small></span>
                </label>
              ))}
            </div>
            {conn === 'api' && (<>
              <label>Claude API 키 <small className="muted">(이 브라우저에만 저장되며 Anthropic API 로만 전송됩니다)</small></label>
              <input type="password" value={apiKey} placeholder="sk-ant-..." onChange={(e) => { setApiKey(e.target.value.trim()); save(LS_KEY, e.target.value.trim()); }} />
              <p className="muted">키가 없으면 규칙 기반 생성기로 동작합니다. 모델: claude-opus-5-5</p>
            </>)}
            {(conn === 'cli' || conn === 'bridge-api') && (<>
              <label>로컬 브리지 주소</label>
              <div className="row">
                <input value={bridgeUrl} onChange={(e) => { setBridgeUrl(e.target.value.trim()); save(LS_BRIDGE, e.target.value.trim()); setHealth({ state: 'idle' }); }} />
                <button onClick={checkBridge}>연결 확인</button>
              </div>
              <div className={'health ' + health.state}>
                {health.state === 'checking' && <><span className="spinner" /> 브리지 확인 중…</>}
                {health.state === 'fail' && <>✕ {health.error}</>}
                {health.state === 'ok' && health.info && (<>
                  ✓ 브리지 연결됨{health.info.version ? ` v${health.info.version}` : ''}{health.info.installed ? ' (설치됨 · 자동 실행)' : ''} · 모델 {health.info.model}<br />
                  Claude CLI: {health.info.cli.available ? health.info.cli.version : '찾지 못함'}{conn === 'cli' && !health.info.cli.available && ' ⚠ claude 설치 또는 CLAUDE_BIN 지정 필요'}<br />
                  서버 API 자격 증명: {health.info.api.configured ? '있음' : '없음'}{conn === 'bridge-api' && !health.info.api.configured && ' ⚠ ANTHROPIC_API_KEY 설정 또는 ant auth login 필요'}
                </>)}
              </div>
              <div className="row wrap">
                {health.state === 'ok'
                  ? <><button onClick={stopBridge}>브리지 종료</button>{health.info?.installed && <button className="danger" onClick={uninstallBridge}>브리지 제거</button>}</>
                  : <>{bridgeInstalled && <button className="primary" onClick={() => { launchBridge(); setShowSettings(false); }}>▶ 브리지 실행</button>}
                      <a className="btn" href={IS_WINDOWS ? DL_EXE : DL_CJS} download onClick={() => { setBridgeWait('install'); setBannerHidden(false); setShowSettings(false); }}>⬇ 브리지 설치 파일 받기</a></>}
              </div>
              <p className="muted">설치 파일을 한 번 실행하면 Windows 시작 시 자동 실행됩니다. 개발 중에는 저장소 폴더에서 <code>npm run bridge</code> 로도 실행할 수 있습니다. CLI 로그인은 <code>claude</code> 실행 후 <code>/login</code>.</p>
            </>)}
            <label>SamPLC 시뮬레이터 주소</label>
            <input value={samplcUrl} onChange={(e) => { setSamplcUrl(e.target.value); save(LS_SAMPLC, e.target.value); }} />
            <div className="row-end">
              <button onClick={() => { setSamplcUrl(DEFAULT_SAMPLC_URL); save(LS_SAMPLC, DEFAULT_SAMPLC_URL); }}>기본값</button>
              <button className="primary" onClick={() => setShowSettings(false)}>닫기</button>
            </div>
          </div>
        </div>
      )}
      {toast && <div className="toast">{toast}</div>}
      {gxBusy && <div className="toast busy"><span className="spinner" /> {gxBusy}</div>}
      {bridgeUpdating && !gxBusy && <div className="toast busy"><span className="spinner" /> {bridgeUpdating}</div>}
    </div>
  );
}
