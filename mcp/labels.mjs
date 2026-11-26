// ==================================================================
// 位置的寫法：給 AI 和人看的名稱 ↔ 程式內部的點編號
//
//   麵包板的孔  a10        ↔ bb:a9        （板子上印的行號從 1 開始，程式內部從 0 開始）
//   電源軌      top-:10    ↔ bb:top-:9    （靠近第 10 行的那個孔）
//   Pi 排針     pin11      ↔ hdr:11       （也可以寫 GPIO17）
//
// 工具的輸入和輸出都用左邊的寫法，人照著接到真的麵包板時才不會差一格。
// ==================================================================

import { BB_COLS, HEADER, headerLabel, railHasHole } from "../sim/static/circuit.js";
import { POINTS } from "../sim/static/board.js";

export const RAIL_NAMES = {
  "top+": "上方 + 軌", "top-": "上方 − 軌", "bot-": "下方 − 軌", "bot+": "下方 + 軌",
};

// GPIO 編號 → 實體腳位
const GPIO_TO_PHYS = new Map();
for (const [phys, name] of Object.entries(HEADER)) {
  if (typeof name === "number") GPIO_TO_PHYS.set(name, Number(phys));
}

// 同名的電源腳（GND、3V3、5V）各在哪幾支實體腳位
export function powerPins(name) {
  return Object.entries(HEADER).filter(([, n]) => n === name).map(([phys]) => Number(phys));
}

export function gpioToPhys(gpio) {
  return GPIO_TO_PHYS.get(gpio) ?? null;
}

// 把使用者或 AI 寫的位置轉成內部的點編號。
// 回傳 { id } 或 { error }（error 是給 AI 看的說明，寫出怎麼改）
export function parsePoint(text) {
  if (typeof text !== "string" || !text.trim()) return { error: "位置是空的。寫法：a10、top-:10、pin11 或 GPIO17。" };
  const raw = text.trim();
  const s = raw.replace(/[−–—]/g, "-").replace(/\s+/g, "").toLowerCase();

  let m = /^([a-j])(\d+)$/.exec(s);
  if (m) {
    const col = Number(m[2]);
    if (col < 1 || col > BB_COLS) return { error: `「${raw}」超出麵包板：行號是 1～${BB_COLS}。` };
    return { id: `bb:${m[1]}${col - 1}` };
  }

  m = /^(top|bot)([+-]):?(\d+)$/.exec(s);
  if (m) {
    const rail = `${m[1]}${m[2]}`;
    const col = Number(m[3]);
    if (col < 1 || col > BB_COLS) return { error: `「${raw}」超出麵包板：行號是 1～${BB_COLS}。` };
    if (!railHasHole(col - 1)) {
      return { error: `${RAIL_NAMES[rail]}在第 ${col} 行的位置沒有孔（電源軌每 5 個孔空一格）。請改用 ${rail}:${col - 1} 或 ${rail}:${col + 1}。` };
    }
    return { id: `bb:${rail}:${col - 1}` };
  }

  m = /^(?:pin|實體|phys)(\d+)$/.exec(s);
  if (m) {
    const phys = Number(m[1]);
    if (phys < 1 || phys > 40) return { error: `「${raw}」不存在：Pi 的排針是實體腳位 1～40。` };
    return { id: `hdr:${phys}` };
  }

  m = /^gpio(\d+)$/.exec(s);
  if (m) {
    const phys = gpioToPhys(Number(m[1]));
    if (phys === null) return { error: `「${raw}」不在 40 pin 排針上。可用的是 GPIO0～27。` };
    return { id: `hdr:${phys}` };
  }

  const power = { gnd: "GND", "3v3": "3V3", "3.3v": "3V3", "5v": "5V" }[s];
  if (power) {
    return { error: `${power} 有好幾支腳（實體 ${powerPins(power).join("、")}），請寫成 pin 號碼，例如 pin${powerPins(power)[0]}。` };
  }
  return { error: `看不懂位置「${raw}」。寫法：麵包板 a10（列 a～j、行 1～${BB_COLS}）、電源軌 top+:10／top-:10／bot+:10／bot-:10、排針 pin11 或 GPIO17。` };
}

// 內部點編號 → 工具使用的短寫法（parsePoint 的反向）
export function pointName(id) {
  const p = POINTS.get(id);
  if (!p) return id ?? "（沒插在孔上）";
  if (p.kind === "header") return `pin${p.phys}`;
  if (p.kind === "rail") return `${p.rail}:${p.col + 1}`;
  return `${p.row}${p.col + 1}`;
}

// 內部點編號 → 給人看的說明（接線步驟用）
export function pointText(id) {
  const p = POINTS.get(id);
  if (!p) return "（沒插在孔上）";
  if (p.kind === "header") {
    const name = headerLabel(p.phys);
    return `Pi 實體 ${p.phys}（${name}）`;
  }
  if (p.kind === "rail") return `${RAIL_NAMES[p.rail]}（靠近第 ${p.col + 1} 行）`;
  return `${p.row}${p.col + 1}`;
}

export function isHeader(id) {
  return POINTS.get(id)?.kind === "header";
}

export function isRail(id) {
  return POINTS.get(id)?.kind === "rail";
}

// 排序用：點在麵包板上的行號（排針算在最左邊）
export function pointCol(id) {
  const p = POINTS.get(id);
  if (!p) return Infinity;
  return p.kind === "header" ? -1 : p.col;
}

