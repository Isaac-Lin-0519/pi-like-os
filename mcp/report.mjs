// ==================================================================
// 給 AI 看的文字報告（純函式）：板子規則、目前電路、情境模擬、接線步驟、杜邦線庫存
// 求解器用 sim/static/circuit.js 的 simulate()，跟網頁算出來的一樣。
// ==================================================================

import {
  DHT_RANGE, HEADER, MCP3008_PINS, RGB_CHANNELS, SONAR_MAX_CM, SONAR_MIN_CM, colorName, formatCurrent, formatOhms,
  headerLabel, segName, simulate,
} from "../sim/static/circuit.js";
import { POINTS, POT_VALUES, PRECISION_VALUES, RESISTOR_VALUES, pinsToPoints } from "../sim/static/board.js";
import { RAIL_NAMES, isHeader, pointCol, pointName, pointText, powerPins } from "./labels.mjs";
import {
  BUZZER_KINDS, JUMPER_OHMS, KIT_LED_COLORS, TYPE_NAMES, WIRE_KINDS, legName, originFor, partLabel, physicalConflicts,
  wireKind, withPins,
} from "./layout.mjs";

const LEVEL_NAMES = { danger: "危險", warn: "警告", info: "提醒", ok: "正常" };
const LEVEL_ORDER = ["danger", "warn", "info", "ok"];
const WIRE_COLOR_NAMES = {
  red: "紅", black: "黑", yellow: "黃", green: "綠", blue: "藍", orange: "橘", white: "白", purple: "紫",
};
const SPI0 = [9, 10, 11];          // MISO、MOSI、SCLK
const SPI0_CE = { 0: 8, 1: 7 };

export const wireColorName = (c) => WIRE_COLOR_NAMES[c] || c || "未指定";

// ------------------------------------------------------------------
// 問題清單
// ------------------------------------------------------------------
export function formatIssues(issues, levels = LEVEL_ORDER) {
  return LEVEL_ORDER.filter((l) => levels.includes(l))
    .flatMap((l) => issues.filter((i) => i.level === l).map((i) => `- [${LEVEL_NAMES[l]}] ${i.text}`));
}

// after 裡新出現的問題（只看 danger、warn）
export function newIssues(before, after) {
  const seen = new Set(before.map((i) => `${i.level}|${i.text}`));
  return after.filter((i) => (i.level === "danger" || i.level === "warn") && !seen.has(`${i.level}|${i.text}`));
}

// ------------------------------------------------------------------
// 腳位狀態：伺服器傳來的實際狀態，加上 MCP3008 的 SPI 腳、情境裡指定的狀態
// ------------------------------------------------------------------
function basePins(circuit, live) {
  const pins = {};
  for (const [g, v] of Object.entries(live || {})) {
    pins[g] = { mode: v.mode, level: v.level, pull: v.pull, pwm: v.pwm };
  }
  // 電路上有 MCP3008：程式會打開 SPI，SPI0 的腳交給晶片
  if (circuit.parts.some((p) => p.type === "mcp3008")) {
    const first = simulate(withPins(circuit), pins);
    const spi = new Set(SPI0);
    for (const chip of first.adc) if (SPI0_CE[chip.ce] !== undefined) spi.add(SPI0_CE[chip.ce]);
    for (const g of spi) if (!pins[g] || pins[g].mode === "free") pins[g] = { mode: "spi" };
  }
  return pins;
}

function parseGpioState(text) {
  const s = String(text).trim().toLowerCase();
  if (s === "high" || s === "1") return { mode: "output", level: 1, pwm: null };
  if (s === "low" || s === "0") return { mode: "output", level: 0, pwm: null };
  const m = /^pwm:(\d+(?:\.\d+)?)$/.exec(s);
  if (m && Number(m[1]) <= 100) return { mode: "output", level: Number(m[1]) > 0 ? 1 : 0, pwm: [1000, Number(m[1])] };
  if (s === "input") return { mode: "input", pull: "none" };
  if (s === "input_up") return { mode: "input", pull: "up" };
  if (s === "input_down") return { mode: "input", pull: "down" };
  return null;
}

// 情境：{ name?, gpio?: { "17": "high" }, pressed?: ["btn1"], pot?: { pot1: 0.3 },
//         motion?: ["pir1"], light?: { ldr1: 0.8 }, distance?: { us1: 30 } }
export function prepareScenario(circuit, live, scenario = {}) {
  const errors = [];
  const pins = basePins(circuit, live);
  const notes = [];
  for (const [key, value] of Object.entries(scenario.gpio || {})) {
    const g = Number(String(key).replace(/^gpio/i, ""));
    const state = parseGpioState(value);
    if (!Number.isInteger(g) || !Object.values(HEADER).includes(g)) { errors.push(`gpio「${key}」不存在，請寫 GPIO 編號，例如 "17"。`); continue; }
    if (!state) { errors.push(`GPIO${g} 的狀態「${value}」看不懂。可用：high、low、pwm:50、input、input_up、input_down。`); continue; }
    pins[g] = state;
    notes.push(`GPIO${g} ${value}`);
  }
  const parts = circuit.parts.map((p) => ({ ...p }));
  for (const id of scenario.pressed || []) {
    const p = parts.find((x) => x.id === id);
    if (!p || p.type !== "button") { errors.push(`pressed 裡的「${id}」不是按鈕。`); continue; }
    p.pressed = true;
    notes.push(`按下 ${id}`);
  }
  for (const [id, pos] of Object.entries(scenario.pot || {})) {
    const p = parts.find((x) => x.id === id);
    if (!p || p.type !== "pot") { errors.push(`pot 裡的「${id}」不是可變電阻。`); continue; }
    if (typeof pos !== "number" || pos < 0 || pos > 1) { errors.push(`${id} 的旋鈕位置要在 0～1 之間。`); continue; }
    p.pos = pos;
    notes.push(`${id} 轉到 ${pos}`);
  }
  for (const id of scenario.motion || []) {
    const p = parts.find((x) => x.id === id);
    if (!p || p.type !== "pir") { errors.push(`motion 裡的「${id}」不是 HC-SR501 人體感測器。`); continue; }
    p.motion = true;
    notes.push(`${id} 偵測到有人`);
  }
  const setValue = (key, type, lo, hi, what, note) => {
    for (const [id, v] of Object.entries(scenario[key] || {})) {
      const p = parts.find((x) => x.id === id);
      if (!p || p.type !== type) { errors.push(`${key} 裡的「${id}」不是${/^[A-Za-z]/.test(TYPE_NAMES[type]) ? " " : ""}${TYPE_NAMES[type]}。`); continue; }
      if (typeof v !== "number" || !(v >= lo && v <= hi)) { errors.push(`${id} 的${what}要在 ${lo}～${hi} 之間。`); continue; }
      p[key] = v;
      notes.push(note(id, v));
    }
  };
  setValue("light", "ldr", 0, 1, "光線", (id, v) => `${id} 光線 ${v}`);
  setValue("distance", "hcsr04", SONAR_MIN_CM, SONAR_MAX_CM + 50, "距離（cm）", (id, v) => `${id} 前方 ${v} cm`);
  return { errors, pins, circuit: { ...circuit, parts }, notes };
}

export function simulateCircuit(circuit, pins) {
  return simulate(withPins(circuit), pins);
}

// 用實際的腳位狀態算出來的問題清單（比較改動前後用）
export function liveIssues(circuit, live) {
  return simulateCircuit(circuit, basePins(circuit, live)).issues;
}

// 一個情境的模擬結果（文字）
export function scenarioReport(circuit, live, scenario = {}, title = "目前的實際狀態") {
  const prep = prepareScenario(circuit, live, scenario);
  if (prep.errors.length) return { ok: false, text: prep.errors.map((e) => `- ${e}`).join("\n") };
  const s = simulateCircuit(prep.circuit, prep.pins);
  const lines = [`### ${title}`];
  if (prep.notes.length) lines.push(`設定：${prep.notes.join("、")}（沒指定的腳用實際狀態）`);

  const partById = new Map(prep.circuit.parts.map((p) => [p.id, p]));
  const ledLines = Object.values(s.leds).filter((r) => partById.get(r.id.split(":")[0])?.type !== "sevenseg").map((r) => {
    const [pid, ch] = r.id.split(":");
    const p = partById.get(pid);
    const name = ch ? `${pid} ${colorName(RGB_CHANNELS.find((c) => c.key === ch).color)}` : partLabel(p);
    return r.on
      ? `- ${name}：亮，${formatCurrent(r.current)}（亮度約 ${Math.round(r.brightness * 100)}%）`
      : `- ${name}：不亮`;
  });
  if (ledLines.length) lines.push("LED：", ...ledLines);
  const segLines = Object.entries(s.segs).map(([id, r]) => (r.lit.length
    ? `- ${id}：顯示「${r.char === null ? "認不出來的字" : r.char.trim() || "（只有小數點）"}」，亮的段 ${r.lit.map(segName).join("、")}`
    : `- ${id}：不亮`));
  if (segLines.length) lines.push("七段顯示器：", ...segLines);

  const gpioName = (g) => `GPIO${g}`;
  const moduleLines = [];
  for (const r of s.sensors.sonar) {
    moduleLines.push(`- ${r.id}（HC-SR04）：${r.distance > SONAR_MAX_CM ? "前方沒有東西" : `前方 ${r.distance} cm`} → Echo 高電位 ${r.echoUs} µs；`
      + `Trig ${r.trig.map(gpioName).join("、") || "沒接 GPIO"}、Echo ${r.echo.map(gpioName).join("、") || "沒接到能讀到高電位的 GPIO"}`
      + `（${r.ok ? "程式量得到距離" : "程式量不到"}）`);
  }
  for (const p of prep.circuit.parts) {
    const m = s.modules[p.id];
    if (!m) continue;
    if (p.type === "pir") moduleLines.push(`- ${p.id}（HC-SR501）：${!m.powered ? "沒有電（VCC 要 5V）" : m.motion ? "偵測到有人，OUT 3.3V" : "沒有人，OUT 0V"}`);
    if (p.type === "buzzer") moduleLines.push(`- ${p.id}（蜂鳴器，${BUZZER_KINDS[m.kind]}）：${m.sounding ? `響（約 ${Math.round(m.hz)} Hz）` : "安靜"}`);
  }
  for (const r of s.sensors.dht) {
    moduleLines.push(`- ${r.id}（DHT11）：SIG ${r.gpio.map(gpioName).join("、") || "沒接 GPIO"}，${r.temp}°C、${r.hum}%`
      + `（${r.ok ? "程式讀得到" : "程式讀不到"}）`);
  }
  if (moduleLines.length) lines.push("模組：", ...moduleLines);

  const gpioLines = [];
  for (const r of Object.values(s.gpio)) {
    if (!r.connected) continue;
    const state = prep.pins[r.gpio] || { mode: "free" };
    const where = `GPIO${r.gpio}（pin${r.phys}）`;
    if (state.mode === "spi") continue;
    if (r.current !== undefined) {
      gpioLines.push(`- ${where}：輸出 ${state.pwm ? `PWM ${state.pwm[1]}%` : state.level ? "high（3.3V）" : "low（0V）"}，電流 ${formatCurrent(Math.abs(r.current))}`);
    } else {
      const how = state.mode === "free" ? `沒有程式設定（開機預設${r.gpio <= 8 ? "上拉" : "下拉"}）`
        : state.pull === "up" ? "輸入、上拉" : state.pull === "down" ? "輸入、下拉" : "輸入、不拉";
      gpioLines.push(`- ${where}：${how}，讀到 ${r.level}${r.floating ? "（浮接，實際會亂跳）" : ""}，${r.voltage.toFixed(2)}V`);
    }
  }
  if (gpioLines.length) lines.push("接到東西的 GPIO：", ...gpioLines);

  for (const chip of s.adc) {
    const used = chip.channels.map((c, i) => [c, i]).filter(([c]) => c.connected);
    const chs = used.map(([c, i]) => (c.floating ? `CH${i} 浮接` : `CH${i} ${c.voltage.toFixed(2)}V → ${c.code}`));
    lines.push(`MCP3008 ${chip.id}：${chip.ok ? `接線正確（CE${chip.ce}）` : "接線還有問題"}${chs.length ? `；${chs.join("、")}` : ""}`);
  }

  const issues = formatIssues(s.issues);
  lines.push("問題：", ...(issues.length ? issues : ["- 沒有"]));
  return { ok: true, text: lines.join("\n"), sim: s };
}

// ------------------------------------------------------------------
// 杜邦線用量與庫存
// ------------------------------------------------------------------
export function wireUsage(circuit) {
  const usage = { male_male: 0, male_female: 0, female_female: 0 };
  for (const w of circuit.wires) usage[wireKind(w.a, w.b)]++;
  return usage;
}

// 回傳 { lines, short }；inventory 是 null 時提醒 AI 先問使用者
export function inventoryReport(usage, inventory) {
  if (!inventory) {
    const need = Object.entries(WIRE_KINDS).filter(([k]) => usage[k]).map(([k, n]) => `${n} ${usage[k]} 條`);
    return {
      short: false, missing: true,
      lines: [
        `- 這個電路要用：${need.length ? need.join("、") : "還沒有線"}`,
        "- 還沒設定杜邦線庫存：請問使用者公對公、公對母、母對母各有幾條，再呼叫 set_wire_inventory。",
      ],
    };
  }
  const lines = [];
  let short = false;
  for (const [k, name] of Object.entries(WIRE_KINDS)) {
    const need = usage[k], have = inventory[k] ?? 0;
    if (need > have) {
      short = true;
      lines.push(`- ${name}：要 ${need} 條，有 ${have} 條 → 不夠 ${need - have} 條`);
    } else {
      lines.push(`- ${name}：要 ${need} 條，有 ${have} 條`);
    }
  }
  const lack = usage.male_female - (inventory.male_female ?? 0);
  if (lack > 0) {
    const spareFF = (inventory.female_female ?? 0) - usage.female_female;
    const spareMM = (inventory.male_male ?? 0) - usage.male_male;
    const can = Math.min(lack, spareFF, spareMM);
    if (can > 0) lines.push(`- 公對母不夠時：母對母一端套在排針上，另一端插一條公對公，就等於一條公對母（可以補 ${can} 條）。`);
  }
  if (usage.male_male > (inventory.male_male ?? 0)) {
    lines.push(`- 公對公不夠時：可以用 ${formatOhms(JUMPER_OHMS)} 電阻當跳線（place 加 role: "jumper"），但只能用在 LED 的串聯路徑、按鈕到 GPIO 輸入腳。`);
  }
  return { short, missing: false, lines };
}

// ------------------------------------------------------------------
// 節點清單：哪些腳接在一起
// ------------------------------------------------------------------
export function netList(circuit) {
  const c = withPins(circuit);
  const s = simulate(c, {});
  const groups = new Map();
  const add = (pt, text, header = null) => {
    const net = s.pointNet(pt);
    if (!groups.has(net)) groups.set(net, { members: [], headers: new Set() });
    const g = groups.get(net);
    if (!g.members.includes(text)) g.members.push(text);
    if (header) g.headers.add(header);
  };
  const loose = [];
  for (const p of c.parts) {
    p.pins.forEach((pt, i) => {
      if (pt) add(pt, `${p.id} ${legName(p, i)}（${pointName(pt)}）`);
      else loose.push(`${p.id} ${legName(p, i)}`);
    });
  }
  for (const w of c.wires) {
    for (const end of [w.a, w.b]) {
      if (isHeader(end)) add(end, pointText(end).replace(/^Pi /, ""), headerLabel(POINTS.get(end).phys));
    }
  }
  const named = [];
  let n = 0;
  for (const [net, g] of groups) {
    if (g.members.length < 2 && !g.headers.size) continue;
    const names = [...g.headers];
    const name = net === -1 ? "GND" : names.find((x) => x === "3V3" || x === "5V") || names.find((x) => x.startsWith("GPIO")) || `節點 ${++n}`;
    named.push({ name, rank: net === -1 ? 0 : name === "3V3" || name === "5V" ? 1 : name.startsWith("GPIO") ? 2 : 3, members: g.members });
  }
  named.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name, "en", { numeric: true }));
  const alone = [...groups.values()].filter((g) => g.members.length === 1 && !g.headers.size).map((g) => g.members[0]);
  return { nets: named, alone, loose };
}

// ------------------------------------------------------------------
// 目前電路的完整說明（get_circuit）
// ------------------------------------------------------------------
export function circuitReport(circuit, live, inventory) {
  const lines = [];
  const c = withPins(circuit);
  lines.push(`## 元件（${c.parts.length} 個）`);
  if (!c.parts.length) lines.push("- 沒有");
  for (const p of c.parts) {
    const legs = p.pins.map((pt, i) => `${legName(p, i)} ${pt ? pointName(pt) : "（沒插在孔上）"}`);
    lines.push(`- ${partLabel(p)}，rotate ${[0, 90, 180, 270][p.rot || 0]}：${legs.join("、")}`);
  }
  lines.push("", `## 杜邦線（${c.wires.length} 條）`);
  if (!c.wires.length) lines.push("- 沒有");
  for (const w of c.wires) {
    lines.push(`- ${w.id} ${WIRE_KINDS[wireKind(w.a, w.b)]}（${wireColorName(w.color)}）：${pointName(w.a)} → ${pointName(w.b)}`);
  }

  const { nets, alone, loose } = netList(circuit);
  lines.push("", "## 節點（接在一起的腳）");
  if (!nets.length) lines.push("- 沒有");
  for (const net of nets) lines.push(`- ${net.name}：${net.members.join("、")}`);
  if (alone.length) lines.push(`- 沒接到別的東西：${alone.join("、")}`);
  if (loose.length) lines.push(`- 沒插在孔上：${loose.join("、")}`);

  const used = Object.values(live || {}).filter((p) => p.mode && p.mode !== "free");
  lines.push("", "## 程式正在使用的腳");
  if (!used.length) lines.push("- 沒有（目前沒有程式在控制 GPIO）");
  for (const p of used) {
    const how = p.mode === "output" ? `輸出 ${p.pwm ? `PWM ${p.pwm[1]}%` : p.level ? "high" : "low"}`
      : p.mode === "spi" ? "SPI 使用中" : `輸入（${p.pull === "up" ? "上拉" : p.pull === "down" ? "下拉" : "不拉"}），讀到 ${p.level}`;
    lines.push(`- GPIO${p.gpio}：${how}`);
  }

  lines.push("", "## 杜邦線用量", ...inventoryReport(wireUsage(circuit), inventory).lines);

  const conflicts = physicalConflicts(circuit);
  if (conflicts.length) lines.push("", "## 實物接不出來的地方", ...conflicts.map((x) => `- ${x.text}`));

  const s = simulateCircuit(circuit, basePins(circuit, live));
  const issues = formatIssues(s.issues, ["danger", "warn", "info"]);
  lines.push("", "## 目前實際狀態下的問題", ...(issues.length ? issues : ["- 沒有（要驗證需求，請用 check_circuit 帶入情境）"]));
  return lines.join("\n");
}

// ------------------------------------------------------------------
// 接線步驟（get_wiring_steps）：給人照著接到真的麵包板
// ------------------------------------------------------------------
const NOTCH = ["左", "上", "右", "下"];
const SEG_PIN1 = ["左下", "左上", "右上", "右下"];     // 七段顯示器第 1 腳所在的角（依 rotate）
const SEG_DP = ["右下", "左下", "左上", "右上"];       // 小數點所在的角

function partStep(p) {
  const at = (i) => (p.pins[i] ? pointName(p.pins[i]) : "（沒插在孔上）");
  switch (p.type) {
    case "resistor":
      if (p.role === "jumper") return `${formatOhms(p.ohms)} 電阻（當跳線用，不是限流電阻）${p.id}：一腳插 ${at(0)}，另一腳插 ${at(1)}`;
      if (p.precision) return `${formatOhms(p.ohms)} 精密電阻（藍色、五環）${p.id}：一腳插 ${at(0)}，另一腳插 ${at(1)}（電阻不分方向）`;
      return `${formatOhms(p.ohms)} 電阻 ${p.id}：一腳插 ${at(0)}，另一腳插 ${at(1)}（電阻不分方向）`;
    case "sevenseg":
      return `七段顯示器 ${p.id}（5161AS 共陰極）：小數點在${SEG_DP[p.rot || 0]}、第 1 腳在${SEG_PIN1[p.rot || 0]}，跨過中間的溝槽。`
        + `第 1 腳（e）插 ${at(0)}、第 5 腳（dp）插 ${at(4)}、第 6 腳（b）插 ${at(5)}、第 10 腳（g）插 ${at(9)}`;
    case "ldr":
      return `光敏電阻 ${p.id}：一腳插 ${at(0)}，另一腳插 ${at(1)}（不分方向）`;
    case "hcsr04":
    case "pir":
    case "buzzer": {
      const note = p.type === "buzzer" ? `（${BUZZER_KINDS[p.kind] || BUZZER_KINDS.passive}、低電位觸發）` : "";
      return `${TYPE_NAMES[p.type]} ${p.id}${note}：${p.pins.map((pt, i) => `${legName(p, i)} 插 ${at(i)}`).join("、")}（對照模組上印的腳位名稱）`;
    }
    case "dht11":
      return `DHT11 溫溼度感測器 ${p.id}（Grove 線）：黃線 SIG 插 ${at(0)}、白線 NC 插 ${at(1)}（不用接）、紅線 VCC 插 ${at(2)}、黑線 GND 插 ${at(3)}`;
    case "led":
      return `${colorName(p.color)}色 LED ${p.id}：長腳（＋）插 ${at(0)}，短腳（−）插 ${at(1)}`;
    case "rgbled":
      return `RGB LED ${p.id}（${p.common === "anode" ? "共陽極" : "共陰極"}）：紅（R）插 ${at(0)}、共同腳（最長的腳）插 ${at(1)}、綠（G）插 ${at(2)}、藍（B）插 ${at(3)}`;
    case "button": {
      const rows = p.pins.filter(Boolean).map((pt) => POINTS.get(pt).row);
      const straddle = rows.some((r) => "abcde".includes(r)) && rows.some((r) => "fghij".includes(r));
      return `按鈕 ${p.id}：四支腳插 ${[0, 2, 1, 3].map(at).join("、")}${straddle ? "，跨過中間的溝槽" : ""}`;
    }
    case "pot":
      return `${formatOhms(p.ohms || 10000)} 可變電阻 ${p.id}：腳 1 插 ${at(0)}、中間腳（滑動端）插 ${at(1)}、腳 3 插 ${at(2)}`;
    case "mcp3008":
      return `MCP3008 ${p.id}：缺口（半圓形凹口）朝${NOTCH[p.rot || 0]}，跨過中間的溝槽。`
        + `第 1 腳（${MCP3008_PINS[0]}）插 ${at(0)}、第 8 腳（${MCP3008_PINS[7]}）插 ${at(7)}、`
        + `第 9 腳（${MCP3008_PINS[8]}）插 ${at(8)}、第 16 腳（${MCP3008_PINS[15]}）插 ${at(15)}`;
    default:
      return `${partLabel(p)}：${p.pins.map((pt, i) => `${legName(p, i)} ${at(i)}`).join("、")}`;
  }
}

function wireStep(w) {
  const kind = WIRE_KINDS[wireKind(w.a, w.b)];
  const [from, to] = isHeader(w.b) && !isHeader(w.a) ? [w.b, w.a] : [w.a, w.b];
  return `${kind}（${wireColorName(w.color)}）：${pointText(from)} → ${pointText(to)}`;
}

function wireGroup(w) {
  const header = [w.a, w.b].filter(isHeader).map((id) => HEADER[POINTS.get(id).phys]);
  if (header.some((n) => typeof n === "string")) return 0;     // GND、3V3、5V
  if (header.length) return 1;                                   // GPIO 訊號線
  return 2;                                                      // 麵包板上
}

// 接線的順序（接線步驟、教學模式沒指定步驟時都用這個）：元件由左到右 → GND 和電源 → GPIO 訊號線 → 麵包板上的連線
export function wiringOrder(circuit) {
  const c = withPins(circuit);
  const parts = [...c.parts].sort((a, b) => Math.min(...a.pins.map(pointCol)) - Math.min(...b.pins.map(pointCol)));
  const wires = [...c.wires].sort((a, b) => wireGroup(a) - wireGroup(b)
    || Math.min(pointCol(a.a), pointCol(a.b), 99) - Math.min(pointCol(b.a), pointCol(b.b), 99));
  return { parts, wires };
}

export function wiringSteps(circuit, live, inventory) {
  const c = withPins(circuit);
  const lines = ["# 接線步驟", "",
    "擺法：Pi 放在麵包板下方，40 pin 排針靠近麵包板（跟虛擬麵包板的畫面一樣）。孔的位置都用麵包板上印的字母和數字。", ""];

  const problems = [];
  const conflicts = physicalConflicts(circuit);
  problems.push(...conflicts.map((x) => `- ${x.text}`));
  const s = simulateCircuit(circuit, basePins(circuit, live));
  problems.push(...formatIssues(s.issues, ["danger"]));
  if (c.parts.some((p) => p.pins.some((pt) => !pt))) problems.push("- 有元件的腳沒插在孔上。");
  if (problems.length) lines.push("⚠ 電路還有問題，先在虛擬麵包板上修好再照著接：", ...problems, "");

  // 材料
  const counts = new Map();
  for (const p of c.parts) {
    const key = p.role === "jumper" ? `${formatOhms(p.ohms)} 電阻（當跳線用）`
      : p.type === "resistor" ? `${formatOhms(p.ohms)} ${p.precision ? "精密電阻" : "電阻"}`
      : p.type === "led" ? `${colorName(p.color)}色 LED`
      : p.type === "rgbled" ? `RGB LED（${p.common === "anode" ? "共陽極" : "共陰極"}）`
      : p.type === "pot" ? `${formatOhms(p.ohms || 10000)} 可變電阻`
      : p.type === "sevenseg" ? "七段顯示器 5161AS（共陰極）"
      : p.type === "buzzer" ? `蜂鳴器模組（${BUZZER_KINDS[p.kind] || BUZZER_KINDS.passive}）`
      : p.type === "dht11" ? "DHT11 溫溼度感測器（Grove）"
      : TYPE_NAMES[p.type] || p.type;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  lines.push("## 材料");
  for (const [k, n] of counts) lines.push(`- ${k} × ${n}`);
  lines.push(...inventoryReport(wireUsage(circuit), inventory).lines, "");

  // 步驟
  let step = 0;
  const { parts, wires: sorted } = wiringOrder(circuit);
  if (parts.length) {
    lines.push("## 一、插元件（由左到右）");
    for (const p of parts) lines.push(`${++step}. ${partStep(p)}`);
    lines.push("");
  }
  const titles = ["## 二、接 GND 和電源", "## 三、接 GPIO 訊號線", "## 四、麵包板上的連線"];
  for (let g = 0; g < 3; g++) {
    const ws = sorted.filter((w) => wireGroup(w) === g);
    if (!ws.length) continue;
    lines.push(titles[g]);
    for (const w of ws) lines.push(`${++step}. ${wireStep(w)}`);
    lines.push("");
  }
  if (!step) lines.push("（板子上還沒有東西）");
  return lines.join("\n").trimEnd();
}

// ------------------------------------------------------------------
// 板子規則（get_board_info）
// ------------------------------------------------------------------
function example(type, at, extra = {}) {
  const atId = `bb:${at[0]}${Number(at.slice(1)) - 1}`;
  const p = { type, ...originFor(type, atId, 0), rot: 0, ...extra };
  return pinsToPoints(p).map((pt, i) => `${legName(p, i)} ${pointName(pt)}`).join("、");
}

export function boardInfo(inventory) {
  const header = [];
  for (let phys = 1; phys <= 40; phys += 2) {
    header.push(`pin${phys} ${headerLabel(phys)} ｜ pin${phys + 1} ${headerLabel(phys + 1)}`);
  }
  const inv = inventory
    ? Object.entries(WIRE_KINDS).map(([k, n]) => `${n} ${inventory[k] ?? 0} 條`).join("、")
    : "還沒設定。開始設計前，先問使用者公對公、公對母、母對母各有幾條，再呼叫 set_wire_inventory。";

  return `# 虛擬麵包板規則

## 版面（跟實物一樣）
- 上面是標準 63 行麵包板，下面是 Raspberry Pi 4，40 pin 排針朝向麵包板。使用者會照這個擺法接到真的麵包板。
- 主區域：列 a～j、行 1～63（麵包板上印的數字）。同一行的 a～e 五個孔相通，f～j 五個孔相通。e 和 f 中間是溝槽，不相通。
- 電源軌：${Object.values(RAIL_NAMES).join("、")}，每條整條相通。每 5 個孔空一格，第 6、12、18……行的位置沒有孔。
- 一個孔只能插一支元件腳或一個杜邦線頭；一支排針只能套一個杜邦線母頭；電阻、可變電阻本體蓋住的孔（兩腳中間）不能再插東西。
- 杜邦線的種類由兩端決定：排針↔麵包板＝公對母、麵包板↔麵包板＝公對公、排針↔排針＝母對母。

## 位置寫法（工具的輸入和輸出都用這種寫法）
- 麵包板的孔：a10
- 電源軌：top+:10、top-:10、bot+:10、bot-:10（靠近第 10 行的那個孔）
- Pi 排針：pin11（實體腳位）或 GPIO17。GND、3V3、5V 有好幾支，要寫 pin 號碼（GND：${powerPins("GND").map((n) => `pin${n}`).join("、")}；3V3：pin1、pin17）。

## 排針（實體腳位）
${header.join("\n")}

## 元件（at＝第 1 腳插的孔；rotate＝0、90、180、270，順時針）
材料包只有這些（使用者手上就是這些，不用問）：
- resistor（電阻）：ohms ${RESISTOR_VALUES.join("、")}。不分方向。例：at b3 → ${example("resistor", "b3")}
  - 精密電阻（藍色、誤差 1%）：加 precision: true，ohms ${PRECISION_VALUES.join("、")}。HC-SR04 的分壓用 1000 和 2000。
- led（LED）：color ${KIT_LED_COLORS.join("、")}。第 1 腳是長腳（＋）。例：at e7 → ${example("led", "e7")}
- rgbled（RGB LED）：common cathode（共陰極，預設）或 anode。例：at f20 → ${example("rgbled", "f20")}
- button（按鈕）：要跨過中間溝槽，at 放在 e 列。第 1、2 腳永遠相通，第 3、4 腳永遠相通，按下時兩組相通。例：at e40 → ${example("button", "e40")}
- pot（可變電阻）：ohms ${POT_VALUES.join("、")}，pos 0～1（旋鈕位置）。例：at e45 → ${example("pot", "e45")}
- mcp3008（MCP3008）：rotate 0 時缺口朝左，要跨過中間溝槽，at 放在 f 列。例：at f31 → ${example("mcp3008", "f31")}
- sevenseg（七段顯示器 5161AS，共陰極）：at＝第 1 腳（e 段，左下角）。兩排腳要跨過中間溝槽：at 放在 f 列時，上排在 b 列；兩排中間的孔被本體蓋住。上排左到右 g、f、COM、a、b；下排左到右 e、d、COM、c、dp。COM 接 GND，每一段各串一個電阻接 GPIO。例：at f10 → ${example("sevenseg", "f10")}
- ldr（光敏電阻）：不分方向，light 0～1（0＝全暗約 1MΩ，越亮電阻越小）。要量光線：和一個固定電阻分壓，中間接 MCP3008 的 CH 腳。例：at e20 → ${example("ldr", "e20")}
- hcsr04（HC-SR04 超音波感測器）：4 支腳一排，第 1 腳起依序 Gnd、Echo、Trig、Vcc。distance＝前方物體的距離（cm，${SONAR_MIN_CM}～${SONAR_MAX_CM + 50}，超過 ${SONAR_MAX_CM}＝沒有東西）。Vcc 一定接 5V；Echo 輸出 5V，一定要用精密電阻分壓：Echo → 1kΩ → GPIO、GPIO → 2kΩ → GND。例：at a30 → ${example("hcsr04", "a30")}
- pir（HC-SR501 人體感測器）：3 支腳一排，依序 VCC、OUT、GND。VCC 接 5V；OUT 輸出 3.3V，直接接 GPIO（程式用 MotionSensor）。例：at a44 → ${example("pir", "a44")}
- buzzer（蜂鳴器模組，低電位觸發）：3 支腳一排，依序 VCC、I/O、GND。kind passive（無源，預設，要用 PWM 才會響）或 active（有源）。VCC 接 3.3V（接 5V 時 GPIO 關不掉，會一直響）。例：at j50 → ${example("buzzer", "j50")}
- dht11（DHT11 溫溼度感測器，Grove）：4 條線依序 SIG（黃）、NC（白，不用接）、VCC（紅）、GND（黑）。temp ${DHT_RANGE.temp.join("～")}°C、hum ${DHT_RANGE.hum.join("～")}%。VCC 接 3.3V（模組上的上拉電阻接到 VCC，接 5V 會讓 GPIO 變成 5V）。例：at j56 → ${example("dht11", "j56")}
- 模組（hcsr04、pir、buzzer、dht11）在網頁上畫在腳的上方，建議插在 a 列或 j 列靠邊的位置；電源和訊號用杜邦線從同一行的其他孔接出去。

## 選腳規則
- MCP3008 一定接 SPI0：CLK→pin23（GPIO11）、DOUT→pin21（GPIO9 MISO）、DIN→pin19（GPIO10 MOSI）、CS/SHDN→pin24（GPIO8 CE0）；VDD、VREF→3V3；AGND、DGND→GND。
- LED、按鈕用一般 GPIO。避開 GPIO0、1（ID EEPROM）和 GPIO14、15（序列埠，課堂的七段顯示器除外）；GPIO2、3 有內建 1.8kΩ 上拉，盡量不用；用了 MCP3008 時，GPIO7～11 不要接別的東西。
- LED 一定要串電阻（課堂用 1kΩ）。
- 課堂慣例（需求沒指定時照這個）：LED 紅 GPIO17（pin11）、綠 GPIO27（pin13）、黃 GPIO22（pin15），各串 1kΩ；按鈕 A／B／C＝GPIO5／6／13（pin29／31／33）→ 1kΩ → 按鈕 → GND；MCP3008 的 CS 接 CE0（pin24）；可變電阻的中間腳接 CH0。
- 課堂慣例（模組）：DHT11 的 SIG 接 GPIO4（pin7）、VCC 接 3.3V，程式用 adafruit_dht.DHT11(board.D4)；蜂鳴器的 I/O 接 GPIO18（pin12）、VCC 接 3.3V，程式用 PWMOutputDevice(18, active_high=False, initial_value=0, frequency=2000)；HC-SR04 的 Trig 接 GPIO24（pin18）、Echo 經 1kΩ／2kΩ 分壓接 GPIO25（pin22）、Vcc 接 5V。
- 課堂慣例（七段顯示器）：十位數 a～g 接 GPIO5、6、7、12、13、14、15，個位數 a～g 接 GPIO16、18、19、20、21、23、26（程式用 LEDCharDisplay，參數依 a、b、c、d、e、f、g 的順序），COM 接 GND，每一段串一個電阻。

## 排版規則（照課堂範例，讓人好照著接）
- GND 只從 Pi 拉一條到上方 − 軌（例如 pin6 → top-:2）；要用 3V3 時，也只拉一條到上方 + 軌（pin1 → top+:1）。其他元件就近接電源軌。
- LED 通道（佔 6 行，第 c 行開始）：電阻 at b(c)；LED at e(c+4)（長腳和電阻第 2 腳同一行）；GPIO 線接 a(c)；a(c+5) 用公對公接到 top-（LED 短腳接 GND）。通道之間空 2 行，例如 c＝3、11、19。
- 按鈕通道：電阻 at c(c)（第 2 腳在 c(c+4)）；按鈕 at e(c+4)；GPIO 線接 a(c)；按鈕另一邊 j(c+6) 用公對公接到 bot-。下方 − 軌用一條公對公從上方 − 軌接過來（例如 top-:62 → bot-:62），不要再從 Pi 拉一條公對母。
- 由左到右擺，元件不要重疊。MCP3008 和可變電阻放右半邊。

## 線不夠時的處理順序
1. 先靠排版省線：元件的腳插在同一行；GND、3V3 各只從 Pi 拉一條到電源軌。
2. 公對母不夠：母對母一端套在排針上，另一端插一條公對公，就等於一條公對母。
3. 公對公不夠：用 ${formatOhms(JUMPER_OHMS)} 電阻當跳線（place 時加 role: "jumper"，固定跨 4 個孔）。只能用在 LED 的串聯路徑、按鈕到 GPIO 輸入腳；不能用在 GND／3V3 共用的路徑、MCP3008 的 VDD／VREF／AGND／DGND、可變電阻的兩端。接完用 check_circuit 確認影響。
4. 還是不夠：告訴使用者最少要幾條什麼線，不要硬接。

## 工作流程
1. 杜邦線庫存沒設定時，先問使用者，再呼叫 set_wire_inventory。
2. 板子上已經有電路時（get_circuit），先問使用者要保留還是清空。
3. 用 edit_circuit 一次送多個動作接好。
4. 用 check_circuit 帶入需求的每一種情境（例如按鈕按下和沒按、LED 該亮時 GPIO 輸出 high、人體感測器有人和沒人、不同的距離或光線），確認沒有「危險」和「警告」，結果也符合需求。
5. 用 get_wiring_steps 產生接線步驟給使用者。也告訴使用者程式要用哪幾支 GPIO。

## 教學模式（使用者想自己接、想學、要一步一步帶的時候）
1. 照上面的工作流程 1～4 接好答案電路，並用 check_circuit 驗證。
2. 呼叫 start_lesson：steps 依教學的順序排，每個元件和線剛好一步。建議先把 GND、電源從 Pi 接到電源軌，再一組一組接（例如電阻 → LED → GPIO 線 → GND 線）。每一步寫一兩句 note，說明為什麼這樣接。
3. 開始後麵包板會清空，網頁只顯示目前這一步（閃爍）。一次只跟學生講一步。
4. 學生說接好了：呼叫 get_lesson。在虛擬麵包板上接對了會自動到下一步；在真的麵包板上接的，請學生按網頁上的「我在真的麵包板接好了」，或由你呼叫 confirm_step。
5. 學生接錯：先給 get_lesson 裡的「提示」，學生要答案再給「答案」。
6. 全部接好後，請學生執行程式測試，再呼叫 end_lesson。

## 目前的杜邦線庫存
${inv}`;
}

