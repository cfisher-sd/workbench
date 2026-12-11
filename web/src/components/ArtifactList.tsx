import type { Artifact } from '../../../shared/artifacts.ts';

/**
 * A thread's or initiative's artifacts: what its chat (or you) recorded in its folder's artifacts/, each
 * its title (opening it, if it has a link) and a line on what it is.
 */
export function ArtifactList({ artifacts }: { artifacts: readonly Artifact[] }) {
  if (artifacts.length === 0) return null;
  return (
    <ul className="artifact-list">
      {artifacts.map((a) => (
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
          </span>
        </li>
      ))}
    </ul>
  );
}
