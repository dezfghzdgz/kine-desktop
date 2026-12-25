import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AiDraftStore, DRAFTS_MAX } from '../dist/esm/aiDrafts.js';

const plan = (title) => ({ title, description: '', hashtags: [], source: 'local', cuts: [{ clip: 'a', start: 1, end: 4, note: '' }] });
test('rozpracované střihy: víc naráz, přežijí nové spuštění, jdou smazat', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kine-drafts-'));
  try {
    const s = new AiDraftStore(dir);
    assert.deepEqual(s.list(), []);
    assert.equal(s.save({ id: 'draft-0001', ids: ['a', 'b'], plan: plan('První'), planAi: null, project: null }), true);
    assert.equal(s.save({ id: 'draft-0002', ids: ['a'], plan: null, planAi: null, project: 'video' }), true);
    assert.equal(s.save({ id: '../ven', ids: ['a'], plan: plan('x') }), false);
    assert.equal(s.save({ id: 'draft-0003', ids: [] }), false);
    writeFileSync(join(dir, 'poskozeny-1.json'), '{');
    const again = new AiDraftStore(dir);
    assert.deepEqual(again.list().map((d) => d.id).sort(), ['draft-0001', 'draft-0002']);
    const info = again.list().find((d) => d.id === 'draft-0001');
    assert.deepEqual([info.title, info.cuts, info.seconds, info.clip], ['První', 1, 3, 'a']);
    assert.equal(again.get('draft-0001').plan.title, 'První');
    assert.equal(again.get('../../x'), null);
    again.remove('draft-0001');
    assert.equal(again.get('draft-0001'), null);
    for (let i = 0; i < DRAFTS_MAX + 3; i++) again.save({ id: `hodne-${1000 + i}`, ids: ['a'], plan: plan(`${i}`) });
    assert.equal(again.list().length, DRAFTS_MAX);
    assert.equal(readdirSync(dir).filter((f) => f.endsWith('.json') && !f.startsWith('posk')).length, DRAFTS_MAX);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
