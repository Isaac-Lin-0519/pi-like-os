// 接線 MCP 的測試（不需要 sim 伺服器）：node mcp/tests/model.test.mjs
import assert from "node:assert/strict";
import { POINTS, PART_TYPES, pinPositions, pinsToPoints } from "../../sim/static/board.js";
import { parsePoint, pointName, pointText } from "../labels.mjs";
import { EditHistory, applyOps, emptyCircuit, originFor, physicalConflicts, wireKind } from "../layout.mjs";
import { inventoryReport, scenarioReport, wireUsage, wiringSteps } from "../report.mjs";

const id = (text) => parsePoint(text).id;
const place = (circuit, ...ops) => {
  const r = applyOps(circuit, ops);
  assert.ok(r.ok, r.errors?.join("\n"));
  return r.circuit;
};

// 課堂的「三段旋鈕儀表」（app.js 的 EXAMPLES.meter，內部編號從 0 開始）
const METER = {
  parts: [
    ["r1", "resistor", "bb:b2"], ["led1", "led", "bb:e6"], ["r2", "resistor", "bb:b10"], ["led2", "led", "bb:e14"],
    ["r3", "resistor", "bb:b18"], ["led3", "led", "bb:e22"], ["adc", "mcp3008", "bb:e30"], ["pot", "pot", "bb:e44"],
  ],
  wires: [
    ["hdr:1", "bb:top+:0"], ["hdr:6", "bb:top-:1"], ["hdr:11", "bb:a2"], ["bb:a7", "bb:top-:7"],
    ["hdr:13", "bb:a10"], ["bb:a15", "bb:top-:15"], ["hdr:15", "bb:a18"], ["bb:a23", "bb:top-:24"],
    ["bb:a30", "bb:top+:30"], ["bb:a31", "bb:top+:31"], ["bb:a32", "bb:top-:32"], ["bb:a33", "hdr:23"],
    ["bb:a34", "hdr:21"], ["bb:a35", "hdr:19"], ["bb:a36", "hdr:24"], ["bb:a37", "bb:top-:37"],
    ["bb:a44", "bb:top-:44"], ["bb:a48", "bb:top+:48"], ["bb:a46", "bb:h30"],
  ],
};

// 同一個電路，用工具的寫法（板子上印的編號、at＝第 1 腳）
const METER_OPS = [
  { op: "place", id: "r1", type: "resistor", at: "b3", ohms: 1000 },
  { op: "place", id: "led1", type: "led", at: "e7", color: "red" },
  { op: "place", id: "r2", type: "resistor", at: "b11", ohms: 1000 },
  { op: "place", id: "led2", type: "led", at: "e15", color: "green" },
  { op: "place", id: "r3", type: "resistor", at: "b19", ohms: 1000 },
  { op: "place", id: "led3", type: "led", at: "e23", color: "yellow" },
  { op: "place", id: "adc", type: "mcp3008", at: "f31" },
  { op: "place", id: "pot", type: "pot", at: "e45", ohms: 10000 },
  ...[
    ["pin1", "top+:1"], ["pin6", "top-:2"], ["GPIO17", "a3"], ["a8", "top-:8"],
    ["GPIO27", "a11"], ["a16", "top-:16"], ["GPIO22", "a19"], ["a24", "top-:25"],
    ["a31", "top+:31"], ["a32", "top+:32"], ["a33", "top-:33"], ["a34", "pin23"],
    ["a35", "pin21"], ["a36", "pin19"], ["a37", "pin24"], ["a38", "top-:38"],
    ["a45", "top-:45"], ["a49", "top+:49"], ["a47", "h31"],
  ].map(([from, to]) => ({ op: "wire", from, to })),
];

// 「按按鈕切換 LED」：GPIO17 → 1kΩ → 紅 LED → GND；GPIO5 → 1kΩ → 按鈕 → GND
const BUTTON_LED_OPS = [
  { op: "wire", from: "pin6", to: "top-:2" },
  { op: "place", id: "r1", type: "resistor", at: "b3", ohms: 1000 },
  { op: "place", id: "led1", type: "led", at: "e7", color: "red" },
  { op: "wire", from: "GPIO17", to: "a3" },
  { op: "wire", from: "a8", to: "top-:8" },
  { op: "place", id: "r2", type: "resistor", at: "c37", ohms: 1000 },
  { op: "place", id: "btn", type: "button", at: "e41" },
  { op: "wire", from: "GPIO5", to: "a37" },
  { op: "wire", from: "j43", to: "bot-:43" },
  { op: "wire", from: "pin39", to: "bot-:2" },
];

const tests = {
  "位置寫法：板子上印的編號 ↔ 內部編號"() {
    assert.equal(id("a10"), "bb:a9");
    assert.equal(id("J63"), "bb:j62");
    assert.equal(id("top-:10"), "bb:top-:9");
    assert.equal(id("bot+ : 1"), "bb:bot+:0");
    assert.equal(id("top−:2"), "bb:top-:1");   // 全形減號也可以
    assert.equal(id("pin11"), "hdr:11");
    assert.equal(id("GPIO17"), "hdr:11");
    assert.equal(pointName("bb:a9"), "a10");
    assert.equal(pointName("bb:top-:9"), "top-:10");
    assert.equal(pointText("hdr:11"), "Pi 實體 11（GPIO17）");
    assert.equal(pointText("bb:top-:9"), "上方 − 軌（靠近第 10 行）");
  },

  "位置寫法：錯誤要說明怎麼改"() {
    assert.match(parsePoint("a64").error, /1～63/);
    assert.match(parsePoint("top+:6").error, /沒有孔.*top\+:5.*top\+:7/);
    assert.match(parsePoint("GND").error, /pin6/);
    assert.match(parsePoint("GPIO30").error, /GPIO0～27/);
    assert.match(parsePoint("k3").error, /看不懂/);
  },

  "每種元件、每個方向：第 1 腳都在 at"() {
    for (const type of Object.keys(PART_TYPES)) {
      for (let rot = 0; rot < 4; rot++) {
        const at = id("f30");
        const [first] = pinPositions({ type, ...originFor(type, at, rot), rot });
        const target = POINTS.get(at);
        assert.deepEqual([first.x, first.y], [target.x, target.y], `${type} rot ${rot}`);
      }
    }
  },

  "MCP3008：第 1 腳在 f 列、第 16 腳在 e 列同一行"() {
    const c = place(emptyCircuit(), { op: "place", id: "adc", type: "mcp3008", at: "f31" });
    const pins = pinsToPoints(c.parts[0]);
    assert.equal(pins[0], "bb:f30");
    assert.equal(pins[7], "bb:f37");
    assert.equal(pins[8], "bb:e37");
    assert.equal(pins[15], "bb:e30");
  },

  "重建課堂的三段旋鈕儀表：跟網頁範例插在一樣的孔"() {
    const c = place(emptyCircuit(), ...METER_OPS);
    for (const [pid, type, origin] of METER.parts) {
      const expected = pinsToPoints({ type, ...POINTS.get(origin), rot: 0 });
      const got = pinsToPoints(c.parts.find((p) => p.id === pid));
      assert.deepEqual(got, expected, pid);
    }
    const key = (a, b) => [a, b].sort().join("|");
    assert.deepEqual(c.wires.map((w) => key(w.a, w.b)).sort(), METER.wires.map(([a, b]) => key(a, b)).sort());
    assert.equal(physicalConflicts(c).length, 0);
  },

  "線的種類由兩端決定，顏色自動選"() {
    assert.equal(wireKind("hdr:11", "bb:a2"), "male_female");
    assert.equal(wireKind("bb:a7", "bb:top-:7"), "male_male");
    assert.equal(wireKind("hdr:1", "hdr:2"), "female_female");
    const c = place(emptyCircuit(), { op: "wire", from: "pin6", to: "top-:2" }, { op: "wire", from: "pin1", to: "top+:1" },
      { op: "wire", from: "GPIO17", to: "a3" });
    assert.deepEqual(c.wires.map((w) => w.color), ["black", "red", "yellow"]);
  },

  "一個孔插兩個東西：拒絕整批，原電路不變"() {
    const base = place(emptyCircuit(), { op: "place", id: "r1", type: "resistor", at: "b3", ohms: 1000 });
    const r = applyOps(base, [
      { op: "place", type: "led", at: "e7", color: "red" },
      { op: "wire", from: "GPIO17", to: "b3" },
    ]);
    assert.equal(r.ok, false);
    assert.match(r.errors.join("\n"), /b3 同時插了/);
    assert.deepEqual(r.circuit, base);
  },

  "電阻本體蓋住的孔不能再插東西"() {
    const base = place(emptyCircuit(), { op: "place", id: "r1", type: "resistor", at: "b3", ohms: 1000 });
    const r = applyOps(base, [{ op: "wire", from: "GPIO17", to: "b5" }]);
    assert.equal(r.ok, false);
    assert.match(r.errors.join("\n"), /b5 被 r1.*本體蓋住/);
    // 同一行、不同列就可以
    assert.ok(applyOps(base, [{ op: "wire", from: "GPIO17", to: "a5" }]).ok);
  },

  "原本就有的衝突只提醒，不擋新的改動"() {
    const bad = { version: 2, parts: [], wires: [{ id: "x1", a: "bb:a1", b: "hdr:11" }, { id: "x2", a: "bb:a1", b: "hdr:13" }] };
    const r = applyOps(bad, [{ op: "wire", from: "pin6", to: "top-:2" }]);
    assert.ok(r.ok);
    assert.match(r.warnings.join("\n"), /a2 同時插了/);
  },

  "動作有錯時說明是第幾個動作"() {
    const r = applyOps(emptyCircuit(), [
      { op: "place", type: "led", at: "e7", color: "red" },
      { op: "place", type: "resistor", at: "b3", ohms: 2000 },
      { op: "place", type: "led", at: "j63", color: "red" },
      { op: "move", id: "nope", at: "a1" },
    ]);
    assert.equal(r.ok, false);
    const text = r.errors.join("\n");
    assert.match(text, /第 2 個動作.*材料包/);
    assert.match(text, /第 3 個動作.*沒有孔/);
    assert.match(text, /第 4 個動作.*找不到/);
  },

  "當跳線用的電阻：只能是 100Ω 的電阻"() {
    const c = place(emptyCircuit(), { op: "place", type: "resistor", at: "b3", role: "jumper" });
    assert.equal(c.parts[0].ohms, 100);
    assert.equal(c.parts[0].role, "jumper");
    assert.equal(applyOps(emptyCircuit(), [{ op: "place", type: "resistor", at: "b3", ohms: 1000, role: "jumper" }]).ok, false);
    assert.equal(applyOps(emptyCircuit(), [{ op: "place", type: "led", at: "e7", color: "red", role: "jumper" }]).ok, false);
    assert.match(wiringSteps(c, {}, null), /100Ω 電阻（當跳線用，不是限流電阻）/);
  },

  "move 與 remove"() {
    let c = place(emptyCircuit(),
      { op: "place", id: "r1", type: "resistor", at: "a3", ohms: 1000 },
      { op: "place", id: "led1", type: "led", at: "e7", color: "red" },
      { op: "wire", id: "w1", from: "pin6", to: "a8" });
    c = place(c, { op: "move", id: "r1", rotate: 90 }, { op: "move", id: "led1", at: "e20" }, { op: "remove", id: "w1" });
    assert.deepEqual(pinsToPoints(c.parts[0]), ["bb:a2", "bb:e2"]);     // 以第 1 腳為中心轉向
    assert.deepEqual(pinsToPoints(c.parts[1]), ["bb:e19", "bb:e20"]);
    assert.equal(c.wires.length, 0);
    // 轉到腳會落在溝槽的方向：拒絕
    assert.equal(applyOps(c, [{ op: "move", id: "led1", rotate: 90 }]).ok, false);
  },

  "情境模擬：GPIO17 high 時 LED 亮；按鈕按下和沒按讀值不同"() {
    const c = place(emptyCircuit(), ...BUTTON_LED_OPS);
    const off = scenarioReport(c, {}, { gpio: { 17: "low", 5: "input_up" } });
    assert.match(off.text, /led1（紅 LED）：不亮/);
    assert.match(off.text, /GPIO5（pin29）：輸入、上拉，讀到 1/);
    const on = scenarioReport(c, {}, { gpio: { GPIO17: "high", 5: "input_up" }, pressed: ["btn"] });
    assert.match(on.text, /led1（紅 LED）：亮/);
    assert.match(on.text, /GPIO5（pin29）：輸入、上拉，讀到 0/);
    assert.doesNotMatch(on.text, /\[危險\]|\[警告\]/);
  },

  "情境模擬：LED 沒串電阻會出現危險"() {
    const c = place(emptyCircuit(),
      { op: "place", id: "led1", type: "led", at: "e7", color: "red" },
      { op: "wire", from: "GPIO17", to: "a7" }, { op: "wire", from: "pin6", to: "a8" });
    assert.match(scenarioReport(c, {}, { gpio: { 17: "high" } }).text, /\[危險\]/);
  },

  "情境模擬：三段旋鈕儀表的 MCP3008 接線正確、讀得到可變電阻"() {
    const c = place(emptyCircuit(), ...METER_OPS);
    const r = scenarioReport(c, {}, { pot: { pot: 0.5 } });
    assert.match(r.text, /MCP3008 adc：接線正確（CE0）；CH0 1\.6\dV → 5\d\d/);
    assert.doesNotMatch(r.text, /\[危險\]|\[警告\]/);
  },

  "情境的設定寫錯要說明"() {
    const c = place(emptyCircuit(), ...BUTTON_LED_OPS);
    const r = scenarioReport(c, {}, { gpio: { 17: "on" }, pressed: ["led1"] });
    assert.equal(r.ok, false);
    assert.match(r.text, /high、low/);
    assert.match(r.text, /不是按鈕/);
  },

  "杜邦線庫存：不夠時警告，並提示替代做法"() {
    const c = place(emptyCircuit(), ...BUTTON_LED_OPS);
    const usage = wireUsage(c);
    assert.deepEqual(usage, { male_male: 2, male_female: 4, female_female: 0 });
    const enough = inventoryReport(usage, { male_male: 10, male_female: 10, female_female: 10 });
    assert.equal(enough.short, false);
    const short = inventoryReport(usage, { male_male: 5, male_female: 2, female_female: 5 });
    assert.equal(short.short, true);
    assert.match(short.lines.join("\n"), /公對母：要 4 條，有 2 條 → 不夠 2 條/);
    assert.match(short.lines.join("\n"), /母對母.*公對公.*補 2 條/);
    assert.match(inventoryReport(usage, null).lines.join("\n"), /set_wire_inventory/);
  },

  "接線步驟：材料、元件由左到右、先接 GND 和電源"() {
    const c = place(emptyCircuit(), ...BUTTON_LED_OPS);
    const text = wiringSteps(c, {}, { male_male: 10, male_female: 10, female_female: 0 });
    assert.match(text, /1kΩ 電阻 × 2/);
    assert.match(text, /紅色 LED led1：長腳（＋）插 e7，短腳（−）插 e8/);
    assert.match(text, /按鈕 btn：四支腳插 e41、e43、f41、f43，跨過中間的溝槽/);
    const gnd = text.indexOf("Pi 實體 6（GND） → 上方 − 軌（靠近第 2 行）");
    const signal = text.indexOf("Pi 實體 11（GPIO17） → a3");
    assert.ok(gnd > 0 && signal > gnd, "GND 要在訊號線前面");
    assert.doesNotMatch(text, /⚠/);
  },

  "還原：網頁改過電路就不能直接還原"() {
    const h = new EditHistory(2);
    const a = emptyCircuit();
    const b = place(a, { op: "wire", from: "pin6", to: "top-:2" });
    const c = place(b, { op: "wire", from: "pin1", to: "top+:1" });
    h.push(a, b); h.push(b, c);
    assert.equal(h.size, 2);
    // 網頁上欄位順序不同，還是同一份電路
    const reordered = { wires: c.wires.map(({ color, b: bb, a: aa, id: i }) => ({ color, b: bb, a: aa, id: i })), parts: [], version: 2 };
    assert.equal(h.canUndo(reordered).ok, true);
    assert.deepEqual(h.pop(), b);
    assert.equal(h.canUndo(c).ok, false);           // 現在的電路不是上次 MCP 寫的
    h.push(b, c); h.push(c, a); h.push(a, b);
    assert.equal(h.size, 2);                         // 最多保留 2 步
  },
};

let failed = 0;
for (const [name, fn] of Object.entries(tests)) {
  try { fn(); console.log("✓", name); }
  catch (e) { failed++; console.log("✗", name, "\n   ", e.message); }
}
console.log(failed ? `${failed} 個測試失敗` : "全部通過");
process.exit(failed ? 1 : 0);
