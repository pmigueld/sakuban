import { useState } from 'react';
import { Button } from '@ui-sdk/react/button';
import { ChevronRight } from 'lucide-react';
import { Collapsible } from '../Collapsible';
import { CommandPalette } from '../CommandPalette';
import { Meter } from '../Meter';
import { Tabs, TabsList, TabsPanel, TabsTab } from '../Tabs';
import { Tree, TreeGroup, TreeItem, TreeItemIndicator, TreeItemLabel } from '../Tree';

interface Section {
  id: string;
  title: string;
}

const sections: Section[] = [
  { id: 'overview', title: 'Overview' },
  { id: 'chapter-1', title: 'Chapter 1: Getting started' },
  { id: 'chapter-2', title: 'Chapter 2: Writing scenes' },
  { id: 'export', title: 'Export settings' },
];

export function StructureGallery() {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const needle = query.trim().toLowerCase();
  const hits = sections.filter((section) => section.title.toLowerCase().includes(needle));

  return (
    <div className="flex flex-col gap-8 p-6">
      <section className="flex flex-col gap-2">
        <h2>Tabs</h2>
        <Tabs defaultValue="overview">
          <TabsList aria-label="Gallery sections">
            <TabsTab value="overview">Overview</TabsTab>
            <TabsTab value="history">History</TabsTab>
            <TabsTab value="notes">Notes</TabsTab>
            <TabsTab value="disabled" disabled>
              Disabled
            </TabsTab>
          </TabsList>
          <TabsPanel value="overview">
            <p>The overview panel.</p>
          </TabsPanel>
          <TabsPanel value="history">
            <p>The history panel.</p>
          </TabsPanel>
          <TabsPanel value="notes">
            <p>The notes panel.</p>
          </TabsPanel>
        </Tabs>
      </section>

      <section className="flex flex-col gap-4">
        <h2>Collapsible</h2>
        <Collapsible title="Open section" defaultOpen actions={<Button data-size="sm">Add</Button>}>
          <p>Body of an open section.</p>
        </Collapsible>
        <Collapsible title="Closed section" defaultOpen={false}>
          <p>Body of a closed section.</p>
        </Collapsible>
      </section>

      <section className="flex flex-col gap-4">
        <h2>Meter</h2>
        <p>Empty, 0 of 100</p>
        <Meter label="Empty" value={0} max={100} />
        <p>Low, 4 of 100</p>
        <Meter label="Low" value={4} max={100} />
        <p>Half, 50 of 100</p>
        <Meter label="Half" value={50} max={100} />
        <p>Full, 100 of 100</p>
        <Meter label="Full" value={100} max={100} />
      </section>

      <section className="flex flex-col gap-2">
        <h2>Tree</h2>
        <Tree aria-label="Contents" defaultExpanded={['chapter-1']} defaultValue="scene-2">
          <TreeItem value="chapter-1">
            <TreeItemLabel>
              <TreeItemIndicator>
                <ChevronRight aria-hidden="true" />
              </TreeItemIndicator>
              Chapter 1
            </TreeItemLabel>
            <TreeGroup>
              <TreeItem value="scene-1">
                <TreeItemLabel>Scene 1</TreeItemLabel>
              </TreeItem>
              <TreeItem value="scene-2">
                <TreeItemLabel>Scene 2</TreeItemLabel>
              </TreeItem>
            </TreeGroup>
          </TreeItem>
          <TreeItem value="chapter-2">
            <TreeItemLabel>
              <TreeItemIndicator>
                <ChevronRight aria-hidden="true" />
              </TreeItemIndicator>
              Chapter 2
            </TreeItemLabel>
            <TreeGroup>
              <TreeItem value="scene-3">
                <TreeItemLabel>Scene 3</TreeItemLabel>
              </TreeItem>
            </TreeGroup>
          </TreeItem>
        </Tree>
      </section>

      <section className="flex flex-col gap-2">
        <h2>Command palette</h2>
        <div className="flex flex-wrap items-center gap-4">
          <Button onClick={() => setPaletteOpen(true)}>Open command palette</Button>
          <p>{picked ? `Last picked: ${picked}` : 'Nothing picked yet'}</p>
        </div>
        <CommandPalette
          open={paletteOpen}
          onOpenChange={(next) => {
            setPaletteOpen(next);
            if (!next) setQuery('');
          }}
          label="Go to a section"
          placeholder="Search sections"
          query={query}
          onQueryChange={setQuery}
          items={hits}
          itemKey={(section) => section.id}
          renderItem={(section) => section.title}
          onSelect={(section) => {
            setPicked(section.title);
            setPaletteOpen(false);
            setQuery('');
          }}
          empty="No sections match."
        />
      </section>
    </div>
  );
}
