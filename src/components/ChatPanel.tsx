import { useEffect, useRef, useState, type ReactNode } from 'react';

export interface ChatMsg { id: string; role: 'user' | 'agent' | 'system'; text: string; notes?: string[]; errors?: string[]; pending?: boolean }

const EXAMPLES = [
  `[입력] X0 시작 PB, X1 정지 PB
[출력] Y20 컨베이어 모터, Y21 운전 램프
시작 버튼을 누르면 모터가 자기유지로 돌고 운전 램프가 켜진다. 정지 버튼을 누르면 모두 정지.`,
  `[입력] X0 정회전 PB, X1 역회전 PB, X2 정지 PB, X3 과부하(THR)
[출력] Y20 정회전 MC, Y21 역회전 MC, Y22 고장 램프
모터 정역 운전 회로. 정회전과 역회전은 서로 인터록. 과부하가 들어오면 정지하고 고장 램프 점멸(1초 주기).`,
  `[입력] X0 시작, X1 정지, X2 실린더A 전진 끝(LS), X3 실린더A 후진 끝(LS)
[출력] Y20 실린더A 전진 솔레노이드
시작을 누르면 실린더 A가 전진 → 전진 끝에서 2초 대기 → 후진. 이 동작을 5회 반복 후 정지. 정지 버튼은 언제든 사이클 종료.`,
  `신호등 제어: X0 시작/X1 정지. Y20 적색 5초 → Y21 녹색 4초 → Y22 황색 2초 순서로 반복.`,
];

interface Props {
  messages: ChatMsg[];
  busy: boolean;
  progress: string;
  connLabel: string;
  online: boolean;
  onSend: (text: string) => void;
  onCancel: () => void;
  onSettings: () => void;
  onClear: () => void;
  banner?: ReactNode;
}

export default function ChatPanel({ banner, messages, busy, progress, connLabel, online, onSend, onCancel, onSettings, onClear }: Props) {
  const [text, setText] = useState('');
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages.length, busy]);
  const send = () => { const t = text.trim(); if (!t || busy) return; onSend(t); setText(''); };

  return (
    <div className="chat-panel">
      <div className="panel-head">
        <h2>프롬프트</h2>
        <button className={'badge' + (online ? ' ok' : '')} title="연결 방식 (설정에서 변경)" onClick={onSettings}>{connLabel}</button>
        <button className="icon" title="대화 지우기" onClick={onClear}>🗑</button>
        <button className="icon" title="설정" onClick={onSettings}>⚙</button>
      </div>
      {banner}
      <div className="chat-scroll">
        {messages.length === 0 && (
          <div className="welcome">
            <p><b>입출력 정보</b>와 <b>동작</b>을 설명하면 MELSEC 래더 프로그램을 만들어 드립니다. 만든 뒤에는 "정지 시 3초 후 램프 소등 추가" 처럼 이어서 수정할 수 있습니다.</p>
            <p className="muted">예시를 눌러 시작해 보세요.</p>
            {EXAMPLES.map((e, i) => <button key={i} className="example" onClick={() => setText(e)}>{e.split('\n').slice(-1)[0].slice(0, 60)}…</button>)}
          </div>
        )}
        {messages.map((m) => (
          <div key={m.id} className={'msg ' + m.role}>
            <div className="bubble">
              {m.text}
              {m.notes && m.notes.length > 0 && <ul className="notes">{m.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
              {m.errors && m.errors.length > 0 && <ul className="errs">{m.errors.map((n, i) => <li key={i}>{n}</li>)}</ul>}
            </div>
          </div>
        ))}
        {busy && <div className="msg agent"><div className="bubble pending"><span className="spinner" /> 래더를 설계하는 중… {progress && <span className="muted">({progress})</span>} <button className="link" onClick={onCancel}>취소</button></div></div>}
        <div ref={endRef} />
      </div>
      <div className="chat-input">
        <textarea value={text} placeholder={'예) X0 시작 PB, X1 정지 PB, Y20 모터\n시작을 누르면 모터 운전, 정지를 누르면 정지 (Ctrl+Enter 전송)'} rows={5}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } }} />
        <button className="primary" disabled={busy || !text.trim()} onClick={send}>래더 생성 ▶</button>
      </div>
    </div>
  );
}
