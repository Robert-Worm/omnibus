#!/usr/bin/env node
// Eén waarheid in de database (B-104). Een correctie of herverpakking zet een nieuwe publicatie
// naast de oude; zo stapelen oude publicaties en hun leveringen zich op. Dit script maakt een
// kopie van de database waarin alleen de publicatie uit de instellingen staat, met de leveringen
// die zij gebruikt. De invoerdatabase blijft onveranderd en is daarmee de back-up voor de historie.
//
//   npm run content:prune -- --settings <map>/local-build.json (--check | --out <nieuwe map>)
//
// --check telt alleen. Het rapport noemt ook per bronpakket het verschil tussen de importlaag
// (tabel records) en wat het scherm toont (de publicatie). Voor Topical-pakketten is de
// publicatie leidend: beoordeel en corrigeer daar, niet in de importlaag.
import {copyFileSync, existsSync, mkdirSync, statSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {checkRuntimeDatabase} from './check-runtime-database.mjs';
import {readSettings} from './topic-package.mjs';
import {readHydratedTopical} from './topical-revision.mjs';

const usage = 'Gebruik: npm run content:prune -- --settings <local-build.json> (--check | --out <nieuwe map>)';

/** De hashes van de leveringen die deze publicatie gebruikt. */
export function usedResources(db, {release, publication}) {
  const row = db.prepare('SELECT payload FROM runtime_publications WHERE release_id=? AND hash=?').get(release, publication);
  if (!row) throw Error('De publicatie uit de instellingen staat niet in deze database.');
  return new Set(Object.values(JSON.parse(String(row.payload)).refs ?? {}).map(ref => ref.hash));
}

/** Wat er naast de gekozen publicatie in de database staat. Alleen lezen. */
export function pruneCounts(db, settings) {
  const used = usedResources(db, settings);
  const count = sql => Number(db.prepare(sql).get().n);
  const hashes = db.prepare('SELECT release_id AS release, hash FROM web_resources').all();
  const unused = hashes.filter(row => row.release !== settings.release || !used.has(row.hash));
  return {publications: count('SELECT count(*) AS n FROM runtime_publications'), resources: hashes.length, usedResources: used.size, unusedResources: unused.length, unused};
}

/** Verwijder in deze (gekopieerde) database alles wat de gekozen publicatie niet gebruikt. */
export function pruneDatabase(db, settings) {
  const before = pruneCounts(db, settings);
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM runtime_publications WHERE NOT (release_id=? AND hash=?)').run(settings.release, settings.publication);
    const drop = db.prepare('DELETE FROM web_resources WHERE release_id=? AND hash=?');
    for (const row of before.unused) drop.run(row.release, row.hash);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  db.exec('VACUUM');
  return {removedPublications: before.publications - 1, removedResources: before.unusedResources, keptResources: before.usedResources};
}

/** Per Topical-pakket: toetspunten in de importlaag naast die in de publicatie. Alleen lezen. */
export function layerDifferences(settings) {
  const {topical} = readHydratedTopical(settings);
  const db = new DatabaseSync(settings.database, {readOnly: true});
  try {
    const version = db.prepare("SELECT p.version FROM packages p JOIN release_packages r ON r.version=p.version WHERE r.release_id=? AND p.source_id=?");
    const points = db.prepare("SELECT id, payload FROM records WHERE version=? AND kind='point'");
    return topical.packages.map(pack => {
      const shown = new Map((pack.catalogue?.points ?? []).map(point => [point.id, point]));
      const found = version.get(settings.release, pack.id);
      if (!found) return {id: pack.id, published: shown.size, imported: null};
      const rows = points.all(found.version);
      return {id: pack.id, published: shown.size, imported: rows.length,
        onlyPublished: [...shown.keys()].filter(id => !rows.some(row => row.id === id)).length,
        onlyImported: rows.filter(row => !shown.has(row.id)).length,
        textDiffers: rows.filter(row => shown.has(row.id) && JSON.parse(String(row.payload)).data?.text !== shown.get(row.id).text).length};
    });
  } finally { db.close(); }
}

export function runPrune({settings: file, out, check}) {
  const settings = readSettings(file);
  const layers = layerDifferences(settings);
  if (check) {
    const db = new DatabaseSync(settings.database, {readOnly: true});
    try { const {unused, ...counts} = pruneCounts(db, settings); return {status: 'CHECKED', ...counts, bytes: statSync(settings.database).size, layers}; }
    finally { db.close(); }
  }
  const target = resolve(out);
  if (existsSync(target)) throw Error(`De uitvoermap bestaat al: ${target}. Kies een nieuwe map.`);
  mkdirSync(target, {recursive: true});
  const database = join(target, 'catalogue.sqlite');
  copyFileSync(settings.database, database);
  const db = new DatabaseSync(database);
  let removed;
  try { removed = pruneDatabase(db, settings); } finally { db.close(); }
  const verified = checkRuntimeDatabase({database, release: settings.release, publication: settings.publication});
  writeFileSync(join(target, 'local-build.json'), JSON.stringify({database: 'catalogue.sqlite', release: settings.release, publication: settings.publication}, null, 2) + '\n');
  const receipt = {status: 'PRUNED', ...removed, bytesBefore: statSync(settings.database).size, bytesAfter: statSync(database).size,
    release: settings.release, publication: settings.publication, contract: verified.contract, layers,
    note: 'Lokaal gemaakt; niet in gebruik genomen. De invoerdatabase is de back-up voor de historie.'};
  writeFileSync(join(target, 'prune-receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
  return receipt;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), get = flag => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : ''; };
  const options = {settings: get('--settings'), out: get('--out'), check: args.includes('--check')};
  if (!options.settings || (!options.out === !options.check)) { console.error(usage); process.exit(2); }
  try { console.log(JSON.stringify(runPrune(options), null, 1)); }
  catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exit(2); }
}
