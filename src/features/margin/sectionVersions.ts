import { sectionSource } from '../../core/edit';
import type { Chapter, Section, SectionVersion } from '../../core/types';

export function sectionVersions(history: SectionVersion[], chapter: Chapter, section: Section): SectionVersion[] {
  const committed = history.filter((version) => version.commit !== null);
  const source = sectionSource(chapter, section);
  if (committed[0]?.source === source) return committed;
  return [{ commit: null, title: section.title, source }, ...committed];
}
