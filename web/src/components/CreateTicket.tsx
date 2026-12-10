import { useEffect, useState, type FormEvent } from 'react';
import { PROJECT_KEY, TICKET_KEY } from '../../../shared/jira.ts';
import type { Item } from '../../../shared/items.ts';
import { api } from '../api.ts';

/**
 * Makes a Jira ticket from a task or initiative and links it. Project and epic are suggested from where
 * the item sits; the types are the project's own.
 */
export function CreateTicket({ item, onDone, onCancel }: { item: Item; onDone: (key: string) => void; onCancel: () => void }) {
  const [project, setProject] = useState('');
  const [types, setTypes] = useState<{ name: string; subtask: boolean }[]>([]);
  const [issueType, setIssueType] = useState('Task');
  const [parent, setParent] = useState('');
  const [summary, setSummary] = useState(item.title);
  const [description, setDescription] = useState(item.notes);
  const [assignToMe, setAssignToMe] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.jiraDefaults(item.id).then(
      (d) => {
        setProject((p) => p || d.project || '');
        setParent((p) => p || d.parent || '');
        setIssueType(d.issueType);
      },
      () => {},
    );
  }, [item.id]);

  const key = project.trim().toUpperCase();
  useEffect(() => {
    if (!PROJECT_KEY.test(key)) return setTypes([]);
    let live = true;
    const t = setTimeout(() => {
      api.issueTypes(key).then(
        (list) => {
          if (!live) return;
          setTypes(list);
          setError(null);
        },
        (e: Error) => live && (setTypes([]), setError(e.message)),
      );
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [key]);

  const parentKey = parent.trim().toUpperCase();
  const valid = PROJECT_KEY.test(key) && issueType.trim() !== '' && summary.trim() !== '' && (parentKey === '' || TICKET_KEY.test(parentKey));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api.createTicket(item.id, { project: key, issueType, summary, description, parent: parentKey || null, assignToMe });
      onDone(r.ticket.key);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  const typeNames = types.length > 0 ? types.map((t) => t.name) : [issueType];
  return (
    <form className="card create-ticket" onSubmit={submit}>
      <h3>Create in Jira</h3>
      <div className="form-grid">
        <label htmlFor="ct-project">Project</label>
        <input id="ct-project" value={project} onChange={(e) => setProject(e.target.value)} placeholder="SNAP" />
        <label htmlFor="ct-type">Type</label>
        <select id="ct-type" value={issueType} onChange={(e) => setIssueType(e.target.value)}>
          {typeNames.includes(issueType) ? null : <option value={issueType}>{issueType}</option>}
          {typeNames.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
        <label htmlFor="ct-parent">Under</label>
        <input id="ct-parent" value={parent} onChange={(e) => setParent(e.target.value)} placeholder="Epic key, like SNAP-12 (optional)" />
        <label htmlFor="ct-summary">Summary</label>
        <input id="ct-summary" value={summary} maxLength={255} onChange={(e) => setSummary(e.target.value)} />
        <label htmlFor="ct-desc">Description</label>
        <textarea id="ct-desc" rows={4} value={description} onChange={(e) => setDescription(e.target.value)} />
      </div>
      <label className="check small">
        <input type="checkbox" checked={assignToMe} onChange={(e) => setAssignToMe(e.target.checked)} /> Assign it to me
      </label>
      {error && <p className="error small">{error}</p>}
      <div className="row-actions">
        <button type="submit" className="btn primary small" disabled={busy || !valid}>
          {busy ? 'Creating…' : 'Create ticket'}
        </button>
        <button type="button" className="btn small" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
