// Dragging in the project explorer: an initiative or thread onto what can hold it, or a thread just
// before or after another.

import { useState, type DragEvent, type HTMLAttributes } from 'react';
import { canMoveInto, type Item } from '../../../shared/items.ts';
import { api } from '../api.ts';

/** Where a drop lands: into a row (the project or an initiative), or just before or after a thread. */
export type DropAt = 'into' | 'before' | 'after';

/**
 * Dragging in the explorer: an initiative or thread dropped onto what can hold it moves it there; a
 * thread dropped on the top or bottom half of another thread goes just before or after it (moving under
 * that one's parent if need be).
 */
export interface Drag {
  /** What's being dragged, and where it would land (only somewhere that can take it). */
  item: Item | null;
  over: { id: string; at: DropAt } | null;
  rowProps: (target: Item) => HTMLAttributes<HTMLDivElement>;
  handleProps: (item: Item) => HTMLAttributes<HTMLDivElement>;
}

export function useDrag(items: readonly Item[], onInto: (into: Item) => void, onError: (m: string | null) => void): Drag {
  const [item, setItem] = useState<Item | null>(null);
  const [over, setOver] = useState<{ id: string; at: DropAt } | null>(null);
  const landing = (target: Item, e: DragEvent<HTMLDivElement>): DropAt | null => {
    if (!item) return null;
    if (item.kind === 'thread' && target.kind === 'thread') {
      if (target.id === item.id) return null;
      const box = e.currentTarget.getBoundingClientRect();
      return e.clientY < box.top + box.height / 2 ? 'before' : 'after';
    }
    return canMoveInto(items, item, target) ? 'into' : null;
  };
  const stop = () => {
    setItem(null);
    setOver(null);
  };
  return {
    item,
    over,
    handleProps: (it) =>
      it.kind === 'initiative' || it.kind === 'thread'
        ? {
            draggable: true,
            onDragStart: (e) => {
              e.stopPropagation();
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', it.title);
              setItem(it);
            },
            onDragEnd: stop,
          }
        : {},
    rowProps: (target) => ({
      onDragOver: (e) => {
        const at = landing(target, e);
        if (!at) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (over?.id !== target.id || over.at !== at) setOver({ id: target.id, at });
      },
      onDragLeave: (e) => {
        const to = e.relatedTarget;
        if (over?.id === target.id && !(to instanceof Element && e.currentTarget.contains(to))) setOver(null);
      },
      onDrop: (e) => {
        e.preventDefault();
        const moving = item;
        const at = landing(target, e);
        stop();
        if (!moving || !at) return;
        const done = at === 'into' ? api.updateItem(moving.id, { parentId: target.id }).then(() => onInto(target)) : api.placeItem(moving.id, target.id, at === 'after');
        done.then(
          () => onError(null),
          (err: Error) => onError(err.message),
        );
      },
    }),
  };
}

/** The class a row gets while something would land on it. */
export function dropClass(drag: Drag, id: string): string {
  return drag.over?.id === id ? ` drop-${drag.over.at}` : '';
}
