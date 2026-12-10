import type { ReactNode } from 'react';
import { slackAppLink } from '../../../shared/slack.ts';

/**
 * A link to a Slack message: straight into the Slack app when Settings has your workspace id (no browser
 * tab), else Slack's web link in a new tab.
 */
export function SlackLink({ permalink, teamId, className, title, children }: { permalink: string; teamId: string; className?: string; title?: string; children: ReactNode }) {
  const app = slackAppLink(permalink, teamId);
  return app ? (
    <a className={className} href={app} title={title} aria-label={title}>
      {children}
    </a>
  ) : (
    <a className={className} href={permalink} target="_blank" rel="noreferrer" title={title} aria-label={title}>
      {children}
    </a>
  );
}
