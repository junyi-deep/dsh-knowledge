import { extractConcepts, normalize, type Fact } from './concept-extract.ts'
import { fail, hash, required, type Row, type Store } from './store.ts'

// Coverage and the reuse cache are intentionally separate. A new revision
// invalidates every searchable claim immediately. Cached local results are
// re-bound to their new segment and locator only after an exact content match.
export function initCoverage(s: Store) {
  s.db.exec(`
    CREATE TABLE IF NOT EXISTS kb_pending_decisions(
     libraryId TEXT,doc TEXT,ka TEXT,kb TEXT,type TEXT,quote TEXT,decision TEXT,
     PRIMARY KEY(libraryId,doc,ka,kb,type,quote),
     FOREIGN KEY(libraryId,doc) REFERENCES kb_items(libraryId,id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS kb_concept_progress(
      libraryId TEXT,doc TEXT,rev TEXT,segment INTEGER,offset INTEGER,
      processed INTEGER,total INTEGER,locator TEXT,pieces INTEGER,reused INTEGER,
      PRIMARY KEY(libraryId,doc),
      FOREIGN KEY(libraryId,doc) REFERENCES kb_concept_docs(libraryId,doc) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS kb_concept_parts(
      libraryId TEXT,doc TEXT,digest TEXT,rev TEXT,facts TEXT,
      PRIMARY KEY(libraryId,doc,digest),
      FOREIGN KEY(libraryId,doc) REFERENCES kb_items(libraryId,id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS kb_concept_paused(
      libraryId TEXT,sourceId TEXT,PRIMARY KEY(libraryId,sourceId));
    CREATE INDEX IF NOT EXISTS kb_concept_segment ON kb_concept_claims(libraryId,doc,segment);
    CREATE INDEX IF NOT EXISTS kb_concept_model ON kb_concept_claims(libraryId,doc) WHERE method='model';
  `)
}

export function pauseConcepts(s: Store, l: string, i: Row) {
  const id = required(i.sourceId, 512)
  if (typeof i.paused !== 'boolean') fail('请选择暂停或继续分析')
  if (id !== 'manual' && !s.one('SELECT 1 FROM sync_sources WHERE libraryId=? AND id=? AND deleted=0', l, id))
    fail('知识源不存在')
  return s.tx(() => {
    if (i.paused) s.run('INSERT OR IGNORE INTO kb_concept_paused VALUES(?,?)', l, id)
    else s.run('DELETE FROM kb_concept_paused WHERE libraryId=? AND sourceId=?', l, id)
    s.touch(l, i.paused ? 'concept.pause' : 'concept.resume', id)
    return { ok: true, paused: i.paused }
  })
}

export function conceptProgress(s: Store, l: string, i: Row = {}) {
  const source = i.sourceId ? required(i.sourceId, 512) : ''
  const doc = i.docId ? required(i.docId, 512) : ''
  const where = `FROM kb_items d
    LEFT JOIN kb_concept_docs k ON k.libraryId=d.libraryId AND k.doc=d.id AND k.rev=d.revision
    LEFT JOIN kb_concept_progress p ON p.libraryId=d.libraryId AND p.doc=d.id AND p.rev=d.revision
    LEFT JOIN kb_concept_paused a ON a.libraryId=d.libraryId AND a.sourceId=d.sourceId
    LEFT JOIN kb_concept_failures f ON f.libraryId=d.libraryId AND f.doc=d.id AND f.rev=d.revision
    WHERE d.libraryId=? AND d.kind='doc' AND d.status='available' AND d.review=0 AND NOT EXISTS (SELECT 1 FROM kb_code_files cf WHERE cf.libraryId=d.libraryId AND cf.id=d.id)
      AND (?='' OR d.sourceId=?) AND (?='' OR d.id=?)`
  const args = [l, source, source, doc, doc]
  const summary = s.one(
    `SELECT count(*) total, count(CASE WHEN p.processed=p.total THEN 1 END) documents,
    count(f.doc) failed, count(CASE WHEN a.sourceId IS NOT NULL AND f.doc IS NULL AND coalesce(p.processed,0)<coalesce(p.total,1) THEN 1 END) pausedCount,
    coalesce(max(k.indexed),0) updated, coalesce(sum(1.0*p.processed/p.total),0) units
    ${where}`,
    ...args,
  )!
  const { total, documents, pausedCount, failed, updated } = summary
  const active = s.one(
    `SELECT d.id,d.title,p.locator,p.processed,p.total,p.pieces,p.reused
    ${where} AND p.processed<p.total AND a.sourceId IS NULL AND f.doc IS NULL ORDER BY k.indexed DESC LIMIT 1`,
    ...args,
  )
  const paused =
    !!source && !!s.one('SELECT 1 FROM kb_concept_paused WHERE libraryId=? AND sourceId=?', l, source)
  return {
    total,
    documents,
    paused,
    pausedCount,
    failed,
    pending: Math.max(0, total - documents - pausedCount - failed),
    percent:
      total === 0 ? 0 : documents === total ? 100 : Math.min(99, Math.floor((summary.units * 100) / total)),
    active,
    updated,
  }
}

export type ConceptInput = { libraryId: string; id: string; revision: string; segments: Row[] }
export function conceptInput(s: Store, libraryId: string, id: string, revision: string): ConceptInput {
  s.paths.require('library', libraryId)
  const v = s.version(libraryId, id, revision)
  const segments = v.segments.length ? v.segments : [{ text: v.text, location: '第 1 段' }]
  return { libraryId, id, revision, segments }
}

// Only a work unit and a quotation have a size limit. Find a sentence break
// where possible, otherwise overlap text windows to retain mentions at the seam.
function piece(text: string, offset: number) {
  // Carry the start of a split sentence forward. An unpunctuated suffix
  // following a hard cut must not look like a new standalone assertion.
  let start = offset
  if (
    offset &&
    !/[。！？!?；;\r\n]/u.test(text[offset - 1]) &&
    !/^\.\s+[A-Z]/u.test(text.slice(offset - 1, offset + 256))
  ) {
    start = Math.max(0, offset - 256)
    if (/[\uDC00-\uDFFF]/u.test(text[start])) start++
  }
  let end = Math.min(text.length, offset + 4096)
  if (end === text.length) return { body: text.slice(start), end }
  const tail = text.slice(end - 2048, end)
  let last = -1
  for (const m of tail.matchAll(/[。！？!?；;\r\n]|\.(?=\s+[A-Z])/gu)) last = m.index
  if (last >= 0) {
    end = end - 2048 + last + 1
    return { body: text.slice(start, end), end }
  }
  if (/[\uD800-\uDBFF]/u.test(text[end - 1])) end--
  return { body: text.slice(start, end), end }
}

function writer(s: Store, l: string, id: string, rev: string) {
  const pending = new Map(
    s
      .all('SELECT * FROM kb_pending_decisions WHERE libraryId=? AND doc=?', l, id)
      .map((d) => [JSON.stringify([d.ka, d.kb, d.type, d.quote]), d.decision]),
  )
  const statement = s.db.prepare(`INSERT OR IGNORE INTO kb_concept_claims
     (libraryId,doc,rev,id,family,a,b,fromName,toName,ka,kb,type,segment,locator,quote,method)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  // A model can supplement local work before or after a particular segment.
  // Never expose a suppressed relation through a mention of that same quote.
  const hasModel = s.one(
    "SELECT 1 FROM kb_concept_claims WHERE method='model' AND libraryId=? AND doc=? LIMIT 1",
    l,
    id,
  )
  const linked = s.db.prepare(
    "SELECT 1 FROM kb_concept_claims WHERE libraryId=? AND doc=? AND segment=? AND b<>'' AND quote=? LIMIT 1",
  )
  const unlink = s.db.prepare(
    "DELETE FROM kb_concept_claims WHERE libraryId=? AND doc=? AND segment=? AND b='' AND quote=?",
  )
  return (f: Fact, segment = f.segment, locator = f.locator) => {
    // Local extraction already suppresses linked mentions. Only a model
    // supplement can overlap their evidence across independently parsed parts.
    if (hasModel || f.method === 'model') {
      if (!f.b && linked.get(l, id, segment, f.quote)) return
      if (f.b) unlink.run(l, id, segment, f.quote)
    }
    const result = statement.run(
      l,
      id,
      rev,
      f.id,
      f.family,
      f.a,
      f.b,
      f.fromName,
      f.toName,
      normalize(f.fromName),
      normalize(f.toName),
      f.type,
      segment,
      locator,
      f.quote,
      f.method,
    )
    if (pending.size && result.changes && f.b) {
      const key = [normalize(f.fromName), normalize(f.toName), f.type, hash(f.quote)]
      const decision = pending.get(JSON.stringify(key))
      if (decision) {
        s.run(
          'UPDATE kb_concept_claims SET decision=? WHERE libraryId=? AND doc=? AND id=?',
          decision,
          l,
          id,
          f.id,
        )
        s.run(
          'DELETE FROM kb_pending_decisions WHERE libraryId=? AND doc=? AND ka=? AND kb=? AND type=? AND quote=?',
          l,
          id,
          ...key,
        )
      }
    }
  }
}

// Each call is one transaction. Both the next text offset and its claims
// advance together, including on restart or during a storage migration.
export function advanceConcepts(s: Store, input: ConceptInput, deadline: number, model?: unknown) {
  const { libraryId: l, id, revision: rev, segments } = input
  return s.tx(() => {
    s.lib(l)
    s.paths.require('library', l)
    const item = s.row(l, id)
    if (item.kind !== 'doc' || item.revision !== rev || item.review || item.status !== 'available')
      fail('资料已变化，无法使用旧版图谱', 'STALE')
    if (s.one('SELECT 1 FROM kb_concept_paused WHERE libraryId=? AND sourceId=?', l, item.sourceId))
      return { done: false, paused: true, rejected: 0 }
    let progress = s.one(
      'SELECT * FROM kb_concept_progress WHERE libraryId=? AND doc=? AND rev=?',
      l,
      id,
      rev,
    )
    if (!progress) {
      // v0.6 sampled graphs have no coverage row. Preserve same-revision model
      // evidence and review decisions, then revisit the complete source locally.
      s.run('DELETE FROM kb_concept_docs WHERE libraryId=? AND doc=? AND rev<>?', l, id, rev)
      s.run('INSERT OR IGNORE INTO kb_concept_docs VALUES(?,?,?,?,?)', l, id, rev, Date.now(), 0)
      progress = {
        segment: 0,
        offset: 0,
        processed: 0,
        total: segments.reduce((sum, p) => sum + Math.max(1, p.text.length), 0),
        pieces: 0,
        reused: 0,
        locator: '',
      }
    }
    let { segment, offset, processed, total, pieces, reused, locator } = progress
    const insert = writer(s, l, id, rev)
    const lookup = s.db.prepare(
      'SELECT rev,facts FROM kb_concept_parts WHERE libraryId=? AND doc=? AND digest=?',
    )
    const save = s.db.prepare(
      'INSERT INTO kb_concept_parts(libraryId,doc,digest,rev,facts) VALUES(?,?,?,?,?)',
    )
    const keep = s.db.prepare('UPDATE kb_concept_parts SET rev=? WHERE libraryId=? AND doc=? AND digest=?')
    const began = processed
    for (let count = 0; segment < segments.length; count++) {
      if (count && (count >= 128 || processed - began >= 32768 || Date.now() >= deadline)) break
      const part = segments[segment]
      locator = String(part.location || '第 ' + (segment + 1) + ' 段').slice(0, 256)
      const { body, end } = piece(part.text, offset)
      // Explicit visual uncertainties are useful to the reader, but they
      // must not become factual graph links, including via the digest cache.
      const pending = /·\s*待核对$/.test(locator)
      const key = hash('local-v2/' + body)
      const previous = pending ? undefined : lookup.get(l, id, key)
      let facts: Fact[] = []
      if (previous) {
        facts = JSON.parse(String(previous.facts))
        if (previous.rev !== rev) keep.run(rev, l, id, key)
        reused++
      } else if (!pending) {
        facts = extractConcepts(l, { text: body, segments: [] }).facts
        save.run(l, id, key, rev, JSON.stringify(facts))
      }
      // Cache keys deliberately exclude the page number. Rebind evidence after
      // insertions, deletions and reordering (including pages later recovered by OCR).
      for (const f of facts) insert(f, segment, locator)
      pieces++
      processed += Math.max(1, end - offset)
      if (end === part.text.length) {
        segment++
        offset = 0
      } else offset = end
    }
    let rejected = 0
    if (model != null) {
      const extra = extractConcepts(l, { segments, text: '' }, model, true)
      rejected = extra.rejected
      for (const f of extra.facts) {
        if (/·\s*待核对$/.test(f.locator)) rejected++
        else insert(f)
      }
    }
    const done = segment === segments.length
    if (done) s.run('DELETE FROM kb_concept_parts WHERE libraryId=? AND doc=? AND rev<>?', l, id, rev)
    s.run(
      'INSERT OR REPLACE INTO kb_concept_progress VALUES(?,?,?,?,?,?,?,?,?,?)',
      l,
      id,
      rev,
      segment,
      offset,
      processed,
      total,
      locator,
      pieces,
      reused,
    )
    s.run('UPDATE kb_concept_docs SET indexed=?,clipped=0 WHERE libraryId=? AND doc=?', Date.now(), l, id)
    s.run('DELETE FROM kb_concept_failures WHERE libraryId=? AND doc=?', l, id)
    return { done, paused: false, rejected }
  })
}
