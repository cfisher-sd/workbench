// Panels side by side with dividers you drag: each panel's width, kept between visits.

import { useEffect, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';

/** An element's width, kept current as the window changes. */
export function useWidth(ref: RefObject<HTMLDivElement | null>): number {
  const [w, setW] = useState(1400);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

/**
 * A panel's width, set by dragging (or arrowing) the divider after it and kept between visits. `start`
 * is where the panel begins inside the layout; `max` its widest now (both read when you drag). The
 * caller clamps what it draws.
 */
export function useSplit(layout: RefObject<HTMLDivElement | null>, key: string, def: number, min: number, start: () => number, max: () => number) {
  const [width, setWidth] = useState(() => {
    const saved = Number(localStorage.getItem(key));
    return Number.isFinite(saved) && saved >= min ? saved : def;
  });
  const set = (w: number) => {
    const next = Math.round(Math.min(max(), Math.max(min, w)));
    setWidth(next);
    localStorage.setItem(key, String(next));
  };
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const left = (layout.current?.getBoundingClientRect().left ?? 0) + start();
    document.body.classList.add('resizing');
    const move = (ev: PointerEvent) => set(ev.clientX - left);
    const up = () => {
      document.body.classList.remove('resizing');
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  };
  /** Arrow keys from the width as drawn. */
  const onKeyDown = (drawn: number) => (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 64 : 16;
    if (e.key === 'ArrowLeft') set(drawn - step);
    else if (e.key === 'ArrowRight') set(drawn + step);
    else if (e.key === 'Home') set(min);
    else if (e.key === 'End') set(max());
    else return;
    e.preventDefault();
  };
  const reset = () => set(def);
  return { width, onPointerDown, onKeyDown, reset };
}
