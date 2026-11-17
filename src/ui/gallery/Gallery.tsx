import type { ReactNode } from 'react';
import { ACCENT_OPTIONS, MODE_OPTIONS, PALETTE_OPTIONS, THEME_OPTIONS, usePreferences } from '../../features/theme';
import { Segmented } from '../Segmented';
import { ActionsGallery } from './ActionsGallery';
import { FormsGallery } from './FormsGallery';
import { OverlaysGallery } from './OverlaysGallery';
import { StructureGallery } from './StructureGallery';

function Surface({ name, className, children }: { name: string; className: string; children: ReactNode }) {
  return (
    <section className={`gallery-surface ${className}`} aria-label={name}>
      <h2 className="ui-label">{name}</h2>
      {children}
    </section>
  );
}

/** Every part of the kit on every material, for checking a theme by eye. Development only. */
export function Gallery() {
  const { theme, mode, palette, accent, setTheme, setMode, setPalette, setAccent } = usePreferences();
  return (
    <div className="gallery">
      <header className="gallery-bar on-chrome">
        <strong>Kit</strong>
        <Segmented label="Theme" value={theme} onValueChange={setTheme} options={THEME_OPTIONS.map((o) => ({ value: o.id, label: o.name }))} />
        {theme === 'modern' && (
          <>
            <Segmented label="Colours" value={palette} onValueChange={setPalette} options={PALETTE_OPTIONS.map((o) => ({ value: o.id, label: o.name }))} />
            <Segmented label="Mode" value={mode} onValueChange={setMode} options={MODE_OPTIONS.map((o) => ({ value: o.id, label: o.name }))} />
          </>
        )}
        <Segmented label="Accent" value={accent} onValueChange={setAccent} options={ACCENT_OPTIONS.map((o) => ({ value: o.id, label: o.name }))} />
      </header>
      <Surface name="On the page" className="is-page">
        <ActionsGallery />
        <FormsGallery />
        <OverlaysGallery />
        <StructureGallery />
      </Surface>
      <Surface name="On the header" className="is-chrome on-chrome">
        <ActionsGallery />
        <OverlaysGallery />
      </Surface>
      <Surface name="On the margin" className="is-panel">
        <ActionsGallery />
        <FormsGallery />
      </Surface>
    </div>
  );
}
