import { z } from 'zod'
import { check } from './paths.ts'
import { preferenceKind, choices, preferences, saveChoice } from '../sync/preferences.ts'
import type { Store } from './store.ts'

// Only low-risk choices can enter the portable format. A device default is
// applied locally to the imported library if the target defaults differ.
export const portablePreferences = z.array(
  choices
    .extend({
      kind: preferenceKind,
      source: z.uuid().optional(),
      inherited: z.literal(true).optional(),
    })
    .refine((p) => !(p.source && p.inherited) && !(p.kind === 'wiki' && p.frequency)),
)

export function exportPreferences(s: Store, l: string) {
  const data: z.infer<typeof portablePreferences> = []
  for (const kind of preferenceKind.options) {
    const { library, type } = preferences(s, l, kind)
    if (Object.keys(library).length) data.push({ kind, ...library })
    const fallback = { ...type }
    if (library.ocr !== undefined) delete fallback.ocr
    if (library.frequency !== undefined) delete fallback.frequency
    if (Object.keys(fallback).length) data.push({ kind, inherited: true, ...fallback })
  }
  for (const row of s.all(
    `SELECT p.* FROM kb_preferences p JOIN sync_sources a
      ON a.libraryId=p.l AND a.id=p.source AND a.kind=p.kind
      WHERE p.l=? AND a.deleted=0 AND (p.frequency IS NOT NULL OR p.ocr IS NOT NULL)
      ORDER BY p.source`,
    l,
  )) {
    data.push({
      source: row.source,
      kind: row.kind,
      ...(row.frequency ? { frequency: row.frequency } : {}),
      ...(row.ocr == null ? {} : { ocr: !!row.ocr }),
    })
  }
  return data
}

export function importPreferences(
  s: Store,
  l: string,
  data: z.infer<typeof portablePreferences> | undefined,
  sources: Map<string, string>,
) {
  if (data === undefined) {
    // Early archives only carried media policy and advanced schedules.
    for (const row of s.all(
      `SELECT a.id,a.kind,json_extract(p.config,'$.ocr') AS ocr,m.source AS legacy
        FROM sync_sources a LEFT JOIN kb_media_policy p ON a.libraryId=p.l AND a.id=p.source
        LEFT JOIN kb_media_legacy m ON a.libraryId=m.l AND a.id=m.source WHERE a.libraryId=?`,
      l,
    )) {
      if (row.kind !== 'wiki') saveChoice(s, l, row.kind, row.id, 'frequency', 'off')
      if (row.legacy || row.ocr != null) saveChoice(s, l, row.kind, row.id, 'ocr', !!row.ocr)
    }
    return
  }
  for (const p of data) {
    const id = p.source ? sources.get(p.source) : ''
    check(id !== undefined, '来源偏好缺少对应的知识源')
    const defaults = p.inherited ? preferences(s, l, p.kind).effective : undefined
    for (const key of ['ocr', 'frequency'] as const) {
      const value = p[key]
      if (value !== undefined && value !== defaults?.[key]) saveChoice(s, l, p.kind, id!, key, value)
    }
  }
}
