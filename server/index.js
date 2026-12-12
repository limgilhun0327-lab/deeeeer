import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { Server } from 'socket.io';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' }, transports: ['websocket', 'polling'] });
const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 5;
const WORLD_SIZE = 72;

app.use(express.json());

const rooms = new Map();
const socketSessions = new Map();

function code() {
  for (let i = 0; i < 20; i++) {
    const value = String(Math.floor(10000 + Math.random() * 90000));
    if (!rooms.has(value)) return value;
  }
  return String(Date.now()).slice(-5);
}

function publicPlayer(p) {
  return {
    id: p.sessionId,
    name: p.name,
    role: p.role,
    state: p.state,
    x: p.x,
    z: p.z,
    y: p.y,
    yaw: p.yaw,
    crouching: p.crouching,
    host: p.host
  };
}

function roomState(room) {
  return {
    code: room.code,
    phase: room.phase,
    endAt: room.endAt,
    maxPlayers: MAX_PLAYERS,
    players: [...room.players.values()].map(publicPlayer)
  };
}

function broadcast(room) {
  io.to(room.code).emit('room:update', roomState(room));
}

function randomSpawn(role) {
  if (role === 'hunter') return { x: 0, z: 24, y: 1.0 };
  const angle = Math.random() * Math.PI * 2;
  const radius = 12 + Math.random() * 24;
  return { x: Math.cos(angle) * radius, z: Math.sin(angle) * radius - 8, y: 1.0 };
}

function checkEnd(room) {
  if (room.phase !== 'playing') return;
  const alive = [...room.players.values()].filter(p => p.role === 'runner' && p.state === 'alive').length;
  if (alive === 0) endRoom(room, 'hunter');
  else if (room.endAt && Date.now() >= room.endAt) endRoom(room, 'runner');
}

function endRoom(room, winner) {
  room.phase = 'result';
  room.winner = winner;
  room.endAt = null;
  broadcast(room);
  io.to(room.code).emit('game:result', { winner, players: roomState(room).players });
}

function getRoom(codeValue) {
  return rooms.get(String(codeValue).toUpperCase());
}

io.on('connection', socket => {
  socket.on('room:create', ({ name, sessionId }) => {
    if (!name?.trim()) return socket.emit('error', { message: '닉네임을 입력하세요.' });
    const roomCode = code();
    const player = {
      socketId: socket.id,
      sessionId: sessionId || socket.id,
      name: name.trim().slice(0, 16),
      role: null,
      state: 'alive',
      x: 0,
      z: 0,
      y: 1,
      yaw: 0,
      crouching: false,
      host: true,
      connected: true
    };
    socketSessions.set(player.sessionId, { socketId: socket.id, roomCode });
    const room = { code: roomCode, phase: 'lobby', players: new Map([[player.sessionId, player]]), endAt: null, winner: null };
    rooms.set(roomCode, room);
    socket.join(roomCode);
    socket.emit('room:joined', roomState(room));
  });

  socket.on('room:join', ({ code: roomCode, name, sessionId }) => {
    const room = getRoom(roomCode);
    if (!room) return socket.emit('error', { message: '방을 찾을 수 없습니다.' });
    if (!name?.trim()) return socket.emit('error', { message: '닉네임을 입력하세요.' });
    if (room.phase !== 'lobby' && room.phase !== 'result') return socket.emit('error', { message: '진행 중인 방에는 참가할 수 없습니다.' });
    if (room.players.size >= MAX_PLAYERS) return socket.emit('error', { message: '방이 가득 찼습니다.' });
    const player = {
      socketId: socket.id,
      sessionId: sessionId || socket.id,
      name: name.trim().slice(0, 16),
      role: null,
      state: 'alive',
      x: 0,
      z: 0,
      y: 1,
      yaw: 0,
      crouching: false,
      host: false,
      connected: true
    };
    room.players.set(player.sessionId, player);
    socketSessions.set(player.sessionId, { socketId: socket.id, roomCode });
    socket.join(roomCode);
    socket.emit('room:joined', roomState(room));
    broadcast(room);
  });

  socket.on('room:reconnect', ({ code: roomCode, sessionId }) => {
    const room = getRoom(roomCode);
    const player = room?.players.get(sessionId);
    if (!room || !player) return socket.emit('error', { message: '재접속할 방을 찾을 수 없습니다.' });
    player.socketId = socket.id;
    player.connected = true;
    socketSessions.set(sessionId, { socketId: socket.id, roomCode });
    socket.join(roomCode);
    socket.emit('room:joined', roomState(room));
  });

  socket.on('game:start', ({ code: roomCode, sessionId }) => {
    const room = getRoom(roomCode);
    const host = room?.players.get(sessionId);
    if (!room || !host?.host) return;
    if (room.phase !== 'lobby' && room.phase !== 'result') return;
    const players = [...room.players.values()];
    for (const p of players) {
      p.role = null;
      p.state = 'alive';
    }
    const hunterIndex = Math.floor(Math.random() * players.length);
    players.forEach((p, i) => {
      p.role = i === hunterIndex ? 'hunter' : 'runner';
      Object.assign(p, randomSpawn(p.role));
    });
    room.phase = 'playing';
    room.endAt = Date.now() + 5 * 60 * 1000;
    room.winner = null;
    broadcast(room);
    for (const p of players) {
      io.to(p.socketId).emit('game:start', { role: p.role, spawn: { x: p.x, z: p.z, y: p.y }, endAt: room.endAt });
    }
  });

  socket.on('player:update', ({ code: roomCode, sessionId, x, z, y, yaw, crouching, moving, running }) => {
    const room = getRoom(roomCode);
    const p = room?.players.get(sessionId);
    if (!room || !p || p.state !== 'alive') return;
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(y) || !Number.isFinite(yaw)) return;
    p.x = Math.max(-WORLD_SIZE / 2, Math.min(WORLD_SIZE / 2, x));
    p.z = Math.max(-WORLD_SIZE / 2, Math.min(WORLD_SIZE / 2, z));
    p.y = Math.max(0, Math.min(30, y));
    p.yaw = yaw;
    p.crouching = Boolean(crouching);
    socket.to(roomCode).volatile.emit('player:update', { id: sessionId, x: p.x, z: p.z, y: p.y, yaw, crouching: p.crouching, moving: Boolean(moving), running: Boolean(running) });
  });

  socket.on('game:attack', ({ code: roomCode, sessionId }) => {
    const room = getRoom(roomCode);
    const hunter = room?.players.get(sessionId);
    if (!room || room.phase !== 'playing' || hunter?.role !== 'hunter' || hunter.state !== 'alive') return;
    const now = Date.now();
    if (hunter.attackReadyAt && now < hunter.attackReadyAt) return;
    hunter.attackReadyAt = now + 1800;
    let target = null;
    let nearest = 2.1;
    for (const runner of room.players.values()) {
      if (runner.role !== 'runner' || runner.state !== 'alive') continue;
      const distance = Math.hypot(hunter.x - runner.x, hunter.z - runner.z);
      if (distance < nearest) {
        nearest = distance;
        target = runner;
      }
    }
    if (target) {
      target.state = 'caught';
      io.to(roomCode).emit('game:caught', { id: target.sessionId, by: hunter.sessionId });
      broadcast(room);
      checkEnd(room);
    }
  });

  socket.on('game:ability', ({ code: roomCode, sessionId }) => {
    const room = getRoom(roomCode);
    const p = room?.players.get(sessionId);
    if (!room || room.phase !== 'playing' || p?.state !== 'alive') return;
    const now = Date.now();
    if (p.abilityReadyAt && now < p.abilityReadyAt) return;
    p.abilityReadyAt = now + (p.role === 'hunter' ? 15000 : 20000);
    io.to(roomCode).emit('game:ability', { id: sessionId, role: p.role, now });
  });

  socket.on('disconnect', () => {
    for (const [sessionId, info] of socketSessions) {
      if (info.socketId !== socket.id) continue;
      const room = rooms.get(info.roomCode);
      const p = room?.players.get(sessionId);
      if (!p) continue;
      p.connected = false;
      broadcast(room);
      setTimeout(() => {
        if (p.connected) return;
        room.players.delete(sessionId);
        socketSessions.delete(sessionId);
        if (room.players.size === 0) rooms.delete(room.code);
        else {
          if (p.host) {
            const next = room.players.values().next().value;
            if (next) {
              next.host = true;
            }
          }
          broadcast(room);
          checkEnd(room);
        }
      }, 30000);
      break;
    }
  });
});

setInterval(() => {
  for (const room of rooms.values()) {
    if (room.phase === 'playing') checkEnd(room);
  }
}, 500);

app.get('/api/health', (_req, res) => res.json({ ok: true, rooms: rooms.size }));

if (process.env.NODE_ENV === 'production') {
  app.use(express.static(path.resolve(__dirname, '../dist')));
  app.get('*splat', (_req, res) => res.sendFile(path.resolve(__dirname, '../dist/index.html')));
}

server.listen(PORT, '0.0.0.0', () => console.log(`Moonwood server listening on http://0.0.0.0:${PORT}`));
