import { z } from 'zod'
import { localRef } from '../search/managed.ts'
import { fail, guard, required, type Row, type Store } from './store.ts'
import type { Catalog } from './catalog.ts'

export function initSelection(s: Store) {
  s.db.exec(`
    CREATE TABLE IF NOT EXISTS kb_session_picks(
      session TEXT NOT NULL,libraryId TEXT NOT NULL,picks TEXT NOT NULL,PRIMARY KEY(session,libraryId),
      FOREIGN KEY(session,libraryId) REFERENCES kb_grants(session,libraryId) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS kb_session_options(
      session TEXT PRIMARY KEY,version INTEGER NOT NULL,strict INTEGER NOT NULL DEFAULT 0,target TEXT);`)
}
export function sessionOptions(s: Store, session: string) {
  return s.one('SELECT * FROM kb_session_options WHERE session=?', session) || {version:0,strict:0}
}
export function bumpSession(s: Store, session: string) {
  s.run(`INSERT INTO kb_session_options(session,version) VALUES(?,1)
    ON CONFLICT(session) DO UPDATE SET version=version+1`,session)
}
export function targets(s: Store, session: string) {
  // Whole-library sharing is dynamic. Even if the new file has no tags it
  // would immediately become visible to every such reader.
  const libraries = s.all(`SELECT l.id,l.name FROM kb_libraries l WHERE l.deleted=0
    AND NOT EXISTS(SELECT 1 FROM kb_session_scope a WHERE a.session<>? AND a.libraryId=l.id AND json_extract(a.scope,'$.all'))
    AND NOT EXISTS(SELECT 1 FROM kb_session_picks a,json_each(a.picks) p WHERE a.session<>? AND a.libraryId=l.id AND json_extract(p.value,'$.kind')='library' AND json_extract(p.value,'$.added'))
    AND NOT EXISTS(SELECT 1 FROM kb_client_scope a JOIN kb_clients c ON c.id=a.clientId WHERE c.libraryId=l.id AND c.expires IS NULL AND json_extract(a.scope,'$.all'))
    AND NOT EXISTS(SELECT 1 FROM kb_xerj x WHERE x.libraryId=l.id AND x.enabled=1 AND x.includeRaw AND coalesce(x.credentialRef,'')<>?)
    AND NOT EXISTS(SELECT 1 FROM kb_media_policy m WHERE m.l=l.id AND m.source='manual' AND json_extract(m.config,'$.autoVision') AND json_extract(m.config,'$.vision')<>'off')
    ORDER BY l.name`,session,session,localRef)
  const target = sessionOptions(s,session).target
  const chosen = libraries.find(r=>r.id===target) || (libraries.length===1?libraries[0]:libraries.find(r=>r.name==='个人资料'))
  return {libraries, target:chosen?.id}
}

export function uploadTarget(c: Catalog, i: Row) {
  const s=c.s, session=required(i.sessionId,256)
  guard(sessionOptions(s,session),i)
  const {libraries,target} = targets(s,session)
  const id=i.libraryId || target
  if (id) {
    const library=libraries.find(r=>r.id===id)
    if (!library) fail('资料库的共享或处理设置已变更，请重新选择私有库')
    if (i.explicit) {
      s.run('INSERT OR IGNORE INTO kb_session_options(session,version) VALUES(?,0)',session)
      s.run('UPDATE kb_session_options SET target=? WHERE session=?',id,session)
    }
    return library
  }
  if (libraries.length) fail('请选择保存资料的知识库')
  let name='个人资料', n=2
  while(s.one('SELECT 1 FROM kb_libraries WHERE name=?',name)) name='个人资料 '+n++
  return c.tax('library.create',{name})
}

const choice=z.strictObject({
  id:z.string().min(1).max(512),kind:z.literal('doc'),
  sourceId:z.string().min(1).max(512),revision:z.string().min(1).max(512),
})
export type Picked = z.infer<typeof choice> & {added:boolean}
export function picksFilter(alias:string,picks:Picked[]) {
  return {
    sql:`EXISTS (SELECT 1 FROM json_each(?) pick WHERE json_extract(pick.value,'$.id')=${alias}.id AND json_extract(pick.value,'$.sourceId')=${alias}.sourceId)`,
    args:[JSON.stringify(picks)],
  }
}
export function pickedDetails(s:Store, libraryId:string, picks:Picked[]) {
  return picks.map(p=> {
    const row=s.one('SELECT title name,status,revision FROM kb_items WHERE libraryId=? AND id=? AND sourceId=?',libraryId,p.id,p.sourceId)
    return {...p,...(row || {name:'资料已移除',status:'deleted'}),libraryId}
  })
}
export function recordSelection(s:Store, session:string, i:Row, covered:(l:string,id:string)=>boolean) {
  guard(sessionOptions(s,session),i)
  const l = required(i.libraryId)
  s.lib(l)
  const previous=s.one('SELECT picks FROM kb_session_picks WHERE session=? AND libraryId=?',session,l)
  const picks:Picked[]=JSON.parse(previous?.picks||'[]')
  for(const input of i.changes||[{item:i.item,add:true}]){
  const p=choice.parse(input.item)
  const index=picks.findIndex(x=>x.kind===p.kind && x.id===p.id)
  if(input.add===false) {
    if(index>=0)picks.splice(index,1)
    continue
  }
  const row=s.row(l,p.id)
  if (row.kind!=='doc'||row.revision!==p.revision||row.sourceId!==p.sourceId||!['available','error'].includes(row.status))
    fail('资料已变化，请重新选择')
  if(index>=0)continue
  picks.push({...p,added:!covered(l,p.id)})
  }
  s.run(`INSERT INTO kb_grants VALUES(?,?,'off',1) ON CONFLICT(session,libraryId) DO UPDATE SET version=version+1`,session,l)
  if(!picks.length) s.run('DELETE FROM kb_session_picks WHERE session=? AND libraryId=?',session,l)
  else s.run('INSERT OR REPLACE INTO kb_session_picks VALUES(?,?,?)',session,l,JSON.stringify(picks))
  bumpSession(s,session)
  s.touch(l,'grant.read',session)
}
export function documentChoices(s:Store,i:Row){
  const offset=Math.max(0,Math.trunc(Number(i.cursor)||0))
  const term=String(i.query||'').trim().toLowerCase().slice(0,256)
  const where=`FROM kb_items p JOIN kb_libraries l ON l.id=p.libraryId AND l.deleted=0
    LEFT JOIN sync_sources a ON a.libraryId=l.id AND a.id=p.sourceId AND a.deleted=0
    WHERE p.kind='doc' AND p.review=0 AND p.status IN ('available','error')
      AND (p.sourceId='manual' OR a.id IS NOT NULL)
      AND (instr(lower(p.title),?) OR instr(lower(l.name),?) OR instr(lower(a.name),?))`
  const args=[term,term,term]
  const total=s.one('SELECT count(*) n '+where,...args)!.n
  const items=s.all(`SELECT p.id,'doc' kind,p.libraryId,p.title name,p.sourceId,p.revision,p.status,
    l.name libraryName,a.name source,EXISTS(SELECT 1 FROM kb_code_files c WHERE c.libraryId=l.id AND c.id=p.id) code
    ${where} ORDER BY p.updated DESC,p.libraryId,p.id LIMIT 25 OFFSET ?`,...args,offset)
  return {items,total,nextCursor:offset+25<total?String(offset+25):undefined}
}
