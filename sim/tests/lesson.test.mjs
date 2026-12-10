// 教學模式的比對與提示（sim/static/lesson.js）：node sim/tests/lesson.test.mjs
import assert from "node:assert/strict";
import { POINTS, pinPositions } from "../static/board.js";
import { setLang } from "../static/i18n.js";
import { extraPoints, lessonProgress, stepHelp, stepText, validLesson } from "../static/lesson.js";

// 第 1 腳插在 hole（內部編號，例如 bb:b2＝板子上的 b3）的元件
function part(id, type, hole, extra = {}) {
  const rot = extra.rot || 0;
  const [first] = pinPositions({ type, x: 0, y: 0, rot });
  const p = POINTS.get(hole);
  return { id, type, x: p.x - first.x, y: p.y - first.y, rot, ...extra };
}
const wire = (id, a, b) => ({ id, a, b });

// 答案：GND → 上方 − 軌；220Ω 在 b3–b7；紅色 LED 長腳 e7、短腳 e8；GPIO17 → a3；a8 → 上方 − 軌
const TARGET = {
  version: 2,
  parts: [part("r1", "resistor", "bb:b2", { ohms: 220 }), part("led1", "led", "bb:e6", { color: "red" })],
  wires: [wire("gnd", "hdr:6", "bb:top-:1"), wire("sig", "hdr:11", "bb:a2"), wire("ret", "bb:a7", "bb:top-:7")],
};
const LESSON = {
  id: 1, title: "LED", target: TARGET,
  steps: [{ ref: "gnd" }, { ref: "r1", note: "限流" }, { ref: "led1" }, { ref: "sig" }, { ref: "ret" }],
};
const board = (parts = [], wires = []) => ({ parts, wires });

const tests = {
  "空的麵包板：第 1 步，還沒有東西"() {
    const p = lessonProgress(LESSON, board());
    assert.equal(p.current, 0);
    assert.equal(p.doneCount, 0);
    assert.equal(stepText(LESSON, 0), "接一條公對母杜邦線：Pi 實體腳位 6（GND） → 上方 － 軌（第 2 行附近）");
    assert.match(stepHelp(LESSON, p, "hint").text, /還沒看到這一步/);
    assert.equal(stepHelp(LESSON, p, "hint").attempt, null);
  },

  "相通的孔都算對：別支 GND、電源軌別的孔、同一排別的列"() {
    const p = lessonProgress(LESSON, board(
      [part("x", "resistor", "bb:c2", { ohms: 220 })],          // c3–c7（跟 b3–b7 相通）
      [wire("w", "bb:top-:4", "hdr:9")],                        // 實體 9 也是 GND；方向相反也可以
    ));
    assert.deepEqual(p.done, ["w", "x", null, null, null]);
    assert.equal(p.current, 2);
    assert.equal(p.extras.length, 0);
  },

  "順序不對也記得：先放後面的步驟，目前還是第一個沒做的"() {
    const p = lessonProgress(LESSON, board([part("l", "led", "bb:d6", { color: "red" })]));
    assert.deepEqual(p.done, [null, null, "l", null, null]);
    assert.equal(p.current, 0);
  },

  "全部接好：finished"() {
    const p = lessonProgress(LESSON, board(TARGET.parts, TARGET.wires));
    assert.equal(p.finished, true);
    assert.equal(p.current, null);
    assert.equal(stepHelp(LESSON, p).text, "");
  },

  "電阻值不對：提示說要用哪一個；答案說換掉並給孔位"() {
    const base = [wire("w", "hdr:6", "bb:top-:1")];
    const p = lessonProgress(LESSON, board([part("x", "resistor", "bb:b2", { ohms: 1000 })], base));
    assert.equal(p.current, 1);
    const hint = stepHelp(LESSON, p, "hint");
    assert.deepEqual(hint.attempt, { kind: "part", id: "x" });
    assert.equal(hint.text, "種類對了，但這一步要用 220Ω 電阻，你放的是 1kΩ 電阻。");
    assert.equal(stepHelp(LESSON, p, "answer").text, "把 1kΩ 電阻換成 220Ω 電阻：兩支腳插 b3 和 b7（不分方向）。");
    // 精密電阻和一般電阻不一樣
    const q = lessonProgress(LESSON, board([part("x", "resistor", "bb:b2", { ohms: 220, precision: true })], base));
    assert.equal(q.current, 1);
    assert.match(stepHelp(LESSON, q).text, /220Ω 精密電阻/);
  },

  "LED 反了：提示說方向；看答案給正確的孔和現在的孔"() {
    const p = lessonProgress(LESSON, board(
      [TARGET.parts[0], part("l", "led", "bb:e7", { color: "red", rot: 2 })],   // 長腳 e8、短腳 e7
      [TARGET.wires[0]],
    ));
    assert.equal(p.current, 2);
    assert.match(stepHelp(LESSON, p, "hint").text, /LED 的方向反了/);
    assert.equal(stepHelp(LESSON, p, "answer").text,
      "正確位置：長腳（＋，陽極）插 e7、短腳（－，陰極）插 e8。你現在插在 e8、e7。");
  },

  "LED 只有一支腳對：說哪一支對、哪一支不對"() {
    const p = lessonProgress(LESSON, board(
      [TARGET.parts[0], part("l", "led", "bb:e6", { color: "red", rot: 3 })],    // 長腳 e7 對、短腳轉到 d7
      [TARGET.wires[0]],
    ));
    assert.equal(p.current, 2);
    assert.equal(stepHelp(LESSON, p).text, "長腳（＋，陽極）的位置對了；短腳（－，陰極）不對。");
  },

  "整個放偏：說往哪邊移幾行（不說孔）"() {
    const p = lessonProgress(LESSON, board([part("x", "resistor", "bb:a4", { ohms: 220 })], [TARGET.wires[0]]));
    assert.equal(stepHelp(LESSON, p).text, "腳的距離和方向都對了，只是整個要往左移 2 行。");
    const q = lessonProgress(LESSON, board(
      [TARGET.parts[0], part("l", "led", "bb:c7", { color: "red" })], [TARGET.wires[0]]));
    assert.equal(stepHelp(LESSON, q).text, "腳的距離和方向都對了，只是整個要往左移 1 行。");
    // 跨到溝槽另一邊不算放偏
    const r = lessonProgress(LESSON, board([TARGET.parts[0], part("l", "led", "bb:f6", { color: "red" })], [TARGET.wires[0]]));
    assert.equal(stepHelp(LESSON, r).text, "每一支腳都不在對的位置。數清楚是第幾行、哪一列（看孔旁邊印的數字和字母）。");
  },

  "線：一端對時說另一端要接到哪裡（不直接說孔）；接錯 GPIO 提醒編號"() {
    const p = lessonProgress(LESSON, board([...TARGET.parts], [TARGET.wires[0], wire("bad", "hdr:12", "bb:a2")]));
    assert.equal(p.current, 3);
    const hint = stepHelp(LESSON, p, "hint").text;
    assert.match(hint, /^a3 那一端對了；另一端要接到 Pi 的 GPIO17。注意：GPIO 編號和實體腳位編號不一樣/);
    assert.equal(stepHelp(LESSON, p, "answer").text,
      "正確接法：Pi 實體腳位 11（GPIO17） → a3。你現在接在 Pi 實體腳位 12（GPIO18） → a3。");
    // 兩端都錯：說這條線把什麼接到什麼（用答案裡的元件描述）
    const q = lessonProgress(LESSON, board([...TARGET.parts], [TARGET.wires[0], TARGET.wires[1], wire("bad", "bb:a20", "bb:top+:20")]));
    assert.equal(q.current, 4);
    assert.equal(stepHelp(LESSON, q).text, "兩端都不對。這條線要把紅色 LED 的短腳（－，陰極）那一排接到上方 － 軌。");
  },

  "放錯的東西：紅圈畫在它的腳上"() {
    const p = lessonProgress(LESSON, board([part("x", "resistor", "bb:b30", { ohms: 220 })], [wire("w", "hdr:6", "bb:top-:1")]));
    assert.deepEqual(extraPoints(p).sort(), ["bb:b30", "bb:b34"]);
  },

  "validLesson：步驟要找得到答案裡的東西"() {
    assert.equal(validLesson(LESSON), true);
    assert.equal(validLesson(null), false);
    assert.equal(validLesson({ ...LESSON, steps: [] }), false);
    assert.equal(validLesson({ ...LESSON, steps: [{ ref: "nope" }] }), false);
  },

  "英文"() {
    setLang("en");
    try {
      assert.equal(stepText(LESSON, 1), "Place the 220Ω resistor: legs in b3 and b7 (either way)");
      const p = lessonProgress(LESSON, board([...TARGET.parts], [TARGET.wires[0], wire("bad", "hdr:12", "bb:a2")]));
      assert.equal(stepHelp(LESSON, p).text,
        "The end at a3 is correct. The other end goes to the Pi GPIO17. Note: GPIO numbers are not physical pin numbers. Move the mouse over a header pin to see its name.");
      for (const i of [0, 1, 2, 3, 4]) assert.doesNotMatch(stepText(LESSON, i), /[一-鿿]/);
    } finally {
      setLang("zh");
    }
  },
};

let failed = 0;
for (const [name, fn] of Object.entries(tests)) {
  try { fn(); console.log("✓", name); }
  catch (e) { failed++; console.log("✗", name, "\n   ", e.message); }
}
console.log(failed ? `${failed} 個測試失敗` : "全部通過");
process.exit(failed ? 1 : 0);
