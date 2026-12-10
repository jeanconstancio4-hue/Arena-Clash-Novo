// Arena Clash - servidor de salas (relay WebSocket) - sem dependencias, so Node.js 18+.
//   node relay_server.js            (porta 8080 ou a variavel PORT)
//
// Protocolo (JSON em texto):
//   cliente -> servidor  {"t":"create"}                  cria uma sala e devolve o codigo de 4 digitos
//                        {"t":"join","code":"1234"}      entra na sala de um amigo
//                        {"t":"relay","d":{...}}         repassa "d" ao outro jogador da sala
//                        {"t":"leave"}                   sai da sala
//                        {"t":"ping"}                    mantem a conexao viva
//   servidor -> cliente  {"t":"created","code":"1234"}   {"t":"joined","code":"1234"}
//                        {"t":"peer_joined"}             {"t":"peer_left"}
//                        {"t":"relay","d":{...}}         {"t":"error","msg":"not_found|full|no_room"}  {"t":"pong"}
// O servidor nao entende o jogo: so liga os dois celulares da mesma sala.

const http = require('http');
const crypto = require('crypto');

const PORT = parseInt(process.env.PORT || '8080', 10);
const MAX_PAYLOAD = 64 * 1024;
const ROOM_IDLE_MS = 30 * 60 * 1000;
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

const rooms = new Map();   // code -> { host, guest, last }

// ---------------------------------------------------------------- WebSocket minimo (RFC 6455)
function acceptKey(key) {
  return crypto.createHash('sha1').update(key + GUID).digest('base64');
}

function frame(opcode, payload) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode; header[1] = 126; header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode; header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

class Client {
  constructor(socket) {
    this.socket = socket;
    this.buf = Buffer.alloc(0);
    this.frag = null;        // mensagem fragmentada em andamento
    this.room = null;        // codigo da sala
    this.role = null;        // 'host' | 'guest'
    this.alive = true;
  }
  sendJson(obj) {
    if (!this.alive || this.socket.destroyed) return;
    this.socket.write(frame(0x1, Buffer.from(JSON.stringify(obj), 'utf8')));
  }
  close(code = 1000) {
    if (!this.alive) return;
    try {
      const p = Buffer.alloc(2); p.writeUInt16BE(code, 0);
      this.socket.write(frame(0x8, p));
    } catch (e) { /* ignora */ }
    this.socket.end();
  }
}

// Le quadros do buffer; chama onText(texto) para cada mensagem completa.
function parseFrames(c, onText) {
  for (;;) {
    const b = c.buf;
    if (b.length < 2) return true;
    const fin = (b[0] & 0x80) !== 0;
    const op = b[0] & 0x0f;
    const masked = (b[1] & 0x80) !== 0;
    let len = b[1] & 0x7f;
    let off = 2;
    if (len === 126) { if (b.length < 4) return true; len = b.readUInt16BE(2); off = 4; }
    else if (len === 127) { if (b.length < 10) return true; len = Number(b.readBigUInt64BE(2)); off = 10; }
    if (len > MAX_PAYLOAD) return false;
    if (!masked) return false;                      // clientes sempre mascaram
    if (b.length < off + 4 + len) return true;
    const mask = b.subarray(off, off + 4);
    const data = Buffer.from(b.subarray(off + 4, off + 4 + len));
    for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
    c.buf = b.subarray(off + 4 + len);

    if (op === 0x8) { c.close(1000); return true; }                      // close
    if (op === 0x9) { c.socket.write(frame(0xA, data)); continue; }      // ping -> pong
    if (op === 0xA) continue;                                            // pong
    if (op === 0x1 || op === 0x2) {
      if (fin) onText(data.toString('utf8'));
      else c.frag = [data];
    } else if (op === 0x0 && c.frag) {                                   // continuacao
      c.frag.push(data);
      if (fin) { const all = Buffer.concat(c.frag); c.frag = null; onText(all.toString('utf8')); }
    }
  }
}

// ---------------------------------------------------------------- salas
function newCode() {
  for (let i = 0; i < 200; i++) {
    const code = String(Math.floor(Math.random() * 10000)).padStart(4, '0');
    if (!rooms.has(code)) return code;
  }
  return null;
}

function other(room, c) { return room.host === c ? room.guest : room.host; }

function leaveRoom(c) {
  if (!c.room) return;
  const room = rooms.get(c.room);
  const code = c.room;
  c.room = null;
  if (!room) return;
  if (room.host === c) {
    // anfitriao saiu: a sala acaba e o convidado e avisado
    if (room.guest) { room.guest.room = null; room.guest.sendJson({ t: 'peer_left' }); }
    rooms.delete(code);
  } else if (room.guest === c) {
    room.guest = null;
    if (room.host) room.host.sendJson({ t: 'peer_left' });
  }
}

function handle(c, text) {
  let m;
  try { m = JSON.parse(text); } catch (e) { return; }
  if (!m || typeof m !== 'object') return;
  switch (m.t) {
    case 'create': {
      leaveRoom(c);
      const code = newCode();
      if (!code) { c.sendJson({ t: 'error', msg: 'no_room' }); return; }
      rooms.set(code, { host: c, guest: null, last: Date.now() });
      c.room = code; c.role = 'host';
      c.sendJson({ t: 'created', code });
      break;
    }
    case 'join': {
      const code = String(m.code || '');
      const room = rooms.get(code);
      if (!room) { c.sendJson({ t: 'error', msg: 'not_found' }); return; }
      if (room.host === c) { c.sendJson({ t: 'error', msg: 'own_room' }); return; }
      if (room.guest) { c.sendJson({ t: 'error', msg: 'full' }); return; }
      leaveRoom(c);
      room.guest = c; room.last = Date.now();
      c.room = code; c.role = 'guest';
      c.sendJson({ t: 'joined', code });
      room.host.sendJson({ t: 'peer_joined' });
      break;
    }
    case 'relay': {
      const room = c.room && rooms.get(c.room);
      if (!room) return;
      room.last = Date.now();
      const o = other(room, c);
      if (o) o.sendJson({ t: 'relay', d: m.d });
      break;
    }
    case 'leave': leaveRoom(c); break;
    case 'ping': c.sendJson({ t: 'pong' }); break;
    default: break;
  }
}

// ---------------------------------------------------------------- HTTP + upgrade
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Arena Clash relay OK - salas ativas: ' + rooms.size + '\n');
});

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key || (req.headers['upgrade'] || '').toLowerCase() !== 'websocket') { socket.destroy(); return; }
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
    'Sec-WebSocket-Accept: ' + acceptKey(key) + '\r\n\r\n');
  socket.setNoDelay(true);
  const c = new Client(socket);
  socket.on('data', (chunk) => {
    c.buf = Buffer.concat([c.buf, chunk]);
    if (!parseFrames(c, (t) => handle(c, t))) { c.close(1009); socket.destroy(); }
  });
  const gone = () => { if (!c.alive) return; c.alive = false; leaveRoom(c); };
  socket.on('close', gone);
  socket.on('error', gone);
});

setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (now - room.last > ROOM_IDLE_MS) {
      if (room.guest) { room.guest.room = null; room.guest.sendJson({ t: 'peer_left' }); }
      if (room.host) room.host.room = null;
      rooms.delete(code);
    }
  }
}, 60 * 1000).unref();

if (require.main === module) {
  server.listen(PORT, () => console.log('Arena Clash relay ouvindo na porta ' + PORT));
}
module.exports = { server, rooms };
