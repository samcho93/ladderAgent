import { ALL_CPUS, CPU_GROUPS } from '../ladder/cpus';
import { useMemo } from 'react';
import type { IOEntry, IOType } from '../ladder/model';
import type { Monitor } from './LadderEditor';

interface Props {
  io: IOEntry[];
  used: Set<string>;
  monitor: Monitor | null;
  running: boolean;
  inputs: Record<string, boolean>;
  setInput: (addr: string, v: boolean) => void;
  onChange: (io: IOEntry[], label: string) => void;
  cpu: string;
  setCpu: (cpu: string) => void;
}

const TYPE_LABEL: Record<IOType, string> = { IN: '입력', OUT: '출력', M: '내부', T: '타이머', C: '카운터', D: '데이터' };
const ORDER: IOType[] = ['IN', 'OUT', 'M', 'T', 'C', 'D'];
const typeOf = (addr: string): IOType => (/^X/i.test(addr) ? 'IN' : /^Y/i.test(addr) ? 'OUT' : /^T/i.test(addr) ? 'T' : /^C/i.test(addr) ? 'C' : /^[DWR]/i.test(addr) ? 'D' : 'M');

function addrKey(a: string) {
  const m = /^([A-Z]+)([0-9A-F]+)$/i.exec(a);
  if (!m) return [a, 0] as const;
  const hex = /^[XYBW]$/i.test(m[1]);
  return [m[1].toUpperCase(), parseInt(m[2], hex ? 16 : 10)] as const;
}

export default function IOTable({ io, used, monitor, running, inputs, setInput, onChange, cpu, setCpu }: Props) {
  const sorted = useMemo(() => [...io].sort((a, b) => {
    const t = ORDER.indexOf(a.type) - ORDER.indexOf(b.type); if (t) return t;
    const [pa, na] = addrKey(a.addr), [pb, nb] = addrKey(b.addr);
    return pa === pb ? na - nb : pa < pb ? -1 : 1;
  }), [io]);
  const listed = new Set(io.map((e) => e.addr.toUpperCase()));
  const missing = [...used].filter((d) => !listed.has(d) && !/^SM/.test(d)).sort();
  const unused = io.filter((e) => !used.has(e.addr.toUpperCase()));

  const edit = (addr: string, patch: Partial<IOEntry>) => onChange(io.map((e) => e.addr === addr ? { ...e, ...patch } : e), 'I/O 편집');

  return (
    <div className="io-panel">
      <div className="panel-head">
        <h2>I/O 할당표</h2>
        <select value={cpu} onChange={(e) => setCpu(e.target.value)} title="PLC 타입 (GX Works2: QCPU(Q모드) / LCPU / FXCPU)">
          {!ALL_CPUS.includes(cpu) && <option value={cpu}>{cpu} (GX Works2 목록 외)</option>}
          {CPU_GROUPS.map((g) => <optgroup key={g.label} label={g.label}>{g.types.map((c) => <option key={c} value={c}>{c}</option>)}</optgroup>)}
        </select>
      </div>
      <div className="io-scroll">
        <table className="io">
          <thead><tr><th>주소</th><th>구분</th><th>이름</th><th>설명</th><th>상태</th></tr></thead>
          <tbody>
            {sorted.map((e) => {
              const on = e.type === 'IN' ? !!inputs[e.addr] : !!(monitor && monitor[e.addr]);
              const val = monitor && (e.type === 'T' || e.type === 'C' || e.type === 'D') ? monitor['#' + e.addr] : undefined;
              return (
                <tr key={e.addr} className={'t-' + e.type + (used.has(e.addr.toUpperCase()) ? '' : ' unused')}>
                  <td className="mono addr">{e.addr}</td>
                  <td><span className={'tag tag-' + e.type}>{TYPE_LABEL[e.type]}</span></td>
                  <td><input value={e.name} onChange={(ev) => edit(e.addr, { name: ev.target.value })} /></td>
                  <td><input value={e.comment} onChange={(ev) => edit(e.addr, { comment: ev.target.value })} /></td>
                  <td className="state">
                    {e.type === 'IN' ? (
                      <span className="inbtns">
                        <button className={'sw' + (on ? ' on' : '')} title="토글 (유지형 스위치)" onClick={() => setInput(e.addr, !on)}>{on ? 'ON' : 'OFF'}</button>
                        <button className="pb" title="누르는 동안 ON (푸시버튼)" onPointerDown={() => setInput(e.addr, true)} onPointerUp={() => setInput(e.addr, false)} onPointerLeave={() => { if (inputs[e.addr]) setInput(e.addr, false); }}>PB</button>
                      </span>
                    ) : val !== undefined ? (
                      <span className="mono val">{String(val)}{monitor && (e.type === 'T' || e.type === 'C') && <i className={'lamp' + (monitor[e.addr] ? ' on' : '')} />}</span>
                    ) : (
                      <i className={'lamp' + (on ? ' on' : '') + (e.type === 'OUT' ? ' out' : '')} />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!io.length && <p className="muted pad">I/O 정보가 없습니다. 프롬프트에 "X0 시작 버튼, Y20 모터" 처럼 입력하세요.</p>}
      </div>
      {(missing.length > 0 || unused.length > 0) && (
        <div className="io-warn">
          {missing.length > 0 && <div>⚠ 표에 없는 디바이스: <b className="mono">{missing.join(', ')}</b> <button onClick={() => onChange([...io, ...missing.map((d) => ({ addr: d, type: typeOf(d), name: '', comment: '' }))], 'I/O 추가')}>표에 추가</button></div>}
          {unused.length > 0 && <div className="muted">미사용: {unused.map((e) => e.addr).join(', ')} <button onClick={() => onChange(io.filter((e) => used.has(e.addr.toUpperCase())), '미사용 삭제')}>정리</button></div>}
        </div>
      )}
      <div className="io-foot">
        <button onClick={() => {
          const a = prompt('추가할 디바이스 주소 (예: X3, Y24, M10, T1)');
          if (!a) return; const addr = a.trim().toUpperCase();
          if (listed.has(addr)) return;
          onChange([...io, { addr, type: typeOf(addr), name: '', comment: '' }], 'I/O 추가');
        }}>+ 디바이스</button>
        {io.length > 0 && <button onClick={() => { const a = prompt('삭제할 주소'); if (a) onChange(io.filter((e) => e.addr !== a.trim().toUpperCase()), 'I/O 삭제'); }}>− 삭제</button>}
        <span className="muted">{running ? '● 시뮬레이션 중: 입력을 클릭해 조작' : 'RUN 하면 입력을 조작할 수 있습니다'}</span>
      </div>
    </div>
  );
}
