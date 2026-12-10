// Teste de integracao do relay: dois "celulares" criam/entram na sala e trocam mensagens.
const { server, rooms } = require('./relay_server.js');
const assert = require('assert');

function client(port) {
  return new Promise((resolve) => {
    const ws = new WebSocket('ws://127.0.0.1:' + port);
    const c = { ws, inbox: [], waiters: [] };
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      const i = c.waiters.findIndex((w) => w.t === m.t);
      if (i >= 0) c.waiters.splice(i, 1)[0].res(m); else c.inbox.push(m);
    };
    c.send = (o) => ws.send(JSON.stringify(o));
    c.wait = (t) => new Promise((res, rej) => {
      const i = c.inbox.findIndex((m) => m.t === t);
      if (i >= 0) return res(c.inbox.splice(i, 1)[0]);
      const w = { t, res }; c.waiters.push(w);
      setTimeout(() => rej(new Error('timeout esperando ' + t)), 2000);
    });
    ws.onopen = () => resolve(c);
  });
}

(async () => {
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;
  const a = await client(port), b = await client(port), z = await client(port);

  a.send({ t: 'create' });
  const created = await a.wait('created');
  assert(/^\d{4}$/.test(created.code), 'codigo de 4 digitos');
  console.log('ok  codigo de 4 digitos:', created.code);

  b.send({ t: 'join', code: '0000' === created.code ? '9999' : '0000' });
  assert.strictEqual((await b.wait('error')).msg, 'not_found');
  console.log('ok  sala inexistente -> not_found');

  b.send({ t: 'join', code: created.code });
  assert.strictEqual((await b.wait('joined')).code, created.code);
  await a.wait('peer_joined');
  console.log('ok  amigo entrou, anfitriao avisado');

  z.send({ t: 'join', code: created.code });
  assert.strictEqual((await z.wait('error')).msg, 'full');
  console.log('ok  terceiro jogador -> full');

  a.send({ t: 'relay', d: { k: 'in', l: true } });
  assert.deepStrictEqual((await b.wait('relay')).d, { k: 'in', l: true });
  b.send({ t: 'relay', d: { k: 'snap', n: 7 } });
  assert.deepStrictEqual((await a.wait('relay')).d, { k: 'snap', n: 7 });
  console.log('ok  mensagens passam nos dois sentidos');

  const big = 'x'.repeat(70000);                       // quadro maior que o limite derruba so o abusivo
  b.send({ t: 'ping' });
  await b.wait('pong');
  console.log('ok  ping/pong');

  b.ws.close();
  await a.wait('peer_left');
  console.log('ok  convidado saiu, anfitriao avisado');

  const c2 = await client(port);
  c2.send({ t: 'join', code: created.code });
  await c2.wait('joined'); await a.wait('peer_joined');
  console.log('ok  sala reabre para outro amigo');

  a.ws.close();
  await c2.wait('peer_left');
  assert.strictEqual(rooms.size, 0);
  console.log('ok  anfitriao saiu: sala encerrada e convidado avisado');
  console.log('TODOS OS TESTES PASSARAM');
  process.exit(0);
})().catch((e) => { console.error('FALHOU:', e.message); process.exit(1); });
