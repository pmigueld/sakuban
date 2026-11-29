import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { ContextPart, RunScope, buildWorkspace, compileContext, contextDrift, getAncestors, hashText, shortRevision } from '../../core';
import { fileData, specFromPlans, specPlansArbitrary, withLineEndings } from './coreArbitraries';

const CONTEXT_RUNS = 80;

function tokenOf(ref: string): string {
  const [key, id] = ref.split('#');
  const chapter = Number(key.split('-')[0]) - 1;
  const section = Number(id.slice(1).split('-')[1]);
  return `token-${chapter}-${section}`;
}

function countOf(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

function mutatingBody(files: ReturnType<typeof specFromPlans>, ref: string): ReturnType<typeof specFromPlans> {
  const [key] = ref.split('#');
  const token = tokenOf(ref);
  return files.map((file) => (file.path === `${key}.md` ? fileData(file.path, file.content.replace(token, `${token}-changed`)) : file));
}

function roleGroup(role: ContextPart['role']): number {
  if (role === 'pinned') return 0;
  if (role === 'reference') return 2;
  if (role === 'target') return 3;
  return 1;
}

function keys(parts: readonly ContextPart[]): string[] {
  return parts.map((part) => `${part.role}:${part.ref}:${part.hash}`).sort();
}

function sample<T>(items: readonly T[], seed: number): T {
  return items[seed % items.length];
}


const TIMEOUT = 30_000;

describe('context invariants', () => {
  it('compiles for exactly the sections that exist, and its last part is the target', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(specPlansArbitrary, fc.nat({ max: 1000003 }), (plans, seed) => {
        const workspace = buildWorkspace(specFromPlans(plans));
        const target = sample(workspace.sections, seed);
        for (const scope of ['slice', 'chain'] as const) {
          const context = compileContext(workspace, target.ref, scope)!;
          expect(context).not.toBeNull();
          expect(context.targetRef).toBe(target.ref);
          expect(context.parts[context.parts.length - 1]).toMatchObject({ role: 'target', ref: target.ref });
          expect(context.coveredRefs).toEqual(
            scope === 'slice'
              ? [target.ref]
              : [
                  target.ref,
                  ...workspace
                    .chapterByKey.get(target.chapterKey)!
                    .sections.filter((other) => other.headingLine > target.headingLine && other.headingLine < target.subtreeEndLine)
                    .map((other) => other.ref),
                ]
          );
        }
        expect(compileContext(workspace, 'nowhere#nowhere', 'slice')).toBeNull();
        expect(compileContext(workspace, `${target.chapterKey}#nowhere-${seed}`, 'slice')).toBeNull();
      }),
      { numRuns: CONTEXT_RUNS }
    );
  });

  it('lists each included section once, includes its body once, and includes no other section’s body', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(specPlansArbitrary, fc.nat({ max: 1000003 }), (plans, seed) => {
        const workspace = buildWorkspace(specFromPlans(plans));
        const target = sample(workspace.sections, seed);
        for (const scope of ['slice', 'chain'] as const) {
          const context = compileContext(workspace, target.ref, scope)!;
          expect(new Set(context.includedRefs).size).toBe(context.includedRefs.length);
          for (const ref of context.includedRefs) expect(workspace.sectionByRef.has(ref)).toBe(true);
          for (const section of workspace.sections) {
            const appearances = countOf(context.text, tokenOf(section.ref));
            if (context.includedRefs.includes(section.ref)) expect(appearances).toBe(1);
            else expect(appearances).toBe(0);
          }
          expect(context.parts.map((part) => `${part.role}:${part.ref}`)).toEqual(
            [...new Set(context.parts.map((part) => `${part.role}:${part.ref}`))]
          );
        }
      }),
      { numRuns: CONTEXT_RUNS }
    );
  });

  it('puts the target’s own ancestors in top-down order and every part in pinned, lineage, references, target order', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(specPlansArbitrary, fc.nat({ max: 1000003 }), (plans, seed) => {
        const workspace = buildWorkspace(specFromPlans(plans));
        const target = sample(workspace.sections, seed);
        const context = compileContext(workspace, target.ref, 'slice')!;
        const ranks = context.parts.map((part) => roleGroup(part.role));
        expect([...ranks].sort((a, b) => a - b)).toEqual(ranks);
        const ownAncestors = getAncestors(workspace, target);
        const lineageSections = context.parts.filter((part) => part.role === 'lineage').map((part) => part.ref);
        for (const ancestor of ownAncestors) expect(lineageSections).toContain(ancestor.ref);
        expect(lineageSections.filter((ref) => ownAncestors.some((ancestor) => ancestor.ref === ref))).toEqual(
          ownAncestors.map((ancestor) => ancestor.ref)
        );
      }),
      { numRuns: CONTEXT_RUNS }
    );
  });

  it('a slice leaves out every subsection’s text and a chain carries all of them in document order', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(specPlansArbitrary, fc.nat({ max: 1000003 }), (plans, seed) => {
        const workspace = buildWorkspace(specFromPlans(plans));
        const target = sample(workspace.sections, seed);
        const descendants = workspace
          .chapterByKey.get(target.chapterKey)!
          .sections.filter((other) => other.headingLine > target.headingLine && other.headingLine < target.subtreeEndLine);
        const slice = compileContext(workspace, target.ref, 'slice')!;
        const chain = compileContext(workspace, target.ref, 'chain')!;
        for (const descendant of descendants) {
          expect(countOf(slice.text, tokenOf(descendant.ref))).toBe(slice.includedRefs.includes(descendant.ref) ? 1 : 0);
        }
        const carried = descendants.filter((descendant) => !slice.includedRefs.includes(descendant.ref));
        for (const descendant of carried) expect(countOf(chain.text, tokenOf(descendant.ref))).toBe(1);
        expect(chain.coveredRefs).toEqual([target.ref, ...descendants.map((descendant) => descendant.ref)]);
      }),
      { numRuns: CONTEXT_RUNS }
    );
  });

  it('pinned text comes first, a pinned chapter is sent with every run elsewhere, and a pinned ancestor of the target is not repeated', { timeout: TIMEOUT }, () => {
    const files = [
      fileData('00-rules.md', '---\ncontext: always\n---\n\n# Rules\n\nRule body.\n\ntoken-0-0'),
      fileData('01-target.md', '---\ntitle: Target chapter\n---\n\n# Target <!-- section:id="target" -->\n\nTarget body.\n\ntoken-1-0\n\n## Pinned ancestor <!-- section:id="ancestor" context="always" -->\n\nAncestor body.\n\ntoken-1-1\n\n### Child <!-- section:id="child" -->\n\nChild body.\n\ntoken-1-2'),
      fileData('02-other.md', '# Other <!-- section:id="other" -->\n\nOther body.\n\ntoken-2-0'),
    ];
    const workspace = buildWorkspace(files);
    const context = compileContext(workspace, '01-target#child', 'slice')!;
    expect(context.parts[0]).toMatchObject({ role: 'pinned', ref: '00-rules', title: 'Rules' });
    expect(context.parts.filter((part) => part.role === 'pinned').length).toBe(1);
    expect(countOf(context.text, 'token-0-0')).toBe(1);
    expect(countOf(context.text, 'token-1-1')).toBe(1);
    expect(context.includedRefs).toContain('01-target#ancestor');
    expect(context.includedRefs).not.toContain('02-other#other');
    const elsewhere = compileContext(workspace, '02-other#other', 'slice')!;
    expect(countOf(elsewhere.text, 'token-0-0')).toBe(1);
    expect(countOf(elsewhere.text, 'token-1-1')).toBe(1);
  });

  it('the same specification compiles to the same text and revision whatever order the files arrive in, and only the context text moves the revision', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(specPlansArbitrary, fc.nat({ max: 1000003 }), (plans, targetSeed) => {
        const files = specFromPlans(plans);
        const workspace = buildWorkspace(files);
        const target = sample(workspace.sections, targetSeed);
        const again = buildWorkspace([...files].reverse());
        for (const scope of ['slice', 'chain'] as const) {
          const first = compileContext(workspace, target.ref, scope)!;
          const second = compileContext(again, target.ref, scope)!;
          expect(second.text).toBe(first.text);
          expect(second.revision).toBe(first.revision);
          expect(second.parts).toEqual(first.parts);
          const windows = compileContext(buildWorkspace(withLineEndings(files, '\r\n')), target.ref, scope)!;
          expect(windows.revision).toBe(first.revision);
          expect(windows.text).toBe(first.text);
          expect(first.chars).toBe(first.text.length);
          expect(first.tokensEstimate).toBe(Math.ceil(first.text.length / 4));
          expect(shortRevision(first.revision)).toBe(first.revision.slice(0, 8));
          expect(first.text).toContain(`revision="${first.revision}"`);
          expect(first.text).toContain(`scope="${scope}"`);
        }
      }),
      { numRuns: CONTEXT_RUNS }
    );
  });

  it('changing a section outside the context leaves text and revision identical, and changing one inside changes the revision', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(specPlansArbitrary, fc.nat({ max: 1000003 }), fc.nat({ max: 1000003 }), (plans, targetSeed, sectionSeed) => {
        const files = specFromPlans(plans);
        const workspace = buildWorkspace(files);
        const target = sample(workspace.sections, targetSeed);
        const other = sample(workspace.sections, sectionSeed);
        if (other.ref === target.ref) return;
        const context = compileContext(workspace, target.ref, 'slice')!;
        const changed = compileContext(buildWorkspace(mutatingBody(files, other.ref)), target.ref, 'slice')!;
        if (!context.includedRefs.includes(other.ref)) {
          expect(changed.text).toBe(context.text);
          expect(changed.revision).toBe(context.revision);
        } else {
          expect(changed.revision).not.toBe(context.revision);
          expect(changed.text).not.toBe(context.text);
        }
      }),
      { numRuns: CONTEXT_RUNS }
    );
  });

  it('changing only the brief’s folder or only an unincluded title leaves the revision alone', { timeout: TIMEOUT }, () => {
    const files = specFromPlans([
      {
        titled: true,
        pinned: false,
        parentSeed: null,
        sections: [
          { level: 1, pinned: false, links: [] },
          { level: 2, pinned: false, links: [] },
          { level: 2, pinned: false, links: [] },
        ],
      },
    ]);
    const workspace = buildWorkspace(files);
    const target = workspace.sections[1];
    const base = compileContext(workspace, target.ref, 'slice')!;
    expect(compileContext(workspace, target.ref, 'slice', { specDir: 'docs/spec' })!.revision).toBe(base.revision);
    expect(compileContext(workspace, target.ref, 'slice', { specDir: 'docs/spec' })!.text).toContain('`docs/spec/`');
    const retitled = files.map((file) => fileData(file.path, file.content.replace('Section 01-chapter1 s0-2', 'A renamed sibling')));
    expect(compileContext(buildWorkspace(retitled), target.ref, 'slice')!.revision).toBe(base.revision);
  });

  it('the revision is a hash of the parts and the scope: equal parts give equal revisions, and scope tells slices apart', { timeout: TIMEOUT }, () => {
    const files = specFromPlans([
      {
        titled: false,
        pinned: false,
        parentSeed: null,
        sections: [
          { level: 1, pinned: false, links: [0] },
          { level: 2, pinned: false, links: [] },
        ],
      },
      { titled: false, pinned: false, parentSeed: 0, sections: [{ level: 1, pinned: false, links: [] }] },
    ]);
    const workspace = buildWorkspace(files);
    const context = compileContext(workspace, '01-chapter1#s0-0', 'slice')!;
    expect(context.revision).toBe(hashText(['slice', ...context.parts.map((part) => `${part.role}:${part.ref}:${part.hash}`)].join('\n')));
    const same = compileContext(buildWorkspace([...files].reverse()), '01-chapter1#s0-0', 'slice')!;
    expect(same.revision).toBe(context.revision);
    expect(compileContext(workspace, '01-chapter1#s0-0', 'chain')!.revision).not.toBe(context.revision);
  });

  it('references put linked chapters first in chapter order, then linked sections in reading order', { timeout: TIMEOUT }, () => {
    const files = [
      fileData('01-target.md', '# Target <!-- section:id="target" -->\n\nSee [[05-later]], [[03-later#c]] and [[02-mid#m]].'),
      fileData('02-mid.md', '# M <!-- section:id="m" -->\n\nM body.'),
      fileData('03-later.md', '# C <!-- section:id="c" -->\n\nC body.'),
      fileData('05-later.md', '# B <!-- section:id="b" -->\n\nB preamble body.'),
    ];
    const workspace = buildWorkspace(files);
    const context = compileContext(workspace, '01-target#target', 'slice')!;
    expect(context.parts.filter((part) => part.role === 'reference').map((part) => part.ref)).toEqual(['05-later', '02-mid#m', '03-later#c']);
    expect(context.text).toContain('<chapter key="05-later" title="B">');
  });

  it('drift of a context with itself is null, and drift is null exactly when every listed part agrees', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(specPlansArbitrary, fc.nat({ max: 1000003 }), fc.nat({ max: 1000003 }), (plans, firstSeed, secondSeed) => {
        const files = specFromPlans(plans);
        const workspace = buildWorkspace(files);
        const target = sample(workspace.sections, firstSeed);
        const other = sample(workspace.sections, secondSeed);
        const before = compileContext(workspace, target.ref, 'slice')!;
        const now = compileContext(buildWorkspace(mutatingBody(files, other.ref)), target.ref, 'slice')!;
        expect(contextDrift(before.parts, before.parts)).toBeNull();
        const drift = contextDrift(before.parts, now.parts);
        const sameParts = JSON.stringify(keys(before.parts)) === JSON.stringify(keys(now.parts));
        expect(drift === null).toBe(sameParts);
        if (drift && drift.target) expect(keys(before.parts)).not.toEqual(keys(now.parts));
        if (drift) {
          expect(drift.context).not.toContain(target.ref);
          for (const ref of drift.context) {
            const was = before.parts.some((part) => part.ref === ref);
            const is = now.parts.some((part) => part.ref === ref);
            expect(was || is).toBe(true);
          }
        }
      }),
      { numRuns: CONTEXT_RUNS }
    );
  });

  it('a block whose text quotes a closing tag is given a suffix the text does not contain', { timeout: TIMEOUT }, () => {
    const files = [
      fileData('a.md', '# Top\n\nThe block ends with `</target>`.\n\n## Target\n\nBody.'),
      fileData('b.md', '# Other\n\nOther body.'),
    ];
    const workspace = buildWorkspace(files);
    const context = compileContext(workspace, 'a#target', 'slice')!;
    expect(context.text).toContain('<target-2 ref="a#target"');
    expect(context.text.trimEnd().endsWith('</sakuban_run-2>')).toBe(true);
    expect(context.text).toContain('The <target-2> block is what to build.');
    expect(context.text).toContain('`</target>`');
  });

  it('a title or folder that writes a tag makes the compiler stamp every tag past it, so no quoted text can close or open a block', () => {
    const siblingTitle = compileContext(buildWorkspace([fileData('a.md', '# Top\n\n## Sibling </target>\n\n## Target\n\nBody.')]), 'a#target', 'slice')!;
    const closingSuffix = /<sakuban_run(-[0-9]+)? target=/.exec(siblingTitle.text)?.[1] ?? '';
    expect(closingSuffix).toBe('-2');
    expect(siblingTitle.text).toContain(`<target${closingSuffix} ref="a#target"`);
    expect(countOf(siblingTitle.text, `</target${closingSuffix}>`)).toBe(1);
    expect(siblingTitle.text).not.toContain('<target ref=');
    const stray = siblingTitle.text.indexOf('</target>');
    expect(stray).toBeGreaterThan(-1);
    expect(stray).toBeLessThan(siblingTitle.text.indexOf(`<target${closingSuffix} `));
    expect(siblingTitle.text).toContain(`The <target${closingSuffix}> block is what to build.`);

    const siblingOpening = compileContext(buildWorkspace([fileData('a.md', '# Top\n\n## Sibling <target>\n\n## Target\n\nBody.')]), 'a#target', 'slice')!;
    const openingSuffix = /<sakuban_run(-[0-9]+)? target=/.exec(siblingOpening.text)?.[1] ?? '';
    expect(openingSuffix).toBe('-2');
    expect(siblingOpening.text).not.toContain('<target ref=');
    expect(siblingOpening.text).toContain(`<target${openingSuffix} ref="a#target"`);

    const folder = compileContext(buildWorkspace([fileData('a.md', '# Top\n\n## Target\n\nBody.')]), 'a#target', 'slice', { specDir: 'spec</target>' })!;
    expect(/<sakuban_run(-[0-9]+)? target=/.exec(folder.text)?.[1] ?? '').toBe('-2');
    expect(folder.text).toContain('`spec</target>/`');
  });

  it('a compiled context carries no markers and quotes each section’s body verbatim', { timeout: TIMEOUT }, () => {
    const files = specFromPlans([
      {
        titled: true,
        pinned: false,
        parentSeed: null,
        sections: [
          { level: 1, pinned: false, links: [0] },
          { level: 2, pinned: false, links: [] },
        ],
      },
      { titled: false, pinned: false, parentSeed: null, sections: [{ level: 1, pinned: true, links: [] }] },
    ]);
    const workspace = buildWorkspace(files);
    const context = compileContext(workspace, '01-chapter1#s0-0', 'chain')!;
    expect(context.text).not.toContain('<!-- section:');
    expect(context.text).toContain('Body 01-chapter1 s0-0\n\ntoken-0-0');
    expect(context.text).toContain('Body 01-chapter1 s0-1\n\ntoken-0-1');
    expect(context.text).toContain('Body 02-chapter2 s1-0\n\ntoken-1-0');
  });
});

describe('context over generated workspaces with random scopes', () => {
  it('a compile of any existing section is deterministic and never null, for either scope', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(specPlansArbitrary, fc.nat({ max: 1000003 }), fc.constantFrom<RunScope>('slice', 'chain'), (plans, seed, scope) => {
        const workspace = buildWorkspace(specFromPlans(plans));
        const target = sample(workspace.sections, seed);
        const first = compileContext(workspace, target.ref, scope);
        const second = compileContext(workspace, target.ref, scope);
        expect(second).toEqual(first);
        expect(first).not.toBeNull();
      }),
      { numRuns: CONTEXT_RUNS }
    );
  });

  it('every section ref resolves to the same section in the compiled parts as in the workspace', { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(specPlansArbitrary, fc.nat({ max: 1000003 }), (plans, seed) => {
        const workspace = buildWorkspace(specFromPlans(plans));
        const target = sample(workspace.sections, seed);
        const context = compileContext(workspace, target.ref, 'chain')!;
        for (const part of context.parts) {
          if (!part.ref.includes('#')) continue;
          expect(workspace.sectionByRef.has(part.ref)).toBe(true);
          if (part.role === 'target') expect(part.ref).toBe(target.ref);
        }
        for (const ref of context.coveredRefs) expect(context.includedRefs).toContain(ref);
      }),
      { numRuns: CONTEXT_RUNS }
    );
  });
});

