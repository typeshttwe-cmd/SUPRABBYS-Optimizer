import { useState } from 'react';
import { ArrowUp, Folder, Pencil, Plus, Trash2 } from 'lucide-react';
import type { RegType } from '../../engine/types';
import { api } from '../bridge';
import { useAsync } from '../hooks';
import { guardedManual } from '../manual';
import { EmptyState, PageHead } from '../components/ui';

const BOOKMARKS = [
  'HKLM\\SYSTEM\\CurrentControlSet\\Control\\PriorityControl',
  'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile',
  'HKLM\\SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers',
  'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management',
  'HKCU\\System\\GameConfigStore',
  'HKCU\\Control Panel\\Mouse',
];
const TYPES: RegType[] = ['REG_DWORD', 'REG_QWORD', 'REG_SZ', 'REG_EXPAND_SZ', 'REG_MULTI_SZ'];

function fmtData(type: RegType, data: number | string | string[]) {
  if (Array.isArray(data)) return data.join(' · ');
  if (typeof data === 'number' && (type === 'REG_DWORD' || type === 'REG_QWORD')) return `0x${data.toString(16)} (${data})`;
  return String(data);
}

interface Edit {
  name: string;
  type: RegType;
  data: string;
  isNew: boolean;
}

export default function RegistryPage() {
  const [path, setPath] = useState(BOOKMARKS[0]!);
  const [input, setInput] = useState(path);
  const [edit, setEdit] = useState<Edit | null>(null);
  const { data, loading, error, reload } = useAsync(() => api().registryList(path), [path]);

  const go = (p: string) => {
    const clean = p.trim().replace(/^HKEY_LOCAL_MACHINE/i, 'HKLM').replace(/^HKEY_CURRENT_USER/i, 'HKCU').replace(/\\+$/, '');
    setPath(clean);
    setInput(clean);
  };
  const up = () => {
    const i = path.lastIndexOf('\\');
    if (i > 4) go(path.slice(0, i));
  };

  const save = async () => {
    if (!edit) return;
    let value: number | string | string[];
    if (edit.type === 'REG_DWORD' || edit.type === 'REG_QWORD') {
      const n = edit.data.trim().toLowerCase().startsWith('0x') ? parseInt(edit.data, 16) : Number(edit.data);
      if (!Number.isFinite(n) || n < 0 || (edit.type === 'REG_DWORD' && n > 0xffffffff)) {
        alertBad('Enter a non-negative integer (decimal or 0x-prefixed hex) in range.');
        return;
      }
      value = n;
    } else if (edit.type === 'REG_MULTI_SZ') value = edit.data.split('\n').filter(Boolean);
    else value = edit.data;
    const r = await guardedManual(`Write ${edit.name || '(Default)'}?`, `${path}\\${edit.name || '(Default)'} = ${fmtData(edit.type, value)} (${edit.type}).`, () => api().registrySet(path, edit.name, edit.type, value), { alwaysConfirm: true });
    if (r?.ok) {
      setEdit(null);
      reload();
    }
  };
  const [bad, setBad] = useState<string | null>(null);
  function alertBad(msg: string) {
    setBad(msg);
  }

  const del = async (name: string) => {
    const r = await guardedManual(`Delete value “${name}”?`, `${path}\\${name} will be deleted.`, () => api().registryDelete(path, name), { danger: true, alwaysConfirm: true });
    if (r?.ok) reload();
  };

  return (
    <>
      <PageHead title="Registry" description="Browse HKLM and HKCU and edit values. Every write snapshots the previous value first and appears in History for one-click rollback. Keys cannot be deleted here." />
      <div className="toolbar">
        <button className="btn icon" onClick={up} aria-label="Parent key" disabled={path.split('\\').length < 2}>
          <ArrowUp size={14} aria-hidden="true" />
        </button>
        <form
          style={{ flex: 1, display: 'flex' }}
          onSubmit={(e) => {
            e.preventDefault();
            go(input);
          }}
        >
          <input className="input mono" name="reg-path" autoComplete="off" spellCheck={false} aria-label="Registry path" value={input} onChange={(e) => setInput(e.target.value)} style={{ flex: 1 }} />
        </form>
        <select className="select" aria-label="Bookmarks" value="" onChange={(e) => e.target.value && go(e.target.value)} style={{ width: 160 }}>
          <option value="">Bookmarks…</option>
          {BOOKMARKS.map((b) => (
            <option key={b} value={b}>
              {b.split('\\').slice(-1)[0]}
            </option>
          ))}
        </select>
        <button className="btn primary" disabled={!data?.exists} onClick={() => setEdit({ name: '', type: 'REG_DWORD', data: '0', isNew: true })}>
          <Plus size={13} aria-hidden="true" /> New Value
        </button>
      </div>
      {error ? <div className="banner danger">{error}</div> : null}
      <div className="grid" style={{ gridTemplateColumns: '260px minmax(0, 1fr)' }}>
        <div className="card" style={{ maxHeight: 'calc(100vh - 260px)', overflowY: 'auto' }}>
          <div className="card-head">
            <h3>Subkeys</h3>
            <span className="sub num">{data?.subkeys.length ?? 0}</span>
          </div>
          {(data?.subkeys ?? []).map((k) => (
            <button key={k} className="cmdk-item" onClick={() => go(`${path}\\${k}`)} style={{ padding: '6px 12px' }}>
              <Folder size={13} aria-hidden="true" color="var(--warn)" /> <span className="truncate">{k}</span>
            </button>
          ))}
          {data && !data.subkeys.length ? <div className="small faint" style={{ padding: 12 }}>No subkeys.</div> : null}
        </div>
        <div className="card">
          {data && !data.exists ? (
            <EmptyState title="Key does not exist">The key is created automatically when a tweak or a new value writes to it.</EmptyState>
          ) : (
            <table className="data">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Type</th>
                  <th>Data</th>
                  <th style={{ width: 80 }} />
                </tr>
              </thead>
              <tbody>
                {(data?.values ?? []).map((v) => (
                  <tr key={v.name}>
                    <td className="mono">{v.name || '(Default)'}</td>
                    <td className="small muted">{v.type}</td>
                    <td className="mono small truncate" style={{ maxWidth: 360 }} title={fmtData(v.type, v.data)}>
                      {fmtData(v.type, v.data)}
                    </td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <button className="btn ghost icon sm" aria-label={`Edit ${v.name || 'default value'}`} onClick={() => setEdit({ name: v.name, type: v.type, data: Array.isArray(v.data) ? v.data.join('\n') : String(v.data), isNew: false })}>
                        <Pencil size={13} aria-hidden="true" />
                      </button>
                      <button className="btn ghost icon sm danger" aria-label={`Delete ${v.name || 'default value'}`} onClick={() => void del(v.name)}>
                        <Trash2 size={13} aria-hidden="true" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {data?.exists && !data.values.length && !loading ? <EmptyState title="No values in this key" /> : null}
        </div>
      </div>

      {edit ? (
        <div className="overlay">
          <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="re-title">
            <div className="dialog-head">
              <h2 id="re-title">{edit.isNew ? 'New value' : 'Edit value'}</h2>
            </div>
            <div className="dialog-body">
              <div className="small mono muted">{path}</div>
              <label className="field">
                Name
                <input className="input mono" name="reg-name" autoComplete="off" spellCheck={false} disabled={!edit.isNew} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
              </label>
              <label className="field">
                Type
                <select className="select" value={edit.type} disabled={!edit.isNew} onChange={(e) => setEdit({ ...edit, type: e.target.value as RegType })}>
                  {TYPES.map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
              </label>
              <label className="field">
                Data {edit.type === 'REG_MULTI_SZ' ? '(one per line)' : edit.type.includes('WORD') ? '(decimal or 0x hex)' : ''}
                {edit.type === 'REG_MULTI_SZ' ? (
                  <textarea className="input mono" rows={4} value={edit.data} onChange={(e) => setEdit({ ...edit, data: e.target.value })} style={{ height: 'auto', padding: 8 }} />
                ) : (
                  <input className="input mono" name="reg-data" autoComplete="off" spellCheck={false} inputMode={edit.type.includes('WORD') ? 'numeric' : undefined} value={edit.data} onChange={(e) => { setBad(null); setEdit({ ...edit, data: e.target.value }); }} />
                )}
              </label>
              {bad ? <div className="small" style={{ color: 'var(--danger)' }} role="alert">{bad}</div> : null}
            </div>
            <div className="dialog-foot">
              <button className="btn" onClick={() => { setEdit(null); setBad(null); }}>
                Cancel
              </button>
              <button className="btn primary" onClick={() => void save()} disabled={edit.isNew && !edit.name.trim()}>
                Save
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
