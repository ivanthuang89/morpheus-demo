'use client';

import { useState } from 'react';
import {
  Card,
  ControlStrip,
  PageHeader,
  DataTable,
  KPITile,
  Button,
  Tab,
  VariantGroup,
  roasColor,
  type DataTableColumn,
  type DataTableSort,
  type VariantGroupItem,
} from '@/components/ds';

// Isolated review page for Publisher Hub design-system Stage 2 components.
// Not linked from any nav, not wired into any tab — purely for visual review
// before Stage 3 migrates real tabs onto these. Safe to delete once reviewed.

interface DemoRow {
  id: string;
  publisher: string;
  placement: string;
  spend: number;
  roas: number;
}

const DEMO_ROWS: DemoRow[] = [
  { id: '1', publisher: 'Morning Signal', placement: 'Daily Brew Primary - Half Send A', spend: 19117.5, roas: 341.8 },
  { id: '2', publisher: 'Daily Brief Media', placement: '1440 Secondary', spend: 35024, roas: 147.8 },
  { id: '3', publisher: 'The Daily Edge', placement: 'Daily Upside Primary', spend: 8235, roas: 62.3 },
  { id: '4', publisher: 'Marketbeat', placement: 'Marketbeat Triggered', spend: 4200, roas: 0 },
];

const VARIANT_ITEMS: VariantGroupItem[] = [
  { id: 'a', label: 'A', headline: 'Others burn coal. This company cashes it in.', roas: 341.8, isWinner: true },
  { id: 'b', label: 'B', headline: 'A new investment opportunity just broke ground (literally)', roas: 107.8 },
];

export default function DesignSystemPreview() {
  const [activeTab, setActiveTab] = useState('sends');
  const [sort, setSort] = useState<DataTableSort | null>(null);

  const columns: DataTableColumn<DemoRow>[] = [
    { key: 'publisher', header: 'Publisher', render: r => r.publisher },
    { key: 'placement', header: 'Placement', truncate: true, width: '220px', render: r => r.placement },
    { key: 'spend', header: 'Spend', numeric: true, render: r => `$${r.spend.toLocaleString()}` },
    {
      key: 'roas',
      header: 'ROAS',
      numeric: true,
      sortable: true,
      render: r => (r.roas > 0 ? <span className={roasColor(r.roas)}>{Math.round(r.roas)}%</span> : <span className="text-text-tertiary">—</span>),
    },
  ];

  const sortedRows = sort
    ? [...DEMO_ROWS].sort((a, b) => (sort.direction === 'asc' ? a.roas - b.roas : b.roas - a.roas))
    : DEMO_ROWS;

  return (
    <div className="min-h-screen bg-bg p-8">
      <div className="max-w-4xl mx-auto space-y-10">
        <PageHeader
          title="Design System Preview"
          subtitle="Stage 2 components — Publisher Hub tokens only, not wired into any tab yet"
        />

        <section className="space-y-3">
          <h3 className="text-section-heading text-text">1. Card</h3>
          <Card>
            <p className="text-body text-text">Plain container on --surface, --border, --radius.</p>
          </Card>
          <Card raised padding="sm">
            <p className="text-body text-text-secondary">Raised variant (--surface-raised) with sm padding.</p>
          </Card>
        </section>

        <section className="space-y-3">
          <h3 className="text-section-heading text-text">2. ControlStrip</h3>
          <ControlStrip actions={<Button variant="primary">Export</Button>}>
            <Button variant="secondary">Filter A</Button>
            <Button variant="ghost">Filter B</Button>
          </ControlStrip>
        </section>

        <section className="space-y-3">
          <h3 className="text-section-heading text-text">3. PageHeader</h3>
          <Card>
            <PageHeader title="Placement Performance" subtitle="Send performance and trends across all placements" />
          </Card>
        </section>

        <section className="space-y-3">
          <h3 className="text-section-heading text-text">4. DataTable</h3>
          <DataTable
            columns={columns}
            rows={sortedRows}
            rowKey={r => r.id}
            sort={sort}
            onSortChange={key =>
              setSort(prev => (prev?.key === key ? { key, direction: prev.direction === 'asc' ? 'desc' : 'asc' } : { key, direction: 'desc' }))
            }
          />
        </section>

        <section className="space-y-3">
          <h3 className="text-section-heading text-text">5. KPITile</h3>
          <div className="grid grid-cols-3 gap-3">
            <KPITile label="Total Spend" value="$62,377" />
            <KPITile label="Funded ROAS" value="184%" delta={{ label: '+12% vs prior', tone: 'positive' }} />
            <KPITile label="Cut Risk" value="3" delta={{ label: 'Below target', tone: 'negative' }} />
          </div>
        </section>

        <section className="space-y-3">
          <h3 className="text-section-heading text-text">6. Button</h3>
          <div className="flex items-center gap-3">
            <Button variant="primary">Primary</Button>
            <Button variant="secondary">Secondary</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="primary" disabled>Disabled</Button>
          </div>
        </section>

        <section className="space-y-3">
          <h3 className="text-section-heading text-text">7. Tab</h3>
          <div className="flex gap-1 bg-surface border border-border rounded-[var(--radius)] p-1 w-fit">
            {['sends', 'insights'].map(id => (
              <Tab key={id} active={activeTab === id} onClick={() => setActiveTab(id)}>
                {id === 'sends' ? 'Sends' : 'Insights'}
              </Tab>
            ))}
          </div>
          <p className="text-micro text-text-tertiary">Active view: {activeTab}</p>
        </section>

        <section className="space-y-3">
          <h3 className="text-section-heading text-text">8. VariantGroup</h3>
          <VariantGroup title="Morning Signal · Daily Brew Primary · 8/15/2026" items={VARIANT_ITEMS} />
        </section>
      </div>
    </div>
  );
}
