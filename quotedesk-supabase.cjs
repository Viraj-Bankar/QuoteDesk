#!/usr/bin/env node
// Run from the fixed QuoteDesk project root. Uses the project's own pg dependency,
// configuration, migrations and initializer. No OTP changes or SQLite migration.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const readline = require('node:readline');
const { Writable } = require('node:stream');
const { createRequire } = require('node:module');
const { spawnSync } = require('node:child_process');
const root = process.cwd();
const fromProject = createRequire(path.join(root, 'package.json'));
class SetupError extends Error {}
function check(ok, msg) { if (!ok) throw new SetupError(msg); }
const read = file => fs.readFileSync(file,'utf8');
const has = file => fs.existsSync(file);
function preflight() {
  check(has('package.json') && has('server/config.js'), 'Open the QuoteDesk folder containing package.json in your terminal.');
  const files = ['server/catalogue-seed.js','supabase/migrations/001_init.sql','supabase/migrations/002_catalogue_and_sync.sql',
    'server/db-postgres.js','server/routes/workspace.js','public/app.js','public/catalogue-seed.json','tests/persistence.test.js'];
  const missing = files.filter(f=>!has(f));
  check(!missing.length, 'Use the fixed Antigravity folder. Missing '+missing.join(', '));
  check(read('server/db-postgres.js').includes('002_catalogue_and_sync.sql') &&
        read('server/index.js').includes('ensureCatalogueSeeded') &&
        read('server/routes/workspace.js').includes('baseVersion') &&
        read('public/app.js').includes('persistRecord'), 'The expected persistence changes could not be identified. Check your Antigravity version.');
  const seed=JSON.parse(read('public/catalogue-seed.json'));
  const al=seed.alliance, gg=seed['green-gallery'];
  check(al?.length===54 && gg?.length===247 && gg.filter(i=>i.itemType==='other').length===21 &&
    [...al,...gg].every(i=>i.id) && new Set([...al,...gg].map(i=>i.id)).size===301,
    'Expected the 301-product QuoteDesk catalogue. Review any catalogue changes first.');
  return seed;
}
async function ask(label,hidden=false){
  check(process.stdin.isTTY && process.stdout.isTTY,'Run in an interactive terminal. Do not paste passwords into chat.');
  const output = hidden ? new Writable({write(chunk,enc,done){done()}}) : process.stdout;
  const rl=readline.createInterface({input:process.stdin,output,terminal:true,historySize:0});
  rl.on('SIGINT',()=>{rl.close();process.exit(130);});
  try {
    if(hidden)process.stdout.write(label);
    return await new Promise(resolve=>rl.question(hidden?'':label,resolve));
  }finally{rl.close();if(hidden)console.log();}
}
function parse(conn) {
  let u;
  try {u=new URL(conn);} catch {throw new SetupError('Use the full Session pooler PostgreSQL URI from Connect.');}
  check(['postgresql:','postgres:'].includes(u.protocol) && /^postgres\.[a-z0-9-]+$/.test(u.username) &&
    /^[a-z0-9-]+\.pooler\.supabase\.com$/.test(u.hostname) && u.port==='5432' &&
    u.pathname==='/postgres' && !u.search && !u.hash,
    'Use the unmodified Supabase Session pooler URI on port 5432, with no query options.');
  return u;
}
async function newConnection() {
  const raw=await ask('Paste the Session pooler URI with the password placeholder (hidden), then press Enter: ',true);
  const uri=parse(raw.trim());
  uri.password='';
  console.log('Target project reference: '+uri.username.slice(9));
  const pass=await ask('Supabase database password (hidden): ',true);
  check(pass && !/^\[.*\]$/.test(pass),'Enter the actual database password locally.');
  uri.password=encodeURIComponent(pass);
  return uri.href;
}
function envText(uri) {
  return ['# Local QuoteDesk connection. Never upload this file.',
    'NODE_ENV=development','HOST=127.0.0.1','PORT=3000','COOKIE_SECURE=auto','TRUST_PROXY=false',
    'ALLOW_OPEN_SETUP=false','DB_SSL_REJECT_UNAUTHORIZED=true','DB_POOL_MAX=5',
    'SUPABASE_DB_URL='+uri,'JWT_SECRET='+crypto.randomBytes(48).toString('base64url'),''].join('\n');
}
function checkPrivateFile() {
  check(has('.gitignore') && /^\s*\/?\.env\s*$/m.test(read('.gitignore')), 'Add .env on its own line to .gitignore before setup.');
  if (has('.git')) {
    const test=spawnSync('git',['check-ignore','-q','.env']);
    check(test.status===0,'Confirm .env is ignored and untracked by Git before setup.');
  }
}
async function state(client){
  const result=await client.query("SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname = 'public'");
  const tables=new Set(result.rows.map(r=>r.tablename));
  if(!tables.size)return 'empty';
  check(['schema_migrations','records','users','counters','audit','sessions','app_secrets','revoked_jtis'].every(t=>tables.has(t)),
    'This project already contains other or incomplete tables. Use a new dedicated QuoteDesk project or review the existing schema first.');
  const versions=(await client.query('SELECT version FROM public.schema_migrations')).rows.map(x=>Number(x.version));
  check(versions.includes(300),'Existing schema does not match QuoteDesk v3. Check the project before proceeding.');
  if (!versions.includes(310)) return 'upgrade';
  check(tables.has('catalogue_seeds') && tables.has('catalogue_seed_items'),'Migration 310 is incomplete. Review the migration before proceeding.');
  const markers=await client.query("SELECT company FROM public.catalogue_seeds WHERE seed_version=$1",[fromProject('./public/catalogue-seed.json').version]);
  if (new Set(markers.rows.map(row=>row.company)).size < 2) return 'pending catalogue';
  return 'configured';
}
async function verify(client,seed){
  check(await state(client)==='configured','QuoteDesk migration 310 is missing.');
  const rs=await client.query("SELECT company, data::jsonb->>'id' AS id, data::jsonb->>'itemType' AS kind, deleted_at IS NOT NULL AS deleted FROM public.records WHERE kind='products'");
  let pending=0;
  for (const co of ['alliance','green-gallery']) {
    const all=rs.rows.filter(x=>x.company===co),live=all.filter(x=>!x.deleted);
    const ids=new Set(all.map(x=>x.id));
    const missing=seed[co].filter(x=>!ids.has(x.id)).length;
    pending+=missing;
    const other=live.filter(x=>x.kind==='other').length;
    console.log(co+' active products: '+live.length+(co==='green-gallery'?' ('+(live.length-other)+' plants, '+other+' others)':'')+
      ', deleted: '+(all.length-live.length)+', missing original IDs: '+missing);
    check(ids.size===all.length,'Duplicate logical product IDs detected. Review before use.');
  }
  check(!pending,'Some initial IDs are absent. Review legacy code matches or interrupted seeding before use. No products were manually replaced.');
  const owners=await client.query("SELECT count(*) AS count FROM public.users WHERE role='owner' AND active=1");
  console.log('Verified PostgreSQL migrations 300 and 310 and the 301 original product IDs.');
  console.log('Active QuoteDesk owners: '+Number(owners.rows[0].count));
  return Number(owners.rows[0].count);
}
async function offerOwner(client, target) {
  if(Number((await client.query('SELECT count(*) AS count FROM public.users')).rows[0].count)) {
    console.log('Accounts already exist. No logins were changed.');return;
  }
  console.log('Create the first local-app owner for both companies. This is a QuoteDesk login, separate from your Supabase account.');
  const raw=(await ask('QuoteDesk owner email (Enter skips this step): ')).trim();
  if(!raw){console.log('No account created. Run npm run setup:supabase again to add the first owner.');return;}
  const {validateEmail,validatePassword}=fromProject('./server/validators.js');
  const email=validateEmail(raw);
  check(email,'Enter a valid email. Rerun setup to finish this step.');
  const password=await ask('Choose a NEW QuoteDesk password, at least 14 characters (hidden): ',true);
  check(password.length>=14 && validatePassword(password).ok,'Use 14 to 128 characters. Rerun setup to finish creating the account.');
  check(password!==decodeURIComponent(target.password),'Use a different password from the database password. Run setup again.');
  check(password===await ask('Repeat the new QuoteDesk password (hidden): ',true),'Passwords differ. Run setup again.');
  const {hashPassword}=fromProject('./server/security.js');
  const hash=await hashPassword(password);
  const now=new Date().toISOString();
  await client.query('BEGIN READ WRITE');
  try {
    await client.query('LOCK TABLE public.users IN SHARE ROW EXCLUSIVE MODE');
    const result=await client.query(`INSERT INTO public.users
      (id,email,name,password_hash,role,companies,active,token_version,created_at,updated_at)
      SELECT $1,$2,'Workspace Owner',$3,'owner',$4,1,1,$5,$5
      WHERE NOT EXISTS (SELECT 1 FROM public.users) RETURNING id`,
      [crypto.randomUUID(),email,hash,JSON.stringify(['alliance','green-gallery']),now]);
    check(result.rowCount===1,'An account already exists. No account was added.');
    await client.query("INSERT INTO public.audit(company,action,record_id,at) VALUES ('system','auth.cli_provision_owner',$1,$2)",[result.rows[0].id,now]);
    await client.query('COMMIT');
    console.log('QuoteDesk owner created. Sign in with the email and new app password.');
  }catch(err){await client.query('ROLLBACK').catch(()=>{});throw err;}
}
async function main() {
  const seed=preflight();
  const opt=process.argv[2]||'';
  check(['','--check','--local'].includes(opt),'Use --local for the source check, --check for read-only verification, or no flag to set up.');
  console.log('Found the expected QuoteDesk persistence files and 301 catalogue items.');
  if(opt==='--local')return;
  let Client;
  try{Client=fromProject('pg').Client;}catch{throw new SetupError('Run npm ci in the QuoteDesk root and try again.');}
  const {loadConfig}=fromProject('./server/config.js');
  let cfg=loadConfig();
  const fresh=!cfg.databaseUrl;
  if(fresh) {
    check(opt!=='--check','No PostgreSQL connection configured. Run the setup without --check first.');
    check(!has('.env'),'Existing .env preserved. Set SUPABASE_DB_URL in that file privately, then rerun. Use a URL-encoded password.');
    checkPrivateFile();
    process.env.SUPABASE_DB_URL=await newConnection();
    cfg=loadConfig();
  }
  check(!cfg.seedAdminEmail && !cfg.seedAdminPassword,'Remove automatic ADMIN_EMAIL and ADMIN_PASSWORD settings before using the setup wizard.');
  const target=parse(cfg.databaseUrl), ref=target.username.slice(9);
  check(target.password && !decodeURIComponent(target.password).includes('[YOUR-'),'Missing database password in the pooler URI.');
  check(cfg.dbSslRejectUnauthorized===true,'Set DB_SSL_REJECT_UNAUTHORIZED=true.');
  const client=new Client({connectionString:cfg.databaseUrl,ssl:{rejectUnauthorized:true},connectionTimeoutMillis:12000,query_timeout:20000});
  client.on('error',()=>{console.error('Database connection interrupted. Run setup again after checking your connection.');process.exitCode=1;});
  try{
    await client.connect();
    await client.query('BEGIN READ ONLY');
    const current=await state(client);
    console.log('TLS connection verified. Project '+ref+' / schema: '+current);
    if(opt==='--check'){await verify(client,seed);await client.query('COMMIT');return;}
    await client.query('COMMIT');
    if(!fresh) check(cfg.jwtSecret,'Configure a private JWT_SECRET in your existing environment before setup.');
    if (current!=='configured') {
      const adapter=fromProject('./server/db-postgres.js');
      const seeder=fromProject('./server/catalogue-seed.js');
      check(typeof adapter.initPostgresDatabase==='function' && typeof seeder.ensureCatalogueSeeded==='function',
        'Expected migration and catalogue functions unavailable. Review the current project exports.');
      console.log('Setup will apply QuoteDesk migrations and initialize missing catalogue items on this database. Existing SQLite data will stay local.');
      if(current==='upgrade')console.log('Existing v3 project. Confirm you have a backup before upgrading.');
      const answer=await ask('Type the project reference from your Supabase dashboard to proceed, or press Enter to cancel: ');
      check(answer.trim()===ref,'Cancelled. No changes made.');
      if(fresh) {
        fs.writeFileSync('.env',envText(cfg.databaseUrl),{flag:'wx',mode:0o600});
        cfg=loadConfig();
        console.log('Created a private .env for local use. Keep it out of ZIPs and source control.');
      }
      console.log('Applying migrations and loading catalogue. The first import can take several minutes. Keep this terminal open.');
      const layer=await adapter.initPostgresDatabase(cfg);
      try{await seeder.ensureCatalogueSeeded(layer);}finally{await layer.close();}
    }
    const ownerCount=await verify(client,seed);
    if(fresh && current==='configured'){
      console.log('This project is already initialized. Use the original deployment JWT_SECRET when sharing a running backend.');
      check((await ask('Type the project reference to save a new local .env, or Enter to skip: ')).trim()===ref,'Skipped saving .env.');
      fs.writeFileSync('.env',envText(cfg.databaseUrl),{flag:'wx',mode:0o600});
    }
    if(!ownerCount)await offerOwner(client,target);
    console.log('Run npm.cmd run setup:mobile to link your owner, then npm.cmd start. Check http://localhost:3000/api/ready for db = postgres.');
  } finally {await client.end().catch(()=>{});}
}
function report(e){
  const hints={ENOTFOUND:'Check the pooler host and network.',EAI_AGAIN:'Check DNS and retry.',ETIMEDOUT:'Check network connectivity to port 5432.',
    ECONNREFUSED:'Check project status and port 5432.', '28P01':'Check the project reference and database password locally.',
    '42501':'The database role lacks permission. Verify the project and role.',MODULE_NOT_FOUND:'Run npm ci with the supported Node version.',
    'SELF_SIGNED_CERT_IN_CHAIN':'Check the TLS certificate chain. Keep TLS verification enabled.',UNABLE_TO_VERIFY_LEAF_SIGNATURE:'Check the trusted certificates. Keep TLS verification enabled.'};
  const code=String(e.code||'');
  console.error(e instanceof SetupError?e.message:(hints[code]||'Setup failed. Check the connection, JWT_SECRET and migration state locally.')+
    (/^[A-Z0-9_]{2,40}$/.test(code)?' ('+code+')':''));
  process.exitCode=1;
}
if(require.main===module) main().catch(report);
module.exports={ask,check,report,parse,envText,preflight,state,verify,main};
