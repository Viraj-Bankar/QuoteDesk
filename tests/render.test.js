'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID,X509Certificate} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const path = require('node:path');
const {Client} = require('pg');
const {renderDatabaseUrl,databaseTLS,checkExistingWorkspace,startupMessage} = require('../server/render');
const {ensureCatalogueSeeded} = require('../server/catalogue-seed');
const {createApp} = require('../server/index');

const env = {
  QUOTEDESK_RENDER:'1', NODE_ENV:'production', HOST:'0.0.0.0', PORT:'10000', TRUST_PROXY:'1',
  DB_SSL_REJECT_UNAUTHORIZED:'true', COOKIE_SECURE:'always', DB_POOL_MAX:'5',
  JWT_SECRET:randomUUID(), SUPABASE_DB_PASSWORD:'test:password%#?@/ +'+randomUUID()
};
test('Render startup respects the assigned port, mobile login and secure cookies', () => {
  const result = execFileSync(process.execPath,['-e',`
    const c=require('./server/config').loadConfig();
    console.log(JSON.stringify([c.hosted,c.host,c.port,c.mobile.mode,c.allowOpenSetup,c.cookieSecureMode,c.trustProxy,c.dbPoolMax,c.apiToken]));
  `],{cwd:path.resolve(__dirname,'..'),env:{...env,ALLOW_OPEN_SETUP:'true'},encoding:'utf8'});
  assert.deepEqual(JSON.parse(result),[true,'0.0.0.0',10000,'password',false,'always',1,5,'']);
  for (const bad of [{SUPABASE_DB_PASSWORD:''},{COOKIE_SECURE:'never'},{NODE_TLS_REJECT_UNAUTHORIZED:'0'},
      {QUOTEDESK_TOKEN:'unwanted'},{HOST:'127.0.0.1'},{JWT_SECRET:''}]) {
    assert.throws(()=>renderDatabaseUrl({...env,...bad}));
  }
  assert.ok(!startupMessage(Error(env.SUPABASE_DB_PASSWORD)).includes(env.SUPABASE_DB_PASSWORD));
});
test('pg interprets password punctuation correctly and trusts the public DB certificate', () => {
  // Construct the client without opening a network connection.
  const client=new Client({connectionString:renderDatabaseUrl(env),ssl:databaseTLS()});
  assert.equal(client.port,5432);
  assert.equal(client.password,env.SUPABASE_DB_PASSWORD);
  assert.equal(client.ssl.rejectUnauthorized,true);
  assert.match(new X509Certificate(client.ssl.ca.at(-1)).subject,/Supabase Root/);
});
test('Hosted startup checks existing schema and catalogue markers without seeding', async () => {
  const pool={query:async(sql,params)=>{
    assert.match(sql,/^SELECT /);
    return params ? {rows:[{company:'alliance'},{company:'green-gallery'}]} : {rows:[300,310,330]};
  }};
  await checkExistingWorkspace(pool);
  await assert.rejects(checkExistingWorkspace({query:async()=>({rows:[]})}),/existing mobile-enabled/);
  assert.deepEqual(await ensureCatalogueSeeded({hosted:true}),{});
});
test('Hosted login page and readiness endpoint are public, workspace needs a session', async t => {
  const config={hosted:true,mobile:{mode:'password'},isProd:true,trustProxy:1,cookieSecureMode:'always',
    publicDir:path.resolve(__dirname,'../public'),corsOrigins:new Set(),allowOpenSetup:false};
  const dbLayer={engine:'postgres',hosted:true,stmts:{ping:{get:async()=>({ok:1})},countUsers:{get:async()=>({count:2})}}};
  const server=createApp({config,dbLayer}).listen(0,'127.0.0.1');
  await new Promise((resolve,reject)=>server.once('listening',resolve).once('error',reject));
  t.after(()=>server.close());
  const get=(endpoint,method='GET')=>fetch('http://127.0.0.1:'+server.address().port+endpoint,{method});
  assert.match(await (await get('/')).text(),/mobile.js/);
  assert.deepEqual(await (await get('/api/ready')).json(),{ok:true,db:'postgres'});
  assert.equal((await (await get('/api/auth/status')).json()).hosted,true);
  for(const url of ['/api/ui/app.js','/api/alliance/backup','/api/green-gallery/bootstrap','/catalogue-seed.json']) {
    assert.equal((await get(url)).status,401);
  }
  assert.equal((await get('/api/auth/setup','POST')).status,403);
  assert.equal((await get('/api/auth/login','POST')).status,403);
  dbLayer.stmts.ping.get=async()=>{throw Error('disconnected');};
  assert.equal((await get('/api/ready')).status,503);
});
