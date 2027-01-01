import { nextCheck } from './automatic.ts'
import { z } from 'zod'
import { ensure } from './process.ts'
import type { Row, SyncStore } from './store.ts'
import type { Source } from './types.ts'

type DB = Pick<SyncStore, 'one' | 'run'>
export const preferenceKind = z.enum(['local', 'git', 'wiki'])
const frequency = z.enum(['auto', 'hourly', 'daily', 'off'])
export const choices = z.strictObject({ ocr: z.boolean().optional(), frequency: frequency.optional() })
export type Choices = z.infer<typeof choices>
const newChoices = z.strictObject({ ocr: z.boolean().nullish(), frequency: frequency.nullish() })
export type NewChoices = z.infer<typeof newChoices>
type Kind = z.infer<typeof preferenceKind>
type Key = keyof Choices

export function installPreferences(db: SyncStore) {
  if (db.one("SELECT 1 FROM sqlite_master WHERE name='kb_preferences'")) return
  db.db.exec(`CREATE TABLE kb_preferences(
    l TEXT NOT NULL, kind TEXT NOT NULL, source TEXT NOT NULL, ocr INTEGER,frequency TEXT,
    PRIMARY KEY(l,kind,source));
    CREATE TRIGGER preference_source_delete AFTER DELETE ON sync_sources BEGIN
      DELETE FROM kb_preferences WHERE l=OLD.libraryId AND source=OLD.id;
    END;`)
  // Older sources were manual unless they had a user-created schedule.
  // Their settings must survive later changes to the defaults.
  const legacy = db.one("SELECT 1 FROM sqlite_master WHERE name='kb_media_legacy'")
  db.db.exec(`INSERT INTO kb_preferences(l,kind,source,ocr,frequency)
    SELECT libraryId,kind,id,${legacy ? 'CASE WHEN EXISTS (SELECT 1 FROM kb_media_legacy WHERE l=libraryId AND source=id) THEN 0 END' : '0'},
      CASE WHEN kind<>'wiki' THEN 'off' END FROM sync_sources`)
  if (db.one("SELECT 1 FROM sqlite_master WHERE name='kb_media_policy'"))
    db.db.exec(`UPDATE kb_preferences AS p SET ocr=coalesce(json_extract(m.config,'$.ocr'),0)
      FROM kb_media_policy AS m WHERE m.l=p.l AND m.source=p.source`)
  if (db.one("SELECT 1 FROM sqlite_master WHERE name='kb_libraries'"))
    db.db.exec(`CREATE TRIGGER preference_library_delete AFTER DELETE ON kb_libraries BEGIN
    DELETE FROM kb_preferences WHERE l=OLD.id; END;`)
}

export function preferences(db: DB, l: string, kind: Kind, id?: string) {
  function get(l: string, source: string): Choices {
    const row = db.one('SELECT * FROM kb_preferences WHERE l=? AND kind=? AND source=?', l, kind, source)
    return {
      ...(row?.ocr == null ? {} : { ocr: !!row.ocr }),
      ...(row?.frequency ? { frequency: row.frequency } : {}),
    }
  }
  const type = get('', ''),
    library = get(l, ''),
    source = id ? get(l, id) : {}
  return {
    type,
    library,
    source,
    effective: { ocr: true, frequency: kind === 'wiki' ? 'off' : 'auto', ...type, ...library, ...source },
  }
}

export function saveChoice(
  db: DB,
  l: string,
  kind: Kind,
  id: string,
  key: Key,
  value: boolean | string | null,
) {
  ensure(kind !== 'wiki' || key !== 'frequency', '脚本不会根据偏好自动执行')
  const column = key === 'ocr' ? 'ocr' : 'frequency'
  db.run(
    `INSERT INTO kb_preferences(l,kind,source,${column}) VALUES(?,?,?,?)
    ON CONFLICT(l,kind,source) DO UPDATE SET ${column}=excluded.${column}
    WHERE ${column} IS NOT excluded.${column}`,
    l,
    kind,
    id,
    typeof value === 'boolean' ? +value : value,
  )
}

// A suggestion is input for the next new source, never a fallback for
// existing ones. Copy it to the new source only where no library choice wins.
function suggestions(db: DB, kind: Kind, library: Choices): Choices {
  const row = db.one("SELECT * FROM kb_preferences WHERE l='' AND kind=? AND source='suggestion'", kind)
  return {
    ...(library.ocr === undefined && row?.ocr != null ? { ocr: !!row.ocr } : {}),
    ...(library.frequency === undefined && row?.frequency ? { frequency: row.frequency } : {}),
  }
}
export function onSourceSave(db: SyncStore, s: Source, data: unknown) {
  const prefs = newChoices.parse(data)
  const {
    id,
    libraryId: l,
    config: { kind },
  } = s
  const suggested = s.revision ? {} : suggestions(db, kind, preferences(db, l, kind).library)
  for (const key of ['ocr', 'frequency'] as const) {
    const value = prefs[key]
    if (!s.revision && value !== undefined) saveChoice(db, '', kind, 'suggestion', key, value)
    const setting = value === undefined ? suggested[key] : value
    if (setting !== undefined) saveChoice(db, l, kind, id, key, setting)
  }
}

function followers(db: SyncStore, l: string, kind: Kind) {
  // Count sources that inherit each setting. An explicit schedule, including
  // a paused one, owns the frequency independently of the general default.
  const row = db.one(
    `SELECT
    count(*) FILTER(WHERE a.libraryId=? AND o.ocr IS NULL) AS libraryOCR,
    count(*) FILTER(WHERE o.ocr IS NULL AND b.ocr IS NULL) AS typeOCR,
    count(*) FILTER(WHERE a.libraryId=? AND o.frequency IS NULL AND NOT EXISTS (SELECT 1 FROM sync_schedules WHERE sourceId=a.id)) AS libraryFrequency,
    count(*) FILTER(WHERE o.frequency IS NULL AND b.frequency IS NULL AND NOT EXISTS (SELECT 1 FROM sync_schedules WHERE sourceId=a.id)) AS typeFrequency
    FROM sync_sources a LEFT JOIN kb_preferences o ON (o.l,o.kind,o.source)=(a.libraryId,a.kind,a.id)
    LEFT JOIN kb_preferences b ON (b.l,b.kind,b.source)=(a.libraryId,a.kind,'')
    WHERE a.kind=? AND a.deleted=0`,
    l,
    l,
    kind,
  )!
  return {
    library: { ocr: row.libraryOCR, frequency: row.libraryFrequency },
    type: { ocr: row.typeOCR, frequency: row.typeFrequency },
  }
}

export function readPreferences(db: SyncStore, l: string, x: Row) {
  const kind = preferenceKind.parse(x.kind)
  const src = x.id ? db.source(l, x.id) : undefined
  ensure(!src || src.config.kind === kind, '来源类型已更改')
  const plans = src
    ? db.one('SELECT count(*) AS n,sum(enabled) AS active FROM sync_schedules WHERE sourceId=?', src.id)
    : undefined
  const prefs = preferences(db, l, kind, src?.id)
  const job =
    src?.enabled && src.proof && !plans?.n
      ? db.one(
          `SELECT s.id,s.kind,s.updated,r.ended,r.status,r.message,a.changedAt,u.resumed
      FROM sync_sources s LEFT JOIN sync_runs r ON r.id=s.latestId
      LEFT JOIN sync_resumed u ON u.sourceId=s.id
      LEFT JOIN sync_auto a ON a.sourceId=s.id WHERE s.id=?`,
          src.id,
        )
      : undefined
  return {
    ...prefs,
    ...(!src && {
      suggested: suggestions(db, kind, prefs.library),
      followers: x.showFollowers ? followers(db, l, kind) : undefined,
    }),
    nextAt: job ? nextCheck({ ...job, frequency: prefs.effective.frequency }) : undefined,
    plans: plans?.n || 0,
    activePlans: plans?.active || 0,
    enabled: src?.enabled,
  }
}

export function editPreference(db: SyncStore, l: string, x: Row) {
  const kind = preferenceKind.parse(x.kind)
  const scope = z.enum(['source', 'library', 'type']).parse(x.scope)
  const key = z.enum(['ocr', 'frequency']).parse(x.key)
  const value = (key === 'ocr' ? z.boolean() : frequency).nullable().parse(x.value)
  ensure(scope === 'source' ? !!x.id : !x.id, '请核对偏好范围')
  const current = readPreferences(db, l, x)
  const old = current[scope][key] ?? null
  if (old === value) return current
  ensure(x.expected === undefined || x.expected === old, '此项已在其他窗口修改，请重新打开设置')
  if (scope === 'type') saveChoice(db, '', kind, 'suggestion', key, null)
  saveChoice(db, scope === 'type' ? '' : l, kind, x.id || '', key, value)
  db.bump(l)
  return readPreferences(db, l, x)
}
