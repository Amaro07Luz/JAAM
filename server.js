// Stevens Parking prototype server
// - Serves the web pages in /public
// - Keeps the garage state (how many cars are on each level, history)
// - Receives "car passed" events from camera phones over WebSocket
// - Has demo controls so the team can set and change each level by hand
// - Pushes the updated state to every open app screen instantly

const http = require("http");
const fs = require("fs");
const path = require("path");
const { WebSocketServer } = require("ws");

const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, "data.json");
const PUBLIC_DIR = path.join(__dirname, "public");

// ---------- Garage setup (from the mockup: 436 spaces, 4 levels) ----------
const GARAGE_NAME = "Babbio Center Garage";
const LEVEL_CAPACITY = [109, 109, 109, 109]; // adds up to 436
const LOW_ALERT = 20; // "Alert me if the garage drops below 20 open"
const CAMERA_TIMEOUT_MS = 15000; // camera counts as offline after 15 s of silence

// Where a counting camera can stand
const LOCATIONS = {
  entrance: { label: "Garage entrance" },
  r12: { label: "Ramp Level 1 ↔ 2", lower: 0, upper: 1 },
  r23: { label: "Ramp Level 2 ↔ 3", lower: 1, upper: 2 },
  r34: { label: "Ramp Level 3 ↔ 4", lower: 2, upper: 3 },
};

// Ready-made scenes for demos (cars parked on levels 1–4)
const PRESETS = {
  empty: { label: "Empty (early morning)", occ: [0, 0, 0, 0] },
  morning: { label: "8 am — filling up", occ: [62, 38, 17, 6] },
  rush: { label: "10 am rush", occ: [107, 98, 82, 61] }, // 88 open, like the mockup
  almostFull: { label: "Almost full", occ: [109, 108, 104, 97] },
};

function freshState() {
  return {
    occupied: 0, // cars inside the whole garage
    levelOcc: LEVEL_CAPACITY.map(() => 0), // cars on each level
    rampsSeen: {}, // which ramps have had a camera (needed for real per-level counts)
    manualLevels: false, // true once the team sets levels by hand (demo controls)
    history: [], // { t, open, levelOpen: [..] }
    events: [], // last events, newest first
    carLog: [], // { t, d: +1/-1 } car movements, for the fill-rate trend
  };
}

let state = freshState();
try {
  if (fs.existsSync(DATA_FILE)) {
    state = { ...freshState(), ...JSON.parse(fs.readFileSync(DATA_FILE, "utf8")) };
    console.log("Loaded saved state from data.json");
  }
} catch (e) {
  console.warn("Could not read data.json, starting fresh:", e.message);
}

const cameras = {}; // cameraId -> { name, location, lastSeen, inCount, outCount }
let auto = { mode: "off", speed: "normal", timer: null }; // automatic demo traffic

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => fs.writeFile(DATA_FILE, JSON.stringify(state), () => {}), 500);
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const capacity = () => LEVEL_CAPACITY.reduce((a, b) => a + b, 0);
const openSpaces = () => Math.max(0, capacity() - state.occupied);
const levelOpen = (i) => Math.max(0, LEVEL_CAPACITY[i] - state.levelOcc[i]);
const levelsTracked = () => state.manualLevels || ["r12", "r23", "r34"].every((r) => state.rampsSeen[r]);
const syncTotal = () => (state.occupied = state.levelOcc.reduce((a, b) => a + b, 0));

function recordHistory() {
  state.history.push({ t: Date.now(), open: openSpaces(), levelOpen: LEVEL_CAPACITY.map((_, i) => levelOpen(i)) });
  if (state.history.length > 3000) state.history = state.history.slice(-3000);
}

function logEvent(text) {
  state.events.unshift({ t: Date.now(), text });
  state.events = state.events.slice(0, 40);
}

function logCar(d) {
  state.carLog.push({ t: Date.now(), d });
}

// Net cars per minute over the last 15 minutes (positive = filling up)
function fillRate() {
  const since = Date.now() - 15 * 60 * 1000;
  state.carLog = state.carLog.filter((c) => c.t >= since);
  if (!state.carLog.length) return 0;
  // Average over the time we actually have data for (at least 3 min, at most 15)
  const minutes = Math.min(15, Math.max(3, (Date.now() - state.carLog[0].t) / 60000));
  return state.carLog.reduce((a, c) => a + c.d, 0) / minutes;
}

// ---------- Moving one car on a level ----------
// Drivers start looking on the lowest level, so a new car usually parks on the lowest level with space.
function parkOne(level) {
  let i = level != null ? level : state.levelOcc.findIndex((o, k) => o < LEVEL_CAPACITY[k]);
  if (i < 0 || state.levelOcc[i] >= LEVEL_CAPACITY[i]) return false;
  state.levelOcc[i]++;
  syncTotal();
  logCar(1);
  return i;
}
function leaveOne(level) {
  let i = level;
  if (i == null) {
    const occupied = state.levelOcc.map((o, k) => (o > 0 ? k : -1)).filter((k) => k >= 0);
    if (!occupied.length) return false;
    i = occupied[Math.floor(Math.random() * occupied.length)];
  }
  if (state.levelOcc[i] <= 0) return false;
  state.levelOcc[i]--;
  syncTotal();
  logCar(-1);
  return i;
}

// ---------- Car events from cameras ----------
// dir "in"  = entering the garage (entrance) or driving UP a ramp
// dir "out" = leaving the garage (entrance) or driving DOWN a ramp
function handleCar(location, dir, cameraName) {
  const loc = LOCATIONS[location];
  if (!loc || !["in", "out"].includes(dir)) return;

  if (location === "entrance") {
    // The car is put on a level (lowest with space) so the total always matches the levels.
    // Without ramp cameras or demo levels the app only shows the total, so this split stays hidden.
    const lv = dir === "in" ? parkOne() : leaveOne();
    if (lv === false) return;
    logEvent(`Car ${dir === "in" ? "entered" : "left"} (${cameraName})`);
  } else {
    state.rampsSeen[location] = true;
    const from = dir === "in" ? loc.lower : loc.upper;
    const to = dir === "in" ? loc.upper : loc.lower;
    // Only move a car if one can actually leave "from" and fit on "to" (keeps totals consistent)
    if (state.levelOcc[from] > 0 && state.levelOcc[to] < LEVEL_CAPACITY[to]) {
      state.levelOcc[from]--;
      state.levelOcc[to]++;
    }
    logEvent(`Car went ${dir === "in" ? "up" : "down"} to Level ${to + 1} (${cameraName})`);
  }
  recordHistory();
  save();
}

// ---------- Automatic demo traffic ----------
const AUTO_MS = { slow: 4000, normal: 2000, fast: 800 };
function setAuto(mode, speed) {
  clearInterval(auto.timer);
  auto = { mode: ["rush", "leaving", "mixed"].includes(mode) ? mode : "off", speed: AUTO_MS[speed] ? speed : "normal", timer: null };
  if (auto.mode === "off") return;
  state.manualLevels = true;
  if (state.occupied !== state.levelOcc.reduce((a, b) => a + b, 0)) syncTotal();
  auto.timer = setInterval(autoStep, AUTO_MS[auto.speed]);
}
function autoStep() {
  // rush: mostly arrivals · leaving: mostly departures · mixed: about even
  const pArrive = auto.mode === "rush" ? 0.85 : auto.mode === "leaving" ? 0.15 : 0.5;
  const arrive = Math.random() < pArrive;
  let lv;
  if (arrive) {
    // 70%: lowest level with space; 30%: a random level with space
    const withSpace = state.levelOcc.map((o, k) => (o < LEVEL_CAPACITY[k] ? k : -1)).filter((k) => k >= 0);
    lv = Math.random() < 0.7 ? parkOne() : withSpace.length ? parkOne(withSpace[Math.floor(Math.random() * withSpace.length)]) : false;
  } else lv = leaveOne();

  if (lv !== false) logEvent(`Demo traffic: car ${arrive ? "parked on" : "left"} Level ${lv + 1}`);
  // Stop by itself when the garage is full (rush) or empty (leaving)
  if ((auto.mode === "rush" && openSpaces() === 0) || (auto.mode === "leaving" && state.occupied === 0)) {
    logEvent(auto.mode === "rush" ? "Garage full — demo traffic stopped" : "Garage empty — demo traffic stopped");
    setAuto("off");
  }
  recordHistory();
  save();
  broadcast();
}

// Demo scenes: draw a smooth "this morning" curve into today's chart that ends at the scene,
// so the chart isn't empty when the demo starts. (Demo data only — real counts replace it.)
function seedDemoHistory(targetOcc) {
  const now = Date.now();
  const steps = 30, stepMs = 5 * 60 * 1000; // the last 2.5 hours, every 5 minutes
  const startOcc = targetOcc.map((o) => Math.round(o * 0.12));
  const seeded = [];
  for (let k = steps; k >= 1; k--) {
    const x = 1 - k / steps;
    const f = x * x * (3 - 2 * x); // slow start, busy middle, levels off
    const occ = targetOcc.map((o, i) => Math.round(startOcc[i] + (o - startOcc[i]) * f));
    const levelOpenArr = occ.map((o, i) => LEVEL_CAPACITY[i] - o);
    seeded.push({ t: now - k * stepMs, open: levelOpenArr.reduce((a, b) => a + b, 0), levelOpen: levelOpenArr });
  }
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  state.history = seeded.filter((h) => h.t >= dayStart.getTime());
}

function publicState() {
  const now = Date.now();
  const open = openSpaces();
  const rate = fillRate();
  const cams = Object.entries(cameras).map(([id, c]) => ({
    id,
    name: c.name,
    location: c.location,
    locationLabel: (LOCATIONS[c.location] || {}).label || c.location,
    online: now - c.lastSeen < CAMERA_TIMEOUT_MS,
    lastSeen: c.lastSeen,
    inCount: c.inCount,
    outCount: c.outCount,
  }));
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  return {
    garageName: GARAGE_NAME,
    capacity: capacity(),
    occupied: state.occupied,
    open,
    lowAlert: LOW_ALERT,
    fillRatePerMin: rate,
    minutesToFull: rate > 0.05 ? Math.round(open / rate) : null,
    levelsTracked: levelsTracked(),
    manualLevels: state.manualLevels,
    rampsSeen: state.rampsSeen,
    levels: LEVEL_CAPACITY.map((cap, i) => ({ n: i + 1, capacity: cap, occupied: state.levelOcc[i], open: levelOpen(i) })),
    cameras: cams,
    auto: { mode: auto.mode, speed: auto.speed },
    presets: Object.fromEntries(Object.entries(PRESETS).map(([k, v]) => [k, v.label])),
    events: state.events.slice(0, 15),
    lastEventAt: state.events.length ? state.events[0].t : null,
    history: state.history.filter((h) => h.t >= dayStart.getTime()),
    locations: Object.fromEntries(Object.entries(LOCATIONS).map(([k, v]) => [k, v.label])),
    serverTime: now,
  };
}

// ---------- Admin / demo controls ----------
function handleAdmin(msg) {
  const cap = capacity();
  switch (msg.action) {
    case "setOccupied": {
      // Calibrate the whole garage: "right now there are N cars inside"
      const n = clamp(Math.round(Number(msg.value) || 0), 0, cap);
      // Spread over the levels, filling from the bottom like real drivers do
      let left = n;
      state.levelOcc = LEVEL_CAPACITY.map((c) => {
        const k = Math.min(c, left);
        left -= k;
        return k;
      });
      syncTotal();
      logEvent(`Count set: ${n} cars inside`);
      break;
    }
    case "setLevel": {
      const i = Number(msg.level) - 1;
      if (!(i >= 0 && i < LEVEL_CAPACITY.length)) return;
      // value = open spaces on that level (what the app shows)
      const open = clamp(Math.round(Number(msg.open)), 0, LEVEL_CAPACITY[i]);
      if (Number.isNaN(open)) return;
      state.manualLevels = true;
      state.levelOcc[i] = LEVEL_CAPACITY[i] - open;
      syncTotal();
      logEvent(`Level ${i + 1} set to ${open} open`);
      break;
    }
    case "levelDelta": {
      // +n = n cars park on this level, −n = n cars leave it
      const i = Number(msg.level) - 1;
      const d = Math.round(Number(msg.delta) || 0);
      if (!(i >= 0 && i < LEVEL_CAPACITY.length) || !d) return;
      if (!state.manualLevels) { state.manualLevels = true; syncTotal(); }
      let moved = 0;
      for (let k = 0; k < Math.abs(d); k++) if ((d > 0 ? parkOne(i) : leaveOne(i)) !== false) moved++;
      if (!moved) return;
      logEvent(`${moved} car${moved > 1 ? "s" : ""} ${d > 0 ? "parked on" : "left"} Level ${i + 1}`);
      break;
    }
    case "preset": {
      const p = PRESETS[msg.name];
      if (!p) return;
      state.manualLevels = true;
      state.levelOcc = p.occ.slice();
      syncTotal();
      state.carLog = [];
      seedDemoHistory(p.occ);
      logEvent(`Scene: ${p.label}`);
      break;
    }
    case "auto":
      setAuto(msg.mode, msg.speed);
      logEvent(auto.mode === "off" ? "Demo traffic off" : `Demo traffic: ${auto.mode} (${auto.speed})`);
      break;
    case "simulate":
      handleCar(msg.location || "entrance", msg.dir === "out" ? "out" : "in", "test button");
      return;
    case "cameraMode":
      // Back to "real" mode: levels only from ramp cameras
      state.manualLevels = false;
      logEvent("Demo levels off — levels need ramp cameras again");
      break;
    case "reset":
      setAuto("off");
      state = freshState();
      logEvent("Everything reset");
      break;
    default:
      return;
  }
  recordHistory();
  save();
}

// ---------- Static file server ----------
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/api/state") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify(publicState()));
  }
  let file = url.pathname === "/" ? "/index.html" : url.pathname;
  if (file === "/camera") file = "/camera.html";
  const full = path.normalize(path.join(PUBLIC_DIR, file));
  if (!full.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end();
  }
  fs.readFile(full, (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end("Not found");
    }
    res.writeHead(200, { "Content-Type": MIME[path.extname(full)] || "application/octet-stream", "Cache-Control": "no-cache" });
    res.end(data);
  });
});

// ---------- WebSocket (live updates) ----------
const wss = new WebSocketServer({ server });

function broadcast() {
  const msg = JSON.stringify({ type: "state", state: publicState() });
  for (const client of wss.clients) if (client.readyState === 1) client.send(msg);
}

wss.on("connection", (ws) => {
  ws.send(JSON.stringify({ type: "state", state: publicState() }));

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    if (msg.type === "camera_hello" || msg.type === "heartbeat") {
      const c = (cameras[msg.cameraId] ||= { inCount: 0, outCount: 0 });
      c.name = msg.name || "Camera";
      c.location = LOCATIONS[msg.location] ? msg.location : "entrance";
      c.lastSeen = Date.now();
      if (msg.type === "camera_hello") broadcast();
      return;
    }

    if (msg.type === "count") {
      const c = (cameras[msg.cameraId] ||= { inCount: 0, outCount: 0, name: msg.name || "Camera" });
      c.lastSeen = Date.now();
      c.location = LOCATIONS[msg.location] ? msg.location : c.location || "entrance";
      if (msg.dir === "in") c.inCount++;
      else c.outCount++;
      handleCar(c.location, msg.dir, c.name || "Camera");
      ws.send(JSON.stringify({ type: "count_ack", id: msg.id }));
      broadcast();
      return;
    }

    if (msg.type === "admin") {
      handleAdmin(msg);
      broadcast();
    }
  });
});

// Refresh camera online/offline status every few seconds
setInterval(broadcast, 5000);

if (require.main === module) {
  server.listen(PORT, "0.0.0.0", () => {
    const nets = require("os").networkInterfaces();
    const ips = Object.values(nets).flat().filter((n) => n && n.family === "IPv4" && !n.internal).map((n) => n.address);
    console.log(`\nStevens Parking prototype running`);
    console.log(`  App (this computer):     http://localhost:${PORT}`);
    console.log(`  Demo controls:           http://localhost:${PORT}/#/admin`);
    console.log(`  Camera (this computer):  http://localhost:${PORT}/camera`);
    ips.forEach((ip) => console.log(`  Same Wi-Fi:              http://${ip}:${PORT}   (camera needs HTTPS on phones, see README)`));
    console.log("");
  });
}

module.exports = { server, handleCar, publicState, handleAdmin, setAuto, _state: () => state };
