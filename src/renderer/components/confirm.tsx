import { useEffect, useRef, type ReactNode } from 'react';
import { create } from 'zustand';

interface ConfirmRequest {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'primary' | 'danger';
  wide?: boolean;
  resolve(v: boolean): void;
}

const useConfirmStore = create<{ req: ConfirmRequest | null; set(r: ConfirmRequest | null): void }>((set) => ({ req: null, set: (req) => set({ req }) }));

/** Promise-based confirmation dialog. Resolves true only on explicit confirm. */
export function confirmDialog(opts: Omit<ConfirmRequest, 'resolve'>): Promise<boolean> {
  return new Promise((resolve) => useConfirmStore.getState().set({ ...opts, resolve }));
}

export function ConfirmHost() {
  const req = useConfirmStore((s) => s.req);
  const setReq = useConfirmStore((s) => s.set);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!req) return;
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [req]);

  if (!req) return null;
  function close(v: boolean) {
    req!.resolve(v);
    setReq(null);
  }
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && close(false)}>
      <div className={`dialog${req.wide ? ' wide' : ''}`} role="alertdialog" aria-modal="true" aria-labelledby="confirm-title">
        <div className="dialog-head">
          <h2 id="confirm-title">{req.title}</h2>
        </div>
        <div className="dialog-body">{req.body}</div>
        <div className="dialog-foot">
          <button ref={cancelRef} className="btn" onClick={() => close(false)}>
            {req.cancelLabel ?? 'Cancel'}
          </button>
          <button className={`btn ${req.tone === 'danger' ? 'danger' : 'primary'}`} onClick={() => close(true)}>
            {req.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
