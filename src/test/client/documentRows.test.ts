import fc from 'fast-check';
import { describe, expect, it } from 'bun:test';
import { buildWorkspace, hashText, type SpecFileData } from '../../core';
import { buildDocumentRows, viewRefFromRows, type DocumentRow, type DocumentRowModel } from '../../features/document/documentRows';

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

interface Shape {
  chapters: number;
  sections: number;
  preamble: boolean;
  raw: boolean;
  sizes: number[];
}

const arbShape = (): fc.Arbitrary<Shape> =>
  fc.record({
    chapters: fc.integer({ min: 1, max: 4 }),
    sections: fc.integer({ min: 0, max: 5 }),
    preamble: fc.boolean(),
    raw: fc.boolean(),
    sizes: fc.array(fc.integer({ min: 20, max: 300 }), { minLength: 40, maxLength: 40 }),
  });

function filesOf(shape: Shape): SpecFileData[] {
  return Array.from({ length: shape.chapters }, (_, chapter) => {
    const parts = shape.preamble ? ['Opening words before any heading.'] : [];
    for (let section = 0; section < shape.sections; section++) {
      parts.push(`## Section ${chapter}-${section} <!-- section:id="c${chapter}-s${section}" -->`, '', 'Words.');
    }
    return file(`${String(chapter).padStart(2, '0')}-rows.md`, parts.join('\n\n'));
  });
}

function modelOf(shape: Shape): DocumentRowModel {
  const spec = buildWorkspace(filesOf(shape));
  return buildDocumentRows(spec, false, shape.raw ? '01-rows' : null);
}

function spansOf(model: DocumentRowModel, sizes: number[]): Array<{ start: number; end: number }> {
  let start = 0;
  return model.rows.map((row, index) => {
    const size = Math.max(sizes[index % sizes.length], row.kind === 'rule' ? 72 : 20);
    const span = { start, end: start + size };
    start = span.end;
    return span;
  });
}

interface Layout {
  chapters: Array<{ first: number; last: number }>;
  rows: DocumentRow[];
  spans: Array<{ start: number; end: number }>;
}

function oldViewRef(layout: Layout, limit: number): string | null {
  let current: string | null = null;
  for (const chapter of layout.chapters) {
    const rule = layout.rows[chapter.first];
    const top = layout.spans[chapter.first].start + (rule.kind === 'rule' && rule.first ? 16 : 72);
    const bottom = layout.spans[chapter.last].end;
    if (bottom < limit) continue;
    if (top > limit) break;
    for (let index = chapter.first; index <= chapter.last; index++) {
      const row = layout.rows[index];
      if (row.kind !== 'section') continue;
      if (layout.spans[index].start > limit) break;
      current = row.ref;
    }
    break;
  }
  return current;
}

describe('the section at the top of the view, read from the row offsets', () => {
  it('names the same section the old measure of the document named, over generated layouts', () => {
    fc.assert(
      fc.property(arbShape(), fc.nat({ max: 20000 }), (shape, pick) => {
        const model = modelOf(shape);
        const spans = spansOf(model, shape.sizes);
        const layout: Layout = { chapters: model.chapters, rows: model.rows, spans };
        const total = spans.length === 0 ? 0 : spans[spans.length - 1].end;
        const limit = (pick / 20000) * (total + 200);
        const expected = oldViewRef(layout, limit);
        const actual = viewRefFromRows(model, (index) => spans[index], limit);
        expect(actual).toBe(expected);
      }),
      { numRuns: 300 }
    );
  });

  it('names the section whose row holds the reading line, and nothing in a chapter opening or a raw chapter', () => {
    const shape: Shape = { chapters: 2, sections: 2, preamble: true, raw: false, sizes: [100] };
    const model = modelOf(shape);
    const spans = spansOf(model, shape.sizes);
    const at = (limit: number) => viewRefFromRows(model, (index) => spans[index], limit);
    expect(at(10)).toBeNull();
    expect(at(spans[2].start + 1)).toBe('00-rows#c0-s0');
    expect(at(spans[2].end + 1)).toBe('00-rows#c0-s1');
    expect(at(spans[4].start + 1)).toBeNull();
    expect(at(spans[6].start + 1)).toBe('01-rows#c1-s0');

    const raw = buildDocumentRows(buildWorkspace(filesOf(shape)), false, '00-rows');
    const rawSpans = spansOf(raw, shape.sizes);
    expect(viewRefFromRows(raw, (index) => rawSpans[index], rawSpans[4].start + 1)).toBe('01-rows#c1-s0');
  });
});
