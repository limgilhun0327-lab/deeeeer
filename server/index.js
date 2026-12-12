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
const AI_TICK_MS = 100;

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
    host: p.host,
    bot: Boolean(p.bot)
  };
}

function roomState(room) {
  return {
    code: room.code,
    phase: room.phase,
    solo: room.solo,
    endAt: room.endAt,
    maxPlayers: MAX_PLAYERS,
    players: [...room.players.values()].map(publicPlayer)
  };
}

function broadcast(room) {
  io.to(room.code).emit('room:update', roomState(room));
}

function randomSpawn(role) {
  for (let attempt = 0; attempt < 160; attempt++) {
    const x = role === 'hunter' ? (Math.random() - 0.5) * 24 : (Math.random() - 0.5) * 60;
    const z = role === 'hunter' ? 14 + Math.random() * 16 : (Math.random() - 0.5) * 60;
    if (isSpawnSafe(x, z)) return { x, z, y: terrainHeight(x, z) };
  }

  for (let x = -30; x <= 30; x += 3) {
    for (let z = -30; z <= 30; z += 3) {
      if (isSpawnSafe(x, z)) return { x, z, y: terrainHeight(x, z) };
    }
  }
  return { x: 0, z: 0, y: terrainHeight(0, 0) };
}

function terrainHeight(x, z) {
  return 0.45 * Math.sin(x * 0.12) + 0.35 * Math.cos(z * 0.14) +
    0.22 * Math.sin((x + z) * 0.24);
}

function isSpawnSafe(x, z) {
  if (Math.abs(x) > 33 || Math.abs(z) > 33 || Math.hypot(x - 23, z - 12) < 9.5) return false;
  return !SPAWN_OBSTACLES.some(obstacle =>
    Math.hypot(x - obstacle.x, z - obstacle.z) < obstacle.radius + 1
  );
}

function getSpawnObstacles() {
  let seed = 71;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const obstacles = [];
  for (let i = 0; i < 125; i++) {
    const x = (random() - 0.5) * 68;
    const z = (random() - 0.5) * 68;
    if (Math.hypot(x, z) < 9 || (Math.abs(x - 23) < 9 && Math.abs(z - 12) < 9) ||
      (Math.abs(x + 18) < 7 && Math.abs(z - 5) < 7)) continue;
    const scale = 0.75 + random() * 0.75;
    obstacles.push({ x, z, radius: 0.55 * scale });
  }
  for (const [x, z, size] of [[-10, -22, 1.4], [9, 19, 1], [-28, 10, 1.2], [27, -18, 1.5]]) {
    obstacles.push({ x, z, radius: size * 0.75 });
  }
  obstacles.push({ x: -18, z: 5, radius: 4.2 });
  return obstacles;
}

const SPAWN_OBSTACLES = getSpawnObstacles();

function addSoloBots(room) {
  let botIndex = 1;
  while (room.players.size < MAX_PLAYERS) {
    const sessionId = `bot-${room.code}-${botIndex}`;
    room.players.set(sessionId, {
      sessionId,
      name: `숲의 AI ${botIndex}`,
      role: null,
      state: 'alive',
      x: 0,
      z: 0,
      y: 0,
      yaw: 0,
      crouching: false,
      host: false,
      connected: true,
      bot: true,
      wanderAngle: Math.random() * Math.PI * 2,
      nextWanderAt: 0
    });
    botIndex++;
  }
}

function tickBots(room, now) {
  const dt = Math.min(0.25, Math.max(0.01, (now - (room.lastAiTick || now - AI_TICK_MS)) / 1000));
  room.lastAiTick = now;
  const players = [...room.players.values()];
  const hunters = players.filter(p => p.role === 'hunter' && p.state === 'alive');
  const runners = players.filter(p => p.role === 'runner' && p.state === 'alive');

  for (const bot of players) {
    if (!bot.bot || bot.state !== 'alive') continue;
    let targetX = 0;
    let targetZ = 0;
    let speed = 2.7;

    if (bot.role === 'hunter') {
      const target = runners.reduce((nearest, runner) => {
        const distance = Math.hypot(runner.x - bot.x, runner.z - bot.z);
        return !nearest || distance < nearest.distance ? { player: runner, distance } : nearest;
      }, null);
      if (!target) continue;
      const dx = target.player.x - bot.x;
      const dz = target.player.z - bot.z;
      const distance = Math.hypot(dx, dz);
      if (distance <= 2.1 && now >= (bot.attackReadyAt || 0)) {
        bot.attackReadyAt = now + 1800;
        target.player.state = 'caught';
        io.to(room.code).emit('game:caught', { id: target.player.sessionId, by: bot.sessionId });
        broadcast(room);
        continue;
      }
      if (distance > 0.01) {
        targetX = dx / distance;
        targetZ = dz / distance;
      }
      speed = 3.8;
    } else {
      const nearestHunter = hunters.reduce((nearest, hunter) => {
        const dx = bot.x - hunter.x;
        const dz = bot.z - hunter.z;
        const distance = Math.hypot(dx, dz);
        return !nearest || distance < nearest.distance ? { distance, dx, dz } : nearest;
      }, null);
      if (nearestHunter?.distance < 12 && nearestHunter.distance > 0.01) {
        targetX = nearestHunter.dx / nearestHunter.distance;
        targetZ = nearestHunter.dz / nearestHunter.distance;
        speed = 3.1;
      } else {
        if (now >= bot.nextWanderAt) {
          bot.wanderAngle += (Math.random() - 0.5) * 1.8;
          bot.nextWanderAt = now + 1500 + Math.random() * 2500;
        }
        targetX = Math.cos(bot.wanderAngle);
        targetZ = Math.sin(bot.wanderAngle);
      }
    }

    const nextX = bot.x + targetX * speed * dt;
    const nextZ = bot.z + targetZ * speed * dt;
    if (Math.abs(nextX) <= WORLD_SIZE / 2 - 1) bot.x = nextX;
    else bot.wanderAngle = Math.PI - bot.wanderAngle;
    if (Math.abs(nextZ) <= WORLD_SIZE / 2 - 1) bot.z = nextZ;
    else bot.wanderAngle = -bot.wanderAngle;
    bot.y = terrainHeight(bot.x, bot.z);
    if (Math.hypot(targetX, targetZ) > 0.01) bot.yaw = Math.atan2(-targetX, -targetZ);

    io.to(room.code).volatile.emit('player:update', {
      id: bot.sessionId,
      role: bot.role,
      x: bot.x,
      z: bot.z,
      y: bot.y,
      yaw: bot.yaw,
      crouching: bot.crouching,
      moving: true,
      running: speed > 3
    });
  }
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
  socket.on('room:create', ({ name, sessionId, solo = false }) => {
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
    const room = { code: roomCode, phase: 'lobby', solo: Boolean(solo), players: new Map([[player.sessionId, player]]), endAt: null, winner: null };
    rooms.set(roomCode, room);
    socket.join(roomCode);
    socket.emit('room:joined', roomState(room));
  });

  socket.on('room:join', ({ code: roomCode, name, sessionId }) => {
    const room = getRoom(roomCode);
    if (!room) return socket.emit('error', { message: '방을 찾을 수 없습니다.' });
    if (room.solo) return socket.emit('error', { message: 'AI 연습 방에는 다른 플레이어가 참가할 수 없습니다.' });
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
    if (!room || !host?.host || host.socketId !== socket.id) return;
    if (room.phase !== 'lobby' && room.phase !== 'result') return;
    if (room.solo) addSoloBots(room);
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
      if (!p.bot) {
        io.to(p.socketId).emit('game:start', { role: p.role, spawn: { x: p.x, z: p.z, y: p.y }, endAt: room.endAt });
      }
    }
  });

  socket.on('player:update', ({ code: roomCode, sessionId, x, z, y, yaw, crouching, moving, running }) => {
    const room = getRoom(roomCode);
    const p = room?.players.get(sessionId);
    if (!room || !p || p.bot || p.socketId !== socket.id || p.state !== 'alive') return;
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
    if (!room || room.phase !== 'playing' || hunter?.role !== 'hunter' || hunter.state !== 'alive' || hunter.socketId !== socket.id) return;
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
    if (!room || room.phase !== 'playing' || p?.state !== 'alive' || p.bot || p.socketId !== socket.id) return;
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
            const next = [...room.players.values()].find(player => !player.bot);
            if (next) {
              next.host = true;
            } else {
              rooms.delete(room.code);
              return;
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
    if (room.phase === 'playing') {
      tickBots(room, Date.now());
      checkEnd(room);
    }
  }
}, AI_TICK_MS);

app.get('/api/health', (_req, res) => res.json({ ok: true, rooms: rooms.size }));

if (process.env.NODE_ENV === 'production') {
  app.use(express.static(path.resolve(__dirname, '../dist')));
  app.get('*splat', (_req, res) => res.sendFile(path.resolve(__dirname, '../dist/index.html')));
}

server.listen(PORT, '0.0.0.0', () => console.log(`Moonwood server listening on http://0.0.0.0:${PORT}`));
