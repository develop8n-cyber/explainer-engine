/*
 * templates/explainer2d/icons.js
 * Plain canvas 2D actor icons for templates/explainer2d (15 types, one function each).
 * No external images. Palette adapted from styles/system-arch-iso.
 *
 * Shared by index.html (scene actors) and icons.html (icon sheet test page) so the
 * sheet always shows exactly the icons the renderer draws.
 */

export const ICON_TYPES = [
  "client", "server", "load_balancer", "router", "cache", "database", "record",
  "person", "phone", "cloud", "lock", "key", "shield", "packet", "magnifier",
];

const TAU = Math.PI * 2;
const COL = {
  ink: "#101820", mint: "#71E1BE", green: "#008660", gold: "#EED48B",
  blue: "#0873C7", red: "#C93129", paper: "#FFFFFF",
};

// ---------------------------------------------------------------- helpers
function paint(c, fill, stroke, width) {
  if (fill) { c.fillStyle = fill; c.fill(); }
  if (stroke) { c.strokeStyle = stroke; c.lineWidth = width; c.stroke(); }
}
function rect(c, x, y, w, h, r, fill, stroke, width = 2) {
  c.beginPath();
  c.roundRect(x - w / 2, y - h / 2, w, h, Math.max(0, Math.min(r, w / 2, h / 2)));
  paint(c, fill, stroke, width);
}
function oval(c, x, y, rx, ry, fill, stroke, width = 2) {
  c.beginPath();
  c.ellipse(x, y, rx, ry, 0, 0, TAU);
  paint(c, fill, stroke, width);
}
function path(c, points, fill, stroke, width = 2) {
  c.beginPath();
  points.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
  if (fill) c.closePath();
  paint(c, fill, stroke, width);
}
function gradient(c, x0, y0, x1, y1, ...colors) {
  const g = c.createLinearGradient(x0, y0, x1, y1);
  colors.forEach((col, i) => g.addColorStop(colors.length === 1 ? 0 : i / (colors.length - 1), col));
  return g;
}
function at(c, x, y, s, fn) {
  c.save();
  c.translate(x, y);
  if (s !== 1) c.scale(s, s);
  fn();
  c.restore();
}
function shadowEllipse(c, rx, ry, y = 62) {
  oval(c, 0, y, rx, ry, "rgba(16,32,48,0.15)");
}
function cyl(c, yTop, rx, ry, wallH, topFill, wallFill, line) {
  oval(c, 0, yTop + wallH, rx, ry, wallFill, line, 2.2);
  rect(c, 0, yTop + wallH / 2, rx * 2, wallH, 0, wallFill);
  path(c, [[-rx, yTop], [-rx, yTop + wallH]], null, line, 2.2);
  path(c, [[rx, yTop], [rx, yTop + wallH]], null, line, 2.2);
  oval(c, 0, yTop, rx, ry, topFill, line, 2.4);
}

// ---------------------------------------------------------------- icon functions
function iconClient(c) {
  shadowEllipse(c, 54, 11, 64);
  rect(c, 0, 50, 40, 10, 4, gradient(c, 0, 45, 0, 55, "#12283D", "#87A6BC"), COL.ink, 2.4);
  rect(c, 0, 59, 72, 8, 4, gradient(c, 0, 55, 0, 63, "#648198", COL.ink), COL.ink, 2.4);
  rect(c, 4, 2, 118, 84, 11, "#51637A", COL.ink, 3);
  rect(c, 0, -2, 118, 84, 11, COL.ink, COL.ink, 3);
  rect(c, 0, -4, 106, 68, 5, gradient(c, -42, -38, 40, 30, "#B6EDFF", "#65BBFC"));
  path(c, [[-48, 22], [-48, -9], [-16, 29]], "#FFFFFF38");
  c.save();
  c.beginPath(); c.arc(0, -8, 17, 0, TAU); c.clip();
  oval(c, 0, -8, 17, 17, "#155FA8");
  oval(c, 0, -14, 5.6, 5.6, COL.paper);
  c.beginPath(); c.arc(0, 6, 9.6, Math.PI, TAU); c.closePath(); paint(c, COL.paper);
  c.restore();
}

function iconServer(c, t, lit) {
  shadowEllipse(c, 56, 12, 62);
  for (let i = 0; i < 3; i++) {
    const y = -28 + i * 26;
    rect(c, 7, y - 2, 108, 22, 7, gradient(c, 54, y - 13, 66, y + 9, "#2385D8", "#105DA6"), "#152D46", 2.2);
    rect(c, 0, y - 16, 110, 9, 4.5, gradient(c, -55, y - 20, 55, y - 12, "#E4FAFF", "#70CEFF"), "#152D46", 2.2);
    rect(c, 0, y, 110, 22, 7, gradient(c, 0, y - 11, 0, y + 11, "#FFFFFF", "#C8DEEF", "#A9C5DC"), "#152D46", 2.4);
    for (let j = 0; j < 5; j++) rect(c, -36 + j * 9, y + 3, 4.6, 8.5, 2, "#061E39");
    const blink = Math.sin(t * 5 + i * 2.1) > 0.1;
    oval(c, 34, y - 1, 3.6, 3.6, lit || blink ? "#36E4AA" : "#7FA1BA", "#142E48", 1);
    oval(c, 44, y - 1, 3.6, 3.6, i === 2 ? "#FFD458" : "#92D4FF", "#142E48", 1);
  }
}

function iconDatabase(c, t) {
  shadowEllipse(c, 56, 12, 64);
  const wall = gradient(c, -58, 0, 58, 0, "#103967", "#4D94CC", "#92D7FF", "#377DB6", "#184B7E", "#112F54");
  for (const k of [0, 1, 2]) {
    const yTop = 10 - k * 22;
    cyl(c, yTop, 56, 16, 24, gradient(c, -50, yTop - 12, 50, yTop + 12, "#F6FDFF", "#92DBFF", "#3B83BE"), wall, "#112F4D");
  }
  oval(c, 0, -34, 42, 10, null, "rgba(249,254,255,0.85)", 2.2);
  oval(c, 42, 30, 4.5, 4.5, Math.sin(t * 4) > -0.4 ? "#FFDB64" : "#8FA6B8", "#142E48", 1);
}

function iconCache(c) {
  shadowEllipse(c, 56, 12, 64);
  const wall = gradient(c, -58, 0, 58, 0, "#C01A16", "#F5231D", "#FF7462", "#F84432", "#AE1317", "#79121D");
  for (const k of [0, 1]) {
    const yTop = 12 - k * 26;
    cyl(c, yTop, 56, 17, 22, gradient(c, -50, yTop - 12, 50, yTop + 12, "#FFB3A6", "#F84432", "#AE1317"), wall, "#79121D");
  }
  oval(c, 0, 12, 44, 9, null, "rgba(255,255,255,0.28)", 2);
  at(c, 0, -15, 1, () => path(c, [[6, -18], [-17, 2], [-2, 2], [-8, 17], [17, -3], [2, -3]], COL.paper, "#79121D", 1.6));
}

function iconRouter(c) {
  shadowEllipse(c, 58, 12, 58);
  oval(c, 0, 14, 56, 20, gradient(c, -56, 0, 56, 30, "#105DA6", "#2385D8", "#105DA6"), "#152D46", 2.4);
  rect(c, 0, 5, 112, 18, 0, gradient(c, -56, 0, 56, 0, "#105DA6", "#2385D8", "#105DA6"));
  path(c, [[-56, -4], [-56, 14]], null, "#152D46", 2.4);
  path(c, [[56, -4], [56, 14]], null, "#152D46", 2.4);
  oval(c, 0, -4, 56, 20, gradient(c, -50, -22, 46, 16, "#F9FCFF", "#C8DEEF", "#7593AF"), "#152D46", 2.4);
  at(c, 0, -4, 1, () => {
    for (let k = 0; k < 4; k++) {
      c.save();
      c.rotate((k * Math.PI) / 2);
      path(c, [[8, -4.5], [28, -4.5], [28, -11], [44, 0], [28, 11], [28, 4.5], [8, 4.5]], "#0A7F60");
      c.restore();
    }
    oval(c, 0, 0, 8.5, 8.5, "#0A7F60");
  });
}

function iconLoadBalancer(c) {
  shadowEllipse(c, 56, 12, 60);
  rect(c, 5, 3, 120, 78, 15, "#EED48B", "#A98228", 2.4);
  rect(c, 0, 0, 120, 78, 15, gradient(c, 0, -39, 0, 39, "#FFFFFF", "#FDF3D8"), "#C79A35", 4);
  oval(c, -42, 0, 6, 6, COL.blue, "#0D3257", 1.5);
  for (const dy of [-21, 0, 21]) {
    c.beginPath();
    c.moveTo(-34, 0);
    c.bezierCurveTo(-12, 0, -8, dy, 22, dy);
    c.strokeStyle = COL.ink;
    c.lineWidth = 3.6;
    c.stroke();
    path(c, [[34, dy], [21, dy - 7], [21, dy + 7]], dy === 0 ? COL.green : "#0A7F60");
    oval(c, 38, dy, 4.2, 4.2, COL.green);
  }
}

function iconRecord(c) {
  shadowEllipse(c, 48, 11, 62);
  at(c, 4, 2, 1, () => rect(c, 0, 0, 82, 102, 9, "#C8DEEF", "#152D46", 2.4));
  rect(c, 0, 0, 82, 102, 9, gradient(c, 0, -51, 0, 51, "#FFFFFF", "#F4FAFF"), "#144575", 2.8);
  path(c, [[23, -51], [41, -51], [41, -33]], "#DDF3FF", "#144575", 2.2);
  rect(c, -6, -24, 38, 6.5, 3.2, COL.ink);
  rect(c, -6, -10, 38, 5, 2.5, "#7196AD");
  rect(c, -6, 2, 38, 5, 2.5, "#7196AD");
  rect(c, -11, 14, 28, 5, 2.5, "#7196AD");
  oval(c, -10, 33, 9.5, 9.5, COL.green, COL.paper, 2);
  path(c, [[-14.5, 33], [-11, 36.5], [-5.5, 30]], null, COL.paper, 2.6);
}

// --- Phase 2B additions -------------------------------------------------------
function iconPerson(c) {
  shadowEllipse(c, 54, 11, 66);
  c.save();
  c.beginPath();
  c.moveTo(-50, 72);
  c.bezierCurveTo(-50, 36, -30, 24, 0, 24);
  c.bezierCurveTo(30, 24, 50, 36, 50, 72);
  c.closePath();
  c.fillStyle = gradient(c, 0, 22, 0, 72, "#2AA7D6", "#0E6E9E");
  c.fill();
  c.strokeStyle = "#152D46"; c.lineWidth = 2.8; c.stroke();
  c.restore();
  rect(c, 0, 18, 24, 26, 9, "#E8B48C", "#152D46", 2.4);
  oval(c, 0, -14, 35, 35, gradient(c, -18, -40, 18, 14, "#FFE2C8", "#F0B68C"), "#152D46", 2.8);
  c.save();
  c.beginPath(); c.arc(0, -14, 34, 0, TAU); c.clip();
  oval(c, 0, -38, 36, 22, "#3B2A20");
  c.restore();
  oval(c, 0, -14, 35, 35, null, "#152D46", 2.8);
  oval(c, -12, -3, 3.4, 3.4, COL.ink);
  oval(c, 12, -3, 3.4, 3.4, COL.ink);
  c.save();
  c.beginPath(); c.arc(0, 0, 13, Math.PI * 0.16, Math.PI * 0.84);
  c.strokeStyle = COL.ink; c.lineWidth = 3; c.lineCap = "round"; c.stroke();
  c.restore();
}

function iconPhone(c) {
  shadowEllipse(c, 42, 10, 66);
  rect(c, 5, -2, 70, 130, 19, "#12283D");
  rect(c, 0, -5, 70, 132, 19, gradient(c, -35, 0, 35, 0, "#51637A", "#22384F"), "#101820", 3);
  rect(c, 0, -6, 58, 104, 10, gradient(c, -22, -58, 22, 46, "#B6EDFF", "#65BBFC"), "#152D46", 2.2);
  rect(c, 0, -62, 22, 4.5, 2.25, "#0E1D2E");
  oval(c, 20, -62, 2.6, 2.6, "#7FD3FF");
  rect(c, -13, -36, 17, 17, 5, "rgba(255,255,255,0.88)");
  rect(c, 13, -36, 17, 17, 5, "#EED48B");
  rect(c, -13, -11, 17, 17, 5, "#71E1BE");
  rect(c, 13, -11, 17, 17, 5, "rgba(255,255,255,0.58)");
  rect(c, 0, 15, 30, 6, 3, "rgba(255,255,255,0.78)");
  rect(c, 0, 53, 22, 4.5, 2.25, "#C8DEEF");
}

function iconCloud(c) {
  shadowEllipse(c, 58, 12, 60);
  const puff = (pad, fillStyle) => {
    c.fillStyle = fillStyle;
    c.beginPath(); c.roundRect(-60 - pad, 8 - pad, 120 + pad * 2, 42 + pad * 2, 21 + pad); c.fill();
    c.beginPath(); c.arc(-34, 18, 27 + pad, 0, TAU); c.fill();
    c.beginPath(); c.arc(0, -2, 35 + pad, 0, TAU); c.fill();
    c.beginPath(); c.arc(35, 15, 28 + pad, 0, TAU); c.fill();
  };
  puff(3.5, "#152D46");
  puff(0, gradient(c, 0, -36, 0, 50, "#FFFFFF", "#D7ECFB", "#A8D4F2"));
  oval(c, -16, -14, 14, 7, "rgba(255,255,255,0.75)");
  oval(c, -36, 12, 9, 5, "rgba(255,255,255,0.55)");
}

function iconLock(c) {
  shadowEllipse(c, 52, 11, 66);
  c.save();
  c.lineCap = "round";
  c.beginPath(); c.arc(0, -14, 25, Math.PI, 0);
  c.strokeStyle = "#152D46"; c.lineWidth = 21; c.stroke();
  c.beginPath(); c.arc(0, -14, 25, Math.PI, 0);
  c.strokeStyle = "#9CCDEB"; c.lineWidth = 12; c.stroke();
  c.restore();
  rect(c, 4, 22, 92, 72, 16, "rgba(16,24,32,0.14)");
  rect(c, 0, 18, 92, 72, 16, gradient(c, 0, -18, 0, 54, "#FFE9A8", "#E5B94F", "#C79A35"), "#7A5A14", 3);
  rect(c, 0, -14, 64, 8, 4, "rgba(255,255,255,0.55)");
  oval(c, 0, 12, 10.5, 10.5, "#3A2A05");
  rect(c, 0, 26, 7.5, 18, 3.5, "#3A2A05");
}

function iconKey(c) {
  shadowEllipse(c, 52, 11, 66);
  c.save();
  c.rotate(-0.42);
  const gold = gradient(c, 0, -14, 0, 14, "#FFE9A8", "#E5B94F", "#C79A35");
  oval(c, -34, 0, 25, 25, gold, "#7A5A14", 3);
  oval(c, -34, 0, 10, 10, "#FFFDF5", "#7A5A14", 2.4);
  rect(c, 8, 0, 56, 14, 5, gold, "#7A5A14", 2.8);
  rect(c, 22, 10, 9, 14, 3, gold, "#7A5A14", 2.4);
  rect(c, 30.5, 8, 8, 12, 3, gold, "#7A5A14", 2.4);
  c.restore();
}

function iconShield(c) {
  shadowEllipse(c, 48, 11, 64);
  const outline = () => {
    c.beginPath();
    c.moveTo(0, -56);
    c.bezierCurveTo(18, -47, 36, -44, 48, -44);
    c.lineTo(48, -8);
    c.bezierCurveTo(48, 24, 28, 46, 0, 58);
    c.bezierCurveTo(-28, 46, -48, 24, -48, -8);
    c.lineTo(-48, -44);
    c.bezierCurveTo(-36, -44, -18, -47, 0, -56);
    c.closePath();
  };
  c.save(); c.translate(5, 5); outline(); c.fillStyle = "rgba(16,24,32,0.16)"; c.fill(); c.restore();
  outline();
  c.fillStyle = gradient(c, 0, -56, 0, 58, "#F4FBFF", "#9CD3F5", "#3E8FC9");
  c.fill();
  c.strokeStyle = "#144575"; c.lineWidth = 3.2; c.stroke();
  c.save();
  c.scale(0.8, 0.82);
  outline();
  c.strokeStyle = "rgba(255,255,255,0.85)"; c.lineWidth = 3; c.stroke();
  c.restore();
  path(c, [[-20, 0], [-6, 15], [24, -18]], null, "#0A7F60", 9);
  path(c, [[-20, 0], [-6, 15], [24, -18]], null, "#71E1BE", 4.5);
}

function iconPacket(c) {
  shadowEllipse(c, 56, 12, 60);
  rect(c, 5, 4, 122, 82, 14, "rgba(16,24,32,0.16)");
  rect(c, 0, 0, 122, 82, 14, gradient(c, 0, -41, 0, 41, "#FFFFFF", "#DCEFFB"), "#152D46", 3);
  path(c, [[-54, -33], [0, 5], [54, -33]], null, "#2E6E9E", 3.4);
  const bytes = ["#71E1BE", "#4DB2F2", "#EED48B", "#4DB2F2", "#71E1BE"];
  bytes.forEach((col, i) => rect(c, -30 + i * 15, 23, 10, 11, 3, col, "#152D46", 1.4));
}

function iconMagnifier(c) {
  shadowEllipse(c, 54, 11, 66);
  c.save();
  c.translate(-10, -10);
  c.rotate(Math.PI / 4);
  rect(c, 56, 0, 64, 20, 10, gradient(c, 56, -12, 56, 12, "#6A8299", "#22384F"), "#101820", 3);
  c.restore();
  oval(c, -10, -10, 46, 46, gradient(c, -40, -50, 20, 30, "#FFFFFF", "#BFD8EA"), "#152D46", 4);
  oval(c, -10, -10, 35, 35, gradient(c, -36, -40, 16, 24, "#E6F9FF", "#8AD4F8", "#4FA8DE"), "#2E6E9E", 2.4);
  c.save();
  c.beginPath(); c.arc(-10, -10, 26, Math.PI * 1.05, Math.PI * 1.45);
  c.strokeStyle = "rgba(255,255,255,0.9)"; c.lineWidth = 5; c.lineCap = "round"; c.stroke();
  c.restore();
  oval(c, -2, -2, 5, 5, "rgba(255,255,255,0.75)");
}

export const TILE_STYLE = {
  client:         { fill: "#E0F8EF", stroke: "#41BA96" },
  server:         { fill: "#E6F5FF", stroke: "#77B8E6" },
  load_balancer:  { fill: "#FFFBEF", stroke: "#E3C26B" },
  router:         { fill: "#EEF5FB", stroke: "#7FA6C4" },
  cache:          { fill: "#FFF0EE", stroke: "#E58A7F" },
  database:       { fill: "#F0F7FD", stroke: "#7FA9CF" },
  record:         { fill: "#FFF9EC", stroke: "#D9B45C" },
  person:         { fill: "#E0F8EF", stroke: "#41BA96" },
  phone:          { fill: "#E6F5FF", stroke: "#77B8E6" },
  cloud:          { fill: "#EAF6FF", stroke: "#6FB2E0" },
  lock:           { fill: "#FFF8E4", stroke: "#D9B45C" },
  key:            { fill: "#FFF3D6", stroke: "#D8A53F" },
  shield:         { fill: "#E8F4FF", stroke: "#5A9DD4" },
  packet:         { fill: "#EEF9FF", stroke: "#58A8DC" },
  magnifier:      { fill: "#EEF5FB", stroke: "#7FA6C4" },
};

const ICONS = {
  client: iconClient,
  server: iconServer,
  load_balancer: iconLoadBalancer,
  router: iconRouter,
  cache: iconCache,
  database: iconDatabase,
  record: iconRecord,
  person: iconPerson,
  phone: iconPhone,
  cloud: iconCloud,
  lock: iconLock,
  key: iconKey,
  shield: iconShield,
  packet: iconPacket,
  magnifier: iconMagnifier,
};

export function drawActorIcon(c, type, t = 0, lit = false) {
  const fn = ICONS[type] || ICONS.record;
  fn(c, t, lit);
}
