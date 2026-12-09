import type { Shortcut } from '../shortcuts.ts';

export function ShortcutsHelp({ shortcuts, close }: { shortcuts: Shortcut[]; close: () => void }) {
  return (
    <div className="overlay" onClick={close}>
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="shortcuts-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="shortcuts-title">Keyboard shortcuts</h2>
        <table className="shortcuts">
          <tbody>
            {shortcuts.map((s) => (
              <tr key={s.keys}>
                <td>
                  <kbd>{s.keys}</kbd>
                </td>
                <td>{s.does}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted">In a normal Chrome tab, ⌘1–⌘9 switch Chrome’s tabs. They reach Workbench in its app window.</p>
        <button type="button" className="btn" onClick={close} autoFocus>
          Close
        </button>
      </div>
    </div>
  );
}
