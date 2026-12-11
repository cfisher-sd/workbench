import { siteOf, type Artifact } from '../../../shared/artifacts.ts';
import { whenLabel } from '../time.ts';
import { useNow } from '../useNow.ts';

/**
 * A thread's or initiative's artifacts: what its chat (or you) recorded in its folder's artifacts/, each
 * its title (opening it, if it has a link) and a line on what it is, or else where it lives and when it
 * was recorded. × sends its record to the trash.
 */
export function ArtifactList({ artifacts, onRemove }: { artifacts: readonly Artifact[]; onRemove?: (file: string) => void }) {
  const now = useNow(60_000);
  if (artifacts.length === 0) return null;
  return (
    <ul className="artifact-list">
      {artifacts.map((a) => {
        const where = [a.url ? siteOf(a.url) : '', a.at ? whenLabel(a.at, now) : ''].filter(Boolean).join(' · ');
        return (
          <li key={a.file} title={a.file}>
            <span className="artifact-icon" aria-hidden="true">
              ◆
            </span>
            <span className="artifact-text">
              {a.url ? (
                <a href={a.url} target="_blank" rel="noreferrer noopener">
                  {a.title}
                </a>
              ) : (
                <span>{a.title}</span>
              )}
              {a.about && <span className="artifact-about">{a.about}</span>}
              {where && <span className="artifact-where">{where}</span>}
            </span>
            {onRemove && (
              <button type="button" className="check-remove artifact-remove" aria-label={`Remove ${a.title}`} title="Remove (its record goes to the trash)" onClick={() => onRemove(a.file)}>
                ×
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
