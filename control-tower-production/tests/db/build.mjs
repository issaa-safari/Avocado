// Builds a throwaway Control Tower database from migrations/ on a local or CI Postgres.
import {readFileSync,readdirSync} from 'node:fs';
import pg from 'pg';
const read=path=>readFileSync(new URL(path,import.meta.url),'utf8');
export async function buildDatabase(NAME='control_tower_test'){
 if(!/^control_tower_[a-z_]+$/.test(NAME))throw Error('Not a test database name.');
 const address=process.env.TEST_DATABASE_URL;
 if(!address)throw Error('Set TEST_DATABASE_URL, for example postgres://postgres:postgres@localhost:5432/postgres');
 const url=new URL(address);
 // The database is dropped and recreated, so never accept a hosted address.
 if(!['localhost','127.0.0.1','[::1]'].includes(url.hostname))throw Error('Control Tower tests only run against a local Postgres.');
 const admin=new pg.Client({connectionString:url.href});
 await admin.connect();
 await admin.query('drop database if exists '+NAME+' with (force)');
 await admin.query('create database '+NAME);
 await admin.end();
 url.pathname='/'+NAME;
 const db=new pg.Client({connectionString:url.href});
 await db.connect();
 await db.query(read('../../../tests/db/supabase-shim.sql'));
 await db.query(read('./shim.sql'));
 const dir=new URL('../../migrations/',import.meta.url);
 for(const file of readdirSync(dir).filter(f=>f.endsWith('.sql')).sort()){
  // pg_net and pg_cron are not installable on plain Postgres; shim.sql stands in for them.
  const sql=readFileSync(new URL(file,dir),'utf8').replace(/create extension if not exists pg_(net|cron)[^;]*;/g,'');
  // The two-minute GPS schedule refuses to start without an hour of healthy syncs.
  if(file.startsWith('ct_29'))await db.query("insert into public.gps_sync_log(mode,ok,at) select 'positions',true,now()-n*interval '4 minutes' from generate_series(0,14) n");
  try{await db.query(sql)}catch(e){throw Error('Migration '+file+' failed: '+e.message)}
 }
 return db;
}
