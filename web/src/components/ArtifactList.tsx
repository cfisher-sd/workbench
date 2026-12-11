import { jiraKeyOf, siteOf, type Artifact } from '../../../shared/artifacts.ts';
import { useTicket } from '../jiraContext.ts';
import { whenLabel } from '../time.ts';
import { useNow } from '../useNow.ts';

/**
 * A thread's or initiative's artifacts: what its chat (or you) recorded in its folder's artifacts/, each
 * its title (opening it, if it has a link) and a line on what it is, or else where it lives and when it
 * was recorded. A Jira ticket's link shows the ticket's summary (unless you named it) and its key and
 * live status. × sends its record to the trash.
 */
export function ArtifactList({ artifacts, onRemove }: { artifacts: readonly Artifact[]; onRemove?: (file: string) => void }) {
  const now = useNow(60_000);
  if (artifacts.length === 0) return null;
  return (
    <ul className="artifact-list">
      {artifacts.map((a) => (
        <Row key={a.file} a={a} now={now} onRemove={onRemove} />
      ))}
    </ul>
  );
}

function Row({ a, now, onRemove }: { a: Artifact; now: number; onRemove?: (file: string) => void }) {
  const key = a.url ? jiraKeyOf(a.url) : null;
  const ticket = useTicket(key ?? '');
  const known = ticket && !ticket.missing ? ticket : null;
  // Named after its key (nobody named it): the ticket's summary, once Jira has answered.
  const title = known && a.title === key ? known.summary : a.title;
  const where = known
    ? [key, known.status, known.assignee ?? 'unassigned'].join(' · ')
    : [a.url ? siteOf(a.url) : '', a.at ? whenLabel(a.at, now) : ''].filter(Boolean).join(' · ');
  return (
    <li title={a.file}>
      <span className="artifact-icon" aria-hidden="true">
        ◆
      </span>
      <span className="artifact-text">
        {a.url ? (
          <a href={a.url} target="_blank" rel="noreferrer noopener">
            {title}
          </a>
        ) : (
          <span>{title}</span>
        )}
        {a.about && <span className="artifact-about">{a.about}</span>}
        {where && <span className="artifact-where">{where}</span>}
      </span>
      {onRemove && (
        <button type="button" className="check-remove artifact-remove" aria-label={`Remove ${title}`} title="Remove (its record goes to the trash)" onClick={() => onRemove(a.file)}>
          ×
        </button>
      )}
    </li>
  );
}
