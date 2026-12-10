// ==================================================================
// 電路求解器（節點電壓法）
//
// 輸入：電路（元件、杜邦線）與板子上各 GPIO 的狀態
// 輸出：每個節點的電壓、每個元件的電流、LED 亮度、輸入腳讀到的電位，以及電路提示
//
// 這個檔案只做計算、不碰畫面，可以直接用 node 測試。
//
// 模型（刻意簡化，夠練習用就好）：
//   電阻        V = I × R
//   LED         順向電壓 Vf（紅約 2.0V）加上一點內阻；反向不導通
//   GPIO 輸出   3.3V 或 0V，串聯約 30Ω 的內阻
//   GPIO 輸入   高阻抗；有上拉／下拉時是 50kΩ 接到 3.3V／0V
//   3V3、5V     接近理想的電源（內阻 0.1Ω）
//   按鈕        按下時導通（0.05Ω），放開時斷路
//   可變電阻    兩個串聯的電阻，比例由旋鈕位置決定（中間腳＝滑動端）
//   RGB LED     三顆 LED 共用一支腳（共陰極或共陽極）
//   MCP3008     類比輸入是高阻抗（不影響電路）；量到的電壓由伺服器用 SPI 回覆給程式
//   七段顯示器  8 顆 LED（a～g、小數點）共用 COM 腳（5161AS 是共陰極）
//   光敏電阻    電阻值隨光線變化（GL5528：10 lux 約 15kΩ，全暗約 1MΩ）
//   HC-SR501    OUT 腳是推挽輸出：有人 3.3V、沒人 0V（VCC 要 4.5V 以上才會動作）
//   HC-SR04     Trig 是高阻抗輸入；Echo 是 5V 推挽輸出（平常 0V，回波時 5V，要分壓才能接 GPIO）
//   蜂鳴器模組  I/O 經 1kΩ 接到 PNP 電晶體的基極（射極接 VCC）：I/O 比 VCC 低 0.7V 以上就響（低電位觸發）
//   DHT11       Grove 模組的 SIG 有 10kΩ 上拉到 VCC；資料由容器端的模擬版 Blinka 依時序產生
//   杜邦線      理想導線
// ==================================================================

import { t } from "./i18n.js";

export const V_GPIO = 3.3;
export const R_GPIO = 30;          // GPIO 輸出內阻（Ω）
export const R_PULL = 50000;       // 內建上拉／下拉電阻（Ω）
export const R_SUPPLY = 0.1;       // 3V3、5V 電源內阻（Ω）
export const R_LED = 10;           // LED 導通時的內阻（Ω）
export const R_BUTTON = 0.05;      // 按鈕按下時的電阻（Ω）
export const GMIN = 1e-12;         // 每個節點對地的極小電導，避免沒接東西的節點讓矩陣無解
export const GPIO_MAX_MA = 16;     // GPIO 建議的最大電流
export const LED_MAX_MA = 20;      // LED 額定電流
export const V_HIGH = 1.65;        // 輸入腳判斷為高電位的門檻
export const R_POT_MIN = 1;        // 可變電阻轉到底時殘留的電阻（Ω）

// LED 顏色與順向電壓（顏色名稱用 colorName() 取得目前語言的寫法）
export const LED_COLORS = {
  red:    { vf: 2.0, rgb: "#ff2a1f" },
  yellow: { vf: 2.1, rgb: "#ffd21f" },
  green:  { vf: 2.2, rgb: "#2fe05a" },
  blue:   { vf: 3.0, rgb: "#3b8bff" },
  white:  { vf: 3.0, rgb: "#f4f7ff" },
};
export const colorName = (color) => t(`color.${color}`);

// RGB LED（4 支腳）：紅、共同腳（最長）、綠、藍
export const RGB_CHANNELS = [
  { key: "r", color: "red", vf: 2.0, pin: 0, rgb: [255, 40, 30] },
  { key: "g", color: "green", vf: 3.0, pin: 2, rgb: [40, 230, 80] },
  { key: "b", color: "blue", vf: 3.0, pin: 3, rgb: [50, 120, 255] },
];
export const RGB_COMMON_PIN = 1;

// MCP3008（16 腳 DIP）：元件的第 i 支腳＝晶片的第 i+1 腳
export const MCP3008_PINS = [
  "CH0", "CH1", "CH2", "CH3", "CH4", "CH5", "CH6", "CH7",
  "DGND", "CS/SHDN", "DIN", "DOUT", "CLK", "AGND", "VREF", "VDD",
];
// 每支腳要接到哪裡（給提示與滑鼠說明用）
const MCP3008_TARGET = {
  16: "m.target3v3", 15: "m.target3v3", 14: "GND", 9: "GND",
  13: "m.targetSclk", 12: "m.targetMiso", 11: "m.targetMosi", 10: "m.targetCe0",
};
export function mcp3008Target(num) {
  const key = MCP3008_TARGET[num];
  return !key ? null : key === "GND" ? "GND" : t(key);
}

// ------------------------------------------------------------------
// 七段顯示器 5161AS（0.56 吋、紅色、共陰極）：元件的第 i 支腳＝顯示器的第 i+1 腳
//   下排左到右：第 1～5 腳 E、D、COM、C、DP；上排右到左：第 6～10 腳 B、A、COM、F、G
//   兩支 COM 在顯示器裡面是相通的
// ------------------------------------------------------------------
export const SEVENSEG_PINS = ["E", "D", "COM", "C", "DP", "B", "A", "COM", "F", "G"];
export const SEGMENTS = ["A", "B", "C", "D", "E", "F", "G", "DP"];
export const SEG_VF = 2.0;
const SEG_COM = [2, 7];
export const segName = (seg) => (seg === "DP" ? "dp" : seg.toLowerCase());   // 畫面上的寫法：a～g、dp
// gpiozero LEDCharDisplay 預設字型（gpiozero/fonts/7seg.txt）裡的數字，加上課堂用的「-」
const SEG_FONT = {
  "0": "ABCDEF", "1": "BC", "2": "ABDEG", "3": "ABCDG", "4": "BCFG", "5": "ACDFG",
  "6": "ACDEFG", "7": "ABC", "8": "ABCDEFG", "9": "ABCDFG", "-": "G",
};
// 亮的段 → 顯示的字（認不出來就回傳 null）
export function segmentChar(lit) {
  const key = SEGMENTS.slice(0, 7).filter((s) => lit.includes(s)).join("");
  if (!key) return " ";
  for (const [ch, segs] of Object.entries(SEG_FONT)) if (segs === key) return ch + (lit.includes("DP") ? "." : "");
  return null;
}

// ------------------------------------------------------------------
// 光敏電阻 GL5528：R ＝ R10 ×（照度 ÷ 10 lux）^(−γ)，全暗時約 1MΩ
// 畫面上的光線滑桿 light 是 0～1：0＝全暗，其餘依對數換算成 0.1～10000 lux
// ------------------------------------------------------------------
export const LDR_R10 = 15000;
export const LDR_GAMMA = 0.7;
export const LDR_DARK = 1e6;
export function ldrLux(light) {
  return light > 0 ? 10 ** (-1 + 5 * Math.min(1, light)) : 0;
}
export function ldrOhms(light) {
  const lux = ldrLux(light);
  if (!(lux > 0)) return LDR_DARK;
  return Math.min(LDR_DARK, LDR_R10 * (lux / 10) ** -LDR_GAMMA);
}

// ------------------------------------------------------------------
// 模組的腳：元件的第 i 支腳，也是插在麵包板上時由左到右的順序（使用者對照實物確認過的）
//   HC-SR04   感測頭朝外（背面朝向自己）時由左到右：Gnd、Echo、Trig、Vcc
//   蜂鳴器    由左到右：VCC、I/O、GND
//   HC-SR501  由左到右：VCC、OUT、GND
//   DHT11     Grove 接頭的順序：SIG（黃）、NC（白）、VCC（紅）、GND（黑）
// ------------------------------------------------------------------
export const MODULE_PINS = {
  hcsr04: ["Gnd", "Echo", "Trig", "Vcc"],
  pir: ["VCC", "OUT", "GND"],
  buzzer: ["VCC", "I/O", "GND"],
  dht11: ["SIG", "NC", "VCC", "GND"],
};
export const modulePin = (type, name) => MODULE_PINS[type].indexOf(name);
export const SONAR_MIN_CM = 2;
export const SONAR_MAX_CM = 400;
export const SONAR_NO_ECHO_US = 38000;      // 前方沒有東西時，Echo 維持高電位約 38ms
export const SPEED_OF_SOUND = 34300;        // cm/s（課堂程式也用 34300）
export const DHT_RANGE = { temp: [0, 50], hum: [20, 90] };   // DHT11 的量測範圍
const R_MODULE_OUT = 100;     // 模組推挽輸出的內阻（Ω）
const R_DHT_PULLUP = 10000;   // Grove DHT11 模組上的上拉電阻
const R_BUZZER_BASE = 1000;   // 蜂鳴器模組 I/O 到電晶體基極的電阻
const VBE = 0.7;
const BUZZER_ON_A = 0.1e-3;   // 基極電流超過這個值，電晶體就導通
const ACTIVE_BUZZER_HZ = 2300;

// ------------------------------------------------------------------
// 40 pin 排針（Raspberry Pi 4 Model B）：實體腳位 → 名稱
// ------------------------------------------------------------------
export const HEADER = {
  1: "3V3", 2: "5V", 3: 2, 4: "5V", 5: 3, 6: "GND", 7: 4, 8: 14, 9: "GND", 10: 15,
  11: 17, 12: 18, 13: 27, 14: "GND", 15: 22, 16: 23, 17: "3V3", 18: 24, 19: 10, 20: "GND",
  21: 9, 22: 25, 23: 11, 24: 8, 25: "GND", 26: 7, 27: 0, 28: 1, 29: 5, 30: "GND",
  31: 6, 32: 12, 33: 13, 34: "GND", 35: 19, 36: 16, 37: 26, 38: 20, 39: "GND", 40: 21,
};

export function headerLabel(phys) {
  const name = HEADER[phys];
  return typeof name === "number" ? `GPIO${name}` : name;
}

// 開機時（還沒有程式設定）各 GPIO 的預設上拉／下拉：GPIO0～8 上拉，其餘下拉
export function bootPull(gpio) {
  return gpio <= 8 ? "up" : "down";
}

// ------------------------------------------------------------------
// 麵包板（標準尺寸，63 行）：孔的編號與相通關係
//   主區域：a～e 一組、f～j 一組，同一行（column）同一組的 5 個孔相通
//   電源軌：上下各有 + 與 − 兩條，整條相通
// ------------------------------------------------------------------
export const BB_COLS = 63;
export const BB_ROWS = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"];
export const BB_RAILS = ["top+", "top-", "bot-", "bot+"];

// 電源軌每 6 個位置空一格（跟實物一樣 5 個孔一組）
export function railHasHole(col) {
  return col % 6 !== 5;
}

// 孔所屬的「排」（相通的一組孔），用來決定電路連通
export function holeStrip(id) {
  const m = /^bb:([a-j])(\d+)$/.exec(id);
  if (m) return `strip:${m[2]}:${"abcde".includes(m[1]) ? "top" : "bottom"}`;
  const r = /^bb:(top\+|top-|bot-|bot\+):\d+$/.exec(id);
  if (r) return `rail:${r[1]}`;
  return null;
}

// ------------------------------------------------------------------
// 聯集-查找（用來把相通的孔合併成節點）
// ------------------------------------------------------------------
class DisjointSet {
  constructor() { this.parent = new Map(); }
  find(x) {
    if (!this.parent.has(x)) this.parent.set(x, x);
    let root = x;
    while (this.parent.get(root) !== root) root = this.parent.get(root);
    while (this.parent.get(x) !== root) { const next = this.parent.get(x); this.parent.set(x, root); x = next; }
    return root;
  }
  union(a, b) {
    const ra = this.find(a), rb = this.find(b);
    if (ra !== rb) this.parent.set(ra, rb);
  }
}

// ------------------------------------------------------------------
// 線性方程組 A x = b（高斯消去法，部分選主元）
// ------------------------------------------------------------------
function solveLinear(A, b) {
  const n = b.length;
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(A[r][col]) > Math.abs(A[pivot][col])) pivot = r;
    [A[col], A[pivot]] = [A[pivot], A[col]];
    [b[col], b[pivot]] = [b[pivot], b[col]];
    const p = A[col][col];
    if (Math.abs(p) < 1e-300) continue;
    for (let r = col + 1; r < n; r++) {
      const f = A[r][col] / p;
      if (f === 0) continue;
      for (let c = col; c < n; c++) A[r][c] -= f * A[col][c];
      b[r] -= f * b[col];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r];
    for (let c = r + 1; c < n; c++) s -= A[r][c] * x[c];
    x[r] = Math.abs(A[r][r]) < 1e-300 ? 0 : s / A[r][r];
  }
  return x;
}

// ------------------------------------------------------------------
// 主程式
//
// circuit = {
//   parts: [{ id, type: "led"|"rgbled"|"resistor"|"button"|"pot"|"mcp3008"|"sevenseg"|"ldr"|"hcsr04"|"pir"|"buzzer"|"dht11",
//             pins: [點編號或 null, ...], color?, ohms?, pressed?, pos?（旋鈕 0～1）, common?,
//             light?（光線 0～1）, distance?（cm）, temp?（°C）, hum?（%）, kind?（蜂鳴器 "passive"|"active"） }],
//   wires: [{ id, a: 點編號或 null, b: 點編號或 null }],
// }
//   點編號：麵包板的孔 "bb:a12"、"bb:top+:3"；排針 "hdr:12"
//   按鈕的 4 支腳：0–1 永遠相通、2–3 永遠相通，按下時 0/1 與 2/3 相通
//
// pins = { gpio號碼: { mode: "free"|"input"|"alert"|"output", level, pull, pwm } }（來自伺服器）
//
// 只在畫面上用、不存檔的狀態也放在元件上：按鈕 pressed、人體感應 motion
// opts.echoHigh：把這個 id 的 HC-SR04 的 Echo 當成正在輸出高電位（檢查分壓、找出 Echo 接到哪支 GPIO 用）
// ------------------------------------------------------------------
export function simulate(circuit, pins = {}, opts = {}) {
  const ds = new DisjointSet();
  const issues = [];

  // 排針：所有 GND 相通、兩個 3V3 相通、兩個 5V 相通
  for (let phys = 1; phys <= 40; phys++) {
    const name = HEADER[phys];
    if (typeof name === "string") ds.union(`hdr:${phys}`, `power:${name}`);
    else ds.find(`hdr:${phys}`);
  }
  ds.find("power:GND");

  // 麵包板內部的相通關係
  const used = new Set();
  const usePoint = (id) => {
    if (!id) return;
    used.add(id);
    const strip = holeStrip(id);
    if (strip) ds.union(id, strip);
    else ds.find(id);
  };

  for (const w of circuit.wires) {
    usePoint(w.a); usePoint(w.b);
    if (w.a && w.b) ds.union(w.a, w.b);
  }
  for (const p of circuit.parts) {
    p.pins.forEach(usePoint);
    if (p.type === "button") {
      if (p.pins[0] && p.pins[1]) ds.union(p.pins[0], p.pins[1]);
      if (p.pins[2] && p.pins[3]) ds.union(p.pins[2], p.pins[3]);
    }
    if (p.type === "sevenseg" && p.pins[SEG_COM[0]] && p.pins[SEG_COM[1]]) ds.union(p.pins[SEG_COM[0]], p.pins[SEG_COM[1]]);
  }

  // 節點編號（GND 是參考點 = -1）
  const ground = ds.find("power:GND");
  const index = new Map();
  const netOf = (point) => {
    if (!point) return null;
    const root = ds.find(point);
    if (root === ground) return -1;
    if (!index.has(root)) index.set(root, index.size);
    return index.get(root);
  };
  const net3v3 = netOf("power:3V3");
  const net5v = netOf("power:5V");

  // 每個節點上有哪些元件腳（用來找串聯的電阻、判斷有沒有東西接上）
  const members = new Map();
  const addMember = (net, what) => {
    if (net === null) return;
    if (!members.has(net)) members.set(net, []);
    members.get(net).push(what);
  };
  for (const p of circuit.parts) p.pins.forEach((pt, i) => addMember(netOf(pt), { part: p, pin: i }));
  for (const w of circuit.wires) { addMember(netOf(w.a), { wire: w }); addMember(netOf(w.b), { wire: w }); }

  // ---- 電源（諾頓等效：電導 G 對地，加上注入電流 I） ----
  const sources = [];   // { kind, net, g, v, gpio?, phys? }
  if (net3v3 === -1) issues.push({ level: "danger", text: t("c.short3v3") });
  else sources.push({ kind: "3V3", net: net3v3, g: 1 / R_SUPPLY, v: 3.3 });
  if (net5v === -1) issues.push({ level: "danger", text: t("c.short5v") });
  else sources.push({ kind: "5V", net: net5v, g: 1 / R_SUPPLY, v: 5.0 });
  if (net3v3 !== -1 && net3v3 === net5v) {
    issues.push({ level: "danger", text: t("c.short3v3to5v") });
  }

  const gpioPins = [];
  for (let phys = 1; phys <= 40; phys++) {
    const gpio = HEADER[phys];
    if (typeof gpio !== "number") continue;
    const state = pins[gpio] || { mode: "free" };
    const net = netOf(`hdr:${phys}`);
    const info = { gpio, phys, net, state, pull: null, output: null };
    if (state.mode === "spi") {
      // 被 SPI 使用中（MCP3008 等晶片負責這支腳）：不是一般的輸入／輸出
    } else if (state.mode === "output") {
      const on = state.pwm ? state.pwm[1] > 0 : !!state.level;
      info.output = on ? V_GPIO : 0;
      sources.push({ kind: "gpio", net, g: 1 / R_GPIO, v: info.output, gpio, phys });
    } else {
      info.pull = state.mode === "free" ? bootPull(gpio) : state.pull;
      if (info.pull === "up") sources.push({ kind: "pull", net, g: 1 / R_PULL, v: V_GPIO, gpio, phys });
      if (info.pull === "down") sources.push({ kind: "pull", net, g: 1 / R_PULL, v: 0, gpio, phys });
    }
    gpioPins.push(info);
  }

  // ---- 元件 ----
  //   leds：會發光的 LED（含 RGB、七段顯示器的每一段）；diodes：模組裡的二極體（電晶體的基極）
  //   modules：有電源腳的模組；out 是模組的輸出（依電源與狀態在求解時開關）
  const leds = [], resistors = [], buttons = [], chips = [], diodes = [], modules = [];
  for (const p of circuit.parts) {
    const nets = p.pins.map(netOf);
    const pin = (name) => nets[modulePin(p.type, name)];
    if (p.type === "sevenseg") {
      const com = nets[SEG_COM[0]] ?? nets[SEG_COM[1]];
      for (const seg of SEGMENTS) {
        leds.push({ part: p, id: `${p.id}:${seg}`, seg, label: t("c.segLabel", { seg: segName(seg) }),
          a: nets[SEVENSEG_PINS.indexOf(seg)], c: com, vf: SEG_VF, on: false, current: 0 });
      }
    } else if (p.type === "ldr") {
      resistors.push({ part: p, ldr: true, a: nets[0], b: nets[1], ohms: ldrOhms(p.light ?? 0.5), current: 0 });
    } else if (p.type === "dht11") {
      resistors.push({ part: p, internal: true, a: pin("SIG"), b: pin("VCC"), ohms: R_DHT_PULLUP, current: 0 });
      modules.push({ part: p, nets, vcc: pin("VCC"), gnd: pin("GND") });
    } else if (p.type === "buzzer") {
      // 基極電流從 VCC（射極）經過 B-E 接面和 1kΩ 流進 I/O
      const base = { part: p, internal: true, a: pin("VCC"), c: pin("I/O"), vf: VBE, r: R_BUZZER_BASE, on: false, current: 0 };
      diodes.push(base);
      modules.push({ part: p, nets, vcc: pin("VCC"), gnd: pin("GND"), base });
    } else if (p.type === "pir") {
      const out = { kind: "module", net: pin("OUT"), g: 1 / R_MODULE_OUT, v: 0, off: true };
      sources.push(out);
      modules.push({ part: p, nets, vcc: pin("VCC"), gnd: pin("GND"), out, minV: 4.5, level: () => (p.motion ? V_GPIO : 0) });
    } else if (p.type === "hcsr04") {
      const out = { kind: "module", net: pin("Echo"), g: 1 / R_MODULE_OUT, v: 0, off: true };
      sources.push(out);
      modules.push({ part: p, nets, vcc: pin("Vcc"), gnd: pin("Gnd"), out, minV: 4.5,
        level: (vcc) => (opts.echoHigh === p.id ? vcc : 0) });
    } else if (p.type === "led") {
      const key = LED_COLORS[p.color] ? p.color : "red";
      leds.push({ part: p, id: p.id, label: t("c.ledLabel", { color: colorName(key) }), a: nets[0], c: nets[1],
        vf: LED_COLORS[key].vf, on: false, current: 0 });
    } else if (p.type === "rgbled") {
      // 共陰極：共同腳接 GND，三支腳各自是陽極；共陽極則相反
      const anode = p.common === "anode";
      for (const ch of RGB_CHANNELS) {
        const leg = nets[ch.pin], com = nets[RGB_COMMON_PIN];
        leds.push({ part: p, id: `${p.id}:${ch.key}`, label: t("c.rgbLabel", { color: colorName(ch.color) }), rgbKey: ch.key,
          a: anode ? com : leg, c: anode ? leg : com, vf: ch.vf, on: false, current: 0 });
      }
    } else if (p.type === "pot") {
      // 腳 1 ～滑動端 ～腳 3：旋鈕往右轉（pos 變大），滑動端越靠近腳 3
      const total = p.ohms || 10000, pos = Math.max(0, Math.min(1, p.pos ?? 0.5));
      resistors.push({ part: p, pot: true, a: nets[0], b: nets[1], ohms: Math.max(R_POT_MIN, total * pos), current: 0 });
      resistors.push({ part: p, pot: true, a: nets[1], b: nets[2], ohms: Math.max(R_POT_MIN, total * (1 - pos)), current: 0 });
    } else if (p.type === "mcp3008") {
      chips.push({ part: p, nets });
    } else if (p.type === "resistor") {
      resistors.push({ part: p, a: nets[0], b: nets[1], ohms: p.ohms, current: 0 });
    } else if (p.type === "button") {
      buttons.push({ part: p, a: nets[0] ?? nets[1], b: nets[2] ?? nets[3] });
    }
  }
  const junctions = [...leds, ...diodes];

  // ---- 組矩陣、求解；LED 依導通與否、模組依有沒有電反覆修正，直到狀態穩定 ----
  const n = index.size;
  let volts = new Array(n).fill(0);
  const V = (net) => (net === null || net === undefined ? NaN : net === -1 ? 0 : volts[net]);
  const supplyOf = (m) => V(m.vcc) - V(m.gnd);   // 模組的電源電壓（沒接好是 NaN）

  const solveOnce = () => {
    const A = Array.from({ length: n }, () => new Array(n).fill(0));
    const b = new Array(n).fill(0);
    for (let i = 0; i < n; i++) A[i][i] += GMIN;
    const conductance = (x, y, g) => {
      if (x === null || y === null || x === y) return;
      if (x >= 0) A[x][x] += g;
      if (y >= 0) A[y][y] += g;
      if (x >= 0 && y >= 0) { A[x][y] -= g; A[y][x] -= g; }
    };
    const inject = (x, i) => { if (x !== null && x >= 0) b[x] += i; };

    for (const s of sources) {
      if (s.net === null || s.net === -1 || s.off) continue;
      conductance(s.net, -1, s.g);
      inject(s.net, s.g * s.v);
    }
    for (const r of resistors) conductance(r.a, r.b, 1 / r.ohms);
    for (const btn of buttons) if (btn.part.pressed) conductance(btn.a, btn.b, 1 / R_BUTTON);
    for (const led of junctions) {
      if (led.a === null || led.c === null || led.a === led.c) continue;
      if (led.on) {
        // 導通：I = (Va − Vc − Vf) / R（LED 用 R_LED）
        const g = 1 / (led.r ?? R_LED);
        conductance(led.a, led.c, g);
        inject(led.a, g * led.vf);
        inject(led.c, -g * led.vf);
      } else {
        conductance(led.a, led.c, 1e-9);
      }
    }
    volts = n ? solveLinear(A, b) : [];
  };

  // 模組的輸出：電源電壓夠才會動作，沒電時輸出腳是高阻抗
  const updateModules = () => {
    let changed = false;
    for (const m of modules) {
      if (!m.out) continue;
      const supply = supplyOf(m);
      const on = supply >= m.minV;
      const v = on ? m.level(Math.min(supply, 5.5)) : 0;
      if (m.out.off === on || Math.abs(m.out.v - v) > 1e-6) { m.out.off = !on; m.out.v = v; changed = true; }
    }
    return changed;
  };

  for (let iter = 0; iter < 30; iter++) {
    solveOnce();
    let changed = updateModules();
    for (const led of junctions) {
      if (led.a === null || led.c === null || led.a === led.c) continue;
      const vd = V(led.a) - V(led.c);
      if (!led.on && vd > led.vf + 1e-9) { led.on = true; changed = true; }
      else if (led.on && vd < led.vf - 1e-9) { led.on = false; changed = true; }
    }
    if (!changed) break;
  }

  // ---- 計算電流 ----
  for (const led of junctions) {
    if (led.on) led.current = (V(led.a) - V(led.c) - led.vf) / (led.r ?? R_LED);
    led.voltage = led.a === null || led.c === null ? 0 : V(led.a) - V(led.c);
  }
  for (const r of resistors) {
    r.current = r.a === null || r.b === null ? 0 : (V(r.a) - V(r.b)) / r.ohms;
  }
  for (const s of sources) {
    s.current = s.net === null ? 0 : (s.v - V(s.net)) * s.g;   // 流出電源的電流
  }

  // ---- 輸入腳：是否有東西驅動（沒有就是浮接） ----
  const adj = new Map();
  const link = (x, y) => {
    if (x === null || y === null || x === y) return;
    if (!adj.has(x)) adj.set(x, []);
    if (!adj.has(y)) adj.set(y, []);
    adj.get(x).push(y); adj.get(y).push(x);
  };
  for (const r of resistors) link(r.a, r.b);
  for (const btn of buttons) if (btn.part.pressed) link(btn.a, btn.b);
  for (const led of junctions) if (led.on) link(led.a, led.c);
  const driven = (start, exclude) => {
    const seeds = new Set([-1]);
    for (const s of sources) if (s !== exclude && s.net !== null && !s.off) seeds.add(s.net);
    const seen = new Set([start]);
    const queue = [start];
    while (queue.length) {
      const x = queue.shift();
      if (seeds.has(x)) return true;
      for (const y of adj.get(x) || []) if (!seen.has(y)) { seen.add(y); queue.push(y); }
    }
    return false;
  };

  const gpio = {};
  for (const info of gpioPins) {
    const connected = (members.get(info.net) || []).length > 0 || info.net === -1 ||
      info.net === net3v3 || info.net === net5v;
    const v = info.net === null ? 0 : V(info.net);
    const result = { gpio: info.gpio, phys: info.phys, connected, voltage: v, mode: info.state.mode };
    if (info.output !== null) {
      const src = sources.find((s) => s.kind === "gpio" && s.gpio === info.gpio);
      result.current = info.net === -1 ? info.output / R_GPIO : src.current;
    } else {
      const pullSrc = sources.find((s) => s.kind === "pull" && s.gpio === info.gpio);
      const hasPull = info.pull === "up" || info.pull === "down";
      result.floating = connected && !hasPull && !driven(info.net, pullSrc);
      result.level = v > V_HIGH ? 1 : 0;
    }
    gpio[info.gpio] = result;
  }

  // ---- 電路提示 ----
  const sourceNets = new Map();   // 節點 → 標稱電壓與名稱（用來寫估算公式）
  for (const s of sources) {
    if (s.kind === "3V3") sourceNets.set(s.net, { v: 3.3, name: "3V3" });
    if (s.kind === "5V") sourceNets.set(s.net, { v: 5.0, name: "5V" });
    if (s.kind === "gpio" && s.v > 0) sourceNets.set(s.net, { v: V_GPIO, name: `GPIO${s.gpio}` });
  }
  const partPinsOn = (net) => (members.get(net) || []).filter((m) => m.part);

  const reportedLoose = new Set();
  const loose = (p, label) => {
    if (!reportedLoose.has(p.id)) issues.push({ level: "info", part: p.id, text: t("c.loose", { label }) });
    reportedLoose.add(p.id);
  };
  // 七段顯示器的 8 段分開算，提示合併成一則（不然一次會跳出 8 個警告）
  const segStates = new Map();
  const segState = (p) => {
    if (!segStates.has(p.id)) {
      const nets = p.pins.map(netOf);
      // 沒跨在中間的溝上：上下兩排同一行的腳（第 1 和 10 腳、2 和 9 腳…）會被連在一起
      const gap = [0, 1, 3, 4].some((i) => nets[i] !== null && nets[i] === nets[9 - i]);
      segStates.set(p.id, { part: p, com: nets[SEG_COM[0]], gap, shorted: [], reversed: false,
        noResistor: [], tooMuch: [], lit: [], avg: [] });
    }
    return segStates.get(p.id);
  };
  const ledResults = leds.map((led) => {
    const p = led.part;
    const label = led.label;
    const seg = led.seg ? segState(p) : null;
    const res = { id: led.id, on: led.on && led.current > 0, current: Math.max(0, led.current), brightness: 0 };
    const unplugged = p.pins.some((pt) => !pt);
    if (unplugged) {
      loose(p, p.type === "rgbled" || p.type === "sevenseg" ? t(`part.${p.type}`) : label);
      return res;
    }
    if (seg?.gap) return res;
    if (led.a === led.c) {
      if (seg) seg.shorted.push(segName(led.seg));
      else issues.push({ level: "warn", part: p.id, text: t("c.ledShorted", { label }) });
      return res;
    }
    // 反接：陰極電位比陽極高
    if (!led.on && led.voltage < -1.0) {
      if (seg) { seg.reversed = true; return res; }
      const how = t(p.type !== "rgbled" ? "c.howLed" : p.common === "anode" ? "c.howRgbAnode" : "c.howRgbCathode");
      issues.push({ level: "warn", part: p.id, text: t("c.reversed", { label, how }) });
      return res;
    }
    if (!res.on) return res;

    // 找串聯的電阻（用來寫 V = IR 的估算，也用來找出驅動這顆 LED 的 GPIO）
    const series = findSeries(led, resistors, partPinsOn);

    // 亮度：用對數換算，1 µA 幾乎看不到、15 mA 接近全亮
    const duty = pwmDutyFor([led.a, led.c, series?.sourceNet], gpioPins);
    const avg = res.current * duty;
    res.brightness = Math.max(0, Math.min(1, (Math.log10(Math.max(avg, 1e-9)) + 6) / (Math.log10(15e-3) + 6)));
    res.average = avg;

    const mA = res.current * 1000;
    let formula = "";
    if (series) {
      const { resistor, sourceNet, groundNet } = series;
      const src = sourceNets.get(sourceNet);
      if (src && groundNet === -1) {
        const est = (src.v - led.vf) / resistor.ohms * 1000;
        formula = t("c.formula", { v: src.v, vf: led.vf, r: formatOhms(resistor.ohms), i: formatCurrent(est / 1000) });
      }
    }
    const measured = t("c.measured", { i: formatCurrent(res.current) }) + (duty < 1 ? t("c.pwmAvg", { i: formatCurrent(avg) }) : "");
    const formulaText = formula ? t("c.sentence", { s: formula }) : "";
    if (seg) {
      if (!series && mA > GPIO_MAX_MA) seg.noResistor.push(segName(led.seg));
      else if (mA > LED_MAX_MA) seg.tooMuch.push(segName(led.seg));
      if (mA >= 0.1) { seg.lit.push(led.seg); seg.avg.push(avg); }
      return res;
    }
    if (!series && mA > GPIO_MAX_MA) {
      issues.push({ level: "danger", part: p.id, text: t("c.noResistor", { label, measured, max: GPIO_MAX_MA }) });
    } else if (mA > LED_MAX_MA) {
      issues.push({ level: "danger", part: p.id, text: t("c.ledTooMuch", { label, measured, max: LED_MAX_MA }) });
    } else if (mA < 0.1) {
      issues.push({ level: "info", part: p.id, text: t("c.ledTooLittle", { label, measured, formula: formulaText }).trim() });
    } else {
      issues.push({ level: "ok", part: p.id, text: t("c.ledOn", { label, measured, formula: formulaText }).trim() });
    }
    return res;
  });

  // ---- 七段顯示器 ----
  const sep = t("props.listSep");
  const segResults = {};
  for (const s of segStates.values()) {
    const p = s.part;
    const lit = SEGMENTS.filter((x) => s.lit.includes(x));
    const char = segmentChar(lit);
    segResults[p.id] = { lit, char };
    if (reportedLoose.has(p.id)) continue;
    const warn = (level, key, params = {}) => issues.push({ level, part: p.id, text: t(key, params) });
    if (s.gap) { warn("warn", "c.segGap"); continue; }
    if (s.shorted.length) warn("warn", "c.segShorted", { segs: s.shorted.join(sep) });
    if (s.reversed) warn("warn", "c.segReversed");
    if (s.noResistor.length) warn("danger", "c.segNoResistor", { segs: s.noResistor.join(sep), max: GPIO_MAX_MA });
    if (s.tooMuch.length) warn("danger", "c.segTooMuch", { segs: s.tooMuch.join(sep), max: LED_MAX_MA });
    if (lit.length) {
      const avg = s.avg.reduce((x, y) => x + y, 0) / s.avg.length;
      warn("ok", "c.segShow", {
        char: char === null ? t("c.segUnknown") : char === " " ? "" : t("c.segChar", { ch: char }),
        segs: lit.map(segName).join(sep), i: formatCurrent(avg) });
    } else if (!s.reversed && !s.shorted.length && s.com !== -1) {
      warn("info", "c.segCom");
    }
  }

  for (const r of resistors) {
    const p = r.part;
    if (r.pot || r.internal || r.ldr) continue;
    if (r.a !== null && r.a === r.b && partPinsOn(r.a).length > 2) {
      issues.push({ level: "info", part: p.id, text: t("c.resShorted", { r: formatOhms(r.ohms) }) });
    }
  }

  // ---- 光敏電阻與模組：有腳沒插好 ----
  for (const p of circuit.parts) {
    if (["ldr", "hcsr04", "pir", "buzzer", "dht11"].includes(p.type) && p.pins.some((pt) => !pt)) loose(p, t(`part.${p.type}`));
  }

  // ---- 可變電阻 ----
  const potResults = {};
  for (const p of circuit.parts) {
    if (p.type !== "pot") continue;
    const [s1, s2] = resistors.filter((r) => r.part === p);
    const wiper = s1.b === null ? null : V(s1.b);
    potResults[p.id] = { wiper, current: Math.max(Math.abs(s1.current), Math.abs(s2.current)) };
    const mA = potResults[p.id].current * 1000;
    if (mA > 30) {
      issues.push({ level: "danger", part: p.id, text: t("c.potDanger", { i: formatCurrent(potResults[p.id].current) }) });
    }
  }

  // ---- MCP3008 ----
  const hdrNet = (phys) => netOf(`hdr:${phys}`);
  const adc = chips.map((chip) => analyzeMcp3008(chip, { V, hdrNet, members, driven, issues, net3v3, net5v }));

  // ---- 模組 ----
  // 從某個節點出發、經過電阻（不含模組內部的電阻）能到哪些 GPIO；遇到 GND、3V3、5V 就停
  const stopNets = new Set([-1, net3v3, net5v]);
  const reachGpios = (start) => {
    if (start === null || start === undefined || stopNets.has(start)) return [];
    const seen = new Set([start]);
    const queue = [start];
    while (queue.length) {
      const x = queue.shift();
      for (const r of resistors) {
        if (r.internal) continue;
        const y = r.a === x ? r.b : r.b === x ? r.a : null;
        if (y === null || seen.has(y)) continue;
        seen.add(y);
        if (!stopNets.has(y)) queue.push(y);
      }
    }
    return gpioPins.filter((g) => g.net !== null && seen.has(g.net) && !stopNets.has(g.net));
  };
  const gpioText = (g) => t("c.gpioPin", { g: g.gpio, phys: g.phys });
  const clamp = (x, [lo, hi]) => Math.max(lo, Math.min(hi, x));
  const moduleResults = {};
  const sensors = { sonar: [], dht: [] };
  for (const m of opts.inner ? [] : modules) {
    const p = m.part;
    if (reportedLoose.has(p.id)) continue;
    const supply = supplyOf(m);
    const v = Number.isFinite(supply) ? supply.toFixed(1) : "0";
    const say = (level, key, params = {}) => issues.push({ level, part: p.id, text: t(key, params) });
    const pinNet = (name) => m.nets[modulePin(p.type, name)];

    if (p.type === "hcsr04") {
      // HC-SR04：Trig 收到 10µs 的高電位後送出超音波，Echo 輸出高電位的時間＝來回的時間
      const powered = supply >= m.minV;
      const distance = Math.max(SONAR_MIN_CM, p.distance ?? 100);
      const res = { id: p.id, trig: [], echo: [], distance, ok: false,
        echoUs: distance > SONAR_MAX_CM ? SONAR_NO_ECHO_US : Math.round(2 * distance / SPEED_OF_SOUND * 1e6) };
      moduleResults[p.id] = { powered };
      if (!(supply >= 1)) say("warn", "c.sonarNoPower");
      else if (!powered) say("warn", "c.sonarLowPower", { v });
      const trigs = reachGpios(pinNet("Trig"));
      res.trig = trigs.map((g) => g.gpio);
      if (!trigs.length) say("warn", "c.sonarNoTrig");
      const echoes = reachGpios(pinNet("Echo"));
      if (!echoes.length) say("warn", "c.sonarNoEcho");
      // Echo 輸出高電位時 GPIO 那邊是幾伏特：把 Echo 當成高電位再算一次
      let echoOk = echoes.length > 0, echoV = 0;
      if (echoes.length && powered) {
        const high = simulate(circuit, pins, { echoHigh: p.id, inner: true });
        for (const g of echoes) {
          const ev = high.gpio[g.gpio].voltage;
          echoV = Math.max(echoV, ev);
          if (ev > V_HIGH) res.echo.push(g.gpio);
          if (ev > 3.6) { say("danger", "c.sonarEchoVolt", { pin: gpioText(g), v: ev.toFixed(1) }); echoOk = false; }
          else if (ev <= V_HIGH) { say("warn", "c.sonarEchoLow", { pin: gpioText(g), v: ev.toFixed(1) }); echoOk = false; }
        }
      }
      res.ok = powered && trigs.length > 0 && res.echo.length > 0;
      if (res.ok && echoOk) {
        say("ok", "c.sonarOk", { trig: gpioText(trigs[0]), echo: gpioText(echoes[0]), v: echoV.toFixed(1),
          dist: distance > SONAR_MAX_CM ? t("c.sonarNothing") : t("c.sonarDist", { d: +distance.toFixed(1) }) });
      }
      sensors.sonar.push(res);
    } else if (p.type === "pir") {
      const powered = supply >= m.minV;
      moduleResults[p.id] = { powered, motion: !!p.motion };
      if (!(supply >= 1)) say("warn", "c.pirNoPower");
      else if (!powered) say("warn", "c.pirLowPower", { v });
      const outs = reachGpios(pinNet("OUT"));
      if (!outs.length) say("warn", "c.pirNoGpio");
      if (powered && outs.length) say("ok", "c.pirOk", { pin: gpioText(outs[0]), state: t(p.motion ? "c.pirMotion" : "c.pirIdle") });
    } else if (p.type === "buzzer") {
      // 蜂鳴器模組（PNP 低電位觸發）：I/O 低電位時基極有電流、電晶體導通
      //   有源（active）：導通就響（內建振盪）；無源（passive）：要用 PWM 才會響，頻率＝PWM 頻率
      const kind = p.kind === "active" ? "active" : "passive";
      const ioNet = pinNet("I/O");
      const ios = reachGpios(ioNet);
      const io = gpioPins.find((g) => g.net !== null && g.net === ioNet);
      const pwm = io?.state.mode === "output" ? io.state.pwm : null;
      const baseOn = m.base.current > BUZZER_ON_A;
      let mode = baseOn ? "dc" : "off";
      // PWM 時求解器把輸出當成高電位；低電位那半週期的基極電流用公式估算
      if (!baseOn && pwm && pwm[1] > 0 && pwm[1] < 100 && (supply - VBE) / (R_BUZZER_BASE + R_GPIO) > BUZZER_ON_A) mode = "pwm";
      const hz = kind === "active" ? (mode === "off" ? 0 : ACTIVE_BUZZER_HZ) : (mode === "pwm" ? pwm[0] : 0);
      moduleResults[p.id] = { powered: supply >= 1, kind, mode, hz, sounding: hz > 0 };
      if (!(supply >= 1)) say("warn", "c.buzzerNoPower");
      else if (supply > 4) say("warn", "c.buzzer5v");
      if (!ios.length) say("warn", "c.buzzerNoGpio");
      if (kind === "passive" && mode === "dc") say("info", "c.buzzerDc");
      if (hz > 0) say("ok", "c.buzzerOn", { hz: Math.round(hz) });
      else if (mode === "off" && supply >= 1 && ios.length) say("ok", "c.buzzerReady", { pin: gpioText(ios[0]) });
    } else if (p.type === "dht11") {
      const sigs = reachGpios(pinNet("SIG"));
      const temp = Math.round(clamp(p.temp ?? 25, DHT_RANGE.temp) * 10) / 10;
      const hum = Math.round(clamp(p.hum ?? 60, DHT_RANGE.hum));
      const ok = supply >= 3 && sigs.length > 0;
      moduleResults[p.id] = { powered: supply >= 3, temp, hum };
      if (!(supply >= 1)) say("warn", "c.dhtNoPower");
      else if (supply > 4) say("warn", "c.dht5v");
      else if (supply < 3) say("warn", "c.dhtLowPower", { v });
      if (!sigs.length) say("warn", "c.dhtNoGpio");
      if (ok && supply <= 4) say("ok", "c.dhtOk", { pin: gpioText(sigs[0]), g: sigs[0].gpio, temp, hum });
      sensors.dht.push({ id: p.id, gpio: sigs.map((g) => g.gpio), temp, hum, ok });
    }
  }

  for (const info of gpioPins) {
    const r = gpio[info.gpio];
    if (info.state.mode === "spi") continue;
    if (info.output !== null) {
      const mA = Math.abs(r.current) * 1000;
      if (mA > 50) {
        issues.push({ level: "danger", text: t("c.gpioShort", {
          g: info.gpio, phys: info.phys, out: t(info.output ? "c.high" : "c.low"), other: t(info.output ? "c.low" : "c.high"),
          i: formatCurrent(Math.abs(r.current)) }) });
      } else if (mA > GPIO_MAX_MA) {
        issues.push({ level: "warn", text: t("c.gpioOver", { g: info.gpio, phys: info.phys, i: formatCurrent(Math.abs(r.current)), max: GPIO_MAX_MA }) });
      }
    } else {
      if (r.voltage > 3.6) {
        issues.push({ level: "danger", text: t("c.gpioOverVolt", { g: info.gpio, phys: info.phys, v: r.voltage.toFixed(1) }) });
      }
      if (r.floating && info.state.mode !== "free") {
        issues.push({ level: "warn", text: t("c.floating", { g: info.gpio, phys: info.phys }) });
      }
    }
  }
  for (const s of sources) {
    if ((s.kind === "3V3" || s.kind === "5V") && s.current > 1) {
      issues.push({ level: "danger", text: t("c.supplyShort", { kind: s.kind, i: formatCurrent(s.current) }) });
    }
  }

  // 每個點屬於哪個節點、電壓多少（畫面上滑鼠移到孔上時顯示）
  const pointNet = (point) => netOf(point);
  return {
    leds: Object.fromEntries(ledResults.map((r) => [r.id, r])),
    resistors: Object.fromEntries(resistors.filter((r) => !r.pot && !r.internal)
      .map((r) => [r.part.id, { current: r.current, power: r.current * r.current * r.ohms, ohms: r.ohms }])),
    pots: potResults,
    segs: segResults,
    modules: moduleResults,
    sensors,
    adc,
    gpio,
    issues,
    pointNet,
    voltageOf: (point) => { const net = netOf(point); return net === null ? null : V(net); },
    used,
  };
}

// PWM 時 LED 的平均亮度要乘上工作週期：找出接在這些節點上、正在輸出 PWM 的 GPIO
function pwmDutyFor(nets, gpioPins) {
  for (const info of gpioPins) {
    if (info.state.mode === "output" && info.state.pwm && nets.includes(info.net)) {
      return Math.max(0, Math.min(1, info.state.pwm[1] / 100));
    }
  }
  return 1;
}

// 找出與 LED 串聯的電阻：LED 的某一端節點上只接了這顆 LED 和一個電阻
function findSeries(led, resistors, partPinsOn) {
  for (const [ledNet, otherLedNet] of [[led.a, led.c], [led.c, led.a]]) {
    const parts = partPinsOn(ledNet);
    if (parts.length !== 2) continue;
    const r = resistors.find((x) => !x.pot && !x.internal && x.part === parts.find((m) => m.part !== led.part)?.part);
    if (!r) continue;
    const far = r.a === ledNet ? r.b : r.a;
    // 電阻在 LED 陽極側：電源 → 電阻 → LED → GND；在陰極側：電源 → LED → 電阻 → GND
    if (ledNet === led.a) return { resistor: r, sourceNet: far, groundNet: otherLedNet };
    return { resistor: r, sourceNet: otherLedNet, groundNet: far };
  }
  return null;
}

// MCP3008：檢查電源與 SPI 接線，算出每個通道的電壓與轉換結果
function analyzeMcp3008({ part: p, nets }, { V, hdrNet, members, driven, issues, net3v3, net5v }) {
  const pin = (num) => nets[num - 1];
  const res = { id: p.id, ce: null, ok: false, powered: false, vref: 0, channels: [] };
  const warn = (text, level = "warn") => issues.push({ level, part: p.id, text: t("m.prefix", { text }) });
  if (p.pins.some((pt) => !pt)) {
    warn(t("m.loose"), "info");
    return res;
  }
  // 沒有跨在中間的溝上：上下兩排同一行的腳會被麵包板連在一起
  for (let i = 0; i < 8; i++) {
    if (nets[i] === nets[15 - i]) {
      warn(t("m.gap"));
      return res;
    }
  }

  // 完全還沒接線：給一張對照表就好，不要一次跳出 8 個警告
  const wired = nets.some((n) => n === -1 || n === net3v3 || n === net5v || (members.get(n) || []).length > 1);
  if (!wired) {
    warn(t("m.unwired"), "info");
    for (let i = 0; i < 8; i++) res.channels.push({ connected: false, floating: true, voltage: null, code: null });
    return res;
  }

  const vdd = V(pin(16)), vref = V(pin(15));
  let ok = true;
  if (vdd > 4) {
    warn(t("m.vdd5v"), "danger");
  } else if (!(vdd > 2.7)) {
    warn(t("m.vddMissing"));
    ok = false;
  }
  if (!(vref > 0.5)) {
    warn(t("m.vref"));
  }
  if (pin(14) !== -1) warn(t("m.agnd"));
  if (pin(9) !== -1) { warn(t("m.dgnd")); ok = false; }

  // SPI 接線
  const dout = pin(12), din = pin(11);
  if (dout === hdrNet(19) && din === hdrNet(21)) {
    warn(t("m.swapped"));
    ok = false;
  } else {
    for (const [num, name, phys, target] of [
      [13, "CLK", 23, "GPIO11/SCLK"], [12, "DOUT", 21, "GPIO9/MISO"], [11, "DIN", 19, "GPIO10/MOSI"]]) {
      if (pin(num) !== hdrNet(phys)) { warn(t("m.spiPin", { name, num, target, phys })); ok = false; }
    }
  }
  if (pin(10) === hdrNet(24)) res.ce = 0;
  else if (pin(10) === hdrNet(26)) res.ce = 1;
  else { warn(t("m.cs")); ok = false; }

  res.powered = vdd > 2.7;
  res.vref = Math.max(0, vref);
  res.ok = ok;
  // 類比輸入
  const connectedNet = (net) => net === -1 || net === net3v3 || net === net5v || (members.get(net) || []).length > 1;
  for (let i = 0; i < 8; i++) {
    const net = nets[i];
    const connected = connectedNet(net);
    const floating = !connected || !driven(net, null);
    const v = Math.max(0, V(net));
    const code = res.vref > 0.05 ? Math.max(0, Math.min(1023, Math.floor(v / res.vref * 1024 + 1e-3))) : (v > 0.01 ? 1023 : 0);
    res.channels.push({ connected, floating, voltage: floating ? null : v, code: floating ? null : code });
    if (connected && floating) warn(t("m.chFloat", { ch: i, num: i + 1 }));
    if (!floating && v > res.vref + 0.2 && res.vref > 0.5) warn(t("m.chOver", { ch: i, v: v.toFixed(2) }));
  }
  if (ok) {
    const used = res.channels.map((c, i) => [c, i]).filter(([c]) => c.connected && !c.floating);
    const list = used.map(([c, i]) => t("m.chItem", { ch: i, v: c.voltage.toFixed(2), code: c.code, val: (c.code / 1023).toFixed(2) }))
      .join(t("m.chSep"));
    issues.push({ level: "ok", part: p.id, text: t("m.ok", {
      ce: res.ce, code: `MCP3008(channel=0${res.ce ? ", device=1" : ""})`,
      list: list ? t("c.sentence", { s: list }) : t("m.noChannels") }) });
  }
  return res;
}

export function formatOhms(ohms) {
  if (ohms >= 1e6) return `${+(ohms / 1e6).toFixed(2)}MΩ`;
  if (ohms >= 1e3) return `${+(ohms / 1e3).toFixed(2)}kΩ`;
  return `${ohms}Ω`;
}

export function formatCurrent(amps) {
  const a = Math.abs(amps);
  if (a >= 1) return `${amps.toFixed(2)}A`;
  if (a >= 1e-3) return `${(amps * 1e3).toFixed(1)}mA`;
  return `${(amps * 1e6).toFixed(1)}µA`;
}
