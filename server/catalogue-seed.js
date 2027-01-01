'use strict';

const fs = require('fs');
const path = require('path');
const { VALID_COMPANIES } = require('./config');
const { isSafeId, validateRecord } = require('./validators');

const DEFAULT_SEED_PATH = path.join(__dirname, '..', 'public', 'catalogue-seed.json');

/**
 * Loads and validates the bundled catalogue seed file once.
 * Returns { version, companies: { alliance: [...], 'green-gallery': [...] } }.
 */
function loadSeedFile(seedFilePath = DEFAULT_SEED_PATH) {
  const raw = fs.readFileSync(seedFilePath, 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid catalogue-seed.json format');
  }
  const version = String(parsed.version || '1.0.0').trim() || '1.0.0';
  const companies = {};
  for (const co of VALID_COMPANIES) {
    companies[co] = Array.isArray(parsed[co]) ? parsed[co] : [];
  }
  return { version, companies };
}

/**
 * Tracks a single-flight initialization promise per dbLayer instance to avoid
 * redundant work when multiple requests/logins arrive simultaneously.
 */
const activeSeedPromises = new WeakMap();

/**
 * Transactional, idempotent, version-tracked server-side catalogue initialization.
 *
 * Guarantees:
 * - Imports all predefined products once into a fresh database.
 * - Uses DB tables (catalogue_seeds & catalogue_seed_items), never browser localStorage.
 * - Preserves original product IDs, edited records, user-created items, and tombstones
 *   of intentionally deleted products.
 * - Adds only genuinely new items when catalogue-seed.json version advances.
 * - Serializes concurrent callers via SQLite BEGIN IMMEDIATE / Postgres advisory lock.
 * - Never duplicates entries or overwrites existing records.
 *
 * @param {object} dbLayer - Initialized SQLite or PostgreSQL dbLayer from db.js
 * @param {{ seedFilePath?: string, forceCheck?: boolean }} [options]
 */
async function ensureCatalogueSeeded(dbLayer, options = {}) {
  // Hosted instances are only consumers of the preconfigured workspace.
  if (dbLayer.hosted) return {};
  const seedFilePath = options.seedFilePath || DEFAULT_SEED_PATH;
  const forceCheck = Boolean(options.forceCheck);

  if (!forceCheck && activeSeedPromises.has(dbLayer)) {
    return activeSeedPromises.get(dbLayer);
  }

  const runPromise = (async () => {
    const seed = loadSeedFile(seedFilePath);
    const results = {};

    for (const company of VALID_COMPANIES) {
      const items = seed.companies[company] || [];
      if (!items.length) {
        results[company] = { seedVersion: seed.version, alreadyApplied: true, inserted: 0, skipped: 0, total: 0 };
        continue;
      }

      const summary = await dbLayer.runTx(async (txStmts) => {
        if (typeof txStmts.acquireSeedLock === 'function') {
          await txStmts.acquireSeedLock(`quotedesk_catalogue_seed_${company}`);
        }

        const existingVersion = await txStmts.getCatalogueSeed.get(company, seed.version);
        if (existingVersion) {
          return {
            seedVersion: seed.version,
            alreadyApplied: true,
            inserted: 0,
            skipped: items.length,
            total: items.length
          };
        }

        const now = new Date().toISOString();
        const seededRows = await txStmts.listCatalogueSeedItems.all(company);
        const seededIds = new Set(seededRows.map((r) => String(r.seed_id)));

        // Inspect ALL records (including soft-deleted tombstones) so deleted seed items
        // are NEVER recreated and edited items are NEVER overwritten.
        const existingRows = await txStmts.listAllRecords.all(company, 'products');
        const existingIds = new Set();
        const existingCodes = new Set();
        for (const row of existingRows) {
          existingIds.add(String(row.id));
          try {
            const parsed = JSON.parse(row.data);
            if (parsed?.id) existingIds.add(String(parsed.id));
            const codeNorm = String(parsed?.code || '').trim().toUpperCase();
            if (codeNorm) existingCodes.add(codeNorm);
          } catch {
            // Ignore unparseable legacy record data during seed inspection
          }
        }

        let inserted = 0;
        let skipped = 0;

        for (const rawItem of items) {
          const logicalId = String(rawItem?.id || '').trim();
          if (!logicalId || !isSafeId(logicalId)) {
            skipped += 1;
            continue;
          }

          if (seededIds.has(logicalId)) {
            skipped += 1;
            continue;
          }

          const storageId = `${company}:products:${logicalId}`;
          const codeNorm = String(rawItem?.code || '').trim().toUpperCase();

          if (
            existingIds.has(storageId) ||
            existingIds.has(logicalId) ||
            (codeNorm && existingCodes.has(codeNorm))
          ) {
            await txStmts.insertCatalogueSeedItem.run(company, logicalId, seed.version, now);
            seededIds.add(logicalId);
            skipped += 1;
            continue;
          }

          let cleaned;
          try {
            cleaned = validateRecord('products', rawItem, company, logicalId);
          } catch {
            skipped += 1;
            continue;
          }

          const res = await txStmts.insertRecordIgnore.run(
            storageId,
            company,
            'products',
            JSON.stringify(cleaned),
            now,
            1,
            'system:catalogue-seed'
          );

          await txStmts.insertCatalogueSeedItem.run(company, logicalId, seed.version, now);
          seededIds.add(logicalId);
          existingIds.add(storageId);
          existingIds.add(logicalId);
          if (codeNorm) existingCodes.add(codeNorm);

          if (res && res.changes > 0) inserted += 1;
          else skipped += 1;
        }

        await txStmts.insertCatalogueSeed.run(company, seed.version, items.length, inserted, skipped, now);
        return {
          seedVersion: seed.version,
          alreadyApplied: false,
          inserted,
          skipped,
          total: items.length
        };
      });

      results[company] = summary;
      if (summary.inserted > 0) {
        console.log(
          `[QuoteDesk] Catalogue seed v${summary.seedVersion} for ${company}: inserted ${summary.inserted}, skipped ${summary.skipped} (total ${summary.total})`
        );
      }
    }

    return results;
  })();

  if (!forceCheck) {
    activeSeedPromises.set(dbLayer, runPromise);
    runPromise.catch(() => {
      if (activeSeedPromises.get(dbLayer) === runPromise) {
        activeSeedPromises.delete(dbLayer);
      }
    });
  }
  return runPromise;
}

module.exports = { ensureCatalogueSeeded, loadSeedFile, DEFAULT_SEED_PATH };
