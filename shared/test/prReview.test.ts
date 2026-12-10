import { describe, expect, it } from 'vitest';
import { commentableLines, draftsFrom, exitOutcome, mergeDrafts, parseLocation, readLog, reviewPayload, type Draft } from '../prReview.ts';

const DIFF = `diff --git a/src/A.cs b/src/A.cs
--- a/src/A.cs
+++ b/src/A.cs
@@ -10,3 +10,4 @@ class A
 a
+b
 c
 d
@@ -40 +41 @@
-x
+y
diff --git a/gone.txt b/gone.txt
--- a/gone.txt
+++ /dev/null
@@ -1 +0,0 @@
-z
`;

const draft = (p: Partial<Draft>): Draft => ({ id: 'd', claimId: null, severity: 'major', path: null, line: null, inline: false, body: 'b', include: true, edited: false, ...p });

describe('commentableLines', () => {
  it('takes the new side of every hunk and skips deleted files', () => {
    const m = commentableLines(DIFF);
    expect([...m.get('src/A.cs')!].sort((a, b) => a - b)).toEqual([10, 11, 12, 13, 41]);
    expect(m.has('gone.txt')).toBe(false);
  });
});

describe('parseLocation', () => {
  it('reads the forms the skill writes', () => {
    expect(parseLocation('src/A.cs:142')).toEqual({ path: 'src/A.cs', line: 142 });
    expect(parseLocation('`src/A.cs:142-150`')).toEqual({ path: 'src/A.cs', line: 142 });
    expect(parseLocation('src/A.cs:7 (Run)')).toEqual({ path: 'src/A.cs', line: 7 });
    expect(parseLocation('src/A.cs')).toEqual({ path: 'src/A.cs', line: null });
    expect(parseLocation('')).toEqual({ path: null, line: null });
  });
});

describe('draftsFrom', () => {
  const claims = [
    { claim_id: 'C1', title: 'Off by one', severity: 'minor', location: 'src/A.cs:11', description: 'desc' },
    { claim_id: 'C2', title: 'Leak', severity: 'major', location: 'src/A.cs:99' },
    { claim_id: 'C3', title: 'Wrong', severity: 'critical', location: 'src/B.cs:1' },
  ];
  const verdicts = [
    { claim_id: 'C1', verdict: 'valid', analysis: 'It is.' },
    { claim_id: 'C2', verdict: 'valid', severity: 'Major' },
    { claim_id: 'C3', verdict: 'invalid' },
    { claim_id: 'C1', verdict: 'valid' },
  ];
  const drafts = draftsFrom(claims, verdicts, commentableLines(DIFF), (n) => `x${n}`);

  it('keeps only upheld claims, once each, most severe first', () => {
    expect(drafts.map((d) => d.claimId)).toEqual(['C2', 'C1']);
  });

  it('puts a draft on its line only when the diff has it', () => {
    const [c2, c1] = drafts;
    expect(c1).toMatchObject({ path: 'src/A.cs', line: 11, inline: true, severity: 'minor' });
    expect(c1!.body).toBe('**[C1] Minor**: Off by one\n\nIt is.');
    expect(c2).toMatchObject({ inline: false, severity: 'major' });
    expect(c2!.body.startsWith('**Location:** `src/A.cs:99`')).toBe(true);
  });
});

describe('mergeDrafts', () => {
  it('keeps edited and written drafts and replaces the rest', () => {
    const old = [draft({ id: 'a', claimId: 'C1', edited: true }), draft({ id: 'b', claimId: 'C2' }), draft({ id: 'c' })];
    const fresh = [draft({ id: 'n1', claimId: 'C1' }), draft({ id: 'n2', claimId: 'C2' }), draft({ id: 'n3', claimId: 'C9' })];
    expect(mergeDrafts(old, fresh).map((d) => d.id)).toEqual(['a', 'c', 'n2', 'n3']);
  });
});

describe('exitOutcome', () => {
  it('names the retry for each stop', () => {
    expect(exitOutcome(0)).toEqual({ status: 'done', message: null, retry: null });
    expect(exitOutcome(2).retry?.flag).toBe('--force');
    expect(exitOutcome(3).retry?.flag).toBe('--audit-all-files');
    expect(exitOutcome(4).retry?.flag).toBe('--resume');
    expect(exitOutcome(null).status).toBe('stopped');
    expect(exitOutcome(1)).toMatchObject({ status: 'failed', retry: { flag: '' } });
  });
});

describe('readLog', () => {
  it('takes the last phase and the exit code', () => {
    const log = '[review] Phase 1: scope\nnoise\n[review] Phase 3: validate (12 claims)\n[review] EXIT_CODE=0\n';
    expect(readLog(log)).toEqual({ phase: 'Phase 3: validate (12 claims)', exitCode: 0 });
    expect(readLog('')).toEqual({ phase: null, exitCode: null });
  });
});

describe('reviewPayload', () => {
  it('sends kept inline drafts as comments and the rest in the body', () => {
    const p = reviewPayload(
      {
        headSha: 'abc',
        drafts: [
          draft({ path: 'src/A.cs', line: 11, inline: true, body: ' inline ' }),
          draft({ path: 'src/A.cs', line: 99, body: 'general' }),
          draft({ body: 'dropped', include: false }),
          draft({ body: '   ' }),
        ],
      },
      'REQUEST_CHANGES',
      ' Summary ',
    );
    expect(p).toEqual({
      commit_id: 'abc',
      event: 'REQUEST_CHANGES',
      body: 'Summary\n\n---\n\ngeneral',
      comments: [{ path: 'src/A.cs', line: 11, side: 'RIGHT', body: 'inline' }],
    });
  });
});
