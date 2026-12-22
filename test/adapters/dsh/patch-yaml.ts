import { expect } from 'vitest';
import { parseDocument } from 'yaml';

export interface PatchRow {
  id: string;
  name?: string;
  inject?: string[];
  disabled?: boolean;
  config?: Record<string, unknown>;
}

/**
 * Parse a generated `cordis.patch.yml` the way dsh sees it: rows that override
 * an existing entry, and rows added through `insert`. `!!js` values are kept as
 * their expression text.
 */
export function parsePatch(yaml: string): { rows: Map<string, PatchRow>; inserted: Map<string, PatchRow> } {
  const document = parseDocument(yaml, {
    customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (value: string) => value }],
  });
  expect(document.errors).toEqual([]);
  const items = document.toJS() as Array<PatchRow | { insert: PatchRow[] }>;
  const byId = (rows: PatchRow[]) => new Map(rows.map((row) => [row.id, row]));
  return {
    rows: byId(items.flatMap((item) => 'insert' in item ? [] : [item])),
    inserted: byId(items.flatMap((item) => 'insert' in item ? item.insert : [])),
  };
}
