import type { Item } from '../../../shared/items.ts';
import { whenLabel } from '../time.ts';
import { useNow } from '../useNow.ts';

/** An item's files, newest first: a markdown file by its first heading, with its name and when it changed under it. */
export function FileRows({ item, openFile }: { item: Item; openFile: (path: string) => void }) {
  const now = useNow(60_000);
  if (item.files.length === 0) return null;
  const files = [...item.files].sort((a, b) => (item.fileInfo[b]?.at ?? '').localeCompare(item.fileInfo[a]?.at ?? ''));
  return (
    <ul className="file-list small">
      {files.map((f) => {
        const info = item.fileInfo[f];
        return (
          <li key={f}>
            <button type="button" className="file-link" title={f} onClick={() => openFile(f)}>
              <span aria-hidden="true">📄</span>
              <span className="file-link-text">
                <span className="file-link-title">{info?.title ?? f}</span>
                <span className="file-link-meta">
                  {info?.title ? `${f} · ` : ''}
                  {info ? whenLabel(info.at, now) : ''}
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
