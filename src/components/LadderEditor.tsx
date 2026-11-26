import { useMemo, useState, useEffect } from 'react';
import type { Rung, Leaf, IOEntry, ContactKind, Node } from '../ladder/model';
import { leaf as mkLeaf, series, parallel, mapLeaf, findLeaf, parseCoil, rungToIL, parseIL, uid, contactText, validDevice } from '../ladder/model';
import { layoutRung, requiredCoilCol } from '../ladder/layout';

export type Monitor = Record<string, boolean | number>;
export type Selection = { rung: string; leaf?: string; branch?: string } | null;

const CW = 84, CH = 58, PAD = 26;

interface Props {
  rungs: Rung[];
  io: IOEntry[];
  monitor: Monitor | null;
  onChange: (rungs: Rung[], label: string) => void;
  selection: Selection;
  setSelection: (s: Selection) => void;
}

function bitOn(m: Monitor | null, dev: string) { return !!(m && m[dev]); }

function contactOn(l: Leaf, m: Monitor | null): boolean {
  if (!m) return false;
  if (l.kind === 'NO' || l.kind === 'P') return bitOn(m, l.dev);
  if (l.kind === 'NC' || l.kind === 'F') return !bitOn(m, l.dev);
  return false;
}

function ContactShape({ l }: { l: Leaf }) {
  const cx = CW / 2, cy = CH / 2;
  if (l.kind === 'CMP') {
    const t = `${l.cmp} ${l.a} ${l.b}`;
    return (<g><line x1={0} y1={cy} x2={4} y2={cy} />
      <path d={`M11 ${cy - 12} L4 ${cy - 12} L4 ${cy + 12} L11 ${cy + 12} M${CW - 11} ${cy - 12} L${CW - 4} ${cy - 12} L${CW - 4} ${cy + 12} L${CW - 11} ${cy + 12}`} className="thick" fill="none" />
      <line x1={CW - 4} y1={cy} x2={CW} y2={cy} />
      <text x={cx} y={cy + 4} className="fn"><title>{t}</title>{t.length > 13 ? t.slice(0, 12) + '…' : t}</text></g>);
  }
  if (l.kind === 'INV' || l.kind === 'MEP' || l.kind === 'MEF') return (<g><line x1={0} y1={cy} x2={CW} y2={cy} />{l.kind === 'INV' ? <line x1={cx - 8} y1={cy + 10} x2={cx + 8} y2={cy - 10} /> : <path d={l.kind === 'MEP' ? `M${cx} ${cy + 10} L${cx} ${cy - 10} M${cx - 5} ${cy - 4} L${cx} ${cy - 10} L${cx + 5} ${cy - 4}` : `M${cx} ${cy - 10} L${cx} ${cy + 10} M${cx - 5} ${cy + 4} L${cx} ${cy + 10} L${cx + 5} ${cy + 4}`} />}</g>);
  return (
    <g>
      <line x1={0} y1={cy} x2={cx - 8} y2={cy} />
      <line x1={cx + 8} y1={cy} x2={CW} y2={cy} />
      <line x1={cx - 8} y1={cy - 11} x2={cx - 8} y2={cy + 11} className="thick" />
      <line x1={cx + 8} y1={cy - 11} x2={cx + 8} y2={cy + 11} className="thick" />
      {l.kind === 'NC' && <line x1={cx - 11} y1={cy + 11} x2={cx + 11} y2={cy - 11} />}
      {l.kind === 'P' && <path d={`M${cx} ${cy + 7} L${cx} ${cy - 7} M${cx - 4} ${cy - 2} L${cx} ${cy - 7} L${cx + 4} ${cy - 2}`} />}
      {l.kind === 'F' && <path d={`M${cx} ${cy - 7} L${cx} ${cy + 7} M${cx - 4} ${cy + 2} L${cx} ${cy + 7} L${cx + 4} ${cy + 2}`} />}
    </g>
  );
}

export default function LadderEditor({ rungs, io, monitor, onChange, selection, setSelection }: Props) {
  const coilCol = useMemo(() => requiredCoilCol(rungs, 5), [rungs]);
  const names = useMemo(() => new Map(io.map((e) => [e.addr.toUpperCase(), e.name])), [io]);
  const [ilEdit, setIlEdit] = useState<{ rung: string; text: string; err?: string } | null>(null);

  const selRung = rungs.find((r) => r.id === selection?.rung) || null;
  const selLeaf = selRung && selection?.leaf ? (findLeaf(selRung.cond, selection.leaf) || selRung.outs.map((b) => findLeaf(b.cond, selection.leaf!)).find(Boolean) || null) : null;
  const selBranch = selRung && selection?.branch ? selRung.outs.find((b) => b.id === selection.branch) || null : null;

  const updateRung = (id: string, fn: (r: Rung) => Rung | null, label: string) => {
    const next: Rung[] = [];
    for (const r of rungs) { if (r.id !== id) { next.push(r); continue; } const n = fn(r); if (n) next.push(n); }
    onChange(next, label);
  };
  // 리프 변경: 런그 조건 또는 분기 조건 어디에 있든 적용
  const mutateLeaf = (leafId: string, fn: (l: Leaf) => Node | null, label: string) => {
    if (!selRung) return;
    updateRung(selRung.id, (r) => ({ ...r, cond: mapLeaf(r.cond, leafId, fn), outs: r.outs.map((b) => ({ ...b, cond: mapLeaf(b.cond, leafId, fn) })) }), label);
  };

  const addContact = (where: 'before' | 'after' | 'or') => {
    if (!selRung) return;
    const n = mkLeaf('NO', 'X0');
    if (selLeaf) mutateLeaf(selLeaf.id, (l) => where === 'or' ? parallel(l, n) : where === 'before' ? series(n, l) : series(l, n), '접점 추가');
    else if (selBranch) updateRung(selRung.id, (r) => ({ ...r, outs: r.outs.map((b) => b.id === selBranch.id ? { ...b, cond: series(b.cond, n) } : b) }), '접점 추가');
    else updateRung(selRung.id, (r) => ({ ...r, cond: series(r.cond, n) }), '접점 추가');
    setSelection({ rung: selRung.id, leaf: n.id });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      if (e.key === 'Delete' && selRung) {
        if (selLeaf) mutateLeaf(selLeaf.id, () => null, '접점 삭제');
        else if (selBranch) updateRung(selRung.id, (r) => ({ ...r, outs: r.outs.filter((b) => b.id !== selBranch.id) }), '출력 삭제');
        setSelection({ rung: selRung.id });
      } else if (e.key === 'F5') { e.preventDefault(); addContact('after'); }
      else if (e.key === 'F6' && e.shiftKey) { e.preventDefault(); addContact('or'); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const addRung = () => {
    const r: Rung = { id: uid('r'), comment: '새 회로', cond: mkLeaf('NO', 'X0'), outs: [{ id: uid('b'), cond: null, out: { op: 'OUT', args: ['Y20'] } }] };
    const idx = selRung ? rungs.indexOf(selRung) + 1 : rungs.length;
    const next = [...rungs]; next.splice(idx, 0, r);
    onChange(next, '회로 추가'); setSelection({ rung: r.id });
  };
  const moveRung = (d: number) => {
    if (!selRung) return;
    const i = rungs.indexOf(selRung), j = i + d; if (j < 0 || j >= rungs.length) return;
    const next = [...rungs]; [next[i], next[j]] = [next[j], next[i]]; onChange(next, '회로 이동');
  };
  const applyRungIL = () => {
    if (!ilEdit) return;
    const { rungs: parsed, errors } = parseIL(ilEdit.text);
    if (errors.length) { setIlEdit({ ...ilEdit, err: errors.map((e) => `${e.line}행: ${e.message}`).join('\n') }); return; }
    const i = rungs.findIndex((r) => r.id === ilEdit.rung);
    const next = [...rungs]; next.splice(i, 1, ...parsed);
    onChange(next, '니모닉 편집'); setIlEdit(null); setSelection(parsed[0] ? { rung: parsed[0].id } : null);
  };

  let step = 0;
  return (
    <div className="ladder-wrap">
      <div className="inspector">
        {!selRung && <span className="muted">회로를 클릭해 선택하세요 · <b>F5</b> 직렬 a접점 · <b>Shift+F6</b> 병렬 · <b>Del</b> 삭제</span>}
        {selRung && (
          <>
            {selLeaf && (
              <span className="grp">
                <select value={selLeaf.kind} onChange={(e) => mutateLeaf(selLeaf.id, (l) => {
                  const kind = e.target.value as ContactKind;
                  return kind === 'CMP' ? { ...l, kind, cmp: l.cmp || '=', a: l.a || 'D0', b: l.b || 'K0' } : { ...l, kind, dev: l.dev || 'X0' };
                }, '접점 종류')}>
                  <option value="NO">a접점 (LD)</option><option value="NC">b접점 (LDI)</option>
                  <option value="P">상승펄스 (LDP)</option><option value="F">하강펄스 (LDF)</option>
                  <option value="CMP">비교 (LD=)</option><option value="INV">반전 (INV)</option>
                </select>
                {selLeaf.kind === 'CMP' ? (
                  <>
                    <input className="w60" value={selLeaf.a} onChange={(e) => mutateLeaf(selLeaf.id, (l) => ({ ...l, a: e.target.value.toUpperCase() }), '비교')} />
                    <select value={selLeaf.cmp} onChange={(e) => mutateLeaf(selLeaf.id, (l) => ({ ...l, cmp: e.target.value }), '비교')}>{['=', '<>', '>', '<', '>=', '<='].map((c) => <option key={c}>{c}</option>)}</select>
                    <input className="w60" value={selLeaf.b} onChange={(e) => mutateLeaf(selLeaf.id, (l) => ({ ...l, b: e.target.value.toUpperCase() }), '비교')} />
                  </>
                ) : selLeaf.kind !== 'INV' && (
                  <input className={'w80' + (validDevice(selLeaf.dev) ? '' : ' bad')} list="devlist" value={selLeaf.dev} onChange={(e) => mutateLeaf(selLeaf.id, (l) => ({ ...l, dev: e.target.value.toUpperCase() }), '디바이스')} />
                )}
                <span className="muted">{names.get(selLeaf.dev) || ''}</span>
              </span>
            )}
            {selBranch && (
              <span className="grp">
                <input className="w160" list="coillist" defaultValue={[selBranch.out.op, ...selBranch.out.args].join(' ')} key={selBranch.id + selBranch.out.op + selBranch.out.args.join()}
                  onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                  onBlur={(e) => { const c = parseCoil(e.target.value); updateRung(selRung.id, (r) => ({ ...r, outs: r.outs.map((b) => b.id === selBranch.id ? { ...b, out: c } : b) }), '출력 변경'); }} />
              </span>
            )}
            <span className="grp">
              <button onClick={() => addContact('before')} title="선택 접점 앞에 직렬 추가">⇤ 앞</button>
              <button onClick={() => addContact('after')} title="직렬 접점 추가 (F5)">직렬 +</button>
              <button onClick={() => addContact('or')} disabled={!selLeaf} title="병렬(OR) 접점 추가 (Shift+F6)">병렬 +</button>
              <button onClick={() => { const b = { id: uid('b'), cond: null, out: { op: 'OUT', args: ['M0'] } }; updateRung(selRung.id, (r) => ({ ...r, outs: [...r.outs, b] }), '출력 추가'); setSelection({ rung: selRung.id, branch: b.id }); }}>출력 +</button>
              {(selLeaf || selBranch) && <button className="danger" onClick={() => { if (selLeaf) mutateLeaf(selLeaf.id, () => null, '접점 삭제'); else if (selBranch) updateRung(selRung.id, (r) => ({ ...r, outs: r.outs.filter((b) => b.id !== selBranch.id) }), '출력 삭제'); setSelection({ rung: selRung.id }); }}>삭제</button>}
            </span>
            <span className="grp">
              <input className="w160" placeholder="회로 설명" value={selRung.comment} onChange={(e) => updateRung(selRung.id, (r) => ({ ...r, comment: e.target.value }), '설명')} />
              <button onClick={() => moveRung(-1)} title="위로">▲</button>
              <button onClick={() => moveRung(1)} title="아래로">▼</button>
              <button onClick={() => setIlEdit({ rung: selRung.id, text: rungToIL(selRung).join('\n') })}>니모닉</button>
              <button className="danger" onClick={() => { updateRung(selRung.id, () => null, '회로 삭제'); setSelection(null); }}>회로 삭제</button>
            </span>
          </>
        )}
        <datalist id="devlist">{io.map((e) => <option key={e.addr} value={e.addr}>{e.name}</option>)}</datalist>
        <datalist id="coillist">{io.filter((e) => e.type !== 'IN').map((e) => <option key={e.addr} value={`OUT ${e.addr}`}>{e.name}</option>)}<option value="SET M0" /><option value="RST M0" /><option value="OUT T0 K30" /><option value="OUT C0 K5" /><option value="MOV K0 D0" /></datalist>
      </div>

      <div className="ladder-scroll" onClick={(e) => { if (e.target === e.currentTarget) setSelection(null); }}>
        {rungs.length === 0 && <div className="empty">아직 회로가 없습니다. 왼쪽에서 동작을 설명하면 에이전트가 래더를 만듭니다.<br /><button onClick={addRung}>+ 빈 회로 추가</button></div>}
        {rungs.map((r, ri) => {
          const L = layoutRung(r, coilCol);
          const width = PAD + (coilCol + 1) * CW + 24;
          const height = L.h * CH;
          const myStep = step;
          step += rungToIL(r).filter((l) => !l.startsWith('*')).length;
          const sel = selection?.rung === r.id;
          const powered = (l: Leaf) => contactOn(l, monitor);
          return (
            <div key={r.id} className={'rung' + (sel ? ' sel' : '')} onClick={() => setSelection({ rung: r.id })}>
              {r.comment && <div className="rung-comment">* {r.comment}</div>}
              <div className="rung-row">
                <div className="step">{myStep}<small>#{ri + 1}</small></div>
                <svg width={width} height={height} className="lsvg">
                  <line x1={PAD} y1={0} x2={PAD} y2={height} className="rail" />
                  <line x1={PAD + coilCol * CW + CW} y1={0} x2={PAD + coilCol * CW + CW} y2={height} className="rail" />
                  <g transform={`translate(${PAD},0)`}>
                    {L.condW === 0 && <line x1={0} y1={CH / 2} x2={0} y2={CH / 2} />}
                    {L.h_.map((w, i) => <line key={'h' + i} x1={w.x1 * CW} x2={w.x2 * CW} y1={w.y * CH + CH / 2} y2={w.y * CH + CH / 2} />)}
                    {L.v.map((w, i) => <line key={'v' + i} x1={w.x * CW} x2={w.x * CW} y1={w.y1 * CH + CH / 2} y2={w.y2 * CH + CH / 2} />)}
                    {L.leaves.map(({ x, y, leaf: l }) => {
                      const on = powered(l);
                      const isSel = selection?.leaf === l.id;
                      const nm = l.kind === 'CMP' ? '' : names.get(l.dev);
                      return (
                        <g key={l.id} transform={`translate(${x * CW},${y * CH})`} className={'cell' + (on ? ' on' : '') + (isSel ? ' sel' : '') + (validDevice(l.dev) || l.kind === 'CMP' || l.kind === 'INV' || l.kind === 'MEP' || l.kind === 'MEF' ? '' : ' bad')}
                          onClick={(e) => { e.stopPropagation(); setSelection({ rung: r.id, leaf: l.id }); }}>
                          <rect x={0} y={0} width={CW} height={CH} className="hit" />
                          {on && <rect x={CW / 2 - 8} y={CH / 2 - 11} width={16} height={22} className="onfill" />}
                          <ContactShape l={l} />
                          {l.kind !== 'CMP' && <text x={CW / 2} y={11} className="dev">{contactText(l)}</text>}
                          {nm && <text x={CW / 2} y={CH - 3} className="nm">{nm.length > 9 ? nm.slice(0, 8) + '…' : nm}</text>}
                        </g>
                      );
                    })}
                    {L.coils.map(({ x, y, coil, branchId }) => {
                      const dev = coil.args[0] || '';
                      const isOut = coil.op === 'OUT';
                      const on = isOut && bitOn(monitor, dev);
                      const isSel = selection?.branch === branchId;
                      const nm = names.get(dev);
                      const tv = monitor && /^[TC]\d+$/.test(dev) ? monitor['#' + dev] : undefined;
                      const text = isOut ? coil.args.join(' ') : [coil.op, ...coil.args].join(' ');
                      const isFn = !isOut; // 응용명령(SET/RST/MOV …) 은 [ ], OUT(타이머·카운터 포함) 은 ( )
                      return (
                        <g key={branchId} transform={`translate(${x * CW},${y * CH})`} className={'cell coil' + (on ? ' on' : '') + (isSel ? ' sel' : '')}
                          onClick={(e) => { e.stopPropagation(); setSelection({ rung: r.id, branch: branchId }); }}>
                          <rect x={0} y={0} width={CW} height={CH} className="hit" />
                          {isFn ? (
                            <>
                              <line x1={0} y1={CH / 2} x2={4} y2={CH / 2} />
                              <path d={`M11 ${CH / 2 - 12} L4 ${CH / 2 - 12} L4 ${CH / 2 + 12} L11 ${CH / 2 + 12} M${CW - 11} ${CH / 2 - 12} L${CW - 4} ${CH / 2 - 12} L${CW - 4} ${CH / 2 + 12} L${CW - 11} ${CH / 2 + 12}`} className="thick" fill="none" />
                              <line x1={CW - 4} y1={CH / 2} x2={CW} y2={CH / 2} />
                              <text x={CW / 2} y={CH / 2 + 4} className="fn"><title>{text}</title>{text.length > 13 ? text.slice(0, 12) + '…' : text}</text>
                            </>
                          ) : (
                            <>
                              <line x1={0} y1={CH / 2} x2={CW / 2 - 12} y2={CH / 2} />
                              <line x1={CW / 2 + 12} y1={CH / 2} x2={CW} y2={CH / 2} />
                              {on && <circle cx={CW / 2} cy={CH / 2} r={10} className="onfill" />}
                              <path d={`M${CW / 2 - 6} ${CH / 2 - 12} A 14 14 0 0 0 ${CW / 2 - 6} ${CH / 2 + 12} M${CW / 2 + 6} ${CH / 2 - 12} A 14 14 0 0 1 ${CW / 2 + 6} ${CH / 2 + 12}`} className="thick" fill="none" />
                              <text x={CW / 2} y={11} className="dev">{text}</text>
                            </>
                          )}
                          {(nm || tv !== undefined) && <text x={CW / 2} y={CH - 3} className="nm">{tv !== undefined ? `${dev}=${tv} ` : ''}{nm && nm.length > 9 ? nm.slice(0, 8) + '…' : nm}</text>}
                        </g>
                      );
                    })}
                  </g>
                </svg>
              </div>
            </div>
          );
        })}
        {rungs.length > 0 && (
          <div className="rung end-rung"><div className="rung-row"><div className="step">{step}</div><div className="endbox">END</div></div>
            <button className="add-rung" onClick={addRung}>+ 회로 추가</button></div>
        )}
      </div>

      {ilEdit && (
        <div className="modal-bg" onClick={() => setIlEdit(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>회로 니모닉 편집</h3>
            <textarea className="mono" rows={12} value={ilEdit.text} onChange={(e) => setIlEdit({ ...ilEdit, text: e.target.value, err: undefined })} />
            {ilEdit.err && <pre className="err">{ilEdit.err}</pre>}
            <div className="row-end"><button onClick={() => setIlEdit(null)}>취소</button><button className="primary" onClick={applyRungIL}>적용</button></div>
          </div>
        </div>
      )}
    </div>
  );
}
