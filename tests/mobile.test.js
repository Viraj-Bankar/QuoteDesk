'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {linkOwner} = require('../setup-mobile.cjs');
const {indianPhone} = require('../server/routes/mobile');
const {hashPassword} = require('../server/security');
const {initDatabase} = require('../server/db');
const {createApp} = require('../server/index');
const path = require('node:path');

test('Indian mobile format and country prefix', () => {
  assert.equal(indianPhone('98765 43210'), '+919876543210');
  assert.equal(indianPhone('+91-98765-43210'), '+919876543210');
  assert.equal(indianPhone('1234'),null);
  assert.equal(indianPhone('98765432101'),null);
});

test('Mobile approval, first login, company scope, password lifecycle and revocation', async t => {
  const config = {dbFile:':memory:', publicDir:path.resolve(__dirname,'../public'), jwtSecret:randomUUID(),
    accessTokenTtlSec:900, refreshTokenTtlSec:7200, corsOrigins:new Set(), allowOpenSetup:false, trustProxy:false,
    mobile:{mode:'password'},hosted:true,isProd:true,cookieSecureMode:'always'};
  const db = await initDatabase(config);
  const now = new Date().toISOString();
  const email = 'owner@example.test', password = randomUUID();
  await db.stmts.insertUser.run('orig-owner', email, 'Owner', await hashPassword(password), 'owner',
    JSON.stringify(['alliance','green-gallery']), now, now);
  const send = global.fetch;
  let server;
  async function start() {
    server = createApp({config,dbLayer:db}).listen(0,'127.0.0.1');
    await new Promise(resolve => server.once('listening',resolve));
  }
  await start();
  t.after(() => {server.close(); db.close();});
  function browser() {
    const jar = {};
    return async (endpoint, body, status=200, method=body?'POST':'GET') => {
      const headers = {'Content-Type':'application/json', Cookie:Object.entries(jar).map(([k,v])=>k+'='+v).join('; ')};
      if (jar.qd_csrf) headers['X-CSRF-Token'] = jar.qd_csrf;
      const url = 'http://127.0.0.1:'+server.address().port+endpoint;
      const result = await send(url,{headers,method,body:JSON.stringify(body)});
      const text = await result.text();
      assert.equal(result.status,status, endpoint+' '+text.slice(0,140));
      for (const cookie of result.headers.getSetCookie()) {
        assert.match(cookie,/; Secure/i);
        const [name,value] = cookie.split(';')[0].split('=');
        jar[name] = value;
      }
      assert.ok(!text.includes('password_hash'));
      return result.headers.get('content-type')?.includes('application/json') ? JSON.parse(text) : text;
    };
  }
  const owner=browser(), partner=browser(), stranger=browser();
  const base='/api/auth/mobile', login=base+'/login', phone='9876543210', other='9876543211';
  assert.match(await owner('/'),/mobile.js/);
  await owner('/api/ui/app.js',undefined,401);
  await owner('/api/auth/login',{email,password},403);
  await owner('/api/auth/setup',{email,password},403);
  await owner(login,{phone,password},401);
  await assert.rejects(linkOwner(db,email,'wrong',phone));
  assert.equal(await linkOwner(db,email,password,phone),true);
  assert.equal(await linkOwner(db,email,password,'+91'+phone),false);
  assert.ok(await db.stmts.linkedOwner.get());
  assert.equal((await owner(login,{phone,password})).user.id,'orig-owner');
  await owner('/api/auth/refresh',{});
  const invite=await owner(base+'/partners',{phone:other,name:'Partner',companies:['alliance']},201);
  const id=invite.id, temp=invite.temporaryPassword;
  assert.equal(temp.length,20);
  assert.notEqual((await db.stmts.getUserById.get(id)).password_hash,temp);
  await owner(base+'/partners',{phone:'+91'+other,name:'Partner',companies:['alliance']},409);
  const roster = await owner(base+'/team');
  assert.equal(roster.length,2);
  assert.ok(!JSON.stringify(roster).includes(temp));
  const a = await stranger(login,{phone:'9876543212',password:temp},401);
  const b = await stranger(login,{phone:other,password:'wrong'},401);
  assert.equal(a.error,b.error);
  assert.equal((await partner(login,{phone:other,password:temp})).changeRequired,true);
  await partner('/api/auth/me',undefined,401);
  const personal=randomUUID();
  const account = (await partner(login,{phone:'+91'+other,password:temp,newPassword:personal})).user;
  assert.equal(account.role,'editor');
  assert.equal(account.email,null);
  await stranger(login,{phone:other,password:temp},401);
  await partner(base+'/team',undefined,403);
  await partner('/api/ui/app.js');
  await partner('/api/green-gallery/bootstrap',undefined,403);
  await partner('/api/alliance/next-number',{});
  await partner('/api/alliance/quotes/ALL-MOB-001',{id:'ALL-MOB-001',clientCompany:'Test client',items:[
    {name:'Test product',qty:2,rate:100,unit:'Kg',gst:18}]},200,'PUT');
  await owner('/api/alliance/quotes/ALL-MOB-001');
  await partner('/api/alliance/backup',undefined,403);
  const before=await owner('/api/alliance/backup');
  assert.ok(before.quotes.some(row=>row.id==='ALL-MOB-001'));
  await owner('/api/alliance/restore',before,403);
  await owner('/api/alliance/quotes/ALL-MOB-001');
  const newPassword=randomUUID();
  await partner('/api/auth/change-password',{currentPassword:personal,newPassword});
  await partner('/api/auth/refresh',{});
  await partner('/api/auth/me');
  await stranger(login,{phone:other,password:personal},401);
  await stranger(login,{phone:other,password:newPassword});
  const manage = action=>owner(base+'/partners/'+id,{action},200,'PATCH');
  await manage('disable');
  await partner('/api/auth/me',undefined,401);
  await partner('/api/auth/refresh',{},401);
  await stranger(login,{phone:other,password:newPassword},401);
  const renewed = await manage('enable');
  await stranger('/api/auth/me',undefined,401);
  await db.stmts.setTemporary.run('2001-01-01T00:00:00.000Z',id);
  await partner(login,{phone:other,password:renewed.temporaryPassword},401);
  const replacement=await manage('reset');
  await partner(login,{phone:other,password:replacement.temporaryPassword,newPassword:randomUUID()});
  await manage('reset');
  await partner('/api/auth/me',undefined,401);
  await partner('/api/auth/refresh',{},401);
  await assert.rejects(linkOwner(db,email,password,other));
  await linkOwner(db,email,password,'9876543213');
  await owner('/api/auth/me',undefined,401);
  await owner(login,{phone,password},401);
  await owner(login,{phone:'9876543213',password});
});
