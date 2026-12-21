import { useEffect } from 'react';
import { create } from 'zustand';
import { NAV } from './nav';
import { undoLastProfile } from './profile-actions';
import { useStore } from './store';

export const useShortcutHelp = create<{ open: boolean }>(() => ({ open: false }));

const LIST: [string, string][] = [
  ['Search everything', 'Ctrl K'],
  ...NAV.map((n, i): [string, string] => [n.label, `Ctrl ${(i + 1) % 10}`]),
  ['Scan again', 'F5'],
  ['Undo last profile', 'Ctrl Shift Z'],
  ['This list', '?'],
];

/** Global shortcuts and their overview dialog. */
export function Shortcuts() {
  const open = useShortcutHelp((s) => s.open);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { navigate, setPalette, paletteOpen, detecting, refreshStates } = useStore.getState();
      const typing = e.target instanceof HTMLElement && (e.target.matches('input, textarea, select') || e.target.isContentEditable);
      const ctrl = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (ctrl && key === 'k') {
        setPalette(!paletteOpen);
      } else if (ctrl && !e.shiftKey && !e.altKey && /^\d$/.test(e.key)) {
        const item = NAV[(Number(e.key) + 9) % 10];
        if (item) navigate(item.id);
      } else if (ctrl && e.key === ',') {
        navigate('settings');
      } else if (e.key === 'F5' || (ctrl && key === 'r')) {
        // Reloading the page would only lose state.
        if (!detecting) void refreshStates();
      } else if (ctrl && e.shiftKey && key === 'z' && !typing) {
        void undoLastProfile();
      } else if (e.key === '?' && !typing) {
        useShortcutHelp.setState({ open: true });
      } else if (e.key === 'Escape' && useShortcutHelp.getState().open) {
        useShortcutHelp.setState({ open: false });
      } else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!open) return null;
  const close = () => useShortcutHelp.setState({ open: false });
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="sc-title" style={{ maxWidth: 400 }}>
        <div className="dialog-head">
          <h2 id="sc-title">Keyboard shortcuts</h2>
        </div>
        <div className="dialog-body shortcuts">
          {LIST.map(([label, keys]) => (
            <div key={label} style={{ display: 'contents' }}>
              <span>{label}</span>
              <span className="kbd">{keys}</span>
            </div>
          ))}
        </div>
        <div className="dialog-foot">
          <button className="btn" autoFocus onClick={close}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
