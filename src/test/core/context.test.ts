import { describe, it, expect } from 'vitest';
import { SpecFileData, buildWorkspace, compileContext, contextDrift, hashText } from '../../core';

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const EXECUTION = [
  'Chapter preamble.',
  '',
  '# Execution <!-- section:id="execution" -->',
  '',
  'Root body. See also [[03-context#size|Size]].',
  '',
  '## Runs <!-- section:id="runs" -->',
  '',
  'Runs body, links to [[#usage]], to its own parent [[#execution]] and to [[04-glossary]].',
  '',
  '### Lifecycle',
  '',
  'Lifecycle body mentions [[03-context#revision]].',
  '',
  '### Cancel',
  '',
  'Cancel body.',
  '',
  '## Usage <!-- section:id="usage" -->',
  '',
  'Usage body links onward to [[03-context#size]].',
  '',
  '## Sibling',
  '',
  'SIBLING-ONLY TEXT.',
].join('\n');

const CONTEXT = [
  '# Context',
  '',
  '## Format',
  '',
  'Format body.',
  '',
  '### Tags',
  '',
  'Tags body.',
  '',
  '## Revision',
  '',
  'Revision body.',
  '',
  '## Size',
  '',
  'Size body.',
].join('\n');

const GLOSSARY = ['Glossary preamble.', '', '# Terms', '', '## Slice', '', 'A slice.'].join('\n');

const files = (execution = EXECUTION, extra: SpecFileData[] = []) => [
  file('02-execution.md', execution),
  file('03-context.md', CONTEXT),
  file('04-glossary.md', GLOSSARY),
  ...extra,
];

const roleRefs = (ctx: { parts: Array<{ role: string; ref: string }> }, ...roles: string[]) =>
  ctx.parts.filter((p) => roles.includes(p.role)).map((p) => p.ref);

describe('compileContext', () => {
  it('returns null for an unknown section', () => {
    expect(compileContext(buildWorkspace(files()), 'nope#nope', 'slice')).toBeNull();
  });

  it('includes the preamble and ancestors top-down, but never siblings', () => {
    const ctx = compileContext(buildWorkspace(files()), '02-execution#lifecycle', 'slice')!;
    expect(roleRefs(ctx, 'preamble', 'lineage')).toEqual(['02-execution', '02-execution#execution', '02-execution#runs']);
    expect(ctx.text).toContain('Chapter preamble.');
    expect(ctx.text).toContain('Root body.');
    expect(ctx.text).not.toContain('SIBLING-ONLY TEXT');
    expect(ctx.text).not.toContain('Cancel body.');
  });

  it('follows links from the target only, one step, in reading order', () => {
    const ctx = compileContext(buildWorkspace(files()), '02-execution#runs', 'slice')!;
    // The chapter link comes first, then sections in document order. The parent is lineage, not a reference.
    expect(roleRefs(ctx, 'reference')).toEqual(['04-glossary', '02-execution#usage']);
    // Usage links to Size, but that is a second hop; the root links to Size, but the root is lineage.
    expect(ctx.text).not.toContain('Size body.');
    expect(ctx.text.match(/Root body\./g)).toHaveLength(1);
  });

  it('does not inherit the links of its ancestors', () => {
    const ctx = compileContext(buildWorkspace(files()), '02-execution#cancel', 'slice')!;
    expect(roleRefs(ctx, 'reference')).toEqual([]);
    // The brief names the block, so look for the block itself.
    expect(ctx.text).not.toContain('\n<references>\n');
  });

  it('describes a linked chapter by its preamble and outline', () => {
    const ctx = compileContext(buildWorkspace(files()), '02-execution#runs', 'slice')!;
    expect(ctx.text).toContain('<chapter key="04-glossary" title="Terms">');
    expect(ctx.text).toContain('Glossary preamble.');
    expect(ctx.text).toContain('- Terms (04-glossary#terms)');
    expect(ctx.text).not.toContain('A slice.');
  });

  it('names the subsections of a referenced section without including them', () => {
    const ws = buildWorkspace(files(EXECUTION.replace('Cancel body.', 'Cancel body, see [[03-context#format]].')));
    const ctx = compileContext(ws, '02-execution#cancel', 'slice')!;
    expect(ctx.text).toContain('Format body.\n\nSubsections, not included here:\n- Tags (03-context#tags)');
    expect(ctx.text).not.toContain('Tags body.');
  });

  it('puts the target last and keeps a slice to its own body', () => {
    const ctx = compileContext(buildWorkspace(files()), '02-execution#runs', 'slice')!;
    const targetAt = ctx.text.indexOf('<target ');
    expect(targetAt).toBeGreaterThan(ctx.text.indexOf('</outline>'));
    const target = ctx.text.slice(targetAt);
    expect(target).toContain('## Runs\n\nRuns body');
    expect(target).not.toContain('section:id');
    expect(target).not.toContain('Lifecycle body');
    expect(ctx.parts[ctx.parts.length - 1]).toMatchObject({ role: 'target', ref: '02-execution#runs' });
    expect(ctx.coveredRefs).toEqual(['02-execution#runs']);
  });

  it('shows where the target sits among its parent, siblings and subsections', () => {
    const ctx = compileContext(buildWorkspace(files()), '02-execution#runs', 'slice')!;
    const outline = ctx.text.slice(ctx.text.indexOf('<outline>'), ctx.text.indexOf('</outline>'));
    expect(outline).toContain(
      [
        '- Execution (02-execution#execution)',
        '  - Runs (02-execution#runs)  <- the target',
        '    - Lifecycle (02-execution#lifecycle)',
        '    - Cancel (02-execution#cancel)',
        '  - Usage (02-execution#usage)',
        '  - Sibling (02-execution#sibling)',
      ].join('\n')
    );
  });

  it('includes every subsection for a chain, and their links count as references', () => {
    const ws = buildWorkspace(files());
    const chain = compileContext(ws, '02-execution#runs', 'chain')!;
    const target = chain.text.slice(chain.text.indexOf('<target '));
    expect(target).toContain('### Lifecycle\n\nLifecycle body');
    expect(target).toContain('### Cancel\n\nCancel body.');
    expect(roleRefs(chain, 'reference')).toEqual(['04-glossary', '02-execution#usage', '03-context#revision']);
    expect(chain.coveredRefs).toEqual(['02-execution#runs', '02-execution#lifecycle', '02-execution#cancel']);
    expect(chain.text).toContain('<- the target, with everything beneath it');
    expect(roleRefs(compileContext(ws, '02-execution#runs', 'slice')!, 'reference')).not.toContain('03-context#revision');
  });

  it('lists every section whose text is included', () => {
    const ctx = compileContext(buildWorkspace(files()), '02-execution#runs', 'chain')!;
    expect([...ctx.includedRefs].sort()).toEqual(
      [
        '02-execution#execution',
        '02-execution#runs',
        '02-execution#lifecycle',
        '02-execution#cancel',
        '02-execution#usage',
        '03-context#revision',
      ].sort()
    );
  });

  it('is deterministic and reports its size', () => {
    const a = compileContext(buildWorkspace(files()), '02-execution#runs', 'slice')!;
    const b = compileContext(buildWorkspace([...files()].reverse()), '02-execution#runs', 'slice')!;
    expect(b.text).toBe(a.text);
    expect(b.revision).toBe(a.revision);
    expect(a.chars).toBe(a.text.length);
    expect(a.tokensEstimate).toBe(Math.ceil(a.text.length / 4));
    expect(a.text).toContain(`revision="${a.revision}"`);
  });

  it('gives the same revision to LF and CRLF copies of a file', () => {
    const lf = compileContext(buildWorkspace(files()), '02-execution#runs', 'slice')!;
    const crlf = compileContext(buildWorkspace(files(EXECUTION.replace(/\n/g, '\r\n'))), '02-execution#runs', 'slice')!;
    expect(crlf.revision).toBe(lf.revision);
  });

  it('changes revision when included text changes, and only then', () => {
    const base = compileContext(buildWorkspace(files()), '02-execution#lifecycle', 'slice')!;
    const revisionWith = (execution: string, context = CONTEXT) =>
      compileContext(
        buildWorkspace([file('02-execution.md', execution), file('03-context.md', context), file('04-glossary.md', GLOSSARY)]),
        '02-execution#lifecycle',
        'slice'
      )!.revision;

    expect(revisionWith(EXECUTION.replace('SIBLING-ONLY TEXT.', 'Different sibling.'))).toBe(base.revision);
    // A sibling's title appears in the outline, which is orientation and not part of the revision.
    expect(revisionWith(EXECUTION.replace('### Cancel', '### Stop'))).toBe(base.revision);
    expect(revisionWith(EXECUTION.replace('Root body.', 'Root body, revised.'))).not.toBe(base.revision);
    expect(revisionWith(EXECUTION, CONTEXT.replace('Revision body.', 'Changed.'))).not.toBe(base.revision);
  });

  it('gives slice and chain different revisions, and ignores the brief', () => {
    const ws = buildWorkspace(files());
    const slice = compileContext(ws, '02-execution#usage', 'slice')!;
    const chain = compileContext(ws, '02-execution#usage', 'chain')!;
    expect(slice.revision).not.toBe(chain.revision);
    const otherDir = compileContext(ws, '02-execution#usage', 'slice', { specDir: 'docs/spec' })!;
    expect(otherDir.revision).toBe(slice.revision);
    expect(otherDir.text).toContain('`docs/spec/`');
  });

  it('escapes titles used as attributes', () => {
    const ws = buildWorkspace([file('a.md', '# Top\n\n## "Quoted" <tag> & more\n\nBody.')]);
    const ctx = compileContext(ws, 'a#quoted-tag-more', 'slice')!;
    expect(ctx.text).toContain('title="&quot;Quoted&quot; &lt;tag&gt; &amp; more"');
  });

  it('renames its tags when the specification quotes one of them', () => {
    const ws = buildWorkspace([file('a.md', '# Format\n\nThe block ends with `</target>` and `</lineage-2>`.')]);
    const ctx = compileContext(ws, 'a#format', 'slice')!;
    expect(ctx.text).toContain('<target-3 ref="a#format"');
    expect(ctx.text.trimEnd().endsWith('</sakuban_run-3>')).toBe(true);
    expect(ctx.text).toContain('The <target-3> block is what to build.');
    // The quoted text itself is untouched.
    expect(ctx.text).toContain('The block ends with `</target>` and `</lineage-2>`.');
  });
});

describe('pinned context', () => {
  const CONVENTIONS = ['---', 'context: always', '---', '', '# Conventions', '', 'Use bun.', '', '## Testing', '', 'Write tests first.'].join('\n');
  const pinnedFiles = (execution = EXECUTION) => files(execution, [file('00-conventions.md', CONVENTIONS)]);

  it('sends a pinned chapter with every run, first', () => {
    const ctx = compileContext(buildWorkspace(pinnedFiles()), '02-execution#cancel', 'slice')!;
    expect(ctx.parts[0]).toMatchObject({ role: 'pinned', ref: '00-conventions' });
    expect(ctx.text.indexOf('<pinned>')).toBeLessThan(ctx.text.indexOf('<lineage>'));
    expect(ctx.text).toContain('# Conventions\n\nUse bun.\n\n## Testing\n\nWrite tests first.');
    expect(ctx.includedRefs).toEqual(expect.arrayContaining(['00-conventions#conventions', '00-conventions#testing']));
  });

  it('does not repeat a pinned chapter when the target lives in it', () => {
    const ctx = compileContext(buildWorkspace(pinnedFiles()), '00-conventions#testing', 'slice')!;
    expect(roleRefs(ctx, 'pinned')).toEqual([]);
    expect(ctx.text.match(/Use bun\./g)).toHaveLength(1);
  });

  it('pins a single section and everything beneath it with a marker attribute', () => {
    const execution = EXECUTION.replace('## Usage <!-- section:id="usage" -->', '## Usage <!-- section:id="usage" context="always" -->');
    const ws = buildWorkspace(files(execution));
    const elsewhere = compileContext(ws, '03-context#size', 'slice')!;
    expect(roleRefs(elsewhere, 'pinned')).toEqual(['02-execution#usage']);
    // Already pinned, so a link to it is not also a reference.
    expect(roleRefs(compileContext(ws, '02-execution#runs', 'slice')!, 'reference')).toEqual(['04-glossary']);
    // Not pinned onto itself.
    expect(roleRefs(compileContext(ws, '02-execution#usage', 'slice')!, 'pinned')).toEqual([]);
  });

  it('changes the revision of every run when pinned text changes', () => {
    const before = compileContext(buildWorkspace(pinnedFiles()), '02-execution#cancel', 'slice')!;
    const after = compileContext(
      buildWorkspace(files(EXECUTION, [file('00-conventions.md', CONVENTIONS.replace('Use bun.', 'Use npm.'))])),
      '02-execution#cancel',
      'slice'
    )!;
    expect(after.revision).not.toBe(before.revision);
    expect(contextDrift(before.parts, after.parts)).toEqual({ target: false, context: ['00-conventions'] });
  });
});

describe('lineage across chapters', () => {
  const DETAIL = ['---', 'parent: "[[02-execution#runs]]"', '---', '', 'Detail preamble.', '', '# Run records', '', 'Records body.', '', '## Fields', '', 'Fields body.'].join(
    '\n'
  );

  it('continues the lineage of the section a chapter declares as its parent', () => {
    const ws = buildWorkspace(files(EXECUTION, [file('05-run-records.md', DETAIL)]));
    const ctx = compileContext(ws, '05-run-records#fields', 'slice')!;
    expect(ctx.parts.filter((p) => p.role !== 'target').map((p) => `${p.role}:${p.ref}`)).toEqual([
      'preamble:02-execution',
      'lineage:02-execution#execution',
      'lineage:02-execution#runs',
      'preamble:05-run-records',
      'lineage:05-run-records#run-records',
    ]);
    expect(ctx.text).toContain('Runs body');
    expect(ctx.text).not.toContain('Lifecycle body');
  });

  it('ignores a parent that does not resolve or that loops', () => {
    const loopA = ['---', 'parent: "[[b#b]]"', '---', '# A', '', 'A body.'].join('\n');
    const loopB = ['---', 'parent: "[[a#a]]"', '---', '# B', '', 'B body.'].join('\n');
    const looped = compileContext(buildWorkspace([file('a.md', loopA), file('b.md', loopB)]), 'a#a', 'slice')!;
    expect(roleRefs(looped, 'lineage')).toEqual(['b#b']);

    const dangling = ['---', 'parent: "[[nowhere#x]]"', '---', '# A', '', 'A body.'].join('\n');
    expect(roleRefs(compileContext(buildWorkspace([file('a.md', dangling)]), 'a#a', 'slice')!, 'lineage')).toEqual([]);
  });
});

describe('contextDrift', () => {
  const compile = (execution: string, ref = '02-execution#lifecycle') => compileContext(buildWorkspace(files(execution)), ref, 'slice')!;

  it('is null when nothing the run was given has changed', () => {
    expect(contextDrift(compile(EXECUTION).parts, compile(EXECUTION.replace('SIBLING-ONLY TEXT.', 'x')).parts)).toBeNull();
  });

  it('separates a changed target from changed context', () => {
    const base = compile(EXECUTION).parts;
    expect(contextDrift(base, compile(EXECUTION.replace('Lifecycle body', 'New lifecycle body')).parts)).toEqual({ target: true, context: [] });
    expect(contextDrift(base, compile(EXECUTION.replace('Root body.', 'Root, revised.')).parts)).toEqual({
      target: false,
      context: ['02-execution#execution'],
    });
  });

  it('reports references that were added or dropped', () => {
    const base = compile(EXECUTION).parts;
    const dropped = compile(EXECUTION.replace(' mentions [[03-context#revision]]', '')).parts;
    expect(contextDrift(base, dropped)).toEqual({ target: true, context: ['03-context#revision'] });
  });
});
