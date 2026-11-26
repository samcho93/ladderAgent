import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ChatPanel, { type ChatMsg } from './components/ChatPanel';
import LadderEditor, { type Monitor, type Selection } from './components/LadderEditor';
import IOTable from './components/IOTable';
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
const CONN_LABEL: Record<Connection, string> = { api: 'Claude API', cli: 'Claude CLI', 'bridge-api': 'API(브리지)', offline: '오프라인' };

const emptyProject = (): Project => ({ name: 'MAIN', cpu: 'Q03UDVCPU', io: [], rungs: [] });
const load = <T,>(k: string, d: T): T => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } };
const save = (k: string, v: unknown) => { try { localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v)); } catch { /* 저장 불가 */ } };

function download(name: string, data: BlobPart, type = 'text/plain;charset=utf-8') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function utf16(text: string): Uint8Array<ArrayBuffer> {
  const buf = new Uint8Array(2 + text.length * 2); buf[0] = 0xff; buf[1] = 0xfe;
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); buf[2 + i * 2] = c & 0xff; buf[3 + i * 2] = c >> 8; }
  return buf;
}

/** 생성된 프로그램 정적 검사: 파싱 오류, 이중 코일, 잘못된 디바이스 */
function checkProgram(il: string): { rungs: Rung[]; issues: string[] } {
  const { rungs, errors } = parseIL(il);
  const issues = errors.map((e) => `${e.line}행: ${e.message}`);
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
  if (c.startsWith('FX3U')) return { cpu: 'FX3U32', slots: [] };
  const key = c.startsWith('Q06') ? 'Q06UDV' : c.startsWith('L02') ? 'L02S' : c.startsWith('R04') ? 'R04' : 'Q03UDV';
  return { cpu: key, base: 'Q38B', power: 'Q61P', slots: [{ module: 'QX41' }, { module: 'QY41P' }, { module: 'none' }, { module: 'none' }] };
}

export default function App() {
  const [project, setProject] = useState<Project>(() => load(LS_PROJECT, emptyProject()));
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
  const [samplcInfo, setSamplcInfo] = useState('');
  const [toast, setToast] = useState('');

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
    commit({ ...project, cpu: r.cpu || project.cpu, io, rungs }, '에이전트 생성');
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
      const { rungs, issues } = checkProgram(r.program_il);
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
        const { rungs, issues } = checkProgram(result.program_il);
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
      const { bridgeHealth } = await import('./agent/claude');
      const info = await bridgeHealth(bridgeUrl, AbortSignal.timeout(90000));
      setHealth({ state: 'ok', info });
    } catch (e: any) {
      setHealth({ state: 'fail', error: e?.name === 'TimeoutError' ? '응답 시간 초과' : `연결 실패: ${bridgeUrl} 에서 브리지가 실행 중인지 확인하세요 (npm run bridge)` });
    }
  };
  useEffect(() => { if (showSettings && (conn === 'cli' || conn === 'bridge-api') && health.state === 'idle') checkBridge(); }, [showSettings, conn]); // eslint-disable-line

  // ───────── 시뮬레이션 ─────────
  useEffect(() => { simRef.current.rungs = project.rungs; }, [project.rungs]);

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
    setInputs({}); simRef.current.reset(); simRef.current.inputs.clear(); setMonitor(null);
    if (engine === 'samplc') { bridge.clearInputs().catch(() => {}); bridge.reset().catch(() => {}); }
  };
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
          commit({ ...emptyProject(), ...p }, '파일 열기');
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
          <div className="dropdown">
            <button>내보내기 ▾</button>
            <div className="menu">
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
        <ChatPanel messages={messages} busy={busy} progress={progress} connLabel={conn === 'api' && !apiKey ? '오프라인' : CONN_LABEL[conn]} online={conn !== 'offline' && !(conn === 'api' && !apiKey)}
          onSend={onSend} onCancel={() => abortRef.current?.abort()} onSettings={() => setShowSettings(true)}
          onClear={() => { setMessages([]); setApiHistory([]); setCliSession(null); }} />

        <section className="center">
          <div className="tabs">
            <button className={tab === 'ladder' ? 'on' : ''} onClick={() => setTab('ladder')}>래더</button>
            <button className={tab === 'il' ? 'on' : ''} onClick={() => setTab('il')}>니모닉</button>
            <button className={tab === 'samplc' ? 'on' : ''} onClick={() => setTab('samplc')}>SamPLC {samplcReady ? '●' : '○'}</button>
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
              <button className="primary" onClick={() => { const { rungs, issues } = checkProgram(ilText); setIlErr(issues); if (!parseIL(ilText).errors.length) { commit({ ...project, rungs }, '니모닉 편집'); setToast('래더로 변환했습니다'); } }}>래더로 변환</button>
            </div>
            <textarea className="mono il-edit" spellCheck={false} value={ilText} onChange={(e) => setIlText(e.target.value)} />
            {ilErr.length > 0 && <pre className="err">{ilErr.join('\n')}</pre>}
          </div>
          <div className="tab-body samplc-tab" hidden={tab !== 'samplc'}>
            <div className="il-bar">
              <span className="muted">{samplcReady ? `연결됨 · ${samplcInfo}` : 'SamPLC 로딩 중… (브리지 응답 대기)'}</span>
              <button onClick={async () => { try { if (await sendToSamPLC()) setToast('SamPLC 로 래더를 전송했습니다'); } catch (e: any) { setToast('전송 실패: ' + e.message); } }} disabled={!samplcReady}>래더 전송</button>
              <button onClick={() => { setSamplcReady(false); if (frameRef.current) { bridge.attach(frameRef.current); frameRef.current.src = frameSrc; } }}>다시 연결</button>
              <a href={samplcUrl} target="_blank" rel="noreferrer">새 창 ↗</a>
            </div>
            <iframe ref={frameRef} src={frameSrc} title="SamPLC" className="samplc-frame"
              onLoad={() => { if (frameRef.current && !bridge.ready) bridge.attach(frameRef.current); }} />
          </div>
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
                  ✓ 브리지 연결됨 · 모델 {health.info.model}<br />
                  Claude CLI: {health.info.cli.available ? health.info.cli.version : '찾지 못함'}{conn === 'cli' && !health.info.cli.available && ' ⚠ claude 설치 또는 CLAUDE_BIN 지정 필요'}<br />
                  서버 API 자격 증명: {health.info.api.configured ? '있음' : '없음'}{conn === 'bridge-api' && !health.info.api.configured && ' ⚠ ANTHROPIC_API_KEY 설정 또는 ant auth login 필요'}
                </>)}
              </div>
              <p className="muted">브리지 실행: 이 저장소 폴더에서 <code>npm run bridge</code> · CLI 로그인은 <code>claude</code> 실행 후 <code>/login</code></p>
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
    </div>
  );
}
