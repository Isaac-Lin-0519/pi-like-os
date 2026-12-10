// ==================================================================
// 電路的編輯與檢查（純函式，不連網路）
//
// 電路的格式跟網頁存檔（app.js 的 serialize()）一樣：
//   { version: 2, parts: [{ id, type, x, y, rot, color?, ohms?, pos?, common?, role?,
//                           precision?, light?, distance?, temp?, hum?, kind? }],
//     wires: [{ id, a, b, color }] }
// 元件用座標存位置；這裡把「第 1 腳插在哪個孔」換算成座標，幾何都用 board.js 的。
// ==================================================================

import {
  LAYOUT_V1_OFFSET, P, PART_TYPES, POINTS, POT_VALUES, PRECISION_VALUES, RESISTOR_VALUES, WIRE_COLORS,
  pinLabel, pinPositions, pinsToPoints, pointAt, rotate,
} from "../sim/static/board.js";
import { DHT_RANGE, HEADER, SONAR_MAX_CM, SONAR_MIN_CM, colorName, formatOhms } from "../sim/static/circuit.js";
import { isHeader, isRail, parsePoint, pointName } from "./labels.mjs";

export const CIRCUIT_VERSION = 2;
// 材料包裡有的 LED 顏色（跟網頁的工具箱一樣）
export const KIT_LED_COLORS = ["red", "green", "yellow", "blue"];
// 當跳線用的電阻：用材料包裡最小的
export const JUMPER_OHMS = Math.min(...RESISTOR_VALUES);

const ROTATIONS = { 0: 0, 90: 1, 180: 2, 270: 3 };
const ID_PREFIX = {
  resistor: "r", led: "led", rgbled: "rgb", button: "btn", pot: "pot", mcp3008: "adc",
  sevenseg: "seg", ldr: "ldr", hcsr04: "us", pir: "pir", buzzer: "bz", dht11: "dht",
};
export const TYPE_NAMES = {
  resistor: "電阻", led: "LED", rgbled: "RGB LED", button: "按鈕", pot: "可變電阻", mcp3008: "MCP3008",
  sevenseg: "七段顯示器", ldr: "光敏電阻", hcsr04: "HC-SR04 超音波感測器", pir: "HC-SR501 人體感測器",
  buzzer: "蜂鳴器模組", dht11: "DHT11 溫溼度感測器",
};
const PART_FIELDS = ["id", "type", "x", "y", "rot", "color", "ohms", "pos", "common", "role",
  "precision", "light", "distance", "temp", "hum", "kind"];
export const BUZZER_KINDS = { passive: "無源", active: "有源" };

// 元件本體蓋住的孔（以孔距為單位、相對於元件原點、未旋轉）：實物上這些孔插不進別的東西
const BODY_COVER = {
  resistor: [[1, 0], [2, 0], [3, 0]],   // 電阻平躺在兩腳之間
  pot: [[1, 0], [3, 0]],
  button: [[1, 0], [1, 3]],             // 按鈕中間那一行的 e、f
  // 七段顯示器：兩排腳中間（顯示器本體平貼在麵包板上）
  sevenseg: [0, 1, 2, 3, 4].flatMap((dx) => [1, 2, 3, 4, 5].map((dy) => [dx, dy])),
};

export const WIRE_KINDS = { male_male: "公對公", male_female: "公對母", female_female: "母對母" };
// 自動選線色：GND 黑、電源紅，其他輪流
const SIGNAL_COLORS = ["yellow", "green", "blue", "orange", "white", "purple"];

// ------------------------------------------------------------------
// 基本工具
// ------------------------------------------------------------------

export function emptyCircuit() {
  return { version: CIRCUIT_VERSION, parts: [], wires: [] };
}

// 整理成跟網頁存檔一樣的格式（未知的元件、不存在的點都拿掉，跟 app.js 的 load() 一樣）
export function normalize(data) {
  const old = (data?.version ?? 1) < 2;
  const parts = (data?.parts || []).filter((p) => PART_TYPES[p?.type]).map((p) => {
    const out = {};
    for (const k of PART_FIELDS) if (p[k] !== undefined && p[k] !== null) out[k] = p[k];
    if (old) { out.x += LAYOUT_V1_OFFSET.x; out.y += LAYOUT_V1_OFFSET.y; }
    out.rot = out.rot || 0;
    return out;
  });
  const wires = (data?.wires || []).filter((w) => POINTS.has(w?.a) && POINTS.has(w?.b))
    .map(({ id, a, b, color }) => (color ? { id, a, b, color } : { id, a, b }));
  return { version: CIRCUIT_VERSION, parts, wires };
}

// 比較兩份電路是不是一樣（欄位順序不同也算一樣）
export function sameCircuit(a, b) {
  const canon = (c) => JSON.stringify(normalize(c), (k, v) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : v);
  return canon(a) === canon(b);
}

// 給求解器用：每個元件加上 pins（各腳插在哪個孔）
export function withPins(circuit) {
  return {
    parts: circuit.parts.map((p) => ({ ...p, pins: pinsToPoints(p) })),
    wires: circuit.wires.map((w) => ({ ...w })),
  };
}

export function partLabel(p) {
  if (p.role === "jumper") return `${p.id}（${formatOhms(p.ohms)} 當跳線用）`;
  const name = TYPE_NAMES[p.type] || p.type;
  if (p.type === "resistor") return `${p.id}（${p.precision ? "精密電阻" : name} ${formatOhms(p.ohms)}）`;
  if (p.type === "buzzer") return `${p.id}（${name}，${BUZZER_KINDS[p.kind] || BUZZER_KINDS.passive}）`;
  if (p.type === "led") return `${p.id}（${colorName(p.color)} LED）`;
  if (p.type === "rgbled") return `${p.id}（RGB LED ${p.common === "anode" ? "共陽極" : "共陰極"}）`;
  if (p.type === "pot") return `${p.id}（${name} ${formatOhms(p.ohms || 10000)}）`;
  return `${p.id}（${name}）`;
}

export function legName(p, i) {
  return pinLabel(p.type, i);
}

// 線的種類：Pi 的排針是公的（針），麵包板的孔是母的（洞）
export function wireKind(a, b) {
  const ha = isHeader(a), hb = isHeader(b);
  if (ha && hb) return "female_female";
  return ha || hb ? "male_female" : "male_male";
}

// 元件本體蓋住的孔
export function coverPoints(p) {
  return (BODY_COVER[p.type] || []).map(([dx, dy]) => {
    const [rx, ry] = rotate(dx, dy, p.rot || 0);
    return pointAt(p.x + rx * P, p.y + ry * P, ["hole", "rail"]);
  }).filter(Boolean);
}

// 第 1 腳插在 atId 時，元件的座標
export function originFor(type, atId, rot) {
  const target = POINTS.get(atId);
  const [first] = pinPositions({ type, x: 0, y: 0, rot });
  return { x: target.x - first.x, y: target.y - first.y };
}

function nextId(prefix, used) {
  for (let n = 1; ; n++) if (!used.has(`${prefix}${n}`)) return `${prefix}${n}`;
}

function autoWireColor(a, b, circuit) {
  const header = [a, b].filter(isHeader).map((id) => HEADER[POINTS.get(id).phys]);
  const rails = [a, b].filter(isRail).map((id) => POINTS.get(id).rail);
  if (header.includes("GND") || rails.some((r) => r.endsWith("-"))) return "black";
  if (header.includes("3V3") || header.includes("5V") || rails.some((r) => r.endsWith("+"))) return "red";
  const signal = circuit.wires.filter((w) => w.color !== "black" && w.color !== "red").length;
  return SIGNAL_COLORS[signal % SIGNAL_COLORS.length];
}

// ------------------------------------------------------------------
// 還原：記住 AI 每次改動前後的電路。網頁上改過電路，就不直接還原（免得蓋掉網頁上的修改）
// ------------------------------------------------------------------
export class EditHistory {
  constructor(limit = 20) {
    this.limit = limit;
    this.steps = [];
  }

  get size() { return this.steps.length; }

  push(before, after) {
    this.steps.push({ before: normalize(before), after: normalize(after) });
    if (this.steps.length > this.limit) this.steps.shift();
  }

  canUndo(current) {
    const top = this.steps.at(-1);
    if (!top) return { ok: false, reason: "沒有可以還原的步驟（只能還原這次對話裡 AI 用 edit_circuit／clear_circuit 做的改動）。" };
    if (!sameCircuit(current, top.after)) {
      return { ok: false, changed: true, reason: "AI 上次改完以後，電路在網頁上又被改過。直接還原會蓋掉網頁上的修改。" };
    }
    return { ok: true };
  }

  pop() {
    return this.steps.pop()?.before ?? null;
  }
}

// ------------------------------------------------------------------
// 實物接不出來的情況：一個孔插兩個東西、插在元件本體蓋住的孔
// ------------------------------------------------------------------
export function physicalConflicts(circuit) {
  const c = withPins(circuit);
  const occupied = new Map();   // 點 → [{ id, text }]
  const add = (pt, who) => {
    if (!pt) return;
    if (!occupied.has(pt)) occupied.set(pt, []);
    occupied.get(pt).push(who);
  };
  for (const p of c.parts) p.pins.forEach((pt, i) => add(pt, { id: p.id, text: `${p.id} 的${legName(p, i)}` }));
  for (const w of c.wires) {
    add(w.a, { id: w.id, text: `線 ${w.id}` });
    add(w.b, { id: w.id, text: `線 ${w.id}` });
  }

  const conflicts = [];
  for (const [pt, list] of occupied) {
    if (list.length < 2) continue;
    const why = isHeader(pt) ? "一支排針只能套一個杜邦線母頭" : "一個孔只能插一支腳或一個線頭";
    conflicts.push({
      point: pt, ids: [...new Set(list.map((x) => x.id))],
      text: `${pointName(pt)} 同時插了 ${list.map((x) => x.text).join("、")}（${why}）。`,
    });
  }
  for (const p of c.parts) {
    for (const pt of coverPoints(p)) {
      const list = occupied.get(pt);
      if (!list) continue;
      conflicts.push({
        point: pt, ids: [p.id, ...list.map((x) => x.id)],
        text: `${pointName(pt)} 被 ${partLabel(p)} 的本體蓋住，插不進 ${list.map((x) => x.text).join("、")}。`,
      });
    }
  }
  return conflicts;
}

// ------------------------------------------------------------------
// 一次套用多個動作：全部檢查通過才回傳新的電路
//   ops: [{ op: "place"|"wire"|"move"|"remove", ... }]
// 回傳 { ok, errors, circuit, placed, wired, removed, warnings }
// ------------------------------------------------------------------
export function applyOps(circuit, ops) {
  const next = normalize(circuit);
  const errors = [];
  const placed = [], moved = [], wired = [], removed = [];
  const usedIds = () => new Set([...next.parts.map((p) => p.id), ...next.wires.map((w) => w.id)]);

  const checkNewId = (id, prefix) => {
    if (id === undefined || id === null || id === "") return { id: nextId(prefix, usedIds()) };
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,32}$/.test(id)) return { error: `id「${id}」只能用英文字母、數字、_、-（最多 32 個字）。` };
    if (usedIds().has(id)) return { error: `id「${id}」已經有人用了。換一個，或不給 id 讓系統自動取。` };
    return { id };
  };
  const checkRot = (deg) => {
    const rot = ROTATIONS[deg ?? 0];
    return rot === undefined ? { error: `rotate 只能是 0、90、180、270（順時針）。` } : { rot };
  };
  const checkHole = (text, what) => {
    const r = parsePoint(text);
    if (r.error) return r;
    if (isHeader(r.id)) return { error: `${what}要插在麵包板上，不能插在 Pi 的排針（${text}）。` };
    return r;
  };
  const offBoard = (p) => {
    const pins = pinsToPoints(p);
    const bad = pins.map((pt, i) => (pt ? null : legName(p, i))).filter(Boolean);
    return bad.length ? `${bad.join("、")}落在沒有孔的地方（超出麵包板、電源軌的空格或中間溝槽）。請換位置或方向。` : null;
  };

  (Array.isArray(ops) ? ops : []).forEach((op, index) => {
    const fail = (msg) => errors.push(`第 ${index + 1} 個動作（${op?.op ?? "?"}）：${msg}`);
    if (!op || typeof op !== "object") return fail("格式不對。");

    if (op.op === "place") {
      const type = op.type;
      if (!PART_TYPES[type]) return fail(`沒有「${type}」這種元件。可用：${Object.keys(PART_TYPES).join("、")}。`);
      const idr = checkNewId(op.id, ID_PREFIX[type]);
      if (idr.error) return fail(idr.error);
      const at = checkHole(op.at, "元件");
      if (at.error) return fail(at.error);
      const rr = checkRot(op.rotate);
      if (rr.error) return fail(rr.error);

      const part = { id: idr.id, type, ...originFor(type, at.id, rr.rot), rot: rr.rot };
      if (op.role !== undefined && op.role !== null) {
        if (op.role !== "jumper" || type !== "resistor") return fail(`role 只能用在電阻，而且只能是 "jumper"（當跳線用）。`);
        const ohms = op.ohms ?? JUMPER_OHMS;
        if (ohms !== JUMPER_OHMS) return fail(`當跳線用的電阻要用最小的 ${formatOhms(JUMPER_OHMS)}，阻值越小影響越小。`);
        part.ohms = ohms;
        part.role = "jumper";
      } else if (type === "resistor" && op.precision === true) {
        if (!PRECISION_VALUES.includes(op.ohms)) return fail(`精密電阻的 ohms 要是材料包裡有的：${PRECISION_VALUES.join("、")}。`);
        part.ohms = op.ohms;
        part.precision = true;
      } else if (type === "resistor") {
        if (!RESISTOR_VALUES.includes(op.ohms)) {
          const hint = PRECISION_VALUES.includes(op.ohms) ? `（${formatOhms(op.ohms)} 只有精密電阻，要加 precision: true）` : "";
          return fail(`電阻的 ohms 要是材料包裡有的：${RESISTOR_VALUES.join("、")}${hint}。`);
        }
        part.ohms = op.ohms;
      }
      if (op.precision !== undefined && op.precision !== null && (type !== "resistor" || typeof op.precision !== "boolean")) {
        return fail(`precision 只能用在電阻（true＝精密電阻）。`);
      }
      if (type === "led") {
        if (!KIT_LED_COLORS.includes(op.color)) return fail(`LED 的 color 要是材料包裡有的：${KIT_LED_COLORS.join("、")}。`);
        part.color = op.color;
      }
      if (type === "rgbled") {
        const common = op.common ?? "cathode";
        if (!["cathode", "anode"].includes(common)) return fail(`RGB LED 的 common 只能是 cathode（共陰極）或 anode（共陽極）。`);
        part.common = common;
      }
      if (type === "pot") {
        const ohms = op.ohms ?? 10000;
        if (!POT_VALUES.includes(ohms)) return fail(`可變電阻的 ohms 只能是 ${POT_VALUES.join("、")}。`);
        const pos = op.pos ?? 0.5;
        if (typeof pos !== "number" || pos < 0 || pos > 1) return fail(`pos（旋鈕位置）要在 0～1 之間。`);
        part.ohms = ohms;
        part.pos = pos;
      }
      const range = (key, lo, hi, def, label) => {
        const v = op[key] ?? def;
        if (typeof v !== "number" || !(v >= lo && v <= hi)) return `${label}要在 ${lo}～${hi} 之間。`;
        part[key] = v;
        return null;
      };
      const err = type === "ldr" ? range("light", 0, 1, 0.5, "light（光線，0＝全暗、1＝很亮）")
        : type === "hcsr04" ? range("distance", SONAR_MIN_CM, SONAR_MAX_CM + 50, 100, "distance（前方物體的距離，cm；超過 400＝沒有東西）")
        : type === "dht11" ? range("temp", ...DHT_RANGE.temp, 25, "temp（溫度 °C）") || range("hum", ...DHT_RANGE.hum, 60, "hum（濕度 %）")
        : null;
      if (err) return fail(err);
      if (type === "buzzer") {
        const kind = op.kind ?? "passive";
        if (!BUZZER_KINDS[kind]) return fail(`蜂鳴器的 kind 只能是 passive（無源，要用 PWM）或 active（有源）。`);
        part.kind = kind;
      }
      const bad = offBoard(part);
      if (bad) return fail(`${partLabel(part)} 的${bad}`);
      next.parts.push(part);
      placed.push(part.id);
      return;
    }

    if (op.op === "wire") {
      const idr = checkNewId(op.id, "w");
      if (idr.error) return fail(idr.error);
      const a = parsePoint(op.from), b = parsePoint(op.to);
      if (a.error) return fail(`from：${a.error}`);
      if (b.error) return fail(`to：${b.error}`);
      if (a.id === b.id) return fail(`線的兩端是同一個位置（${op.from}）。`);
      if (op.color !== undefined && op.color !== null && !WIRE_COLORS[op.color]) {
        return fail(`線色只能是：${Object.keys(WIRE_COLORS).join("、")}。`);
      }
      const wire = { id: idr.id, a: a.id, b: b.id, color: op.color || autoWireColor(a.id, b.id, next) };
      next.wires.push(wire);
      wired.push(wire.id);
      return;
    }

    if (op.op === "move") {
      const part = next.parts.find((p) => p.id === op.id);
      if (!part) return fail(`找不到元件「${op.id}」。（線不能移動，請 remove 後重新 wire。）`);
      if ((op.at === undefined || op.at === null) && (op.rotate === undefined || op.rotate === null)) {
        return fail(`要給 at 或 rotate。`);
      }
      const rr = checkRot(op.rotate ?? [0, 90, 180, 270][part.rot || 0]);
      if (rr.error) return fail(rr.error);
      let atId;
      if (op.at !== undefined && op.at !== null) {
        const at = checkHole(op.at, "元件");
        if (at.error) return fail(at.error);
        atId = at.id;
      } else {
        atId = pinsToPoints(part)[0];
        if (!atId) return fail(`${part.id} 的第 1 腳現在沒插在孔上，請給 at。`);
      }
      const moved1 = { ...part, ...originFor(part.type, atId, rr.rot), rot: rr.rot };
      const bad = offBoard(moved1);
      if (bad) return fail(`${partLabel(part)} 的${bad}`);
      Object.assign(part, moved1);
      moved.push(part.id);
      return;
    }

    if (op.op === "remove") {
      const pi = next.parts.findIndex((p) => p.id === op.id);
      const wi = next.wires.findIndex((w) => w.id === op.id);
      if (pi >= 0) next.parts.splice(pi, 1);
      else if (wi >= 0) next.wires.splice(wi, 1);
      else return fail(`找不到「${op.id}」。`);
      removed.push(op.id);
      return;
    }

    fail(`op 只能是 place、wire、move、remove。`);
  });

  if (!Array.isArray(ops) || ops.length === 0) errors.push("ops 是空的。");

  // 實物檢查：跟這次改動有關的衝突就拒絕；原本就有的只提醒
  const touched = new Set([...placed, ...moved, ...wired]);
  const warnings = [];
  if (!errors.length) {
    for (const c of physicalConflicts(next)) {
      if (c.ids.some((id) => touched.has(id))) errors.push(`實物接不出來：${c.text}`);
      else warnings.push(c.text);
    }
  }
  if (errors.length) return { ok: false, errors, circuit: normalize(circuit) };
  return { ok: true, errors: [], circuit: next, placed, moved, wired, removed, warnings };
}
