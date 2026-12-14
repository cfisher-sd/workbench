import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { useEffect, useRef, useState } from 'react';

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/**
 * A session's Claude Code, drawn in the page. The terminal itself lives in Workbench's server: this
 * attaches to it (getting the screen as it is), sends what you type, and follows the page's size.
 * Leaving the page only detaches. When the server goes away (a restart), Claude keeps running in the
 * terminal host: this tries again every few seconds and reattaches by itself once the server is back.
 */
export function TerminalPane({ sessionId, onEnded, path }: { sessionId: string; onEnded: () => void; path?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'connecting' | 'live' | 'lost'>('connecting');
  // Files dragged over it, and what happened to the last drop or paste of files.
  const [over, setOver] = useState(false);
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);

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

    const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${path ?? `/api/agents/sessions/${encodeURIComponent(sessionId)}/term`}`;
    let ws: WebSocket | null = null;
    let disposed = false;
    let retry: number | undefined;
    let tries = 0;
    const send = (m: object) => {
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
    };
    const sendSize = () => send({ t: 'resize', cols: term.cols, rows: term.rows });
    const connect = () => {
      const sock = new WebSocket(url);
      ws = sock;
      sock.onopen = () => {
        tries = 0;
        setState('live');
        sendSize();
      };
      sock.onmessage = (ev) => {
        const m = JSON.parse(String(ev.data)) as { t: string; d?: string };
        // A snapshot comes first on every attach, so a reattach redraws the screen as it is now.
        if (m.t === 'snapshot') {
          term.reset();
          term.write(m.d ?? '');
        } else if (m.t === 'data') term.write(m.d ?? '');
        else if (m.t === 'exit' || m.t === 'closed') {
          disposed = true;
          onEnded();
        }
      };
      // Gone (the server restarting, say): try again shortly, a little slower each time, up to 5 seconds.
      sock.onclose = () => {
        if (disposed || ws !== sock) return;
        setState((s) => (s === 'connecting' && tries === 0 ? s : 'lost'));
        tries++;
        retry = window.setTimeout(connect, Math.min(5000, 500 * tries));
      };
    };
    connect();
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
    // Files dropped or pasted (a screenshot, say): a session's terminal sends each to Workbench, which
    // answers a path (the worktree's own file if it's exactly that one, else a saved copy), and the paths
    // are pasted at the prompt. Browsers never give a page a file's real path, hence the round trip.
    const dropUrl = path ? null : `/api/agents/sessions/${encodeURIComponent(sessionId)}/drop`;
    // Escaped as macOS terminals paste a dropped file (Application\ Support), which Claude Code reads as a path.
    const quote = (p: string) => p.replace(/([^\w@%+=:,./-])/g, '\\$1');
    const place = async (files: File[]) => {
      if (!dropUrl || files.length === 0) return;
      setNote({ text: `Adding ${files.length === 1 ? files[0]!.name || 'the file' : `${files.length} files`}…`, error: false });
      try {
        const placed: { path: string; copied: boolean }[] = [];
        for (const f of files) {
          const res = await fetch(`${dropUrl}?name=${encodeURIComponent(f.name || 'pasted.png')}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: f });
          const d = (await res.json().catch(() => ({}))) as { path?: string; copied?: boolean; error?: string };
          if (!res.ok || !d.path) throw new Error(d.error ?? `Workbench said ${res.status}`);
          placed.push({ path: d.path, copied: d.copied !== false });
        }
        term.paste(`${placed.map((x) => quote(x.path)).join(' ')} `);
        term.focus();
        const copies = placed.filter((x) => x.copied).length;
        setNote(copies === 0 ? null : { text: copies === placed.length ? `Pasted the path of ${copies === 1 ? 'a copy' : `${copies} copies`} (a page can’t see where a dropped file lives).` : `Pasted ${placed.length - copies} worktree path${placed.length - copies === 1 ? '' : 's'} and ${copies} cop${copies === 1 ? 'y' : 'ies'}.`, error: false });
      } catch (err) {
        setNote({ text: `Couldn’t add it: ${err instanceof Error ? err.message : String(err)}`, error: true });
      }
    };
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
    const onDragOver = (e: DragEvent) => {
      if (!dropUrl || !hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = 'copy';
      setOver(true);
    };
    const onDragLeave = (e: DragEvent) => {
      if (!el.contains(e.relatedTarget as Node | null)) setOver(false);
    };
    const onDrop = (e: DragEvent) => {
      setOver(false);
      if (!dropUrl || !hasFiles(e)) return;
      e.preventDefault();
      void place([...e.dataTransfer!.files]);
    };
    // Before xterm's own paste handling: a paste holding files and no text is files.
    const onPaste = (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.files ?? [])];
      if (!dropUrl || files.length === 0 || e.clipboardData?.getData('text/plain')) return;
      e.preventDefault();
      e.stopPropagation();
      void place(files);
    };
    el.addEventListener('dragover', onDragOver);
    el.addEventListener('dragleave', onDragLeave);
    el.addEventListener('drop', onDrop);
    el.addEventListener('paste', onPaste, true);
    const ro = new ResizeObserver(() => {
      fit.fit();
      sendSize();
    });
    ro.observe(el);
    term.focus();
    return () => {
      el.removeEventListener('dragover', onDragOver);
      el.removeEventListener('dragleave', onDragLeave);
      el.removeEventListener('drop', onDrop);
      el.removeEventListener('paste', onPaste, true);
      ro.disconnect();
      typing.dispose();
      disposed = true;
      window.clearTimeout(retry);
      ws?.close();
      term.dispose();
    };
  }, [sessionId]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="terminal-wrap">
      {state === 'lost' && <p className="terminal-note error small">Lost the connection to Workbench; reattaching when it’s back. Claude keeps running.</p>}
      {note && <p className={`terminal-note small${note.error ? ' error' : ' muted'}`}>{note.text}</p>}
      <div className={`terminal${over ? ' drop-over' : ''}`} ref={box} />
    </div>
  );
}
