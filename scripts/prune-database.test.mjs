import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {pruneCounts, pruneDatabase, usedResources} from './prune-database.mjs';

const R = 'r'.repeat(64);
function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE web_resources(release_id TEXT, hash TEXT, payload TEXT, PRIMARY KEY(release_id,hash));
    CREATE TABLE runtime_publications(release_id TEXT, hash TEXT, payload TEXT, PRIMARY KEY(release_id,hash));`);
  const resource = db.prepare('INSERT INTO web_resources VALUES(?,?,?)'), publication = db.prepare('INSERT INTO runtime_publications VALUES(?,?,?)');
  for (const hash of ['a', 'b', 'c', 'oud']) resource.run(R, hash, '[]');
  publication.run(R, 'vorige', JSON.stringify({refs: {x: {hash: 'a'}, y: {hash: 'oud'}}}));
  publication.run(R, 'huidig', JSON.stringify({refs: {x: {hash: 'a'}, y: {hash: 'b'}, z: {hash: 'c'}}}));
  return db;
}
const settings = {release: R, publication: 'huidig'};

test('telt wat de gekozen publicatie gebruikt en wat er naast staat', () => {
  const db = fixture(), counts = pruneCounts(db, settings);
  assert.deepEqual([...usedResources(db, settings)].sort(), ['a', 'b', 'c']);
  assert.equal(counts.publications, 2); assert.equal(counts.resources, 4); assert.equal(counts.unusedResources, 1);
});

test('houdt alleen de gekozen publicatie en haar leveringen over', () => {
  const db = fixture();
  assert.deepEqual(pruneDatabase(db, settings), {removedPublications: 1, removedResources: 1, keptResources: 3});
  assert.deepEqual(db.prepare('SELECT hash FROM runtime_publications').all().map(row => row.hash), ['huidig']);
  assert.deepEqual(db.prepare('SELECT hash FROM web_resources ORDER BY hash').all().map(row => row.hash), ['a', 'b', 'c']);
});

test('weigert een publicatie die niet in de database staat', () => {
  assert.throws(() => pruneDatabase(fixture(), {release: R, publication: 'onbekend'}), /staat niet in deze database/);
});
