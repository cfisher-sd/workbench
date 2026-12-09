import { createContext, useContext } from 'react';
import type { JiraTicket } from '../../shared/jira.ts';

/** Every ticket Workbench knows, so link chips can show live status anywhere. */
export const JiraTickets = createContext<Record<string, JiraTicket>>({});

export function useTicket(key: string): JiraTicket | undefined {
  return useContext(JiraTickets)[key];
}
