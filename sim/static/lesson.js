// ==================================================================
// 教學模式：AI 先接好「答案」電路，再一步一步帶學生接（虛擬麵包板或真的麵包板都可以）
//
//   lesson = {
//     id: 1765350000000,                           // 開始的時間（用來分辨是不是同一堂）
//     title: "按鈕控制 LED",
//     target: { version: 2, parts: [...], wires: [...] },   // 答案電路（跟存檔同格式）
//     steps: [{ ref: "r1", note: "為什麼這樣接" }, ...],     // ref＝答案裡元件或線的 id；note 是 AI 寫的說明
//   }
//
// 進度不存檔：每次電路改變，就比對學生的電路和答案。
//   - 元件：種類和數值一樣，每支腳插在「相通的孔」就算對
//     （同一行 a～e 或 f～j 的 5 個孔、同一條電源軌、Pi 上同名的 GND／3V3／5V）
//   - 線：兩端各接在相通的孔就算對（不分方向，不管顏色）
//   第一個還沒接好的步驟就是目前這一步；學生把東西拿掉，進度就退回去。
//   沒有對應到任何步驟的東西＝放錯的東西（網頁用紅圈標出來）。
//
// 網頁（app.js）和接線 MCP（mcp/lesson.mjs）都用這個檔案，算出來的結果一樣。
// ==================================================================

import { POINTS, pinsToPoints, pinLabel } from "./board.js";
import { HEADER, colorName, formatOhms } from "./circuit.js";
import { t as translate } from "./i18n.js";

// 中文和英文、數字相鄰時自動加空格（「要用220Ω」→「要用 220Ω」），範本裡就不用猜名稱開頭是中文還是英文
const CJK = "\u3400-\u9fff\uf900-\ufaff";
const BEFORE = new RegExp(`([${CJK}])([A-Za-z0-9Ω])`, "g");
const AFTER = new RegExp(`([A-Za-z0-9Ω])([${CJK}])`, "g");
const t = (key, params) => translate(key, params).replace(BEFORE, "$1 $2").replace(AFTER, "$1 $2");

// 不分方向的元件：腳的位置只看「插在哪幾組孔」，不看哪一支是第 1 腳
const UNORDERED = new Set(["resistor", "ldr", "button"]);

// 要一樣才算對的數值（光線、距離、溫溼度是環境，不用一樣）
const VALUE_OF = {
  resistor: (p) => `${p.ohms}${p.precision ? "p" : ""}`,
  led: (p) => p.color || "red",
  rgbled: (p) => p.common || "cathode",
  pot: (p) => p.ohms || 10000,
  buzzer: (p) => p.kind || "passive",
};
const valueOf = (p) => String(VALUE_OF[p.type]?.(p) ?? "");

// ------------------------------------------------------------------
// 孔的分組：同一組的孔是相通的
// ------------------------------------------------------------------
export function groupOf(id) {
  const p = POINTS.get(id);
  if (!p) return null;
  if (p.kind === "header") {
    const name = HEADER[p.phys];
    return typeof name === "string" ? `hdr:${name}` : id;      // GND、3V3、5V 有好幾支，都相通
  }
  if (p.kind === "rail") return `rail:${p.rail}`;
  return `col:${p.col}:${"abcde".includes(p.row) ? "top" : "bottom"}`;
}

const legGroups = (p) => pinsToPoints(p).map((pt) => (pt ? groupOf(pt) : null));

// 答案裡 id＝ref 的元件或線
export function targetItem(lesson, ref) {
  const part = lesson?.target?.parts?.find((p) => p.id === ref);
  if (part) return { kind: "part", item: part };
  const wire = lesson?.target?.wires?.find((w) => w.id === ref);
  return wire ? { kind: "wire", item: wire } : null;
}

// 網頁收到的 lesson 能不能用（每一步都要找得到答案裡的東西）
export function validLesson(lesson) {
  return !!lesson && Array.isArray(lesson.steps) && lesson.steps.length > 0
    && Array.isArray(lesson.target?.parts) && Array.isArray(lesson.target?.wires)
    && lesson.steps.every((s) => targetItem(lesson, s?.ref));
}

// ------------------------------------------------------------------
// 比對
// ------------------------------------------------------------------
function sameLegs(type, want, got) {
  if (got.some((g) => g === null) || want.length !== got.length) return false;
  if (UNORDERED.has(type)) return [...want].sort().join("|") === [...got].sort().join("|");
  if (want.join("|") === got.join("|")) return true;
  // 可變電阻兩端的腳對調也可以（只是轉的方向相反）
  return type === "pot" && [...want].reverse().join("|") === got.join("|");
}

export function samePart(want, got) {
  return want.type === got.type && valueOf(want) === valueOf(got) && sameLegs(want.type, legGroups(want), legGroups(got));
}

export function sameWire(want, got) {
  const w = [groupOf(want.a), groupOf(want.b)].sort().join("|");
  return w === [groupOf(got.a), groupOf(got.b)].sort().join("|");
}

// 學生的電路做到第幾步
//   done[i]：第 i 步對應到學生電路裡的哪個元件或線（還沒接好是 null）
//   current：目前這一步（從 0 開始；全部接好是 null）
//   extras：沒有對應到任何步驟的東西 [{ kind, item }]
export function lessonProgress(lesson, circuit) {
  const used = new Set();
  const done = lesson.steps.map((step) => {
    const el = targetItem(lesson, step.ref);
    if (!el) return null;
    const pool = el.kind === "part" ? circuit.parts : circuit.wires;
    const same = el.kind === "part" ? samePart : sameWire;
    const hit = pool.find((x) => !used.has(`${el.kind}:${x.id}`) && same(el.item, x));
    if (!hit) return null;
    used.add(`${el.kind}:${hit.id}`);
    return hit.id;
  });
  const first = done.findIndex((x) => x === null);
  const extras = [
    ...circuit.parts.filter((p) => !used.has(`part:${p.id}`)).map((item) => ({ kind: "part", item })),
    ...circuit.wires.filter((w) => !used.has(`wire:${w.id}`)).map((item) => ({ kind: "wire", item })),
  ];
  return {
    done, extras,
    doneCount: done.filter((x) => x !== null).length,
    total: done.length,
    current: first === -1 ? null : first,
    finished: first === -1,
  };
}

// 放錯的東西裡，最像目前這一步的那一個（一樣像就選最後放的）
function attemptFor(el, extras) {
  let best = null, bestScore = 0;
  for (const x of extras) {
    if (x.kind !== el.kind) continue;
    let score;
    if (el.kind === "wire") {
      const want = [groupOf(el.item.a), groupOf(el.item.b)];
      score = 1 + [x.item.a, x.item.b].filter((e) => want.includes(groupOf(e))).length;
    } else {
      const want = legGroups(el.item);
      score = 1 + (x.item.type === el.item.type ? 10 : 0) + (valueOf(x.item) === valueOf(el.item) ? 5 : 0)
        + legGroups(x.item).filter((g, i) => g !== null && g === want[i]).length;
    }
    if (score >= bestScore) { best = x.item; bestScore = score; }
  }
  return best;
}

// ------------------------------------------------------------------
// 文字（目前的語言）
// ------------------------------------------------------------------

// 孔的短名稱：a3、上方 － 軌（第 2 行附近）、Pi 實體腳位 11（GPIO17）
export function pointLabel(id) {
  const p = POINTS.get(id);
  if (!p) return id;
  if (p.kind === "header") {
    const name = HEADER[p.phys];
    return t("lesson.ptHeader", { phys: p.phys, name: typeof name === "number" ? `GPIO${name}` : name });
  }
  if (p.kind === "rail") return t("lesson.ptRail", { ...railWords(p), col: p.col + 1 });
  return `${p.row}${p.col + 1}`;
}

function railWords(p) {
  return {
    side: t(p.rail.startsWith("top") ? "lesson.top" : "lesson.bottom"),
    sign: t(p.rail.endsWith("+") ? "point.plus" : "point.minus"),
  };
}

export function partName(p) {
  if (p.type === "resistor") return t(p.precision ? "lesson.precision" : "lesson.resistor", { r: formatOhms(p.ohms) });
  if (p.type === "led") return t("lesson.led", { color: colorName(p.color || "red") });
  if (p.type === "pot") return t("lesson.pot", { r: formatOhms(p.ohms || 10000) });
  if (p.type === "buzzer") return t("lesson.buzzer", { kind: t(p.kind === "active" ? "lesson.active" : "lesson.passive") });
  return t(`part.${p.type}`);
}

// 每支腳插哪個孔（腳很多的 MCP3008、七段顯示器只寫第一支和最後一支）
function legsText(p) {
  const pts = pinsToPoints(p);
  const n = pts.length;
  if (UNORDERED.has(p.type) && n === 2) return t("lesson.twoLegs", { a: pointLabel(pts[0]), b: pointLabel(pts[1]) });
  const idx = n > 4 ? [0, n - 1] : pts.map((_, i) => i);
  const list = idx.map((i) => t("lesson.leg", { leg: pinLabel(p.type, i), at: pointLabel(pts[i]) })).join(t("lesson.sep"));
  return n > 4 ? t("lesson.manyLegs", { list, n }) : list;
}

const isHeader = (id) => POINTS.get(id)?.kind === "header";
const wireKindKey = (w) => (isHeader(w.a) && isHeader(w.b) ? "lesson.ff" : isHeader(w.a) || isHeader(w.b) ? "lesson.mf" : "lesson.mm");
// Pi 那一端寫在前面（跟接線步驟一樣）
const wireEnds = (w) => (isHeader(w.b) && !isHeader(w.a) ? [w.b, w.a] : [w.a, w.b]);

// 第 index 步要做的事
export function stepText(lesson, index) {
  const el = targetItem(lesson, lesson.steps[index].ref);
  if (el.kind === "part") return t("lesson.placePart", { name: partName(el.item), legs: legsText(el.item) });
  const [a, b] = wireEnds(el.item);
  return t("lesson.wire", { kind: t(wireKindKey(el.item)), a: pointLabel(a), b: pointLabel(b) });
}

// 第 index 步要放的東西（「我在真的麵包板接好了」時，網頁照這個放上去）
export function stepItem(lesson, index) {
  const el = targetItem(lesson, lesson.steps[index].ref);
  return { kind: el.kind, item: { ...el.item } };
}

// 答案電路裡，這個孔是做什麼用的（不直接說孔的位置）
function roleOf(lesson, id) {
  const p = POINTS.get(id);
  if (p.kind === "header") {
    const name = HEADER[p.phys];
    return t("lesson.roleHeader", { name: typeof name === "number" ? `GPIO${name}` : name });
  }
  if (p.kind === "rail") return t("lesson.roleRail", railWords(p));
  const g = groupOf(id);
  for (const part of lesson.target.parts) {
    const i = pinsToPoints(part).findIndex((pt) => pt && groupOf(pt) === g);
    if (i >= 0) return t("lesson.roleLeg", { name: partName(part), leg: pinLabel(part.type, i) });
  }
  return t("lesson.roleHole", { col: p.col + 1, group: "abcde".includes(p.row) ? "a–e" : "f–j" });
}

// 整個元件放偏了幾行（每支腳都往同一邊差一樣的行數、沒有跨到溝槽另一邊）：右邊為正，不是的話回傳 0
function columnShift(want, got) {
  const pts = (p) => pinsToPoints(p).map((id) => (id ? POINTS.get(id) : null));
  let a = pts(want), b = pts(got);
  if ([...a, ...b].some((p) => !p || p.kind !== "hole")) return 0;
  if (UNORDERED.has(want.type)) {
    const order = (x, y) => x.col - y.col || x.row.localeCompare(y.row);
    a = [...a].sort(order);
    b = [...b].sort(order);
  }
  const top = (p) => "abcde".includes(p.row);
  const d = b[0].col - a[0].col;
  return d && a.every((p, i) => b[i].col - p.col === d && top(b[i]) === top(p)) ? d : 0;
}

function partHelp(want, got, level) {
  if (got.type !== want.type || valueOf(got) !== valueOf(want)) {
    if (level === "answer") return t("lesson.answerSwap", { want: partName(want), got: partName(got), legs: legsText(want) });
    return t(got.type !== want.type ? "lesson.hintType" : "lesson.hintValue", { want: partName(want), got: partName(got) });
  }
  if (level === "answer") {
    const here = pinsToPoints(got).map((pt) => (pt ? pointLabel(pt) : "?")).join(t("lesson.sep"));
    return t("lesson.answerPart", { legs: legsText(want), got: here });
  }
  const shift = columnShift(want, got);
  if (shift) return t("lesson.hintShift", { n: Math.abs(shift), dir: t(shift > 0 ? "lesson.left" : "lesson.right") });
  const w = legGroups(want), g = legGroups(got);
  if (!UNORDERED.has(want.type) && w.length >= 2 && [...w].reverse().join("|") === g.join("|")) {
    return t(want.type === "led" ? "lesson.hintReversedLed" : "lesson.hintReversed");
  }
  if (UNORDERED.has(want.type)) {
    const left = [...w];
    let ok = 0;
    for (const x of g) {
      const i = left.indexOf(x);
      if (x !== null && i >= 0) { ok++; left.splice(i, 1); }
    }
    return ok ? t("lesson.hintSomeLegs", { ok, bad: g.length - ok }) : t("lesson.hintLegsAll");
  }
  const okLegs = w.map((x, i) => x === g[i]);
  if (!okLegs.some(Boolean)) return t("lesson.hintLegsAll");
  const names = (flag) => okLegs.map((v, i) => (v === flag ? pinLabel(want.type, i) : null)).filter(Boolean).join(t("lesson.sep"));
  return t("lesson.hintLegs", { ok: names(true), bad: names(false) });
}

function wireHelp(lesson, want, got, level) {
  if (level === "answer") {
    const [a, b] = wireEnds(want), [ga, gb] = wireEnds(got);
    return t("lesson.answerWire", { a: pointLabel(a), b: pointLabel(b), gotA: pointLabel(ga), gotB: pointLabel(gb) });
  }
  const wa = groupOf(want.a), wb = groupOf(want.b);
  let text;
  const okEnd = [got.a, got.b].find((e) => [wa, wb].includes(groupOf(e)));
  if (okEnd) {
    const other = groupOf(okEnd) === wa ? want.b : want.a;
    text = t("lesson.hintWireOneEnd", { ok: pointLabel(okEnd), role: roleOf(lesson, other) });
  } else {
    const [a, b] = wireEnds(want);
    text = t("lesson.hintWireNone", { a: roleOf(lesson, a), b: roleOf(lesson, b) });
  }
  // 接到排針，但不是對的那一支：多半是把 GPIO 編號當成實體腳位
  const wrongHeader = [got.a, got.b].some((e) => isHeader(e) && ![wa, wb].includes(groupOf(e)));
  if (wrongHeader && (isHeader(want.a) || isHeader(want.b))) text += t("lesson.join") + t("lesson.hintHeader");
  return text;
}

// 目前這一步的提示（level＝"hint"：說哪裡不對；"answer"：說正確的孔）
//   回傳 { text, attempt }，attempt 是學生放錯、被拿來比較的那個元件或線（沒有就是 null）
export function stepHelp(lesson, progress, level = "hint") {
  if (progress.finished) return { text: "", attempt: null };
  const el = targetItem(lesson, lesson.steps[progress.current].ref);
  const got = attemptFor(el, progress.extras);
  if (!got) {
    const text = level === "answer" ? t("lesson.answerNothing", { text: stepText(lesson, progress.current) }) : t("lesson.hintNothing");
    return { text, attempt: null };
  }
  const text = el.kind === "part" ? partHelp(el.item, got, level) : wireHelp(lesson, el.item, got, level);
  return { text, attempt: { kind: el.kind, id: got.id } };
}

// 放錯的東西插在哪些孔（網頁畫紅圈）
export function extraPoints(progress) {
  return progress.extras.flatMap((x) => (x.kind === "part" ? pinsToPoints(x.item).filter(Boolean) : [x.item.a, x.item.b]));
}
