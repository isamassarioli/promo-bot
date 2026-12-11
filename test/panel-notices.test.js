import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { watchPanelNotices } from '../src/panel-notices.js';

function setup(responses) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'avisos-'));
  const cursorFile = path.join(dir, 'cursor.txt');
  const calls = [];
  const sent = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), auth: init.headers.authorization });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return { ok: next.status === undefined || next.status === 200, status: next.status ?? 200, json: async () => next };
  };
  const make = () =>
    watchPanelNotices({ url: 'https://painel.test', token: 'segredo', cursorFile, isReady: () => true, log: () => {}, everyMs: 1e9, fetchImpl, notify: async (t) => sent.push(t) });
  return { cursorFile, calls, sent, make };
}
const settle = () => new Promise((r) => setTimeout(r, 10));

test('avisos do painel: começa do mais recente e repassa só os novos', async () => {
  const s = setup([{ latest: 7, notices: [] }, { latest: 9, notices: [{ id: 8, text: 'briefing A' }, { id: 9, text: 'briefing B' }] }, { latest: 9, notices: [] }]);
  const w = s.make();
  await settle();
  assert.equal(s.calls[0].url, 'https://painel.test/api/notices');
  assert.equal(s.calls[0].auth, 'Bearer segredo');
  assert.deepEqual(s.sent, [], 'não reenvia o histórico');
  await w.tick();
  assert.equal(s.calls[1].url, 'https://painel.test/api/notices?after=7');
  assert.deepEqual(s.sent, ['briefing A', 'briefing B']);
  await w.tick();
  assert.equal(s.calls[2].url, 'https://painel.test/api/notices?after=9');
  assert.equal(fs.readFileSync(s.cursorFile, 'utf8'), '9');
  w.stop();
});

test('avisos do painel: erro não perde o cursor e retoma de onde parou', async () => {
  const s = setup([{ latest: 3, notices: [] }, { status: 401 }, new Error('sem rede'), { latest: 4, notices: [{ id: 4, text: 'briefing C' }] }]);
  const w = s.make();
  await settle();
  await w.tick();
  await w.tick();
  assert.deepEqual(s.sent, []);
  assert.equal(fs.readFileSync(s.cursorFile, 'utf8'), '3');
  w.stop();
  const again = s.make();
  await settle();
  assert.equal(s.calls.at(-1).url, 'https://painel.test/api/notices?after=3', 'reinício usa o cursor salvo');
  assert.deepEqual(s.sent, ['briefing C']);
  again.stop();
});
