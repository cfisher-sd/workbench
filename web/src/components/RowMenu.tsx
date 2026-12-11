import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export type MenuEntry = { label: string; run: () => void; danger?: boolean } | 'divider';

/**
 * A right-click menu at a point: a list of entries, closed by choosing one, clicking anywhere else,
 * Escape, scrolling or resizing. Arrow keys move between entries; it keeps inside the window.
 */
export function RowMenu({ x, y, entries, close, label }: { x: number; y: number; entries: readonly MenuEntry[]; close: () => void; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ x, y });
  useLayoutEffect(() => {
    const r = ref.current!.getBoundingClientRect();
    setAt({ x: Math.max(4, Math.min(x, window.innerWidth - r.width - 4)), y: Math.max(4, Math.min(y, window.innerHeight - r.height - 4)) });
    ref.current!.querySelector<HTMLButtonElement>('button')?.focus();
  }, [x, y]);
  useEffect(() => {
    const away = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    };
    document.addEventListener('mousedown', away, true);
    document.addEventListener('contextmenu', away, true);
    document.addEventListener('keydown', key, true);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('mousedown', away, true);
      document.removeEventListener('contextmenu', away, true);
      document.removeEventListener('keydown', key, true);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [close]);
  const move = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const all = [...ref.current!.querySelectorAll<HTMLButtonElement>('button')];
    const n = all.indexOf(document.activeElement as HTMLButtonElement);
    all[(n + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus();
  };
  return createPortal(
    <div ref={ref} className="row-menu" role="menu" aria-label={label} style={{ left: at.x, top: at.y }} onKeyDown={move}>
      {entries.map((e, n) =>
        e === 'divider' ? (
          <hr key={n} />
        ) : (
          <button
            key={n}
            type="button"
            role="menuitem"
            className={e.danger ? 'danger' : undefined}
            onClick={() => {
              close();
              e.run();
            }}
          >
            {e.label}
          </button>
        ),
      )}
    </div>,
    document.body,
  );
}
