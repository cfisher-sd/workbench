import { describe, expect, it } from 'vitest';
import { editTaskList, parseTaskList } from '../taskList.ts';

const FILE = ['# Shopping', '', 'Starter tier.', '- [ ] Chef’s knife', '* [x] Cast iron', '  + [X] Lid', '- not a task', '- [ ]   ', '- [ ] Thermometer  ', ''].join('\n');

describe('tasks.md', () => {
  it('reads checkbox lines, and nothing else', () => {
    expect(parseTaskList(FILE)).toEqual([
      { line: 3, done: false, text: 'Chef’s knife' },
      { line: 4, done: true, text: 'Cast iron' },
      { line: 5, done: true, text: 'Lid' },
      { line: 8, done: false, text: 'Thermometer' },
    ]);
    expect(parseTaskList('')).toEqual([]);
    expect(parseTaskList('- [ ] a\r\n- [x] b\r\n')).toEqual([
      { line: 0, done: false, text: 'a' },
      { line: 1, done: true, text: 'b' },
    ]);
  });

  it('adds after the last line, as one plain line', () => {
    expect(editTaskList(FILE, { op: 'add', text: '  Sheet\npans ' }).split('\n').slice(-3)).toEqual(['- [ ] Thermometer  ', '- [ ] Sheet pans', '']);
    expect(editTaskList('', { op: 'add', text: 'First' })).toBe('- [ ] First\n');
    expect(editTaskList('# T\n\n\n', { op: 'add', text: 'x' })).toBe('# T\n- [ ] x\n');
    expect(() => editTaskList(FILE, { op: 'add', text: '  ' })).toThrow('needs some text');
  });

  it('ticks, renames and removes only its own line, keeping its bullet and indent', () => {
    const ticked = editTaskList(FILE, { op: 'tick', line: 5, expect: 'Lid', done: false });
    expect(ticked.split('\n')[5]).toBe('  + [ ] Lid');
    expect(ticked.split('\n').filter((_, i) => i !== 5)).toEqual(FILE.split('\n').filter((_, i) => i !== 5));
    expect(editTaskList(FILE, { op: 'rename', line: 4, expect: 'Cast iron', text: 'Cast iron, 10"' }).split('\n')[4]).toBe('* [x] Cast iron, 10"');
    const gone = editTaskList(FILE, { op: 'remove', line: 3, expect: 'Chef’s knife' });
    expect(parseTaskList(gone).map((t) => t.text)).toEqual(['Cast iron', 'Lid', 'Thermometer']);
    expect(gone).toContain('Starter tier.');
  });

  it('refuses when the line isn’t that task any more', () => {
    expect(() => editTaskList(FILE, { op: 'tick', line: 3, expect: 'Cast iron', done: true })).toThrow('changed');
    expect(() => editTaskList(FILE, { op: 'remove', line: 2, expect: 'Starter tier.' })).toThrow('changed');
    expect(() => editTaskList(FILE, { op: 'remove', line: 40, expect: 'x' })).toThrow('changed');
  });
});
