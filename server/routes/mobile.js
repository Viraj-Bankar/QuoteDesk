'use strict';

const crypto = require('node:crypto');
const express = require('express');
const {createRateLimiter,createLockoutTracker,hashPassword,verifyPassword,sha256Hex} = require('../security');
const {cleanString,validateRoleAndCompanies,validatePassword} = require('../validators');

function indianPhone(value) {
  const digits = typeof value === 'string' && value.length <= 24 ? value.trim().replace(/[ ()-]/g, '') : '';
  const match = /^(?:\+?91|0)?([6-9]\d{9})$/.exec(digits);
  return match ? '+91' + match[1] : null;
}
function fail(statusCode, message) {
  throw Object.assign(new Error(message), {statusCode});
}
function route(fn) {
  return (req,res,next) => fn(req,res).catch(err => {
    if (err.code === '23505' || String(err.code).startsWith('SQLITE_CONSTRAINT')) {
      return res.status(409).json({error:'This number is already assigned.'});
    }
    next(err);
  });
}

async function temporaryPassword() {
  const password = crypto.randomBytes(15).toString('base64url');
  return {password, hash:await hashPassword(password), until:new Date(Date.now()+86400000).toISOString()};
}

function mobileRouter({dbLayer,guards,issueSession}) {
  const router = express.Router();
  const {stmts,runTx,logAudit} = dbLayer;
  const {requireAuth,requireRole,isAllowedOrigin,getClientIp} = guards;
  const owner = [requireAuth,requireRole('owner')];
  const limiter = createRateLimiter({max:25,windowMs:900000});
  const attempts = createLockoutTracker({maxFailures:8,windowMs:900000});
  const denied = 'Mobile number or password is incorrect, or access is unavailable.';
  function audit(req,action,id,actor=req.user) {
    logAudit({company:'system',action,recordId:id,actor,ip:getClientIp(req),requestId:req.id});
  }
  router.use((req,res,next) => {
    if (!isAllowedOrigin(req)) return res.status(403).json({error:'Request origin rejected.'});
    next();
  });

  router.post('/login',limiter,route(async (req,res) => {
    const phone = indianPhone(req.body?.phone);
    const password = req.body?.password;
    if (!phone || typeof password !== 'string' || !password || password.length > 128) fail(400,'Enter a 10-digit Indian mobile number and password.');
    const key = sha256Hex(phone);
    const wait = attempts.getRetryAfter(key);
    if (wait) {
      res.setHeader('Retry-After',String(wait));
      fail(429,'Too many attempts. Try again in a few minutes.');
    }
    const row = await stmts.mobileByPhone.get(phone);
    const ok = await verifyPassword(password,row?.password_hash);
    if (!ok || !row?.active || (row.temporary_until && !(Date.parse(row.temporary_until)>Date.now()))) {
      attempts.recordFailure(key);
      audit(req,'auth.mobile_failed',null,null);
      fail(401,denied);
    }
    let replacement;
    if (row.temporary_until) {
      if (req.body.newPassword === undefined) return res.json({changeRequired:true});
      const pw = validatePassword(req.body.newPassword);
      if (!pw.ok) fail(400,pw.error);
      if (pw.value.length<15 || pw.value===password) fail(400,'Choose a different personal password of at least 15 characters.');
      replacement = await hashPassword(pw.value);
    }
    const user = await runTx(async tx => {
      const now = new Date().toISOString();
      if (replacement) {
        const changed = await tx.replacePassword.run(replacement,now,row.id,row.token_version);
        if (!changed.changes || !(Date.parse(row.temporary_until)>Date.now())) fail(401,denied);
        await tx.setTemporary.run(null,row.id);
        await tx.revokeAllUserSessions.run(now,row.id);
      }
      await tx.updateUserLogin.run(now,now,row.id);
      const fresh = await tx.mobileByPhone.get(phone);
      if (!fresh?.active || fresh.id !== row.id || fresh.temporary_until ||
          fresh.token_version !== row.token_version + (replacement ? 1 : 0)) fail(401,denied);
      return fresh;
    });
    attempts.clear(key);
    audit(req,'auth.mobile_login',user.id,user);
    return res.json(await issueSession(req,res,user));
  }));

  function withinScope(actor,row) {
    return row.role === 'editor' && JSON.parse(row.companies).every(c => actor.companies.has(c));
  }
  router.get('/team', ...owner, route(async (req,res) => {
    const rows = await stmts.mobileList.all();
    res.json(rows.filter(r => r.user_id===req.user.id || withinScope(req.user,r)));
  }));

  router.post('/partners', ...owner, route(async (req,res) => {
    const phone = indianPhone(req.body?.phone);
    const name = cleanString(req.body?.name,100);
    const scope = validateRoleAndCompanies('editor',req.body?.companies);
    if (!phone || !name || !scope.ok || !scope.companies.every(c => req.user.companies.has(c))) {
      fail(400,'Check the mobile number, name and businesses.');
    }
    if (await stmts.mobileByPhone.get(phone)) fail(409,'This number is already assigned. Use the existing account.');
    const temp = await temporaryPassword();
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await runTx(async tx => {
      // Legacy email is a non-deliverable, random identifier required by the existing users schema.
      await tx.insertUser.run(id,id+'@mobile.invalid',name,temp.hash,'editor',JSON.stringify(scope.companies),now,now);
      await tx.linkMobile.run(id,phone,req.user.id,now,temp.until);
    });
    attempts.clear(sha256Hex(phone));
    audit(req,'user.approve_mobile',id);
    res.status(201).json({id,temporaryPassword:temp.password,expiresAt:temp.until});
  }));

  router.patch('/partners/:id', ...owner, route(async (req,res) => {
    const id = req.params.id;
    const action = req.body?.action;
    if (!['enable','disable','reset'].includes(action)) fail(400,'Select an account action.');
    const temp = action === 'disable' ? null : await temporaryPassword();
    const now = new Date().toISOString();
    const phone = await runTx(async tx => {
      const user = await tx.getUserById.get(id);
      const link = await tx.mobileById.get(id);
      if (!link || !user || !withinScope(req.user,user)) fail(403,'Cannot manage this account.');
      if (action === 'enable' ? user.active : !user.active) fail(409,'Account status changed. Refresh the list.');
      if (action !== 'reset') await tx.updateUserAccess.run(user.name,'editor',user.companies,Number(action==='enable'),now,id);
      if (temp) {
        await tx.updateUserPassword.run(temp.hash,now,id);
        await tx.setTemporary.run(temp.until,id);
      }
      await tx.revokeAllUserSessions.run(now,id);
      return link.phone;
    });
    attempts.clear(sha256Hex(phone));
    audit(req,'user.mobile_'+action,id);
    res.json(temp ? {temporaryPassword:temp.password,expiresAt:temp.until} : {ok:true});
  }));
  return router;
}

module.exports={mobileRouter,indianPhone};
