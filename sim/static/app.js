// ==================================================================
// 虛擬麵包板：畫面與互動
//
//   - 從左邊工具箱把元件拖到麵包板上；元件的腳靠近孔時會自動對齊
//   - 從排針或孔拖到另一個孔就是一條杜邦線（也可以點一下起點、再點一下終點）
//   - 點選元件或線之後：R 旋轉、Delete 刪除、Esc 取消
//   - 按住按鈕＝按下；上下拖曳可變電阻的旋鈕（或用滾輪）調整
//   - 點一下人體感測器＝有人經過；光線、距離、溫溼度在屬性面板用滑桿調整
//   - 教學模式（AI 用接線 MCP 開始）：只顯示目前這一步（閃爍），接對了自動到下一步；
//     放錯的東西畫紅圈，學生可以選「提示」或「看答案」（比對規則在 lesson.js）
//
// 每次電路或腳位狀態改變，就用 circuit.js 重新解一次電路：
//   GPIO 輸出 → 算出 LED 亮度；電路 → 算出輸入腳讀到的電位，經由 WebSocket 送回容器
//   MCP3008 → 各通道的電壓送給伺服器，程式用 SPI 讀取時由伺服器回覆
//   HC-SR04、DHT11 → 接在哪些 GPIO、量到多少送給伺服器，程式量測時由伺服器（模擬版 lgpio／Blinka）產生訊號
// ==================================================================

import {
  simulate, LED_COLORS, RGB_CHANNELS, MCP3008_PINS, SEGMENTS, colorName, mcp3008Target, formatOhms, formatCurrent,
  segName, ldrLux, ldrOhms, SONAR_MIN_CM, SONAR_MAX_CM, SPEED_OF_SOUND, DHT_RANGE,
} from "./circuit.js";
import {
  VIEW, POINTS, PART_TYPES, RESISTOR_VALUES, PRECISION_VALUES, POT_VALUES, WIRE_COLORS, P, LAYOUT_V1_OFFSET,
  drawDefs, drawPi, drawBreadboard, drawPart, drawWire, wirePath,
  nearestPoint, describePoint, pinsToPoints, pinPositions, snapPart, partIcon, pinLabel,
} from "./board.js";
import { t, getLang, setLang } from "./i18n.js";
import { lessonProgress, stepText, stepHelp, stepItem, extraPoints, validLesson } from "./lesson.js";

// ------------------------------------------------------------------
// 介面語言：把 index.html 裡標了 data-i18n 的文字換成目前的語言
// 切換語言時存到瀏覽器再重新載入（電路存在伺服器上，不會不見）
// ------------------------------------------------------------------
function applyStaticText() {
  document.documentElement.lang = t("page.htmlLang");
  for (const el of document.querySelectorAll("[data-i18n]")) el.textContent = t(el.dataset.i18n);
  for (const el of document.querySelectorAll("[data-i18n-html]")) el.innerHTML = t(el.dataset.i18nHtml);
  for (const el of document.querySelectorAll("[data-i18n-title]")) el.title = t(el.dataset.i18nTitle);
  for (const el of document.querySelectorAll("[data-i18n-aria]")) el.setAttribute("aria-label", t(el.dataset.i18nAria));
  document.getElementById("btn-lang").lang = getLang() === "zh" ? "en" : "zh-Hant";
}
applyStaticText();
document.getElementById("btn-lang").addEventListener("click", () => {
  setLang(getLang() === "zh" ? "en" : "zh", { save: true });
  location.reload();
});

const svg = document.getElementById("board");
const tip = document.getElementById("tip");

let circuit = { parts: [], wires: [] };
let pins = {};                    // 伺服器傳來的 GPIO 狀態
let sim = null;                   // 最近一次解電路的結果
let selected = null;              // { kind: "part" | "wire", id }
let drag = null;                  // 拖拉中的東西
let wiring = null;                // 正在拉的杜邦線 { from, x, y, sticky }
let hoverPoint = null;
let wireColor = "red";
const pressed = new Set();        // 按住中的按鈕（不存檔）
const motion = new Map();         // 偵測到有人的人體感測器 → 計時器（不存檔）
const PIR_HOLD_MS = 5000;         // HC-SR501 偵測到人之後 OUT 維持高電位的時間（實物可用旋鈕調整）
const floatingLevel = {};         // 浮接的輸入腳目前隨機讀到的值
let lastSent = {};                // 已送給伺服器的輸入電位
let lastAdc = null;               // 已送給伺服器的 MCP3008 狀態
let lastSensors = null;           // 已送給伺服器的感測器狀態（HC-SR04、DHT11）
const adcReads = {};              // 程式最近讀取的通道：`${ce}:${ch}` -> { code, time }
let lesson = null;                // 教學模式（AI 開始的；沒有在教學時是 null）
let lessonState = null;           // lessonProgress() 的結果：做到第幾步、放錯的東西
let lessonHelp = null;            // 學生按了「提示」或「看答案」（"hint" | "answer"），換下一步就清掉
let lessonFlash = null;           // 「第 N 步接好了」{ text, until }

const uid = (prefix) => prefix + Math.random().toString(36).slice(2, 8);
const findPart = (id) => circuit.parts.find((p) => p.id === id);
const findWire = (id) => circuit.wires.find((w) => w.id === id);

// ------------------------------------------------------------------
// 畫面
// ------------------------------------------------------------------
svg.setAttribute("viewBox", `0 0 ${VIEW.w} ${VIEW.h}`);
svg.innerHTML = drawDefs() +
  `<rect width="${VIEW.w}" height="${VIEW.h}" fill="var(--canvas)"/>` +
  drawPi() + drawBreadboard() +
  `<g id="layer-gpio"></g><g id="layer-parts"></g><g id="layer-wires"></g><g id="layer-lesson"></g><g id="layer-overlay"></g>`;
const layer = {
  gpio: svg.querySelector("#layer-gpio"),
  parts: svg.querySelector("#layer-parts"),
  wires: svg.querySelector("#layer-wires"),
  lesson: svg.querySelector("#layer-lesson"),
  overlay: svg.querySelector("#layer-overlay"),
};

// 只在畫面上用的狀態（按鈕按下、有人經過）加到元件上再解電路
function withRuntime(p) {
  if (p.type === "button") return { ...p, pressed: pressed.has(p.id) };
  if (p.type === "pir") return { ...p, motion: motion.has(p.id) };
  return p;
}
function circuitForSim() {
  return { parts: circuit.parts.map(withRuntime), wires: circuit.wires };
}

function update({ props = true } = {}) {
  sim = simulate(circuitForSim(), pins);
  updateLesson();
  render();
  renderHints();
  renderLesson();
  if (props) renderProps();
  syncInputs();
  syncAdc();
  syncSensors();
  syncSound();
}

// 每個元件畫圖時需要的模擬結果
function simFor(p) {
  if (!sim) return null;
  if (p.type === "led") return sim.leds[p.id];
  if (p.type === "rgbled") return Object.fromEntries(RGB_CHANNELS.map((c) => [c.key, sim.leds[`${p.id}:${c.key}`]]));
  if (p.type === "sevenseg") return Object.fromEntries(SEGMENTS.map((s) => [s, sim.leds[`${p.id}:${s}`]]));
  if (p.type === "buzzer" || p.type === "pir") return sim.modules[p.id] ?? null;
  return null;
}

function render() {
  layer.parts.innerHTML = circuit.parts.map((p) => drawPart(
    withRuntime(p),
    { selected: selected?.kind === "part" && selected.id === p.id, sim: simFor(p) },
  )).join("");
  layer.wires.innerHTML = circuit.wires.map((w) => drawWire(w, { selected: selected?.kind === "wire" && selected.id === w.id })).join("");
  renderLessonLayer();
  renderGpio();
  renderOverlay();
}

// 排針上顯示各 GPIO 目前的狀態
function renderGpio() {
  let s = "";
  for (const [gpio, st] of Object.entries(pins)) {
    if (!st || st.mode === "free") continue;
    const phys = sim?.gpio[gpio]?.phys;
    if (!phys) continue;
    const p = POINTS.get(`hdr:${phys}`);
    if (st.mode === "spi") {
      s += `<rect x="${p.x - 7}" y="${p.y - 7}" width="14" height="14" rx="2" fill="none" stroke="#a855f7" stroke-width="2.5"/>`;
    } else if (st.mode === "output") {
      const on = st.pwm ? st.pwm[1] > 0 : st.level;
      s += `<rect x="${p.x - 7}" y="${p.y - 7}" width="14" height="14" rx="2" fill="none" stroke="${on ? "#ff3b30" : "#6b7280"}" stroke-width="2.5"${on ? ' filter="url(#glow)"' : ""}/>`;
    } else {
      s += `<rect x="${p.x - 7}" y="${p.y - 7}" width="14" height="14" rx="2" fill="none" stroke="#3b82f6" stroke-width="2.5" stroke-dasharray="${st.level ? "0" : "3 2"}"/>`;
    }
  }
  layer.gpio.innerHTML = s;
}

function renderOverlay() {
  let s = "";
  // 滑鼠所在的孔：把同一個節點（電氣上相通）的所有點都標出來
  if (hoverPoint && sim && !drag) {
    const net = sim.pointNet(hoverPoint);
    for (const [id, p] of POINTS) {
      if (sim.pointNet(id) !== net) continue;
      s += `<circle cx="${p.x}" cy="${p.y}" r="7" fill="none" stroke="#22c55e" stroke-width="2"/>`;
    }
  }
  if (wiring) {
    const a = POINTS.get(wiring.from);
    const target = wiring.over ? POINTS.get(wiring.over) : { x: wiring.x, y: wiring.y };
    s += `<path d="${wirePath(a, target)}" stroke="${WIRE_COLORS[wireColor]}" stroke-width="5" fill="none" stroke-linecap="round" opacity=".75" pointer-events="none"/>`;
    s += `<circle cx="${a.x}" cy="${a.y}" r="7" fill="none" stroke="#22c55e" stroke-width="2.5"/>`;
    if (wiring.over) s += `<circle cx="${target.x}" cy="${target.y}" r="8" fill="none" stroke="#22c55e" stroke-width="2.5"/>`;
  }
  if (drag?.kind === "end") {
    const w = findWire(drag.id);
    const fixed = POINTS.get(drag.end === "a" ? w.b : w.a);
    const target = drag.over ? POINTS.get(drag.over) : { x: drag.x, y: drag.y };
    s += `<path d="${wirePath(fixed, target)}" stroke="${WIRE_COLORS[w.color]}" stroke-width="5" fill="none" opacity=".75" pointer-events="none"/>`;
  }
  layer.overlay.innerHTML = s;
}

// ------------------------------------------------------------------
// 電路提示
// ------------------------------------------------------------------
const LEVEL_ORDER = { danger: 0, warn: 1, info: 2, ok: 3 };
const LEVEL_ICON = { danger: "⛔", warn: "⚠️", info: "💡", ok: "✅" };

function renderHints() {
  const box = document.getElementById("hints");
  const issues = [...(sim?.issues || [])].sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
  // 教學中電路還沒接完，「沒接好」的提示只會讓人混亂：只留危險的
  if (lessonState && !lessonState.finished) {
    box.innerHTML = `<li class="info">📘 ${escapeHtml(t("lesson.hintsPaused"))}</li>` + issues.filter((i) => i.level === "danger")
      .map((i) => `<li class="danger"${i.part ? ` data-part="${i.part}"` : ""}>${LEVEL_ICON.danger} ${escapeHtml(i.text)}</li>`).join("");
    return;
  }
  if (!circuit.parts.length && !circuit.wires.length) {
    box.innerHTML = `<li class="info">${escapeHtml(t("hints.empty"))}</li>`;
    return;
  }
  if (!issues.length) {
    box.innerHTML = `<li class="ok">${LEVEL_ICON.ok} ${escapeHtml(t("hints.none"))}</li>`;
    return;
  }
  box.innerHTML = issues.map((i) =>
    `<li class="${i.level}"${i.part ? ` data-part="${i.part}"` : ""}>${LEVEL_ICON[i.level]} ${escapeHtml(i.text)}</li>`).join("");
}

document.getElementById("hints").addEventListener("click", (e) => {
  const li = e.target.closest("[data-part]");
  if (li && findPart(li.dataset.part)) { selected = { kind: "part", id: li.dataset.part }; render(); renderProps(); }
});

// ------------------------------------------------------------------
// 教學模式
// ------------------------------------------------------------------
function setLesson(next) {
  const l = validLesson(next) ? next : null;
  if (l?.id !== lesson?.id) { lessonState = null; lessonHelp = null; lessonFlash = null; }
  lesson = l;
}

// 重新比對學生的電路和答案；剛接好的步驟顯示「第 N 步接好了」
function updateLesson() {
  if (!lesson) { lessonState = null; return; }
  const prev = lessonState;
  const now = lessonProgress(lesson, circuit);
  if (prev) {
    const fresh = now.done.map((x, i) => (x !== null && prev.done[i] === null ? i : -1)).filter((i) => i >= 0);
    if (fresh.length) {
      lessonFlash = { text: t("lesson.stepDone", { n: Math.max(...fresh) + 1 }), until: Date.now() + 4000 };
      setTimeout(renderLesson, 4100);
    }
    if (now.current !== prev.current) lessonHelp = null;
  }
  lessonState = now;
}

// 麵包板上：目前這一步閃爍（橘圈標出要插的孔），放錯的東西畫紅圈
function renderLessonLayer() {
  if (!lessonState) { layer.lesson.innerHTML = ""; return; }
  const ring = (id, color, dash) => {
    const p = POINTS.get(id);
    return p ? `<circle cx="${p.x}" cy="${p.y}" r="8.5" fill="none" stroke="${color}" stroke-width="2.5"${dash ? ` stroke-dasharray="${dash}"` : ""}/>` : "";
  };
  let s = extraPoints(lessonState).map((id) => ring(id, "#ef4444", "3 2")).join("");
  if (!lessonState.finished) {
    const { kind, item } = stepItem(lesson, lessonState.current);
    const ghost = kind === "part" ? drawPart({ ...item, id: "lesson-ghost" }) : drawWire({ ...item, id: "lesson-ghost" });
    const holes = kind === "part" ? pinsToPoints(item).filter(Boolean) : [item.a, item.b];
    s += `<g class="lesson-ghost">${ghost}${holes.map((id) => ring(id, "#f59e0b")).join("")}</g>`;
  }
  layer.lesson.innerHTML = s;
}

const LESSON_BUTTONS = { hint: "lesson.btnHint", answer: "lesson.btnAnswer", real: "lesson.btnReal", end: "lesson.btnEnd" };

function renderLesson() {
  const box = document.getElementById("lesson");
  if (!lesson || !lessonState) { box.hidden = true; box.innerHTML = ""; return; }
  const p = lessonState;
  const button = (a) => `<button data-lesson="${a}">${escapeHtml(t(LESSON_BUTTONS[a]))}</button>`;
  let h = `<div class="lesson-head"><h2>${escapeHtml(t("lesson.heading", { title: lesson.title || "" }))}</h2>`
    + `<span class="lesson-count">${p.finished ? "" : escapeHtml(t("lesson.progress", { n: p.current + 1, total: p.total }))}</span></div>`
    + `<div class="lesson-bar"><div style="width:${(100 * p.doneCount / p.total).toFixed(1)}%"></div></div>`;
  if (lessonFlash && Date.now() < lessonFlash.until) h += `<p class="lesson-msg ok">${escapeHtml(lessonFlash.text)}</p>`;
  if (p.finished) {
    h += `<p class="lesson-step">${escapeHtml(t("lesson.finished", { total: p.total }))}</p>`
      + `<p class="help">${escapeHtml(t("lesson.finishedHelp"))}</p><div class="row">${button("end")}</div>`;
  } else {
    const note = lesson.steps[p.current].note;
    h += `<p class="lesson-step"><b>${escapeHtml(t("lesson.step", { n: p.current + 1 }))}</b> ${escapeHtml(stepText(lesson, p.current))}</p>`;
    if (note) h += `<p class="lesson-note">💬 ${escapeHtml(note)}</p>`;
    if (p.extras.length) h += `<p class="lesson-msg warn">${escapeHtml(t("lesson.wrong", { n: p.extras.length }))}</p>`;
    if (lessonHelp) {
      h += `<p class="lesson-msg ${lessonHelp}">${lessonHelp === "answer" ? "🔎" : "💡"} ${escapeHtml(stepHelp(lesson, p, lessonHelp).text)}</p>`;
    }
    h += `<div class="row">${["hint", "answer", "real", "end"].map(button).join("")}</div>`
      + `<p class="help">${escapeHtml(t("lesson.realHelp"))}</p>`;
  }
  box.innerHTML = h;
  box.hidden = false;
}

document.getElementById("lesson").addEventListener("click", (e) => {
  const action = e.target.closest("[data-lesson]")?.dataset.lesson;
  if (!action || !lesson || !lessonState) return;
  if (action === "hint" || action === "answer") {
    lessonHelp = action;
    renderLesson();
  } else if (action === "real" && !lessonState.finished) {
    // 學生在真的麵包板上接好了：把這一步放到虛擬麵包板上，兩邊保持一樣
    const { kind, item } = stepItem(lesson, lessonState.current);
    if (kind === "part") {
      const p = { ...item, id: uid(item.type) };
      p.pins = pinsToPoints(p);
      circuit.parts.push(p);
    } else {
      circuit.wires.push({ ...item, id: uid("w") });
    }
    selected = null;
    changed();
  } else if (action === "end" && confirm(t("lesson.endConfirm"))) {
    send({ type: "lesson", lesson: null });
    setLesson(null);
    update();
  }
});

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}

// ------------------------------------------------------------------
// 選取的元件：屬性面板
// ------------------------------------------------------------------
function renderProps() {
  const box = document.getElementById("props");
  if (!selected) { box.innerHTML = `<p class="muted">${t("props.empty")}</p>`; return; }
  if (selected.kind === "wire") {
    const w = findWire(selected.id);
    if (!w) { selected = null; return renderProps(); }
    box.innerHTML = `<h3>${t("props.wire")}</h3>
      <p class="muted">${escapeHtml(describePoint(w.a))} ↔ ${escapeHtml(describePoint(w.b))}</p>
      <div class="swatches">${Object.entries(WIRE_COLORS).map(([k, c]) =>
        `<button class="swatch${w.color === k ? " on" : ""}" data-wire-color="${k}" style="background:${c}" aria-label="${t(`wire.${k}`)}" title="${t(`wire.${k}`)}"></button>`).join("")}</div>
      <div class="row"><button data-action="delete">${t("props.delete")}</button></div>`;
    return;
  }
  const p = findPart(selected.id);
  if (!p) { selected = null; return renderProps(); }
  let html = "";
  if (p.type === "led") {
    const r = sim?.leds[p.id];
    html = `<h3>LED</h3>
      <label>${t("props.color")} <select data-prop="color">${Object.entries(LED_COLORS).map(([k, c]) =>
        `<option value="${k}"${p.color === k ? " selected" : ""}>${t("props.ledOption", { color: colorName(k), vf: c.vf })}</option>`).join("")}</select></label>
      <p class="muted">${r?.on ? t("props.current", { i: formatCurrent(r.current) }) : t("props.noCurrent")}</p>`;
  } else if (p.type === "resistor") {
    const r = sim?.resistors[p.id];
    const values = p.precision ? PRECISION_VALUES : RESISTOR_VALUES;
    html = `<h3>${t(p.precision ? "props.precision" : "props.resistor")}</h3>
      <label>${t("props.ohms")} <select data-prop="ohms">${values.map((v) =>
        `<option value="${v}"${p.ohms === v ? " selected" : ""}>${formatOhms(v)}</option>`).join("")}</select></label>
      <p class="muted">${t("props.current", { i: formatCurrent(Math.abs(r?.current || 0)) })}</p>
      ${p.precision ? `<p class="muted">${t("props.precisionHelp")}</p>` : ""}`;
  } else if (p.type === "sevenseg") {
    html = `<h3>${t("part.sevenseg")}</h3><p class="muted" id="live-readout">${segReadout(p)}</p>
      <p class="muted">${t("props.segPins")}</p><p class="muted">${t("props.segHelp")}</p>`;
  } else if (p.type === "ldr") {
    html = `<h3>${t("part.ldr")}</h3>
      <label>${t("props.light")} <input type="range" min="0" max="100" step="1" value="${Math.round((p.light ?? 0.5) * 100)}" data-prop="light" style="flex:1"></label>
      <p class="muted" id="live-readout">${ldrReadout(p)}</p><p class="muted">${t("props.ldrHelp")}</p>`;
  } else if (p.type === "hcsr04") {
    html = `<h3>${t("part.hcsr04")}</h3>
      <label>${t("props.distance")} <input type="range" min="${SONAR_MIN_CM}" max="${SONAR_MAX_CM + 50}" step="1" value="${Math.round(p.distance ?? 100)}" data-prop="distance" style="flex:1"></label>
      <p class="muted" id="live-readout">${sonarReadout(p)}</p>
      <p class="muted">${t("props.sonarPins")}</p><p class="muted">${t("props.sonarHelp")}</p>`;
  } else if (p.type === "pir") {
    html = `<h3>${t("part.pir")}</h3>
      <div class="row"><button data-action="motion">${t("props.pirTrigger")}</button></div>
      <p class="muted">${t(motion.has(p.id) ? "props.pirMotion" : "props.pirIdle", { s: PIR_HOLD_MS / 1000 })}</p>
      <p class="muted">${t("props.pirHelp")}</p>`;
  } else if (p.type === "buzzer") {
    const m = sim?.modules[p.id];
    html = `<h3>${t("part.buzzer")}</h3>
      <label>${t("props.buzzerKind")} <select data-prop="kind">
        <option value="passive"${p.kind !== "active" ? " selected" : ""}>${t("props.buzzerPassive")}</option>
        <option value="active"${p.kind === "active" ? " selected" : ""}>${t("props.buzzerActive")}</option></select></label>
      <p class="muted">${m?.sounding ? t("props.buzzerOn", { hz: Math.round(m.hz) }) : t("props.buzzerOff")}</p>
      <label><input type="checkbox" data-prop="sound"${soundOn ? " checked" : ""}> ${t("props.buzzerSound")}</label>
      <p class="muted">${t("props.buzzerHelp")}</p>`;
  } else if (p.type === "dht11") {
    html = `<h3>${t("part.dht11")}</h3>
      <label>${t("props.temp")} <input type="range" min="${DHT_RANGE.temp[0]}" max="${DHT_RANGE.temp[1]}" step="1" value="${p.temp ?? 25}" data-prop="temp" style="flex:1"></label>
      <label>${t("props.hum")} <input type="range" min="${DHT_RANGE.hum[0]}" max="${DHT_RANGE.hum[1]}" step="1" value="${p.hum ?? 60}" data-prop="hum" style="flex:1"></label>
      <p class="muted" id="live-readout">${dhtReadout(p)}</p><p class="muted">${t("props.dhtHelp")}</p>`;
  } else if (p.type === "rgbled") {
    html = `<h3>RGB LED</h3>
      <label>${t("props.rgbKind")} <select data-prop="common">
        <option value="cathode"${p.common !== "anode" ? " selected" : ""}>${t("props.rgbCathode")}</option>
        <option value="anode"${p.common === "anode" ? " selected" : ""}>${t("props.rgbAnode")}</option></select></label>
      <p class="muted">${t("props.rgbPins")}</p>
      <p class="muted">${RGB_CHANNELS.map((c) => {
        const r = sim?.leds[`${p.id}:${c.key}`];
        return `${colorName(c.color)} ${r?.on ? formatCurrent(r.current) : t("props.rgbOff")}`;
      }).join(t("props.listSep"))}</p>`;
  } else if (p.type === "pot") {
    html = `<h3>${t("props.pot")}</h3>
      <label>${t("props.knob")} <input type="range" min="0" max="100" step="1" value="${Math.round((p.pos ?? 0.5) * 100)}" data-prop="pos" style="flex:1"></label>
      <p class="muted" id="pot-readout">${potReadout(p)}</p>
      <label>${t("props.potTotal")} <select data-prop="ohms">${POT_VALUES.map((v) =>
        `<option value="${v}"${p.ohms === v ? " selected" : ""}>${formatOhms(v)}</option>`).join("")}</select></label>
      <p class="muted">${t("props.potHelp")}</p>`;
  } else if (p.type === "mcp3008") {
    html = `<h3>${t("props.mcp")}</h3>${mcpPanel(p)}`;
  } else {
    html = `<h3>${t("props.button")}</h3><p class="muted">${t("props.buttonHelp")}</p>`;
  }
  const loose = (p.pins || []).filter((x) => !x).length;
  if (loose) html += `<p class="warn-text">${t("props.loose", { n: loose })}</p>`;
  html += `<div class="row"><button data-action="rotate">${t("props.rotate")}</button><button data-action="delete">${t("props.delete")}</button></div>`;
  box.innerHTML = html;
}

function segReadout(p) {
  const r = sim?.segs[p.id];
  if (!r?.lit.length) return t("props.segOff");
  return t("props.segShow", { char: r.char === null ? "?" : r.char.trim() || "·", segs: r.lit.map(segName).join(t("props.listSep")) });
}
function ldrReadout(p) {
  const lux = ldrLux(p.light ?? 0.5);
  const r = sim?.resistors[p.id];
  return t("props.ldrReadout", { lux: lux >= 10 ? Math.round(lux) : +lux.toFixed(1), r: formatOhms(Math.round(ldrOhms(p.light ?? 0.5))) }) +
    (r ? t("props.currentSuffix", { i: formatCurrent(Math.abs(r.current)) }) : "");
}
function sonarReadout(p) {
  const d = p.distance ?? 100;
  if (d > SONAR_MAX_CM) return t("props.sonarNothing");
  return t("props.sonarReadout", { d: Math.round(d), us: Math.round(2 * d / SPEED_OF_SOUND * 1e6) });
}
function dhtReadout(p) {
  return t("props.dhtReadout", { temp: p.temp ?? 25, hum: p.hum ?? 60 });
}
const READOUT = { pot: potReadout, ldr: ldrReadout, hcsr04: sonarReadout, dht11: dhtReadout, sevenseg: segReadout };

function potReadout(p) {
  const r = sim?.pots[p.id];
  const v = r?.wiper;
  return t("props.potReadout", { pct: Math.round((p.pos ?? 0.5) * 100) }) +
    (typeof v === "number" && isFinite(v) && p.pins[1] ? t("props.potWiper", { v: v.toFixed(2) }) : "");
}

// MCP3008 的屬性面板：接線狀態與各通道的電壓、讀值
function mcpPanel(p) {
  const a = sim?.adc.find((x) => x.id === p.id);
  if (!a) return "";
  let html = `<p class="${a.ok ? "muted" : "warn-text"}">${a.ok ? t("mcp.ok", { ce: a.ce }) : t("mcp.notOk")}</p>`;
  html += `<table class="adc"><tr><th>${t("mcp.colCh")}</th><th>${t("mcp.colV")}</th><th>${t("mcp.colCode")}</th><th>${t("mcp.colRead")}</th></tr>`;
  a.channels.forEach((c, i) => {
    const v = c.floating ? (c.connected ? t("mcp.floating") : "—") : `${c.voltage.toFixed(2)}V`;
    const code = c.floating ? "—" : c.code;
    html += `<tr><td>CH${i}</td><td>${v}</td><td>${code}</td><td data-adc-read="${a.ce}:${i}">${adcReadText(a.ce, i)}</td></tr>`;
  });
  html += `</table><p class="muted">${t("mcp.formula")}</p>`;
  return html;
}

function adcReadText(ce, ch) {
  const r = ce === null ? null : adcReads[`${ce}:${ch}`];
  return r && Date.now() - r.time < 3000 ? String(r.code) : "";
}

document.getElementById("props").addEventListener("change", (e) => {
  const p = selected?.kind === "part" && findPart(selected.id);
  if (!p) return;
  if (e.target.dataset.prop === "color") p.color = e.target.value;
  if (e.target.dataset.prop === "ohms") p.ohms = Number(e.target.value);
  if (e.target.dataset.prop === "common") p.common = e.target.value;
  if (e.target.dataset.prop === "pos") p.pos = Number(e.target.value) / 100;
  if (e.target.dataset.prop === "kind") p.kind = e.target.value;
  if (e.target.dataset.prop === "sound") { soundOn = e.target.checked; localStorage.setItem(SOUND_KEY, soundOn ? "1" : "0"); }
  if (SLIDERS[e.target.dataset.prop]) SLIDERS[e.target.dataset.prop](p, Number(e.target.value));
  changed();
});
// 滑桿：拖曳時即時更新（不重畫屬性面板，滑桿才不會被打斷）
const SLIDERS = {
  pos: (p, v) => { p.pos = v / 100; },
  light: (p, v) => { p.light = v / 100; },
  distance: (p, v) => { p.distance = v; },
  temp: (p, v) => { p.temp = v; },
  hum: (p, v) => { p.hum = v; },
};
document.getElementById("props").addEventListener("input", (e) => {
  const p = selected?.kind === "part" && findPart(selected.id);
  const set = SLIDERS[e.target.dataset.prop];
  if (!p || !set) return;
  set(p, Number(e.target.value));
  changed({ props: false });
  const out = document.getElementById(p.type === "pot" ? "pot-readout" : "live-readout");
  if (out && READOUT[p.type]) out.textContent = READOUT[p.type](p);
});
document.getElementById("props").addEventListener("click", (e) => {
  const color = e.target.dataset.wireColor;
  if (color && selected?.kind === "wire") { findWire(selected.id).color = color; wireColor = color; renderWireColors(); changed(); }
  if (e.target.dataset.action === "delete") deleteSelected();
  if (e.target.dataset.action === "rotate") rotateSelected();
  if (e.target.dataset.action === "motion" && selected?.kind === "part") triggerMotion(selected.id);
});

// 人體感測器：有人經過 → OUT 高電位維持 PIR_HOLD_MS，期間再偵測到就重新計時（可重複觸發模式）
function triggerMotion(id) {
  clearTimeout(motion.get(id));
  motion.set(id, setTimeout(() => { motion.delete(id); update(); }, PIR_HOLD_MS));
  update();
}

function deleteSelected() {
  if (!selected) return;
  if (selected.kind === "part") circuit.parts = circuit.parts.filter((p) => p.id !== selected.id);
  else circuit.wires = circuit.wires.filter((w) => w.id !== selected.id);
  selected = null;
  changed();
}

function rotateSelected() {
  const p = selected?.kind === "part" && findPart(selected.id);
  if (!p) return;
  p.rot = ((p.rot || 0) + 1) % 4;
  p.pins = pinsToPoints(p);
  changed();
}

// ------------------------------------------------------------------
// 工具箱
// ------------------------------------------------------------------
const TOOLBOX = [
  ...["red", "green", "yellow", "blue"].map((color) => ({ type: "led", color, label: t("tool.led", { color: colorName(color) }) })),
  { type: "rgbled", common: "cathode", label: "RGB LED" },
  { type: "button", label: t("tool.button") },
  { type: "pot", ohms: 10000, pos: 0.5, label: t("tool.pot") },
  { type: "mcp3008", label: "MCP3008", wide: true },
  ...RESISTOR_VALUES.map((ohms) => ({ type: "resistor", ohms, label: t("tool.resistor", { r: formatOhms(ohms) }) })),
  ...[220, 1000, 2000].map((ohms) => ({ type: "resistor", ohms, precision: true, label: t("tool.precision", { r: formatOhms(ohms) }) })),
  { type: "ldr", light: 0.5, label: t("part.ldr") },
  { type: "sevenseg", label: t("part.sevenseg") },
  { type: "buzzer", kind: "passive", label: t("tool.buzzer") },
  { type: "pir", label: "HC-SR501" },
  { type: "hcsr04", distance: 100, label: "HC-SR04", wide: true },
  { type: "dht11", temp: 25, hum: 60, label: "DHT11" },
];
// 從工具箱拖出來時，游標抓住元件的哪個位置（相對於元件的原點）
const GRAB = {
  led: { x: P / 2, y: -20 }, resistor: { x: 2 * P, y: 0 }, button: { x: P, y: 1.5 * P },
  rgbled: { x: 1.5 * P, y: -24 }, pot: { x: 2 * P, y: -30 }, mcp3008: { x: 3.5 * P, y: 1.5 * P },
  sevenseg: { x: 2 * P, y: 3 * P }, ldr: { x: P / 2, y: -20 }, hcsr04: { x: 1.5 * P, y: -50 },
  pir: { x: P, y: -50 }, buzzer: { x: P, y: -40 }, dht11: { x: 1.5 * P, y: -60 },
};
// 工具箱的設定原樣複製到新元件上的欄位
const TOOL_FIELDS = ["color", "ohms", "common", "pos", "precision", "light", "distance", "temp", "hum", "kind"];

const toolbox = document.getElementById("toolbox");
toolbox.innerHTML = TOOLBOX.map((tool, i) =>
  `<button class="tool${tool.wide ? " wide" : ""}" data-tool="${i}" title="${t("tool.drag")}">${partIcon(tool.type, tool)}<span>${tool.label}</span></button>`).join("");

toolbox.addEventListener("pointerdown", (e) => {
  const btn = e.target.closest("[data-tool]");
  if (!btn) return;
  e.preventDefault();
  const tool = TOOLBOX[Number(btn.dataset.tool)];
  const pos = toSvg(e);
  const part = { id: uid(tool.type), type: tool.type, x: pos.x - GRAB[tool.type].x, y: pos.y - GRAB[tool.type].y, rot: 0 };
  for (const k of TOOL_FIELDS) if (tool[k] !== undefined) part[k] = tool[k];
  part.pins = pinsToPoints(part);
  circuit.parts.push(part);
  selected = { kind: "part", id: part.id };
  drag = { kind: "part", id: part.id, grabX: GRAB[tool.type].x, grabY: GRAB[tool.type].y, fromToolbox: true, moved: true, sx: e.clientX, sy: e.clientY };
  document.body.classList.add("dragging");
  update();
});

function renderWireColors() {
  document.getElementById("wire-colors").innerHTML = Object.entries(WIRE_COLORS).map(([k, c]) =>
    `<button class="swatch${wireColor === k ? " on" : ""}" data-color="${k}" style="background:${c}" aria-label="${t(`wire.${k}`)}" title="${t(`wire.${k}`)}"></button>`).join("");
}
document.getElementById("wire-colors").addEventListener("click", (e) => {
  if (e.target.dataset.color) { wireColor = e.target.dataset.color; renderWireColors(); }
});

// ------------------------------------------------------------------
// 滑鼠／觸控
// ------------------------------------------------------------------
function toSvg(e) {
  const pt = svg.createSVGPoint();
  pt.x = e.clientX; pt.y = e.clientY;
  return pt.matrixTransform(svg.getScreenCTM().inverse());
}

function insideSvg(e) {
  const r = svg.getBoundingClientRect();
  return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
}

svg.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  // 剛剛在下拉選單改過阻值的話，焦點還留在選單上，要放掉，R／Delete 才會作用在麵包板上
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  hideTip();
  const pos = toSvg(e);
  const partEl = e.target.closest("[data-part]");
  const wireEl = e.target.closest("[data-wire]");

  // 拉線中（點一下起點的模式）：點到另一個點就完成
  if (wiring?.sticky) {
    const end = nearestPoint(pos.x, pos.y);
    if (end && end !== wiring.from) addWire(wiring.from, end);
    wiring = null;
    renderOverlay();
    return;
  }

  // 可變電阻的旋鈕：上下拖曳調整
  const knobEl = e.target.closest("[data-knob]");
  if (knobEl && partEl) {
    const part = findPart(partEl.dataset.part);
    selected = { kind: "part", id: part.id };
    drag = { kind: "knob", id: part.id, sy: e.clientY, start: part.pos ?? 0.5 };
    document.body.classList.add("dragging");
    update();
    return;
  }

  if (wireEl && e.target.classList.contains("end")) {
    const w = findWire(wireEl.dataset.wire);
    selected = { kind: "wire", id: w.id };
    drag = { kind: "end", id: w.id, end: e.target.dataset.end, x: pos.x, y: pos.y, over: null };
    update();
    return;
  }
  if (partEl) {
    const part = findPart(partEl.dataset.part);
    selected = { kind: "part", id: part.id };
    drag = { kind: "part", id: part.id, grabX: pos.x - part.x, grabY: pos.y - part.y, moved: false, sx: e.clientX, sy: e.clientY };
    if (part.type === "button") pressed.add(part.id);
    update();
    return;
  }
  if (wireEl) {
    selected = { kind: "wire", id: wireEl.dataset.wire };
    update();
    return;
  }
  const point = nearestPoint(pos.x, pos.y);
  if (point) {
    wiring = { from: point, x: pos.x, y: pos.y, over: null, sticky: false };
    selected = null;
    update();
    return;
  }
  selected = null;
  update();
});

window.addEventListener("pointermove", (e) => {
  const pos = toSvg(e);
  if (drag?.kind === "knob") {
    const part = findPart(drag.id);
    const v = Math.max(0, Math.min(1, drag.start + (drag.sy - e.clientY) / 150));
    if (v !== part.pos) { part.pos = v; changed(); }
    return;
  }
  if (drag?.kind === "part") {
    const part = findPart(drag.id);
    if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 5) {
      drag.moved = true;
      if (pressed.delete(part.id)) update();
    }
    if (!drag.moved) return;
    const snapped = snapPart(part, pos.x - drag.grabX, pos.y - drag.grabY);
    if (snapped.x !== part.x || snapped.y !== part.y) {
      part.x = snapped.x; part.y = snapped.y;
      part.pins = pinsToPoints(part);
      update();
    }
    return;
  }
  if (drag?.kind === "end") {
    drag.x = pos.x; drag.y = pos.y;
    drag.over = nearestPoint(pos.x, pos.y);
    renderOverlay();
    return;
  }
  if (wiring) {
    wiring.x = pos.x; wiring.y = pos.y;
    const over = nearestPoint(pos.x, pos.y);
    wiring.over = over && over !== wiring.from ? over : null;
    renderOverlay();
    return;
  }
  // 沒有在拖拉：顯示滑鼠所在位置的說明
  if (!insideSvg(e)) { if (hoverPoint) { hoverPoint = null; renderOverlay(); } hideTip(); return; }
  const partEl = e.target.closest?.("[data-part]");
  const point = partEl ? null : nearestPoint(pos.x, pos.y, 9);
  if (point !== hoverPoint) { hoverPoint = point; renderOverlay(); }
  if (point) showTip(e, pointTip(point));
  else if (partEl) showTip(e, partTip(findPart(partEl.dataset.part), pos));
  else hideTip();
});

window.addEventListener("pointerup", (e) => {
  document.body.classList.remove("dragging");
  if (drag?.kind === "knob") { drag = null; update(); return; }
  if (drag?.kind === "part") {
    const part = findPart(drag.id);
    if (pressed.delete(part.id)) update();
    if (drag.fromToolbox && !insideSvg(e)) {
      circuit.parts = circuit.parts.filter((p) => p.id !== part.id);
      selected = null;
    }
    const moved = drag.moved;
    drag = null;
    if (!moved && part.type === "pir") triggerMotion(part.id);
    if (moved) changed(); else update();
    return;
  }
  if (drag?.kind === "end") {
    const w = findWire(drag.id);
    const other = drag.end === "a" ? w.b : w.a;
    if (drag.over && drag.over !== other) { w[drag.end] = drag.over; drag = null; changed(); }
    else { drag = null; renderOverlay(); }
    return;
  }
  if (wiring) {
    const pos = toSvg(e);
    const end = nearestPoint(pos.x, pos.y);
    if (end && end !== wiring.from) { addWire(wiring.from, end); wiring = null; }
    else if (end === wiring.from && !wiring.sticky) wiring.sticky = true;   // 只點了一下：等第二下
    else wiring = null;
    renderOverlay();
  }
});

// 滑鼠滾輪轉動旋鈕
svg.addEventListener("wheel", (e) => {
  const partEl = e.target.closest?.("[data-part]");
  const part = partEl && findPart(partEl.dataset.part);
  if (!part || part.type !== "pot") return;
  e.preventDefault();
  part.pos = Math.max(0, Math.min(1, (part.pos ?? 0.5) - Math.sign(e.deltaY) * 0.02));
  changed();
  showTip(e, partTip(part, toSvg(e)));
}, { passive: false });

window.addEventListener("keydown", (e) => {
  if (e.target instanceof Element && e.target.closest("input, select, textarea")) return;
  if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); deleteSelected(); }
  else if (e.key === "r" || e.key === "R") rotateSelected();
  else if (e.key === "Escape") { wiring = null; drag = null; selected = null; update(); }
});

function addWire(a, b) {
  const w = { id: uid("w"), a, b, color: wireColor };
  circuit.wires.push(w);
  selected = { kind: "wire", id: w.id };
  changed();
}

function pointTip(id) {
  let text = describePoint(id);
  const v = sim?.voltageOf(id);
  if (typeof v === "number" && isFinite(v) && sim.used.has(id)) text += "\n" + t("tip.voltage", { v: v.toFixed(2) });
  const p = POINTS.get(id);
  if (p.kind === "header") {
    const g = Object.values(sim?.gpio || {}).find((x) => x.phys === p.phys);
    if (g) {
      const st = pins[g.gpio];
      text += "\n" + t(!st || st.mode === "free" ? "tip.unused" : st.mode === "spi" ? "tip.spi" : st.mode === "output" ? "tip.output" : "tip.input");
      if (g.mode !== "output" && g.mode !== "spi" && g.connected) text += t("tip.reads", { v: g.floating ? t("tip.readsFloating") : g.level });
    }
  }
  return text + "\n" + t("tip.greenCircle");
}

// 滑鼠所在位置最靠近元件的哪一支腳
function nearestPin(part, pos) {
  let best = -1, bestD = Infinity;
  pinPositions(part).forEach((q, i) => {
    const d = (q.x - pos.x) ** 2 + (q.y - pos.y) ** 2;
    if (d < bestD) { best = i; bestD = d; }
  });
  return best;
}

function partTip(part, pos) {
  if (!part) return "";
  if (part.type === "mcp3008") {
    const i = nearestPin(part, pos);
    const num = i + 1;
    let text = t("tip.mcpPin", { num, name: MCP3008_PINS[i] });
    const target = mcp3008Target(num);
    text += "\n" + (target ? t("tip.connectTo", { target }) : t("tip.analogIn"));
    const a = sim?.adc.find((x) => x.id === part.id);
    const c = i < 8 ? a?.channels[i] : null;
    if (c && !c.floating) text += "\n" + t("tip.mcpNow", { v: c.voltage.toFixed(2), code: c.code });
    return text + "\n" + t("tip.mcpNotch");
  }
  if (part.type === "pot") {
    return `${t("tip.pot", { r: formatOhms(part.ohms) })}\n${potReadout(part)}\n${t("tip.potHow")}`;
  }
  if (part.type === "rgbled") {
    const i = pos ? nearestPin(part, pos) : -1;
    const kind = t(part.common === "anode" ? "tip.rgbAnode" : "tip.rgbCathode");
    return `${t("tip.rgb", { kind })}\n${t("tip.rgbPins")}` + (i >= 0 ? "\n" + t("tip.thisPin", { name: pinLabel("rgbled", i) }) : "");
  }
  if (part.type === "led") {
    const r = sim?.leds[part.id];
    return `${t("tip.led", { color: colorName(LED_COLORS[part.color] ? part.color : "red") })}\n${t("tip.ledLegs")}\n` +
      (r?.on ? t("props.current", { i: formatCurrent(r.current) }) : t("props.noCurrent"));
  }
  if (part.type === "resistor") {
    const r = sim?.resistors[part.id];
    return `${t(part.precision ? "tip.precision" : "tip.resistor", { r: formatOhms(part.ohms) })}\n${t("props.current", { i: formatCurrent(Math.abs(r?.current || 0)) })}`;
  }
  if (part.type === "button") return t("tip.button");
  // 七段顯示器、光敏電阻、模組：元件名稱、滑鼠旁邊那支腳，加上目前的狀態
  const i = pos ? nearestPin(part, pos) : -1;
  let text = t(`part.${part.type}`) + (i >= 0 ? "\n" + t("tip.thisPin", { name: pinLabel(part.type, i) }) : "");
  if (READOUT[part.type]) text += "\n" + READOUT[part.type](part);
  if (part.type === "pir") text += "\n" + t("tip.pirClick");
  if (part.type === "buzzer") text += "\n" + t(sim?.modules[part.id]?.sounding ? "props.buzzerOn" : "props.buzzerOff", { hz: Math.round(sim?.modules[part.id]?.hz || 0) });
  return text;
}

function showTip(e, text) {
  tip.textContent = text;
  tip.hidden = false;
  const wrap = svg.parentElement.getBoundingClientRect();
  let x = e.clientX - wrap.left + 14, y = e.clientY - wrap.top + 14;
  x = Math.min(x, wrap.width - tip.offsetWidth - 4);
  tip.style.left = `${Math.max(4, x)}px`;
  tip.style.top = `${y}px`;
}
function hideTip() { tip.hidden = true; }

// ------------------------------------------------------------------
// 電路存檔與同步（存在伺服器上，重新整理或換分頁都還在）
// ------------------------------------------------------------------
let saveTimer = null;
function changed(opts) {
  update(opts);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => send({ type: "circuit", circuit: serialize() }), 300);
}

// version 2：標準尺寸麵包板、Pi 在下面（version 1 是半尺寸麵包板、Pi 在左邊）
const CIRCUIT_VERSION = 2;

// role：AI（接線 MCP）標記的用途，例如 "jumper" 是當跳線用的電阻；網頁不用，但要原樣保留
function serialize() {
  return {
    version: CIRCUIT_VERSION,
    parts: circuit.parts.map(({ id, type, x, y, rot, color, ohms, pos, common, role, precision, light, distance, temp, hum, kind }) =>
      ({ id, type, x, y, rot, color, ohms, pos, common, role, precision, light, distance, temp, hum, kind })),
    wires: circuit.wires.map(({ id, a, b, color }) => ({ id, a, b, color })),
  };
}

function load(data) {
  const parts = (data?.parts || []).filter((p) => PART_TYPES[p.type]).map((p) => ({ ...p }));
  // 舊版存檔：孔的編號沒變，只要把元件平移到新版麵包板上同一個孔
  if ((data?.version ?? 1) < 2) {
    for (const p of parts) { p.x += LAYOUT_V1_OFFSET.x; p.y += LAYOUT_V1_OFFSET.y; }
  }
  for (const p of parts) p.pins = pinsToPoints(p);
  const wires = (data?.wires || []).filter((w) => POINTS.has(w.a) && POINTS.has(w.b)).map((w) => ({ ...w }));
  circuit = { parts, wires };
  if (selected && !(selected.kind === "part" ? findPart(selected.id) : findWire(selected.id))) selected = null;
  update();
}

// 範例電路（孔的編號：bb:a10 是 a 列第 11 行，程式裡從 0 開始數）
const at = (id) => { const p = POINTS.get(id); return { x: p.x, y: p.y }; };
const part = (id, type, hole, extra = {}) => ({ id, type, rot: 0, ...at(hole), ...extra });
const wire = (id, a, b, color) => ({ id, a, b, color });

const EXAMPLES = {
  // 基本的 GPIO18 LED
  led: () => ({
    parts: [
      part("r1", "resistor", "bb:b9", { ohms: 220 }),
      part("led1", "led", "bb:e13", { color: "red" }),
    ],
    wires: [wire("w1", "hdr:12", "bb:a9", "yellow"), wire("w2", "bb:a14", "hdr:6", "black")],
  }),
  // 三段旋鈕儀表：可變電阻 → MCP3008 CH0；紅 GPIO17、綠 GPIO27、黃 GPIO22（各串 1kΩ）
  meter: () => ({
    parts: [
      part("r1", "resistor", "bb:b2", { ohms: 1000 }), part("led1", "led", "bb:e6", { color: "red" }),
      part("r2", "resistor", "bb:b10", { ohms: 1000 }), part("led2", "led", "bb:e14", { color: "green" }),
      part("r3", "resistor", "bb:b18", { ohms: 1000 }), part("led3", "led", "bb:e22", { color: "yellow" }),
      part("adc", "mcp3008", "bb:e30"),
      part("pot", "pot", "bb:e44", { ohms: 10000, pos: 0.5 }),
    ],
    wires: [
      wire("w1", "hdr:1", "bb:top+:0", "red"), wire("w2", "hdr:6", "bb:top-:1", "black"),
      wire("w3", "hdr:11", "bb:a2", "orange"), wire("w4", "bb:a7", "bb:top-:7", "black"),
      wire("w5", "hdr:13", "bb:a10", "green"), wire("w6", "bb:a15", "bb:top-:15", "black"),
      wire("w7", "hdr:15", "bb:a18", "yellow"), wire("w8", "bb:a23", "bb:top-:24", "black"),
      wire("w9", "bb:a30", "bb:top+:30", "red"), wire("w10", "bb:a31", "bb:top+:31", "red"),
      wire("w11", "bb:a32", "bb:top-:32", "black"), wire("w12", "bb:a33", "hdr:23", "orange"),
      wire("w13", "bb:a34", "hdr:21", "blue"), wire("w14", "bb:a35", "hdr:19", "green"),
      wire("w15", "bb:a36", "hdr:24", "yellow"), wire("w16", "bb:a37", "bb:top-:37", "black"),
      wire("w17", "bb:a44", "bb:top-:44", "black"), wire("w18", "bb:a48", "bb:top+:48", "red"),
      wire("w19", "bb:a46", "bb:h30", "purple"),
    ],
  }),
  // RGB 三原色混色：R GPIO17、G GPIO27、B GPIO22（各串 1kΩ，共陰極接 GND）；
  // 按鈕 A／B／C：GPIO5／6／13 → 1kΩ → 按鈕 → GND
  rgb: () => ({
    parts: [
      part("rgb", "rgbled", "bb:f20", { common: "cathode" }),
      part("rr", "resistor", "bb:h16", { ohms: 1000 }),
      part("rg", "resistor", "bb:i18", { ohms: 1000 }),
      part("rb", "resistor", "bb:j19", { ohms: 1000 }),
      part("ra", "resistor", "bb:c36", { ohms: 1000 }), part("ba", "button", "bb:e40"),
      part("rb2", "resistor", "bb:c46", { ohms: 1000 }), part("bb", "button", "bb:e50"),
      part("rc", "resistor", "bb:c56", { ohms: 1000 }), part("bc", "button", "bb:e60"),
    ],
    wires: [
      wire("w1", "hdr:39", "bb:bot-:1", "black"),
      wire("w2", "hdr:11", "bb:f16", "red"), wire("w3", "hdr:13", "bb:f18", "green"),
      wire("w4", "hdr:15", "bb:f19", "blue"), wire("w5", "bb:g21", "bb:bot-:21", "black"),
      wire("w6", "hdr:29", "bb:a36", "yellow"), wire("w7", "bb:j42", "bb:bot-:42", "black"),
      wire("w8", "hdr:31", "bb:a46", "white"), wire("w9", "bb:j52", "bb:bot-:52", "black"),
      wire("w10", "hdr:33", "bb:a56", "orange"), wire("w11", "bb:j62", "bb:bot-:62", "black"),
    ],
  }),
};

document.getElementById("example-select").addEventListener("change", (e) => {
  const make = EXAMPLES[e.target.value];
  e.target.value = "";
  if (!make) return;
  if ((circuit.parts.length || circuit.wires.length) && !confirm(t("example.confirm"))) return;
  load({ version: CIRCUIT_VERSION, ...make() }); changed();
});
document.getElementById("btn-clear").addEventListener("click", () => {
  if (!confirm(t("clear.confirm"))) return;
  load({ parts: [], wires: [] }); changed();
});
document.getElementById("btn-export").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(serialize(), null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = t("export.filename");
  a.click();
  URL.revokeObjectURL(a.href);
});
document.getElementById("btn-import").addEventListener("click", () => document.getElementById("file-import").click());
document.getElementById("file-import").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  try { load(JSON.parse(await file.text())); changed(); }
  catch { alert(t("import.bad")); }
});

// ------------------------------------------------------------------
// 輸入腳：把電路算出來的電位送回容器
//
// 讀到的值跟程式設定的上拉／下拉有關，所以「上拉、下拉、不拉」三種情況各算一次一起送出，
// 伺服器再依程式實際的設定挑一個。這樣程式一改設定，馬上就讀到正確的值。
// ------------------------------------------------------------------
const floatingNone = new Set();       // 「不拉」時會浮接的輸入腳

function levelsFor(gpio) {
  const out = {};
  for (const pull of ["up", "down", "none"]) {
    const r = simulate(circuitForSim(), { ...pins, [gpio]: { ...(pins[gpio] || {}), mode: "input", pull } }, { inner: true }).gpio[gpio];
    if (pull === "none" && r.floating) {
      floatingNone.add(gpio);
      out.none = floatingLevel[gpio] ?? 0;
    } else {
      out[pull] = r.level;
    }
  }
  return out;
}

function syncInputs() {
  if (!sim) return;
  floatingNone.clear();
  for (const [g, r] of Object.entries(sim.gpio)) {
    if (r.mode === "output") continue;
    const want = r.connected ? levelsFor(Number(g)) : null;
    const key = JSON.stringify(want);
    if (lastSent[g] !== key) {
      lastSent[g] = key;
      send({ type: "set_input", gpio: Number(g), level: want });
    }
  }
}

// ------------------------------------------------------------------
// MCP3008：把各通道的電壓送給伺服器（程式用 SPI 讀取時由伺服器回覆）
// 每個 CE 只算第一顆接好的晶片；沒接好的晶片不回應，程式讀到的是 0
// ------------------------------------------------------------------
function syncAdc() {
  if (!sim) return;
  const devices = {};
  for (const a of sim.adc) {
    if (!a.ok || a.ce === null || devices[a.ce]) continue;
    devices[a.ce] = { vref: +a.vref.toFixed(4), ch: a.channels.map((c) => (c.floating ? null : +c.voltage.toFixed(4))) };
  }
  const key = JSON.stringify(devices);
  if (key !== lastAdc) { lastAdc = key; send({ type: "adc", devices }); }
}

// ------------------------------------------------------------------
// HC-SR04、DHT11：接好的感測器送給伺服器
//   HC-SR04：程式讓 Trig 輸出一個高電位脈衝後，伺服器讓 Echo 接的 GPIO 輸出 echoUs 微秒的高電位
//   DHT11：程式用 adafruit_dht 讀取時，伺服器（模擬版 Blinka）回覆溫溼度
// ------------------------------------------------------------------
function syncSensors() {
  if (!sim) return;
  const sensors = {
    sonar: sim.sensors.sonar.filter((s) => s.ok).map(({ id, trig, echo, echoUs }) => ({ id, trig, echo, echoUs })),
    dht: sim.sensors.dht.filter((d) => d.ok).map(({ id, gpio, temp, hum }) => ({ id, gpio, temp, hum })),
  };
  const key = JSON.stringify(sensors);
  if (key !== lastSensors) { lastSensors = key; send({ type: "sensors", ...sensors }); }
}

// ------------------------------------------------------------------
// 蜂鳴器的聲音（瀏覽器規定要先點過頁面才能發出聲音）
// ------------------------------------------------------------------
const SOUND_KEY = "pisim-sound";
let soundOn = localStorage.getItem(SOUND_KEY) !== "0";
let audio = null;            // { ctx, osc, gain }
function syncSound() {
  const hz = soundOn ? Math.max(0, ...Object.values(sim?.modules || {}).map((m) => (m.sounding ? m.hz : 0))) : 0;
  if (!hz) { if (audio) audio.gain.gain.setTargetAtTime(0, audio.ctx.currentTime, 0.01); return; }
  if (!audio) {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator(), gain = ctx.createGain();
    osc.type = "square";
    gain.gain.value = 0;
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    audio = { ctx, osc, gain };
  }
  if (audio.ctx.state === "suspended") audio.ctx.resume().catch(() => {});
  audio.osc.frequency.setValueAtTime(hz, audio.ctx.currentTime);
  audio.gain.gain.setTargetAtTime(0.04, audio.ctx.currentTime, 0.01);
}
window.addEventListener("pointerdown", () => { if (audio?.ctx.state === "suspended") audio.ctx.resume().catch(() => {}); });

function onAdcRead(msg) {
  if (!msg.single) return;
  const key = `${msg.ce}:${msg.ch}`;
  adcReads[key] = { code: msg.code, time: Date.now() };
  const cell = document.querySelector(`[data-adc-read="${key}"]`);
  if (cell) cell.textContent = String(msg.code);
}
// 超過 3 秒沒有再讀的通道，清掉「程式讀到」的數字
setInterval(() => {
  for (const cell of document.querySelectorAll("[data-adc-read]")) {
    const [ce, ch] = cell.dataset.adcRead.split(":");
    cell.textContent = adcReadText(ce === "null" ? null : Number(ce), Number(ch));
  }
}, 1000);

// 浮接的輸入腳讀值會亂跳（真機也是如此）
setInterval(() => {
  if (!floatingNone.size) return;
  for (const g of floatingNone) floatingLevel[g] = Math.random() < 0.5 ? 0 : 1;
  syncInputs();
}, 400);

// ------------------------------------------------------------------
// 執行中的程式、腳位紀錄
// ------------------------------------------------------------------
function renderPrograms(list) {
  const ul = document.getElementById("programs");
  ul.innerHTML = list.length
    ? list.map((p) => `<li>pid ${p.pid ?? "?"}：python ${escapeHtml((p.argv || []).join(" "))}</li>`).join("")
    : `<li class="muted">${t("programs.none")}</li>`;
}

const lastChange = {};
let logEmpty = true;
function describePin(p) {
  if (p.mode === "free") return t("pin.free");
  if (p.mode === "spi") return t("pin.spi");
  if (p.mode === "output") {
    if (p.pwm) return t("pin.pwm", { hz: p.pwm[0], duty: +p.pwm[1].toFixed(1) });
    return t(p.level ? "pin.high" : "pin.low");
  }
  return t("pin.input", { v: p.level });
}
function addLog(time, p) {
  const box = document.getElementById("log");
  if (logEmpty) { box.innerHTML = ""; logEmpty = false; }
  const when = new Date(time * 1000);
  const stamp = when.toLocaleTimeString(t("page.locale"), { hour12: false }) + "." + String(when.getMilliseconds()).padStart(3, "0");
  const prev = lastChange[p.gpio];
  const row = document.createElement("div");
  row.textContent = `${stamp}  GPIO${p.gpio} → ${describePin(p)}` + (prev ? t("log.prev", { s: (time - prev).toFixed(2) }) : "");
  if (p.mode === "output" && p.level) row.className = "on";
  box.prepend(row);
  while (box.childElementCount > 200) box.lastElementChild.remove();
  lastChange[p.gpio] = time;
}

// ------------------------------------------------------------------
// WebSocket
// ------------------------------------------------------------------
let ws = null;
function send(msg) { if (ws?.readyState === 1) ws.send(JSON.stringify(msg)); }

function connect() {
  const status = document.getElementById("status");
  ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws");
  ws.onopen = () => {
    status.textContent = t("status.ok"); status.title = t("status.ok.title"); status.className = "status ok";
    lastSent = {}; lastAdc = null; lastSensors = null;
  };
  ws.onclose = () => {
    status.textContent = t("status.lost"); status.title = ""; status.className = "status bad";
    setTimeout(connect, 1000);
  };
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === "snapshot") {
      pins = {};
      for (const p of msg.pins) pins[p.gpio] = p;
      renderPrograms(msg.programs);
      setLesson(msg.lesson);
      load(msg.circuit);
    } else if (msg.type === "pin") {
      const p = msg.pin, old = pins[p.gpio];
      pins[p.gpio] = p;
      const changedState = !old || old.mode !== p.mode || old.level !== p.level || JSON.stringify(old.pwm) !== JSON.stringify(p.pwm);
      if (changedState && (p.mode !== "free" || (old && old.mode !== "free"))) addLog(msg.time, p);
      if (changedState || old?.pull !== p.pull) update();
    } else if (msg.type === "adc_read") {
      onAdcRead(msg);
    } else if (msg.type === "programs") {
      renderPrograms(msg.programs);
    } else if (msg.type === "circuit") {
      if (!drag) load(msg.circuit);       // 別的分頁改了電路
    } else if (msg.type === "lesson") {
      setLesson(msg.lesson);              // AI 開始或結束教學
      update();
    }
  };
}

renderWireColors();
renderPrograms([]);
update();
connect();
