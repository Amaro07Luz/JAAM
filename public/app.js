// Stevens Parking — the student-facing app (follows the MGT 103 mockup).
// One page, several screens chosen by the #hash in the address bar.
(() => {
  const app = document.getElementById("app");
  let S = null; // latest garage state from the server
  let lastStateAt = 0;
  let connected = false;
  let ws;

  // ---------- "Login" (prototype: just a name saved on this phone) ----------
  const user = () => JSON.parse(localStorage.getItem("user") || "null");
  const prefs = () => JSON.parse(localStorage.getItem("prefs") || '{"lowAlert":true}');
  const setPrefs = (p) => localStorage.setItem("prefs", JSON.stringify({ ...prefs(), ...p }));

  // ---------- Live connection ----------
  function connect() {
    ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host);
    ws.onopen = () => { connected = true; };
    ws.onclose = () => { connected = false; render(); setTimeout(connect, 1500); };
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.type === "state") {
        const prevOpen = S ? S.open : null;
        S = msg.state;
        lastStateAt = Date.now();
        checkLowAlert(prevOpen);
        render();
      }
    };
  }
  const send = (m) => connected && ws.send(JSON.stringify(m));

  // ---------- Helpers ----------
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const timeStr = (t) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const pct = (a, b) => (b ? Math.max(0, Math.min(100, (a / b) * 100)) : 0);

  function levelStatus(open, cap) {
    const f = open / cap;
    if (open <= 0) return { text: "Full", cls: "gray", board: "FULL" };
    if (f < 0.05) return { text: "Almost full", cls: "gray", board: "ALMOST FULL" };
    if (f < 0.15) return { text: "A few left", cls: "orange", board: "A FEW LEFT" };
    return { text: "Plenty of space", cls: "blue", board: "PLENTY" };
  }
  function bestLevel() {
    if (!S.levelsTracked) return null;
    return S.levels.reduce((best, l) => (l.open > best.open ? l : best), S.levels[0]);
  }
  function entranceCams() {
    return S.cameras.filter((c) => c.location === "entrance");
  }

  function trendLine() {
    if (S.open <= 0) return { cls: "", text: "Garage is full right now" };
    if (S.minutesToFull != null && S.minutesToFull <= 60)
      return { cls: "", text: `Filling fast · full in about ${S.minutesToFull} min at this rate` };
    if (S.fillRatePerMin > 0) return { cls: "ok", text: `Filling slowly · about ${Math.max(1, Math.round(S.fillRatePerMin * 10))} cars per 10 min` };
    if (S.fillRatePerMin < -0.1) return { cls: "ok", text: "Emptying out · spaces opening up" };
    return { cls: "ok", text: "Steady right now" };
  }

  let toastTimer;
  function toast(text) {
    let el = document.querySelector(".toast");
    if (!el) { el = document.createElement("div"); el.className = "toast"; document.body.appendChild(el); }
    el.textContent = text;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.remove(), 4000);
  }

  // "Alert me if the garage drops below 20 open"
  function checkLowAlert(prevOpen) {
    if (prevOpen == null || !prefs().lowAlert) return;
    if (prevOpen >= S.lowAlert && S.open < S.lowAlert) {
      const text = `Babbio Garage is almost full — only ${S.open} spaces open`;
      toast("⚠️ " + text);
      if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
      if ("Notification" in window && Notification.permission === "granted") new Notification("Stevens Parking", { body: text });
    }
  }

  // ---------- Chart: open spaces today (+ dashed trend for the next 30 min) ----------
  function chart(points, cap, ratePerMin) {
    const W = 340, H = 150, padB = 24, padT = 8;
    const now = S.serverTime;
    if (!points.length) points = [{ t: now - 3600e3, v: null }];
    const t0 = Math.min(points[0].t, now - 3600e3);
    const t1 = now + 30 * 60e3;
    const x = (t) => ((t - t0) / (t1 - t0)) * W;
    const y = (v) => padT + (1 - v / cap) * (H - padB - padT);
    const real = points.filter((p) => p.v != null);
    let path = "";
    real.forEach((p, i) => {
      if (i) path += ` L${x(p.t).toFixed(1)},${y(real[i - 1].v).toFixed(1)}`; // step line: value holds until next event
      path += `${i ? " L" : "M"}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`;
    });
    let svg = `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">`;
    svg += `<line x1="0" x2="${W}" y1="${H - padB}" y2="${H - padB}" stroke="#e3e5e9"/>`;
    // hour labels
    const startHour = new Date(t0); startHour.setMinutes(0, 0, 0);
    const span = t1 - t0, step = span > 6 * 3600e3 ? 2 * 3600e3 : 3600e3;
    for (let t = startHour.getTime() + 3600e3; t < t1; t += step) {
      if (Math.abs(x(t) - x(now)) < 34) continue;
      const lbl = new Date(t).toLocaleTimeString([], { hour: "numeric" }).replace(" ", " ").toLowerCase();
      svg += `<text x="${x(t)}" y="${H - 6}" font-size="11" fill="#6b6f78" text-anchor="middle">${lbl}</text>`;
    }
    svg += `<line x1="${x(now)}" x2="${x(now)}" y1="0" y2="${H - padB}" stroke="#c9ccd2" stroke-dasharray="3 3"/>`;
    svg += `<text x="${x(now)}" y="${H - 6}" font-size="11" font-weight="700" fill="#15171c" text-anchor="middle">Now</text>`;
    if (real.length) {
      const last = real[real.length - 1];
      path += ` L${x(now).toFixed(1)},${y(last.v).toFixed(1)}`;
      svg += `<path d="${path}" fill="none" stroke="#1f5fd6" stroke-width="2.5" stroke-linejoin="round"/>`;
      const future = Math.max(0, Math.min(cap, last.v - ratePerMin * 30));
      svg += `<line x1="${x(now)}" y1="${y(last.v)}" x2="${x(t1)}" y2="${y(future)}" stroke="#1f5fd6" stroke-width="2.5" stroke-dasharray="6 5"/>`;
      svg += `<circle cx="${x(now)}" cy="${y(last.v)}" r="5" fill="#1f5fd6"/>`;
    } else {
      svg += `<text x="${W / 2}" y="${H / 2}" font-size="13" fill="#6b6f78" text-anchor="middle">No readings yet today</text>`;
    }
    return svg + "</svg>";
  }

  // ---------- Icons ----------
  const ICON = {
    garage: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M10 16V8h3a2.5 2.5 0 0 1 0 5h-3"/></svg>`,
    clock: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>`,
    user: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/></svg>`,
    lock: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>`,
    trend: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" style="flex:none;margin-top:2px"><path d="M3 17l6-6 4 4 7-7"/><path d="M14 8h6v6"/></svg>`,
    wifi: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 9a15 15 0 0 1 20 0M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0"/><circle cx="12" cy="19.5" r="1" fill="currentColor"/></svg>`,
    back: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M15 18l-6-6 6-6"/></svg>`,
    board: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg>`,
    arrow: `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 12H5M11 6l-6 6 6 6"/></svg>`,
  };
  function tabs(active) {
    const t = (hash, key, label, icon) => `<a href="${hash}" class="${active === key ? "on" : ""}">${icon}${label}</a>`;
    return `<nav class="tabs">${t("#/garage", "garage", "Garages", ICON.garage)}${t("#/board", "board", "Display board", ICON.board)}${t("#/account", "account", "Account", ICON.user)}</nav>`;
  }
  function livePill() {
    if (!connected) return `<span class="pill"><span class="dot off"></span>Offline</span>`;
    return `<span class="pill"><span class="dot"></span>Live · updated <span id="ago">${Math.round((Date.now() - lastStateAt) / 1000)}</span> s ago</span>`;
  }

  function sinceText(t) {
    if (!t) return "";
    const s = Math.max(0, Math.round((Date.now() - t) / 1000));
    return s < 60 ? `${s} s ago` : `${Math.round(s / 60)} min ago`;
  }

  // ---------- Screens ----------
  function screenWelcome() {
    const best = bestLevel();
    return `<div class="screen" style="display:flex;flex-direction:column;min-height:100vh;padding-bottom:28px">
      <div class="row" style="justify-content:flex-start;gap:14px;margin-top:20px">
        <div style="width:52px;height:52px;border-radius:14px;background:var(--red);color:#fff;display:grid;place-items:center;font-weight:700;font-size:26px">P</div>
        <div style="font-size:21px;font-weight:600">Stevens Parking</div>
      </div>
      <h1 class="h1" style="margin-top:44px;font-size:38px;line-height:1.15">Know where the open spaces are before you pull in.</h1>
      <p class="muted" style="font-size:17px;line-height:1.5">Live space counts for the Babbio Center Garage, level by level.</p>
      <div class="card" style="margin-top:22px">
        <div class="row"><b style="font-weight:600">${esc(S.garageName)}</b><span class="muted small">${best ? "Level " + best.n + " best" : "Live"}</span></div>
        <div style="margin-top:14px"><span class="big" data-k="open">${S.open}</span><span class="of">open of ${S.capacity}</span></div>
        <div class="bar"><i style="width:${pct(S.capacity - S.open, S.capacity)}%"></i></div>
      </div>
      <div style="flex:1"></div>
      <label class="field">Your name (prototype login)
        <input type="text" id="nameInput" placeholder="e.g. Amaro" autocomplete="given-name" />
      </label>
      <button class="btn" id="loginBtn" style="margin-top:14px">${ICON.lock} Continue with Stevens login</button>
      <p class="foot">Prototype: no real Stevens SSO/Duo yet. Your name is saved on this phone only.</p>
    </div>`;
  }

  function sourceChip() {
    const cams = entranceCams();
    const online = cams.filter((c) => c.online).length;
    if (online) return `<span class="chip green">Entrance camera online</span>`;
    if (cams.length) return `<span class="chip red">Entrance camera offline</span>`;
    return S.lastEventAt ? `<span class="chip">Last change <span data-since="${S.lastEventAt}">${sinceText(S.lastEventAt)}</span></span>` : "";
  }

  function screenGarage() {
    const tr = trendLine();
    const best = bestLevel();
    const rampCount = ["r12", "r23", "r34"].filter((r) => S.rampsSeen[r]).length;
    const levelRows = S.levels.map((l) => {
      if (!S.levelsTracked) {
        return `<div class="item"><b>Level ${l.n}</b><div><div class="bar thin"><i style="width:0"></i></div><div class="status muted">Not counted yet</div></div><span class="num muted">—</span><span></span></div>`;
      }
      const st = levelStatus(l.open, l.capacity);
      return `<a class="item" href="#/level/${l.n}"><b>Level ${l.n}</b><div><div class="bar thin ${st.cls}"><i style="width:${pct(l.capacity - l.open, l.capacity)}%"></i></div><div class="status ${st.cls}">${st.text}</div></div><span class="num" data-k="l${l.n}">${l.open}</span><span class="chev">›</span></a>`;
    }).join("");

    return `<div class="screen" style="padding-bottom:110px">
      <div class="row"><h1 class="h1">Parking</h1>${livePill()}</div>
      <div class="card">
        <div class="row"><b style="font-size:18px;font-weight:600">${esc(S.garageName)}</b><span class="muted">Sinatra Dr</span></div>
        <div style="margin-top:14px"><span class="big" data-k="open">${S.open}</span><span class="of">open of ${S.capacity}</span></div>
        <div class="bar"><i style="width:${pct(S.capacity - S.open, S.capacity)}%"></i></div>
        <div class="trend ${tr.cls}">${ICON.trend}<span>${tr.text}</span></div>
        ${sourceChip()}
      </div>
      ${S.open > 0 && S.open < S.lowAlert ? `<div class="err" style="margin-top:12px">Almost full — only ${S.open} spaces left. Consider another garage or leave a few minutes early.</div>` : ""}

      <div class="row" style="margin-top:24px"><b style="font-weight:600;font-size:17px">By level</b><span class="muted small">${best ? (best.open > 0 ? "Best bet: Level " + best.n : "All levels full") : `Needs ramp cameras (${rampCount} of 3)`}</span></div>
      <div class="list">${levelRows}</div>
      ${S.levelsTracked ? "" : `<p class="small muted" style="margin:10px 4px 0">The entrance camera counts the whole garage. Per-level counts turn on once a camera is set up on each of the 3 ramps.</p>`}

      <div class="card">
        <div class="row"><b style="font-weight:600">Open spaces today</b><span class="muted small">Dashed = trend</span></div>
        ${chart(S.history.map((h) => ({ t: h.t, v: h.open })), S.capacity, S.fillRatePerMin)}
      </div>
    </div>
    ${tabs("garage")}`;
  }

  function screenLevel(n) {
    const l = S.levels[n - 1];
    if (!l || !S.levelsTracked) return screenGarage();
    const st = levelStatus(l.open, l.capacity);
    const best = bestLevel();
    const suggest = best && best.n !== l.n && l.open / l.capacity < 0.15 && best.open > l.open
      ? `<div class="info" style="margin-top:16px">Level ${l.n} is ${l.open ? "almost full" : "full"}. <b>Try Level ${best.n}</b> — ${best.open} open.</div>` : "";
    const ramps = S.cameras.filter((c) => c.location !== "entrance");
    const online = ramps.filter((c) => c.online).length;
    const source = ramps.length
      ? `Counted by cameras at the ramps. ${online} of ${ramps.length} online.`
      : `Updated live${S.lastEventAt ? ` · last change <span data-since="${S.lastEventAt}">${sinceText(S.lastEventAt)}</span>` : ""}.`;
    return `<div class="screen" style="padding-bottom:40px">
      <a class="back" href="#/garage">${ICON.back} ${esc(S.garageName)}</a>
      <h1 class="h1">Level ${l.n}</h1>
      <div style="margin-top:8px"><span class="big" data-k="l${l.n}">${l.open}</span><span class="of">open of ${l.capacity} · ${st.text.toLowerCase()}</span></div>
      <div class="bar ${st.cls}"><i style="width:${pct(l.capacity - l.open, l.capacity)}%"></i></div>
      ${suggest}
      <div class="card">
        <div class="row"><b style="font-weight:600">Open spaces today</b><span class="muted small">Level ${l.n}</span></div>
        ${chart(S.history.map((h) => ({ t: h.t, v: h.levelOpen ? h.levelOpen[n - 1] : null })), l.capacity, 0)}
      </div>
      <div class="card">
        <b style="font-weight:600">Where on this level</b>
        <p class="small muted" style="margin:8px 0 0">Zones (near elevators, middle, ramp end) need cameras inside the level — planned for the next phase.</p>
      </div>
      <p class="small muted row" style="justify-content:flex-start;gap:8px;margin:14px 4px">${ICON.wifi} <span>${source}</span></p>
    </div>`;
  }

  function screenAccount() {
    const u = user();
    return `<div class="screen" style="padding-bottom:110px">
      <h1 class="h1">Account</h1>
      <div class="card">
        <div class="muted small">Signed in as</div>
        <div style="font-size:22px;font-weight:600;margin-top:4px">${esc(u.name)}</div>
        <label class="check" style="margin:16px 0 0">Alert me below ${S.lowAlert} open spaces <input type="checkbox" id="lowAlert" ${prefs().lowAlert ? "checked" : ""}/></label>
        <button class="btn secondary small" id="notifBtn" style="margin-top:12px">Allow phone notifications</button>
      </div>
      <div class="card">
        <b style="font-weight:600">Prototype tools</b>
        <a class="btn secondary" href="#/admin" style="margin-top:12px">Demo controls</a>
        <a class="btn secondary" href="/camera" style="margin-top:10px">Camera counter</a>
      </div>
      <button class="btn secondary" id="logout" style="margin-top:16px">Sign out</button>
    </div>${tabs("account")}`;
  }

  function screenBoard() {
    const cards = S.levels.map((l) => {
      if (!S.levelsTracked) return `<div class="lv gray"><div class="n">Level ${l.n}${ICON.arrow}</div><div class="count">—</div><div class="st">NOT COUNTED</div></div>`;
      const st = levelStatus(l.open, l.capacity);
      return `<div class="lv ${st.cls}"><div class="n">Level ${l.n}${ICON.arrow}</div><div class="count" data-k="l${l.n}">${l.open}</div><div class="st">${st.board}</div></div>`;
    }).join("");
    return `<div class="board">
      <div class="top">
        <div><div class="label">BABBIO CENTER GARAGE</div><div class="total"><span data-k="open" style="font-size:inherit;color:inherit;margin:0">${S.open}</span><span>open</span></div></div>
        <div style="text-align:right;color:#a7abb4">of ${S.capacity} spaces<br/>Live count</div>
      </div>
      <div class="grid">${cards}</div>
      <div class="hint">Check live spaces before you drive in: Stevens Parking app · <a href="#/garage" style="color:#a7abb4">exit board</a></div>
    </div>`;
  }

  // ---------- Demo controls (for the team / the demo video) ----------
  function screenAdmin() {
    const autoBtn = (mode, label) => `<button class="choice ${S.auto.mode === mode ? "on" : ""}" data-auto="${mode}" style="font-size:15px">${label}</button>`;
    const speedBtn = (sp, label) => `<button class="choice ${S.auto.speed === sp ? "on" : ""}" data-speed="${sp}" style="font-size:15px">${label}</button>`;
    const levelCards = S.levels.map((l) => {
      const st = levelStatus(l.open, l.capacity);
      return `<div class="lvl-ctl">
        <div class="row"><b>Level ${l.n}</b><span class="status ${st.cls}" style="margin:0">${st.text}</span></div>
        <div class="row" style="margin-top:6px"><span><span class="big" style="font-size:40px" data-k="l${l.n}">${l.open}</span><span class="of">open of ${l.capacity}</span></span></div>
        <div class="stepper">
          <button data-lvl="${l.n}" data-open="-5">−5</button><button data-lvl="${l.n}" data-open="-1">−1</button>
          <button data-lvl="${l.n}" data-open="1">+1</button><button data-lvl="${l.n}" data-open="5">+5</button>
        </div>
        <div class="row" style="margin-top:8px"><input type="number" min="0" max="${l.capacity}" placeholder="Set open spaces" data-setinput="${l.n}"/><button class="btn small secondary" data-set="${l.n}">Set</button></div>
      </div>`;
    }).join("");
    const cams = S.cameras.length
      ? S.cameras.map((c) => `<div class="row" style="padding:8px 0;border-top:1px solid var(--line)"><span><span class="dot ${c.online ? "" : "off"}" style="display:inline-block"></span> ${esc(c.name)}<br/><span class="small muted">${esc(c.locationLabel)}</span></span><span class="small">in ${c.inCount} · out ${c.outCount}</span></div>`).join("")
      : `<p class="muted small">No cameras connected. Open <a href="/camera">/camera</a> on a phone to add one.</p>`;

    return `<div class="screen" style="padding-bottom:40px">
      <div class="row"><a class="back" href="#/account" style="margin:0">${ICON.back} Back</a><a class="btn small" href="#/garage">Open app</a></div>
      <h1 class="h1" style="margin-top:20px">Demo controls</h1>
      <p class="muted small">Changes show up instantly on every phone and on the display board.</p>

      <div class="card">
        <b style="font-weight:600">1. Pick a scene</b>
        <div class="choice-grid">${Object.entries(S.presets).map(([k, v]) => `<button class="choice" data-preset="${k}" style="font-size:15px">${esc(v)}</button>`).join("")}</div>
      </div>

      <div class="card">
        <b style="font-weight:600">2. Set each level</b>
        <p class="small muted" style="margin:6px 0 0">Buttons change the number of <b>open spaces</b> on that level.</p>
        <div class="lvl-grid">${levelCards}</div>
      </div>

      <div class="card">
        <div class="row"><b style="font-weight:600">3. Automatic traffic</b><span class="small ${S.auto.mode === "off" ? "muted" : "status blue"}" style="margin:0">${S.auto.mode === "off" ? "Off" : "Running"}</span></div>
        <p class="small muted" style="margin:6px 0 0">Cars arrive and leave by themselves so the numbers move during the video.</p>
        <div class="choice-grid">${autoBtn("rush", "Rush hour (filling)")}${autoBtn("mixed", "Normal (in & out)")}${autoBtn("leaving", "Evening (emptying)")}${autoBtn("off", "Stop")}</div>
        <div class="choice-grid three">${speedBtn("slow", "Slow")}${speedBtn("normal", "Normal")}${speedBtn("fast", "Fast")}</div>
      </div>

      <div class="card">
        <b style="font-weight:600">4. Whole garage</b>
        <div class="row" style="margin-top:10px"><input type="number" id="occInput" min="0" max="${S.capacity}" placeholder="Cars inside now (${S.occupied})"/><button class="btn small" id="setOcc">Set</button></div>
        <p class="small muted">${S.occupied} cars inside · ${S.open} open</p>
        <div class="choice-grid">
          <button class="choice" data-sim="entrance:in" style="font-size:15px">Car enters garage</button>
          <button class="choice" data-sim="entrance:out" style="font-size:15px">Car leaves garage</button>
        </div>
      </div>

      <div class="card"><b style="font-weight:600">Cameras</b>${cams}</div>

      <div class="card"><b style="font-weight:600">Recent events</b>
        <div class="log">${S.events.map((e) => `<div>${timeStr(e.t)} — ${esc(e.text)}</div>`).join("") || '<div class="muted">Nothing yet</div>'}</div>
      </div>

      <div class="card">
        <b style="font-weight:600">Reset</b>
        ${S.manualLevels ? `<button class="btn secondary" id="cameraMode" style="margin-top:10px">Use real cameras only (turn off demo levels)</button>` : ""}
        <button class="btn secondary" id="resetAll" style="margin-top:10px;color:var(--red)">Reset everything</button>
      </div>
    </div>`;
  }

  // ---------- Router ----------
  function route() {
    const [path, query] = location.hash.replace(/^#/, "").split("?");
    const parts = path.split("/").filter(Boolean);
    return { name: parts[0] || "", arg: parts[1], query: new URLSearchParams(query || "") };
  }

  let lastRoute = "";
  let prevVals = {};
  function render() {
    if (!S) { app.innerHTML = `<div class="screen"><p class="muted">Connecting to the garage…</p></div>`; return; }
    const r = route();
    const routeKey = location.hash;
    // Old links from the reservation feature go to the main screen
    if (r.name === "hold" || r.name === "myhold") { location.replace("#/garage"); return; }
    if (!user() && r.name !== "board" && r.name !== "admin") {
      // Don't wipe what the person is typing
      const input = document.getElementById("nameInput");
      const typed = input ? input.value : "";
      if (input && document.activeElement === input) return; // typing: redraw later
      app.innerHTML = screenWelcome();
      bindWelcome();
      document.getElementById("nameInput").value = typed;
      lastRoute = "";
      bumpChanged(false);
      return;
    }
    document.body.classList.toggle("board-mode", r.name === "board");

    // Don't redraw the demo controls while someone is typing a number
    if (r.name === "admin" && routeKey === lastRoute && document.activeElement && document.activeElement.tagName === "INPUT") return;

    const sameScreen = routeKey === lastRoute;
    const scrollY = sameScreen ? window.scrollY : 0;
    lastRoute = routeKey;

    switch (r.name) {
      case "level": app.innerHTML = screenLevel(Number(r.arg)); break;
      case "account": app.innerHTML = screenAccount(); bindAccount(); break;
      case "board": app.innerHTML = screenBoard(); break;
      case "admin": app.innerHTML = screenAdmin(); bindAdmin(); break;
      default: app.innerHTML = screenGarage();
    }
    window.scrollTo(0, scrollY);
    bumpChanged(sameScreen);
    tick();
  }

  // Briefly highlight numbers that just changed (so viewers notice live updates)
  function bumpChanged(animate) {
    const vals = {};
    app.querySelectorAll("[data-k]").forEach((el) => {
      const k = el.dataset.k;
      vals[k] = el.textContent;
      if (animate && prevVals[k] != null && prevVals[k] !== el.textContent) {
        el.classList.add(Number(el.textContent) > Number(prevVals[k]) ? "bump-up" : "bump-down");
      }
    });
    prevVals = vals;
  }

  // ---------- Button handlers ----------
  function bindWelcome() {
    const go = () => {
      const name = document.getElementById("nameInput").value.trim() || "Student";
      localStorage.setItem("user", JSON.stringify({ id: "u-" + Math.random().toString(36).slice(2, 10), name }));
      if (!location.hash || location.hash === "#/") location.hash = "#/garage";
      render();
    };
    document.getElementById("loginBtn").onclick = go;
    document.getElementById("nameInput").onkeydown = (e) => e.key === "Enter" && go();
  }
  function bindAccount() {
    document.getElementById("lowAlert").onchange = (e) => setPrefs({ lowAlert: e.target.checked });
    document.getElementById("notifBtn").onclick = async () => {
      if (!("Notification" in window)) return toast("This browser doesn't support notifications — you'll still get in-app alerts.");
      const p = await Notification.requestPermission();
      toast(p === "granted" ? "Notifications on" : "Notifications not allowed — in-app alerts still work");
    };
    document.getElementById("logout").onclick = () => { localStorage.removeItem("user"); location.hash = "#/"; render(); };
  }
  function bindAdmin() {
    const admin = (m) => send({ type: "admin", ...m });
    app.querySelectorAll("[data-preset]").forEach((b) => (b.onclick = () => admin({ action: "preset", name: b.dataset.preset })));
    // +1 open space = one car leaves that level, so the car change is the opposite sign
    app.querySelectorAll("[data-open]").forEach((b) => (b.onclick = () => admin({ action: "levelDelta", level: b.dataset.lvl, delta: -Number(b.dataset.open) })));
    app.querySelectorAll("[data-set]").forEach((b) => (b.onclick = () => {
      const input = app.querySelector(`[data-setinput="${b.dataset.set}"]`);
      if (input.value === "") return input.focus();
      admin({ action: "setLevel", level: b.dataset.set, open: input.value });
      input.value = "";
      input.blur();
    }));
    app.querySelectorAll("[data-setinput]").forEach((input) => (input.onkeydown = (e) => e.key === "Enter" && app.querySelector(`[data-set="${input.dataset.setinput}"]`).click()));
    app.querySelectorAll("[data-auto]").forEach((b) => (b.onclick = () => admin({ action: "auto", mode: b.dataset.auto, speed: S.auto.speed })));
    app.querySelectorAll("[data-speed]").forEach((b) => (b.onclick = () => admin({ action: "auto", mode: S.auto.mode === "off" ? "mixed" : S.auto.mode, speed: b.dataset.speed })));
    app.querySelectorAll("[data-sim]").forEach((b) => (b.onclick = () => {
      const [location_, dir] = b.dataset.sim.split(":");
      admin({ action: "simulate", location: location_, dir });
    }));
    document.getElementById("setOcc").onclick = () => {
      const v = document.getElementById("occInput").value;
      if (v === "") return document.getElementById("occInput").focus();
      admin({ action: "setOccupied", value: v });
      document.activeElement.blur();
      toast("Count updated");
    };
    const cm = document.getElementById("cameraMode");
    if (cm) cm.onclick = () => admin({ action: "cameraMode" });
    document.getElementById("resetAll").onclick = () => confirm("Reset all counts and history?") && admin({ action: "reset" });
  }

  // Every second: update "X s ago" labels without a full redraw
  function tick() {
    const ago = document.getElementById("ago");
    if (ago) ago.textContent = Math.round((Date.now() - lastStateAt) / 1000);
    document.querySelectorAll("[data-since]").forEach((el) => (el.textContent = sinceText(Number(el.dataset.since))));
  }
  setInterval(tick, 1000);

  window.addEventListener("hashchange", render);
  render();
  connect();
})();
