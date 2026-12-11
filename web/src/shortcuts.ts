import { useEffect } from 'react';
import type { TabId } from '../../shared/types.ts';
import { go } from './route.ts';

export interface Shortcut {
  keys: string;
  does: string;
}

export function shortcutList(tabs: readonly TabId[], labels: Record<TabId, string>): Shortcut[] {
  return [
    ...tabs.slice(0, 9).map((t, i) => ({ keys: `⌘${i + 1}`, does: `Open ${labels[t]}` })),
    { keys: '⌘I', does: 'Add a Workbench improvement (Workshop)' },
    { keys: '⌘,', does: 'Open Settings' },
    { keys: '⌘\\', does: 'Collapse or expand the sidebar' },
    { keys: '⌘/', does: 'Show or hide this list' },
    { keys: 'Esc', does: 'Close this list' },
  ];
}

/**
 * Mac-style shortcuts. A normal Chrome tab keeps ⌘1–⌘9 for itself; they reach the page in the app
 * window (`npm run open`).
 */
export function useShortcuts(tabs: readonly TabId[], toggleHelp: () => void, closeHelp: () => void, quickAdd: () => void, toggleSidebar: () => void): void {
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeHelp();
        return;
      }
      if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) {
        return;
      }
      if (/^[1-9]$/.test(e.key)) {
        const tab = tabs[Number(e.key) - 1];
        if (tab) {
          e.preventDefault();
          go({ kind: 'tab', tab });
        }
      } else if (e.key.toLowerCase() === 'i') {
        e.preventDefault();
        quickAdd();
      } else if (e.key === ',') {
        e.preventDefault();
        go({ kind: 'settings', section: 'tabs' });
      } else if (e.key === '/') {
        e.preventDefault();
        toggleHelp();
      } else if (e.key === '\\') {
        e.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener('keydown', on, { capture: true });
    return () => window.removeEventListener('keydown', on, { capture: true });
  }, [tabs, toggleHelp, closeHelp, quickAdd, toggleSidebar]);
}
