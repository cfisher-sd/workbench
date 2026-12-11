import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { useEffect, useRef, useState } from 'react';

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/**
 * A session's Claude Code, drawn in the page. The terminal itself lives in Workbench's server: this
 * attaches to it (getting the screen as it is), sends what you type, and follows the page's size.
 * Leaving the page only detaches.
 */
export function TerminalPane({ sessionId, onEnded, path }: { sessionId: string; onEnded: () => void; path?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'connecting' | 'live' | 'lost'>('connecting');

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const term = new Terminal({
      fontFamily: css('--mono') || 'Menlo, monospace',
      fontSize: 13,
      cursorBlink: true,
      scrollback: 10_000,
      allowProposedApi: true,
      macOptionIsMeta: true,
      theme: { background: css('--bg'), foreground: css('--text'), cursor: css('--brass'), selectionBackground: '#5a4a35' },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon((_e, uri) => window.open(uri, '_blank', 'noopener,noreferrer')));
    term.open(el);
    fit.fit();

    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${path ?? `/api/agents/sessions/${encodeURIComponent(sessionId)}/term`}`);
    const send = (m: object) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
    };
    const sendSize = () => send({ t: 'resize', cols: term.cols, rows: term.rows });
    ws.onopen = () => {
      setState('live');
      sendSize();
    };
    ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data)) as { t: string; d?: string };
      if (m.t === 'snapshot') {
        term.reset();
        term.write(m.d ?? '');
      } else if (m.t === 'data') term.write(m.d ?? '');
      else if (m.t === 'exit' || m.t === 'closed') onEnded();
    };
    ws.onclose = () => setState((s) => (s === 'live' ? 'lost' : s));
    const typing = term.onData((d) => send({ t: 'in', d }));
    term.attachCustomKeyEventHandler((e) => {
      // Ctrl+Z would suspend claude with no shell to bring it back.
      if (e.ctrlKey && e.key === 'z') return false;
      // Shift+Enter is a new line in Claude Code's prompt, but xterm sends it as a plain Enter (submit).
      // Send Esc+Enter instead, which Claude Code reads as a new line (what /terminal-setup sets up elsewhere).
      if (e.key === 'Enter' && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.type === 'keydown') {
          e.preventDefault();
          send({ t: 'in', d: '\x1b\r' });
        }
        return false;
      }
      return true;
    });
    const ro = new ResizeObserver(() => {
      fit.fit();
      sendSize();
    });
    ro.observe(el);
    term.focus();
    return () => {
      ro.disconnect();
      typing.dispose();
      ws.close();
      term.dispose();
    };
  }, [sessionId]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="terminal-wrap">
      {state === 'lost' && <p className="terminal-note error small">Lost the connection to Workbench. Reload the page to reattach; Claude keeps running.</p>}
      <div className="terminal" ref={box} />
    </div>
  );
}
