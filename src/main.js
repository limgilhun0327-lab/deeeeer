import * as THREE from 'three';
import { io } from 'socket.io-client';
import './style.css';

const app = document.querySelector('#app');
const lowPower = matchMedia('(max-width: 700px)').matches || navigator.hardwareConcurrency <= 4;
const isMobile = matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad/i.test(navigator.userAgent);
const socket = io({ reconnection: true, reconnectionDelay: 700, reconnectionDelayMax: 3000 });

let sessionId = localStorage.getItem('moonwood-session');
if (!sessionId) {
  sessionId = crypto.randomUUID();
  localStorage.setItem('moonwood-session', sessionId);
}

const state = {
  screen: 'menu',
  room: null,
  role: null,
  selfId: sessionId,
  endAt: null,
  cameraMode: 'third',
  caught: false,
  abilityReadyAt: 0,
  attackReadyAt: 0
};

app.innerHTML = `
  <div id="loading" class="loading"><div class="brand">MOONWOOD</div><div class="loading-bar"><i></i></div></div>
  <div id="game" class="hidden">
    <canvas id="game-canvas"></canvas>
    <div id="hud" class="hidden">
      <div class="hud-top">
        <div class="timer" id="timer">05:00</div>
        <div class="role-pill" id="role-pill">도망자</div>
        <div class="survivors" id="survivors">생존 0</div>
      </div>
      <div id="crosshair"></div>
      <div class="status-message" id="status-message"></div>
      <button id="camera-toggle" class="camera-button" aria-label="카메라 전환">1인칭</button>
      <div id="pc-hint" class="pc-hint">WASD 이동 · SHIFT 달리기 · SPACE 점프 · 마우스 시점 · 클릭 공격/능력</div>
    </div>
    <div id="mobile-controls" class="mobile-controls hidden">
      <div id="joystick" class="joystick"><div id="joystick-knob"></div></div>
      <div id="look-zone" class="look-zone"></div>
      <button id="jump-button" class="mobile-action jump">점프</button>
      <button id="run-button" class="mobile-action run">달리기</button>
      <button id="crouch-button" class="mobile-action crouch">웅크림</button>
      <button id="ability-button" class="mobile-action ability">능력</button>
      <button id="attack-button" class="mobile-action attack">공격</button>
    </div>
    <div id="orientation-prompt" class="orientation-prompt hidden">
      <span>가로 화면으로 플레이하세요</span>
      <button id="rotate-button" class="secondary">가로 모드 적용</button>
    </div>
  </div>
  <div id="menu" class="screen">
    <div class="menu-card">
      <div class="eyebrow">ASYMMETRIC FOREST</div>
      <h1>MOONWOOD</h1>
      <p>숲의 그림자 속에서 끝까지 숨거나 사냥하세요.</p>
      <label>닉네임<input id="name-input" maxlength="16" value="" placeholder="플레이어 이름" autocomplete="nickname"></label>
      <button id="create-button" class="primary">방 만들기</button>
      <button id="solo-button" class="secondary solo-button">혼자 AI와 연습</button>
      <div class="join-row"><input id="code-input" maxlength="5" inputmode="numeric" placeholder="방 코드"><button id="join-button" class="secondary">참가</button></div>
    </div>
  </div>
  <div id="lobby" class="screen hidden">
    <div class="lobby-card">
      <div><div class="eyebrow">WAITING ROOM</div><h2>방 코드 <strong id="room-code"></strong></h2></div>
      <p id="solo-note" class="solo-note hidden">AI 4명이 참가합니다. 시작하면 혼자서 사냥/생존을 연습할 수 있어요.</p>
      <div id="player-list" class="player-list"></div>
      <button id="start-button" class="primary hidden">게임 시작</button>
      <button id="leave-button" class="secondary">나가기</button>
    </div>
  </div>
  <div id="result" class="screen hidden">
    <div class="result-card"><div class="eyebrow">MATCH COMPLETE</div><h2 id="result-title">승리</h2><p id="result-detail"></p><button id="restart-button" class="primary">대기실로</button></div>
  </div>
  <div id="pause" class="screen hidden">
    <div class="pause-card"><h2>일시정지</h2><button id="resume-button" class="primary">계속하기</button><button id="pause-leave-button" class="secondary">방 나가기</button></div>
  </div>
`;

setTimeout(() => document.querySelector('#loading').classList.add('done'), 500);

const canvas = document.querySelector('#game-canvas');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !lowPower, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, lowPower ? 1.15 : 1.7));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = !lowPower;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.9;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x9daf92);
scene.fog = new THREE.FogExp2(0x9daf92, lowPower ? 0.018 : 0.014);
const camera = new THREE.PerspectiveCamera(72, innerWidth / innerHeight, 0.08, 160);

scene.add(new THREE.HemisphereLight(0xd7e6d1, 0x26351f, 1.35));
const sun = new THREE.DirectionalLight(0xfff1c7, 2.2);
sun.position.set(-25, 38, 18);
sun.castShadow = !lowPower;
sun.shadow.mapSize.set(lowPower ? 512 : 1024, lowPower ? 512 : 1024);
sun.shadow.camera.left = sun.shadow.camera.bottom = -45;
sun.shadow.camera.right = sun.shadow.camera.top = 45;
scene.add(sun);

function terrainHeight(x, z) {
  return 0.45 * Math.sin(x * 0.12) + 0.35 * Math.cos(z * 0.14) +
    0.22 * Math.sin((x + z) * 0.24);
}

const groundGeo = new THREE.PlaneGeometry(72, 72, lowPower ? 24 : 48, lowPower ? 24 : 48);
const groundPos = groundGeo.attributes.position;
for (let i = 0; i < groundPos.count; i++) {
  const x = groundPos.getX(i);
  const y = groundPos.getY(i);
  if (Math.hypot(x, y) > 31) continue;
  groundPos.setZ(i, terrainHeight(x, -y));
}
groundGeo.computeVertexNormals();
const ground = new THREE.Mesh(groundGeo, new THREE.MeshStandardMaterial({ color: 0x667f4d, roughness: 1 }));
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

// A small lake and a clearing.
const lake = new THREE.Mesh(new THREE.CircleGeometry(7.5, lowPower ? 20 : 36), new THREE.MeshPhysicalMaterial({ color: 0x5b8a96, roughness: 0.22, metalness: 0.05, transparent: true, opacity: 0.82 }));
lake.rotation.x = -Math.PI / 2;
lake.position.set(23, 0.62, 12);
scene.add(lake);

const colliders = [];
function addTree(x, z, scale = 1) {
  const y = terrainHeight(x, z);
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.25 * scale, 0.38 * scale, 2.8 * scale, 7), new THREE.MeshStandardMaterial({ color: 0x594637, roughness: 1 }));
  trunk.position.set(x, y + 1.4 * scale, z);
  trunk.castShadow = !lowPower;
  const crown = new THREE.Mesh(new THREE.ConeGeometry(1.8 * scale, 4.2 * scale, 8), new THREE.MeshStandardMaterial({ color: 0x29452d, roughness: 1 }));
  crown.position.set(x, y + 4.2 * scale, z);
  crown.castShadow = !lowPower;
  scene.add(trunk, crown);
  colliders.push({ x, z, r: 0.55 * scale, type: 'tree' });
}

const random = (seed => () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296)(71);
let treeCount = lowPower ? 85 : 125;
for (let i = 0; i < treeCount; i++) {
  const x = (random() - 0.5) * 68;
  const z = (random() - 0.5) * 68;
  if (Math.hypot(x, z) < 9 || (Math.abs(x - 23) < 9 && Math.abs(z - 12) < 9) || (Math.abs(x + 18) < 7 && Math.abs(z - 5) < 7)) continue;
  addTree(x, z, 0.75 + random() * 0.75);
}

for (const [x, z, s] of [[-10, -22, 1.4], [9, 19, 1], [-28, 10, 1.2], [27, -18, 1.5]]) {
  const y = terrainHeight(x, z);
  const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(s, 0), new THREE.MeshStandardMaterial({ color: 0x77796f, roughness: 0.95 }));
  rock.position.set(x, y + s * 0.55, z);
  rock.scale.y = 0.75;
  rock.rotation.set(random(), random(), random());
  rock.castShadow = !lowPower;
  scene.add(rock);
  colliders.push({ x, z, r: s * 0.75, type: 'rock' });
}

function addCabin() {
  const x = -18, z = 5, y = terrainHeight(x, z);
  const cabin = new THREE.Group();
  const walls = new THREE.Mesh(new THREE.BoxGeometry(7, 3.2, 5), new THREE.MeshStandardMaterial({ color: 0x75543a, roughness: 1 }));
  walls.position.y = 1.6;
  walls.castShadow = true;
  walls.receiveShadow = true;
  cabin.add(walls);
  const roof = new THREE.Mesh(new THREE.ConeGeometry(5, 2.5, 4), new THREE.MeshStandardMaterial({ color: 0x49372b, roughness: 1 }));
  roof.position.y = 4;
  roof.rotation.y = Math.PI / 4;
  roof.scale.z = 1.25;
  cabin.add(roof);
  cabin.position.set(x, y, z);
  scene.add(cabin);
  colliders.push({ x, z, r: 4.2, type: 'cabin' });
}
addCabin();

const playerMeshes = new Map();
const playerTargets = new Map();
const keys = Object.create(null);
const movement = { forward: 0, right: 0 };
let crouching = false;
let running = false;
let jumping = false;
let verticalVelocity = 0;
let yaw = 0;
let pitch = 0;
let lastMoveSend = 0;
let lastFrameTime = performance.now();

function makeCharacter(role, isSelf = false) {
  const group = new THREE.Group();
  const bodyColor = role === 'hunter' ? 0x2a2438 : 0xb5c0a2;
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.38, 0.75, 4, 8), new THREE.MeshStandardMaterial({ color: bodyColor, roughness: 0.85 }));
  body.position.y = 1;
  body.castShadow = true;
  group.add(body);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.28, 10, 8), new THREE.MeshStandardMaterial({ color: role === 'hunter' ? 0xbaa58d : 0xd2bda2, roughness: 0.9 }));
  head.position.y = 1.75;
  head.castShadow = true;
  group.add(head);
  if (role === 'hunter') {
    const hat = new THREE.Mesh(new THREE.ConeGeometry(0.48, 0.38, 8), new THREE.MeshStandardMaterial({ color: 0x17131d }));
    hat.position.y = 2.12;
    group.add(hat);
  }
  group.userData.baseY = 0;
  scene.add(group);
  if (isSelf) group.visible = false;
  return group;
}

const self = { x: 0, z: 0, y: terrainHeight(0, 0), yaw: 0 };
let selfMesh = null;

function showScreen(id) {
  state.screen = id.slice(1);
  for (const el of document.querySelectorAll('.screen')) el.classList.add('hidden');
  document.querySelector(id)?.classList.remove('hidden');
  updateOrientationPrompt();
}
function statusMessage(text, duration = 1800) {
  const el = document.querySelector('#status-message');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(statusMessage.timer);
  statusMessage.timer = setTimeout(() => el.classList.remove('show'), duration);
}

document.querySelector('#create-button').addEventListener('click', () => {
  const name = document.querySelector('#name-input').value.trim();
  if (!name) return statusMessage('닉네임을 입력하세요.');
  socket.emit('room:create', { name, sessionId });
});
document.querySelector('#solo-button').addEventListener('click', () => {
  const name = document.querySelector('#name-input').value.trim();
  if (!name) return statusMessage('닉네임을 입력하세요.');
  socket.emit('room:create', { name, sessionId, solo: true });
});
document.querySelector('#join-button').addEventListener('click', () => {
  const name = document.querySelector('#name-input').value.trim();
  const code = document.querySelector('#code-input').value.trim();
  if (!name) return statusMessage('닉네임을 입력하세요.');
  if (!/^\d{5}$/.test(code)) return statusMessage('5자리 방 코드를 입력하세요.');
  socket.emit('room:join', { code, name, sessionId });
});
document.querySelector('#leave-button').addEventListener('click', () => location.reload());
document.querySelector('#pause-leave-button').addEventListener('click', () => location.reload());
document.querySelector('#start-button').addEventListener('click', () => {
  if (isMobile) requestLandscapeFromGesture();
  if (state.room) socket.emit('game:start', { code: state.room.code, sessionId });
});
document.querySelector('#rotate-button').addEventListener('click', requestLandscapeFromGesture);
document.querySelector('#restart-button').addEventListener('click', () => {
  showScreen('#lobby');
  document.querySelector('#game').classList.add('hidden');
  if (state.room?.code) socket.emit('room:reconnect', { code: state.room.code, sessionId });
});

socket.on('error', ({ message }) => statusMessage(message));
socket.on('room:joined', room => {
  state.room = room;
  document.querySelector('#room-code').textContent = room.code;
  updateLobbyPlayers(room);
  const me = room.players.find(p => p.id === sessionId);
  document.querySelector('#start-button').classList.toggle('hidden', !me?.host);
  document.querySelector('#start-button').textContent = room.solo ? 'AI와 게임 시작' : '게임 시작';
  if (room.phase === 'lobby') showScreen('#lobby');
});

socket.on('room:update', room => {
  state.room = room;
  if (room.phase === 'lobby') {
    document.querySelector('#room-code').textContent = room.code;
    updateLobbyPlayers(room);
    const me = room.players.find(p => p.id === sessionId);
    document.querySelector('#start-button').classList.toggle('hidden', !me?.host);
    document.querySelector('#start-button').textContent = room.solo ? 'AI와 게임 시작' : '게임 시작';
  }
  if (room.phase === 'playing') {
    const survivors = room.players.filter(p => p.role === 'runner' && p.state === 'alive').length;
    document.querySelector('#survivors').textContent = `생존 ${survivors}`;
    syncRemotePlayers(room);
  }
});

function updateLobbyPlayers(room) {
  document.querySelector('#player-list').innerHTML = room.players.map(p =>
    `<div class="player-row"><span>${escapeHtml(p.name)}</span><b>${p.host ? '방장' : (p.role === 'hunter' ? '사냥꾼' : p.role === 'runner' ? '도망자' : '대기')}</b></div>`
  ).join('');
  const note = document.querySelector('#solo-note');
  if (note) note.classList.toggle('hidden', !room.solo);
}

socket.on('game:start', ({ role, spawn, endAt }) => {
  state.role = role;
  state.endAt = endAt;
  state.caught = false;
  self.x = spawn.x;
  self.z = spawn.z;
  self.y = terrainHeight(spawn.x, spawn.z);
  selfMesh = makeCharacter(role, true);
  document.querySelector('#role-pill').textContent = role === 'hunter' ? '사냥꾼' : '도망자';
  document.querySelector('#role-pill').className = `role-pill ${role}`;
  document.querySelector('#hud').classList.remove('hidden');
  document.querySelector('#game').classList.remove('hidden');
  document.querySelector('#mobile-controls').classList.toggle('hidden', !isMobile);
  document.querySelector('#attack-button').classList.toggle('hidden', role !== 'hunter');
  updateOrientationPrompt();
  syncRemotePlayers(state.room);
  showScreen('#game');
  statusMessage(role === 'hunter' ? '도망자를 추격하세요' : '숲에 숨어 살아남으세요', 3000);
  canvas.requestPointerLock?.();
});

socket.on('player:update', p => {
  let mesh = playerMeshes.get(p.id);
  const playerInfo = state.room?.players.find(x => x.id === p.id);
  if (!mesh) {
    mesh = makeCharacter(p.role || playerInfo?.role || 'runner');
    playerMeshes.set(p.id, mesh);
    mesh.position.set(p.x, p.y, p.z);
  }
  playerTargets.set(p.id, { position: new THREE.Vector3(p.x, p.y, p.z), yaw: p.yaw });
  const targetScale = p.crouching ? 0.72 : 1;
  mesh.scale.y += (targetScale - mesh.scale.y) * 0.15;
});

function syncRemotePlayers(room) {
  for (const player of room.players) {
    if (player.id === sessionId) continue;
    let mesh = playerMeshes.get(player.id);
    if (!mesh) {
      mesh = makeCharacter(player.role || 'runner');
      playerMeshes.set(player.id, mesh);
      mesh.position.set(player.x, player.y, player.z);
    }
    mesh.visible = player.state === 'alive';
    playerTargets.set(player.id, {
      position: new THREE.Vector3(player.x, player.y, player.z),
      yaw: player.yaw
    });
  }
}

socket.on('game:caught', ({ id }) => {
  if (id === sessionId) {
    state.caught = true;
    statusMessage('잡혔습니다', 3000);
  }
  const mesh = playerMeshes.get(id);
  if (mesh) mesh.visible = false;
});

socket.on('game:ability', ({ id, role, now }) => {
  if (id === sessionId) statusMessage(role === 'hunter' ? '추적 능력 사용' : '은폐 능력 사용');
});

socket.on('game:result', ({ winner, players }) => {
  const won = (state.role === 'hunter' && winner === 'hunter') || (state.role === 'runner' && winner === 'runner');
  document.querySelector('#result-title').textContent = won ? '승리' : '패배';
  document.querySelector('#result-detail').textContent = winner === 'hunter' ? '모든 도망자가 잡혔습니다.' : '시간이 만료되었습니다.';
  showScreen('#result');
  document.querySelector('#hud').classList.add('hidden');
  document.querySelector('#mobile-controls').classList.add('hidden');
  if (document.pointerLockElement) document.exitPointerLock();
});

function escapeHtml(value) {
  const div = document.createElement('div');
  div.textContent = value;
  return div.innerHTML;
}

document.querySelector('#camera-toggle').addEventListener('click', () => {
  state.cameraMode = state.cameraMode === 'third' ? 'first' : 'third';
  document.querySelector('#camera-toggle').textContent = state.cameraMode === 'third' ? '1인칭' : '3인칭';
});

document.querySelector('#resume-button').addEventListener('click', () => {
  document.querySelector('#pause').classList.add('hidden');
  if (!isMobile) canvas.requestPointerLock?.();
});
document.addEventListener('keydown', e => {
  keys[e.code] = true;
  if (e.code === 'Escape') document.querySelector('#pause').classList.toggle('hidden');
  if (e.code === 'Space') jumping = true;
  if (e.code === 'KeyC') crouching = true;
  if (e.code === 'KeyV') document.querySelector('#camera-toggle').click();
  if (e.code === 'KeyE') useAbility();
});
document.addEventListener('keyup', e => {
  keys[e.code] = false;
  if (e.code === 'KeyC') crouching = false;
  if (e.code === 'Space') jumping = false;
});
canvas.addEventListener('click', () => {
  if (!isMobile && state.role) canvas.requestPointerLock?.();
  if (state.role === 'hunter' && document.pointerLockElement) attack();
});
document.addEventListener('mousemove', e => {
  if (document.pointerLockElement !== canvas) return;
  yaw -= e.movementX * 0.0022;
  pitch -= e.movementY * 0.0022;
  pitch = Math.max(-1.25, Math.min(1.25, pitch));
});

function useAbility() {
  if (!state.room || !state.role || Date.now() < state.abilityReadyAt) return;
  state.abilityReadyAt = Date.now() + (state.role === 'hunter' ? 15000 : 20000);
  socket.emit('game:ability', { code: state.room.code, sessionId });
  statusMessage(state.role === 'hunter' ? '추적 능력 발동' : '은폐 능력 발동');
}
function attack() {
  if (!state.room || state.role !== 'hunter' || Date.now() < state.attackReadyAt) return;
  state.attackReadyAt = Date.now() + 1800;
  socket.emit('game:attack', { code: state.room.code, sessionId });
}

document.querySelector('#ability-button').addEventListener('pointerdown', useAbility);
document.querySelector('#attack-button').addEventListener('pointerdown', attack);
document.querySelector('#jump-button').addEventListener('pointerdown', () => { jumping = true; setTimeout(() => jumping = false, 180); });
document.querySelector('#crouch-button').addEventListener('pointerdown', () => { crouching = true; });
document.querySelector('#crouch-button').addEventListener('pointerup', () => { crouching = false; });
document.querySelector('#crouch-button').addEventListener('pointercancel', () => { crouching = false; });
document.querySelector('#run-button').addEventListener('pointerdown', () => { running = true; });
document.querySelector('#run-button').addEventListener('pointerup', () => { running = false; });
document.querySelector('#run-button').addEventListener('pointercancel', () => { running = false; });

const joystick = document.querySelector('#joystick');
const knob = document.querySelector('#joystick-knob');
let joystickPointer = null;
let joystickOrigin = null;
let cameraPointer = null;
let cameraLast = null;

canvas.addEventListener('pointerdown', e => {
  if (!isMobile || !state.role || state.caught) return;
  e.preventDefault();
  canvas.setPointerCapture?.(e.pointerId);

  if (e.clientX < innerWidth * 0.5 && joystickPointer === null) {
    joystickPointer = e.pointerId;
    joystickOrigin = { x: e.clientX, y: e.clientY };
    const radius = joystick.offsetWidth / 2;
    joystick.style.left = `${e.clientX - radius}px`;
    joystick.style.top = `${e.clientY - radius}px`;
    joystick.style.bottom = 'auto';
    updateJoystick(e);
  } else if (e.clientX >= innerWidth * 0.5 && cameraPointer === null) {
    cameraPointer = e.pointerId;
    cameraLast = { x: e.clientX, y: e.clientY };
  }
}, { passive: false });

function releaseJoystick(pointerId) {
  if (pointerId !== joystickPointer) return;
  joystickPointer = null;
  joystickOrigin = null;
  movement.forward = movement.right = 0;
  knob.style.transform = 'translate(-50%, -50%)';
  joystick.style.left = '';
  joystick.style.top = '';
  joystick.style.bottom = '';
}
window.addEventListener('pointermove', e => {
  if (e.pointerId === joystickPointer) {
    e.preventDefault();
    updateJoystick(e);
    return;
  }
  if (e.pointerId === cameraPointer) {
    e.preventDefault();
    const dx = e.clientX - cameraLast.x;
    const dy = e.clientY - cameraLast.y;
    cameraLast = { x: e.clientX, y: e.clientY };
    yaw -= dx * 0.006;
    pitch = THREE.MathUtils.clamp(pitch - dy * 0.006, -1.25, 1.25);
  }
});
for (const eventName of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  window.addEventListener(eventName, e => {
    releaseJoystick(e.pointerId);
    if (e.pointerId === cameraPointer) {
      cameraPointer = null;
      cameraLast = null;
    }
  });
}
function updateJoystick(e) {
  if (!joystickOrigin) return;
  let dx = e.clientX - joystickOrigin.x;
  let dy = e.clientY - joystickOrigin.y;
  const distance = Math.hypot(dx, dy);
  const max = 60;
  if (distance > max) { dx *= max / distance; dy *= max / distance; }
  knob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
  movement.right = THREE.MathUtils.clamp(dx / max, -1, 1);
  movement.forward = THREE.MathUtils.clamp(-dy / max, -1, 1);
}

function resetMobileInput() {
  joystickPointer = null;
  joystickOrigin = null;
  cameraPointer = null;
  cameraLast = null;
  movement.forward = 0;
  movement.right = 0;
  running = false;
  crouching = false;
  knob.style.transform = 'translate(-50%, -50%)';
  joystick.style.left = '';
  joystick.style.top = '';
  joystick.style.bottom = '';
}

function updateOrientationPrompt() {
  const prompt = document.querySelector('#orientation-prompt');
  const portrait = matchMedia('(orientation: portrait)').matches;
  prompt.classList.toggle('hidden', !isMobile || !portrait || state.screen === 'menu');
}

async function requestLandscapeFromGesture() {
  if (!isMobile || !screen.orientation?.lock) {
    updateOrientationPrompt();
    return;
  }
  try {
    await screen.orientation.lock('landscape');
  } catch {
    statusMessage('자동 회전을 사용할 수 없습니다. 휴대폰 자동 회전을 켜고 가로로 돌려주세요.', 4000);
  }
  updateOrientationPrompt();
}

function blockedAt(x, z) {
  if (Math.abs(x) > 35 || Math.abs(z) > 35) return true;
  for (const c of colliders) {
    const distance = Math.hypot(x - c.x, z - c.z);
    if (distance < c.r + 0.38) {
      const currentDistance = Math.hypot(self.x - c.x, self.z - c.z);
      if (distance <= currentDistance) return true;
    }
  }
  return false;
}

function animate(now) {
  requestAnimationFrame(animate);
  const delta = Math.min(0.05, Math.max(0, (now - lastFrameTime) / 1000));
  lastFrameTime = now;
  if (state.room?.phase === 'playing' && state.role && !state.caught) {
    let forward = (keys.KeyW ? 1 : 0) - (keys.KeyS ? 1 : 0) + movement.forward;
    let right = (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0) + movement.right;
    const length = Math.hypot(forward, right);
    if (length > 1) { forward /= length; right /= length; }
    const isRunning = running || keys.ShiftLeft || keys.ShiftRight;
    const speed = crouching ? 1.55 : isRunning ? 5.2 : 3.1;
    const sin = Math.sin(yaw), cos = Math.cos(yaw);
    const dx = (-sin * forward + cos * right) * speed * delta;
    const dz = (-cos * forward - sin * right) * speed * delta;
    const nx = self.x + dx;
    const nz = self.z + dz;
    if (!blockedAt(nx, self.z)) self.x = nx;
    if (!blockedAt(self.x, nz)) self.z = nz;
    const groundY = terrainHeight(self.x, self.z);
    if (jumping && Math.abs(self.y - groundY) < 0.12) {
      verticalVelocity = 5.2;
      jumping = false;
    }
    verticalVelocity -= 12 * delta;
    self.y += verticalVelocity * delta;
    if (self.y < groundY) { self.y = groundY; verticalVelocity = 0; }
    self.yaw = yaw;

    if (now - lastMoveSend > 45) {
      socket.emit('player:update', {
        code: state.room.code,
        sessionId,
        x: self.x,
        z: self.z,
        y: self.y,
        yaw,
        crouching,
        moving: length > 0.08,
        running: isRunning
      });
      lastMoveSend = now;
    }
  }

  if (selfMesh) {
    selfMesh.visible = state.cameraMode === 'third' && state.role && !state.caught;
    selfMesh.position.set(self.x, self.y, self.z);
    selfMesh.rotation.y = yaw;
  }
  for (const [id, mesh] of playerMeshes) {
    const target = playerTargets.get(id);
    if (!target || !mesh.visible) continue;
    mesh.position.lerp(target.position, 0.22);
    const yawDelta = Math.atan2(Math.sin(target.yaw - mesh.rotation.y), Math.cos(target.yaw - mesh.rotation.y));
    mesh.rotation.y += yawDelta * 0.22;
  }

  const target = new THREE.Vector3(self.x, self.y + (crouching ? 0.9 : 1.55), self.z);
  if (state.cameraMode === 'first') {
    camera.position.lerp(target, 0.24);
  } else {
    const distance = 5.2;
    const desired = new THREE.Vector3(
      self.x + Math.sin(yaw) * distance,
      self.y + 2.7,
      self.z + Math.cos(yaw) * distance
    );
    camera.position.lerp(desired, 0.12);
  }
  const lookDistance = state.cameraMode === 'first' ? 12 : 7;
  const lookTarget = new THREE.Vector3(
    camera.position.x - Math.sin(yaw) * lookDistance,
    target.y + Math.sin(pitch) * 5,
    camera.position.z - Math.cos(yaw) * lookDistance
  );
  camera.lookAt(lookTarget);

  if (state.endAt) {
    const seconds = Math.max(0, Math.ceil((state.endAt - Date.now()) / 1000));
    const min = Math.floor(seconds / 60).toString().padStart(2, '0');
    const sec = (seconds % 60).toString().padStart(2, '0');
    document.querySelector('#timer').textContent = `${min}:${sec}`;
  }
  renderer.render(scene, camera);
}

function resizeGame() {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(Math.min(devicePixelRatio, lowPower ? 1.15 : 1.7));
  updateOrientationPrompt();
}
function handleOrientationChange() {
  resetMobileInput();
  requestAnimationFrame(resizeGame);
  setTimeout(resizeGame, 120);
}
addEventListener('resize', resizeGame);
addEventListener('orientationchange', handleOrientationChange);
screen.orientation?.addEventListener?.('change', handleOrientationChange);
window.visualViewport?.addEventListener('resize', resizeGame);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') handleOrientationChange();
  else resetMobileInput();
});
addEventListener('pageshow', handleOrientationChange);

socket.on('connect', () => {
  if (state.room?.code) socket.emit('room:reconnect', { code: state.room.code, sessionId });
});

requestAnimationFrame(animate);
