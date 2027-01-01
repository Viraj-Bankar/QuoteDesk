#!/usr/bin/env node
'use strict';
const {ask,check,report,parse} = require('./quotedesk-supabase.cjs');
const {loadConfig} = require('./server/config');
const {initPostgresDatabase} = require('./server/db-postgres');
const {verifyPassword} = require('./server/security');
const {validateEmail} = require('./server/validators');
const {indianPhone} = require('./server/routes/mobile');

async function linkOwner(db, email, password, phone) {
  const row = await db.stmts.getUserByEmail.get(email);
  const valid = await verifyPassword(password,row?.password_hash);
  check(valid && row?.active && row.role === 'owner','Enter your existing QuoteDesk owner email and password. No login was changed.');
  const number = indianPhone(phone);
  check(number,'Check your 10-digit Indian mobile number.');
  const now = new Date().toISOString();
  try {
    return await db.runTx(async tx => {
      const current = await tx.getUserById.get(row.id);
      check(current?.active && current.role==='owner' && current.token_version===row.token_version,'Account changed. Try again.');
      const existing = await tx.mobileById.get(row.id);
      if (existing?.phone===number) return false;
      check(!await tx.mobileByPhone.get(number),'Number already linked. Pick another number.');
      if (existing) await tx.replaceMobile.run(number,now,row.id);
      else await tx.linkMobile.run(row.id,number,row.id,now,null);
      await tx.bumpTokenVersion.run(now,row.id);
      await tx.revokeAllUserSessions.run(now,row.id);
      return true;
    });
  } catch(err) {
    check(err.code!=='23505','Number already linked. Check your account.');
    throw err;
  }
}

async function main() {
  const config=loadConfig();
  check(config.databaseUrl && config.jwtSecret,'Copy the existing QuoteDesk .env containing SUPABASE_DB_URL and JWT_SECRET into the new project folder.');
  const ref=parse(config.databaseUrl).username.slice(9);
  console.log('Supabase project '+ref+'. This links or replaces your owner mobile login and leaves your password unchanged.');
  console.log('Confirm the project above. Press Ctrl+C to cancel. No SMS will be sent.');
  const email=validateEmail(await ask('Existing QuoteDesk owner email: '));
  check(email,'Check your owner email.');
  const password=await ask('Existing QuoteDesk app password (hidden): ',true);
  const phone=indianPhone(await ask('Owner mobile number (India): '));
  check(phone,'Enter a valid Indian mobile number.');
  const confirm=indianPhone(await ask('Repeat this mobile number to confirm: '));
  check(phone===confirm,'Numbers did not match. No change made.');
  const db=await initPostgresDatabase(config);
  try {
    const changed=await linkOwner(db,email,password,phone);
    console.log(changed ? 'Owner mobile linked successfully.' : 'This mobile is already linked.');
    console.log('Run npm.cmd start and use your mobile number and existing QuoteDesk password.');
  } finally { await db.close(); }
}
if(require.main===module) main().catch(report);
module.exports={linkOwner};
