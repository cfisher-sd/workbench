// A folder's tasks.md: simple, single-line tasks (reminders, to-dos), one checkbox line each. Nothing
// else about them is kept: no dates, links or notes. Anything in the file that isn't a checkbox line
// (headings, prose) is left as it is; edits touch only the line they're for.

export const TASKS_FILE = 'tasks.md';
export const TASK_MAX = 300;

/** One task: which line of the file it's on (from 0), whether it's ticked, and its text. */
export interface TaskLine {
  line: number;
  done: boolean;
  text: string;
}

export type TaskEdit =
  | { op: 'add'; text: string }
  | { op: 'tick'; line: number; expect: string; done: boolean }
  | { op: 'rename'; line: number; expect: string; text: string }
  | { op: 'remove'; line: number; expect: string };

export class TaskListError extends Error {}

// `- [ ] text`, `* [x] text`, `+ [X] text`, at any indent.
const LINE = /^(\s*[-*+]\s+\[)([ xX])(\]\s+)(.*?)\s*$/;

export function parseTaskList(text: string): TaskLine[] {
  const out: TaskLine[] = [];
  text.split('\n').forEach((raw, line) => {
    const m = LINE.exec(raw.replace(/\r$/, ''));
    if (m && m[4]!.trim()) out.push({ line, done: m[2] !== ' ', text: m[4]!.trim() });
  });
  return out;
}

/** A task's text as one plain line. */
export function cleanTask(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, TASK_MAX);
}

/**
 * The file after one edit. A tick, rename or remove names its line and the text expected there: if the
 * file has changed underneath (that line isn't that task any more), it refuses rather than guess.
 */
export function editTaskList(text: string, edit: TaskEdit): string {
  const lines = text.split('\n');
  if (edit.op === 'add') {
    const t = cleanTask(edit.text);
    if (!t) throw new TaskListError('A task needs some text.');
    // After the last line with anything on it.
    let end = lines.length;
    while (end > 0 && lines[end - 1]!.trim() === '') end--;
    return [...lines.slice(0, end), `- [ ] ${t}`, ''].join('\n');
  }
  const at = lines[edit.line];
  const m = at === undefined ? null : LINE.exec(at.replace(/\r$/, ''));
  if (!m || m[4]!.trim() !== edit.expect) throw new TaskListError('The task list changed while you were looking: have another look and try again.');
  if (edit.op === 'remove') return [...lines.slice(0, edit.line), ...lines.slice(edit.line + 1)].join('\n');
  if (edit.op === 'tick') lines[edit.line] = `${m[1]}${edit.done ? 'x' : ' '}${m[3]}${m[4]}`;
  else {
    const t = cleanTask(edit.text);
    if (!t) throw new TaskListError('A task needs some text.');
    lines[edit.line] = `${m[1]}${m[2]}${m[3]}${t}`;
  }
  return lines.join('\n');
}
