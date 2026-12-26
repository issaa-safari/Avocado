// Puts a downloaded backup file into an EMPTY LOCAL Control Tower database, to check it or to recover from it.
// TEST_DATABASE_URL=postgres://…@localhost:5432/<database built from migrations/> node release/restore-backup.mjs <file.json.gz>
import {readFileSync} from 'node:fs';import {gunzipSync} from 'node:zlib';import {pathToFileURL} from 'node:url';
export async function restore(db,file){
 const raw=readFileSync(file),lines=(raw[0]===31?gunzipSync(raw):raw).toString('utf8').trimEnd().split('\n'),head=JSON.parse(lines[0]),end=JSON.parse(lines.at(-1));
 if(head.backup!=='control-tower'||head.source!=='live')throw Error('This is not a Control Tower backup of the live system.');
 if(!end.end||end.tables!==head.tables)throw Error('The file is cut off. Do not use it.');
 const names=[...new Set(lines.slice(1,-1).map(l=>JSON.parse(l.slice(0,l.indexOf(',"rows":'))+'}').table))];let rows=0;
 if(names.length!==end.tables)throw Error('The file does not hold every table.');
 await db.query('begin');
 try{
  await db.query("set local session_replication_role=replica");
  for(const t of names){if(!/^(public|app)\.[a-z0-9_]+$/.test(t))throw Error('Unexpected table '+t);await db.query('delete from '+t)}
  for(const l of lines.slice(1,-1)){
   const t=names.find(n=>l.startsWith('{"table":"'+n+'"')),{rows:cols}=await db.query("select string_agg(quote_ident(attname),',' order by attnum) c from pg_attribute where attrelid=$1::regclass and attnum>0 and not attisdropped and attgenerated=''",[t]);
   rows+=(await db.query('insert into '+t+' ('+cols[0].c+') overriding system value select '+cols[0].c+" from jsonb_populate_recordset(null::"+t+",$1::jsonb->'rows')",[l])).rowCount;
  }
  if(rows!==end.rows)throw Error('Restored '+rows+' of '+end.rows+' records.');
  await db.query('commit');
 }catch(e){await db.query('rollback');throw e}
 return {tables:names.length,rows};
}
if(import.meta.url===pathToFileURL(process.argv[1]||'').href){
 const {default:pg}=await import('pg'),url=new URL(process.env.TEST_DATABASE_URL||'none:');
 if(!['localhost','127.0.0.1','[::1]'].includes(url.hostname))throw Error('This tool only writes to a local database.');
 const db=new pg.Client({connectionString:url.href});await db.connect();
 try{console.log(await restore(db,process.argv[2]))}finally{await db.end()}
}
