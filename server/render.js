'use strict';
const fs = require('node:fs');
const path = require('node:path');
const tls = require('node:tls');

// Non-secret identifiers of the existing QuoteDesk Session pooler (London).
const poolHost = 'aws-1-eu-west-2.pooler.supabase.com';
const project = 'pgafuzmjimirsecmeeam';

function renderDatabaseUrl(env) {
  const password = env.SUPABASE_DB_PASSWORD;
  if (!password || /^postgres(?:ql)?:\/\//i.test(password) || password === '[YOUR-PASSWORD]') {
    throw Error('Enter the database password alone in SUPABASE_DB_PASSWORD on Render.');
  }
  if (env.NODE_ENV !== 'production' || env.COOKIE_SECURE !== 'always' ||
      env.DB_SSL_REJECT_UNAUTHORIZED !== 'true' || env.NODE_TLS_REJECT_UNAUTHORIZED === '0' ||
      env.HOST !== '0.0.0.0' || env.TRUST_PROXY !== '1' || !env.JWT_SECRET?.trim() ||
      env.CORS_ORIGIN || env.QUOTEDESK_TOKEN || env.QUOTEDESK_LOCAL_EMAIL === 'true') {
    throw Error('Check the QuoteDesk Blueprint production settings and generated JWT_SECRET.');
  }
  return 'postgresql://postgres.' + project + ':' + encodeURIComponent(password) + '@' + poolHost + ':5432/postgres';
}

function databaseTLS() {
  // Limit the additional public CA to this database client.
  const ca = fs.readFileSync(path.join(__dirname,'supabase-root.pem'),'utf8');
  return {rejectUnauthorized:true, ca:[...tls.rootCertificates, ca]};
}

async function checkExistingWorkspace(pool) {
  const {rows} = await pool.query(
    'SELECT version FROM public.schema_migrations WHERE version IN (300,310,330)'
  );
  if (rows.length !== 3) throw Error('Expected an existing mobile-enabled QuoteDesk database.');
  const seedVersion = require('../public/catalogue-seed.json').version;
  const seed = await pool.query(
    "SELECT company FROM public.catalogue_seeds WHERE seed_version=$1 AND company IN ('alliance','green-gallery')",
    [seedVersion]
  );
  if (seed.rows.length !== 2) throw Error('Both existing QuoteDesk catalogue markers are required.');
}

function startupMessage(err) {
  const hints = {
    '28P01':'Check SUPABASE_DB_PASSWORD. Use the current database password without URL encoding.',
    '42P01':'Check that this is the existing QuoteDesk database with mobile login enabled.',
    '42501':'Check the database role and permissions.',
    'SELF_SIGNED_CERT_IN_CHAIN':'Verify the Supabase CA file. Do not switch off TLS checks.',
    'ENOTFOUND':'Check the Session pooler host.',
    'ETIMEDOUT':'Check Supabase availability and connectivity.'
  };
  const code = String(err?.code || '');
  if (Object.hasOwn(hints,code)) return hints[code];
  const message = String(err?.message || '');
  if (/^(Enter the database password alone|Check the QuoteDesk Blueprint|Expected an existing mobile-enabled|Both existing QuoteDesk catalogue|Run npm.cmd run setup:mobile|JWT_SECRET must be)/.test(message)) return message;
  return 'Check the Render configuration, existing mobile owner and Supabase availability.';
}
module.exports = {renderDatabaseUrl,databaseTLS,checkExistingWorkspace,startupMessage};
