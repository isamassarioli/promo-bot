import { test } from 'node:test';
import assert from 'node:assert/strict';
import { watchMelJobs } from '../src/panel-mel.js';
import { createAttendant } from '../src/comercial.js';

const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

test('envios da Mel: manda cada envio e conta o resultado ao painel', async () => {
  const posts = [];
  const logs = [];
  let gets = 0;
  const fetchImpl = async (u, opts = {}) => {
    if (opts.method === 'POST') return posts.push(JSON.parse(opts.body)), json({ updated: true });
    gets++;
    return json({ jobs: gets === 1 ? [{ code: 7, name: 'Ana', phone: '5527999990000', text: 'Oi Ana', context: 'x' }, { code: 8, name: 'Bia', phone: '1', text: 'Oi', context: '' }] : [] });
  };
  const sent = [];
  const w = watchMelJobs({
    url: 'https://painel.test', token: 't', isReady: () => true, log: (m) => logs.push(m), everyMs: 1e9, fetchImpl,
    send: async (job) => { if (job.code === 8) throw new Error('esse número não tem WhatsApp'); sent.push(job.code); return 'MSG1'; },
  });
  await new Promise((r) => setTimeout(r, 30));
  await w.tick();
  w.stop();
  assert.deepEqual(sent, [7]);
  assert.deepEqual(posts, [
    { code: 7, ok: true, providerId: 'MSG1', error: '' },
    { code: 8, ok: false, providerId: '', error: 'esse número não tem WhatsApp' },
  ]);
  assert.equal(gets, 2);
  assert.match(logs.join('\n'), /#8 falhou/);
});

test('comercial: Mel abre a conversa do briefing e continua quando a pessoa responde por outro id', async () => {
  const calls = [];
  const client = { messages: { create: async (req) => { calls.push(JSON.parse(JSON.stringify(req))); return { stop_reason: 'end_turn', usage: {}, content: [{ type: 'text', text: 'Que bom! Qual dia fica melhor?' }] }; } } };
  const sent = [];
  const a = createAttendant({
    config: { comercial: { enabled: true, waitSeconds: 0.05 } },
    client, send: async (jid, t) => sent.push([jid, t]), notify: async () => {}, bubbleDelayMs: [1, 2],
  });
  a.startOutreach('5527999990000@s.whatsapp.net', 'Oi Ana, aqui é a Mel!', { name: 'Ana', context: 'Loja de doces, quer identidade visual.', phone: '5527999990000' });
  assert.ok(a.hasOutreach());
  // A resposta chega como @lid; o número real (sem o 9) vem junto.
  a.adoptOutreach('123@lid', '552799990000@s.whatsapp.net');
  a.incoming('123@lid', 'oi! quero sim', 'Ana');
  await new Promise((r) => setTimeout(r, 300));
  const m = calls[0].messages;
  assert.equal(m[0].role, 'user');
  assert.match(m[0].content, /Nota interna.*Loja de doces/s);
  assert.deepEqual(m.slice(1), [{ role: 'assistant', content: 'Oi Ana, aqui é a Mel!' }, { role: 'user', content: 'oi! quero sim' }]);
  assert.deepEqual(sent, [['123@lid', 'Que bom! Qual dia fica melhor?']]);
});
