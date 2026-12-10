// ==================================================================
// pi-like-os 接線 MCP server：讓 AI 依需求在虛擬麵包板上接線
//
// 啟動方式（stdio）：docker exec -i pi-like-os-mcp-1 node /opt/pisim/mcp/server.mjs
// 每個 AI 對話各自啟動一個；經由 WebSocket 讀寫 sim 上的電路，網頁會即時更新。
//
// 環境變數：
//   PISIM_WS_URL     sim 的 WebSocket（預設 ws://sim:8000/ws；在本機開發時用 ws://localhost:8080/ws）
//   PISIM_MCP_DATA   存杜邦線庫存的資料夾（預設 /data）
// ==================================================================

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import * as z from "zod";
import { PART_TYPES } from "../sim/static/board.js";
import { lessonProgress, validLesson } from "../sim/static/lesson.js";
import { Bridge } from "./bridge.mjs";
import { pointName } from "./labels.mjs";
import {
  EditHistory, WIRE_KINDS, applyOps, emptyCircuit, legName, partLabel, physicalConflicts, wireKind, withPins,
} from "./layout.mjs";
import { addStep, buildLesson, lessonReport } from "./lesson.mjs";
import {
  boardInfo, circuitReport, formatIssues, inventoryReport, liveIssues, newIssues, scenarioReport, wireColorName, wireUsage,
  wiringSteps,
} from "./report.mjs";

const WS_URL = process.env.PISIM_WS_URL || "ws://sim:8000/ws";
const DATA_DIR = process.env.PISIM_MCP_DATA || "/data";
const INVENTORY_FILE = path.join(DATA_DIR, "inventory.json");

const bridge = new Bridge(WS_URL);
const history = new EditHistory(20);

// ------------------------------------------------------------------
// 杜邦線庫存（存在 volume 裡，重開也還在）
// ------------------------------------------------------------------
function loadInventory() {
  try {
    const data = JSON.parse(readFileSync(INVENTORY_FILE, "utf8"));
    if (Object.keys(WIRE_KINDS).every((k) => Number.isInteger(data[k]) && data[k] >= 0)) return data;
  } catch { /* 還沒設定 */ }
  return null;
}

function saveInventory(inventory) {
  mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${INVENTORY_FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(inventory), "utf8");
  renameSync(tmp, INVENTORY_FILE);
}

// ------------------------------------------------------------------
// 回應格式
// ------------------------------------------------------------------
const reply = (text) => ({ content: [{ type: "text", text }] });
const refuse = (text) => ({ content: [{ type: "text", text }], isError: true });
const guard = (fn) => async (args) => {
  try { return await fn(args ?? {}); } catch (e) { return refuse(e.message || String(e)); }
};
const list = (items) => items.map((x) => `- ${x}`);

// ------------------------------------------------------------------
// MCP server
// ------------------------------------------------------------------
const server = new McpServer(
  { name: "pi-like-os-breadboard", version: "1.0.0" },
  {
    instructions: [
      "這個 server 控制 pi-like-os 的虛擬麵包板（http://localhost:8080）。使用者會照虛擬麵包板接到真的麵包板，所以要照實物的規則接。",
      "流程：先呼叫 get_board_info 了解規則和材料包 → 杜邦線庫存沒設定就先問使用者再 set_wire_inventory → get_circuit 看板子上有沒有東西（有就先問使用者要保留還是清空）→ edit_circuit 一次接好 → check_circuit 帶入需求的每個情境驗證 → get_wiring_steps 給使用者照著接。",
      "位置一律用麵包板上印的編號（a10、top-:10），Pi 腳位用 pin11 或 GPIO17。回答使用者時也用這種寫法。",
      "教學模式：使用者想自己接、想學、要一步一步帶的時候，接好並驗證答案電路後呼叫 start_lesson，之後一次只講一步，用 get_lesson 看進度和提示。",
    ].join("\n"),
  },
);

server.registerTool("get_board_info", {
  title: "麵包板規則與材料包",
  description: "取得虛擬麵包板的規則：孔位寫法、哪些孔相通、40 pin 腳位表、每種元件的腳距（附例子）、材料包裡有的元件和阻值、選腳規則、課堂慣例、排版規則、線不夠時怎麼辦，以及目前的杜邦線庫存。開始設計電路前先呼叫一次。",
  annotations: { readOnlyHint: true },
}, guard(async () => reply(boardInfo(loadInventory()))));

server.registerTool("set_wire_inventory", {
  title: "設定杜邦線庫存",
  description: "記下使用者手上有幾條杜邦線（公對公、公對母、母對母）。數字要問使用者，不要自己猜。設定會保存，之後不用再問。",
  inputSchema: {
    male_male: z.number().int().min(0).max(999).describe("公對公（麵包板 ↔ 麵包板）的條數"),
    male_female: z.number().int().min(0).max(999).describe("公對母（Pi 排針 ↔ 麵包板）的條數"),
    female_female: z.number().int().min(0).max(999).describe("母對母（Pi 排針 ↔ Pi 排針）的條數"),
  },
  annotations: { idempotentHint: true },
}, guard(async ({ male_male, male_female, female_female }) => {
  const inventory = { male_male, male_female, female_female };
  try {
    saveInventory(inventory);
  } catch (e) {
    return refuse(`存不了杜邦線庫存（${INVENTORY_FILE}）：${e.message}`);
  }
  const lines = [`已記下：${Object.entries(WIRE_KINDS).map(([k, n]) => `${n} ${inventory[k]} 條`).join("、")}。`];
  try {
    const { circuit } = await bridge.state();
    if (circuit.wires.length) lines.push("", "目前電路的用量：", ...inventoryReport(wireUsage(circuit), inventory).lines);
  } catch { /* 麵包板沒開也可以先記庫存 */ }
  return reply(lines.join("\n"));
}));

server.registerTool("get_circuit", {
  title: "讀取目前的電路",
  description: "讀取虛擬麵包板上目前的電路：每個元件的腳插在哪個孔、每條杜邦線的兩端與種類、哪些腳接在一起（節點）、程式正在使用的 GPIO、杜邦線用量、實物接不出來的地方、目前實際狀態下的問題。使用者可能在網頁上改過，所以每次改電路前都要先讀。",
  annotations: { readOnlyHint: true },
}, guard(async () => {
  const { circuit, pins } = await bridge.state();
  return reply(circuitReport(circuit, pins, loadInventory()));
}));

const OP_SCHEMA = z.object({
  op: z.enum(["place", "wire", "move", "remove"]).describe("place＝插元件、wire＝接杜邦線、move＝移動或轉向元件、remove＝拿掉元件或線"),
  id: z.string().optional().describe("place／wire：新的 id（可省略，會自動取）；move／remove：要改的元件或線的 id"),
  type: z.enum(Object.keys(PART_TYPES)).optional().describe("place：元件種類"),
  at: z.string().optional().describe("place／move：第 1 腳插的孔，例如 b3（用麵包板上印的編號）"),
  rotate: z.number().int().optional().describe("place／move：0、90、180、270（順時針），預設 0"),
  ohms: z.number().optional().describe("place：resistor 的阻值（材料包：100、220、330、1000、10000、47000、100000、1000000；精密電阻另外有 470、2000、2200、3300、4700、20000 等，見 get_board_info）；pot 的阻值（1000、10000、100000）"),
  precision: z.boolean().optional().describe("place：true＝精密電阻（藍色、誤差 1%，HC-SR04 的分壓用 1000 和 2000）"),
  color: z.string().optional().describe("place：LED 的顏色（red、green、yellow、blue）；wire：線色（red、black、yellow、green、blue、orange、white、purple，省略時 GND 黑、電源紅、其他自動選）"),
  common: z.enum(["cathode", "anode"]).optional().describe("place：RGB LED 是共陰極或共陽極，預設 cathode"),
  pos: z.number().min(0).max(1).optional().describe("place：可變電阻的旋鈕位置 0～1，預設 0.5"),
  light: z.number().min(0).max(1).optional().describe("place：光敏電阻受到的光線 0～1（0＝全暗），預設 0.5"),
  distance: z.number().optional().describe("place：HC-SR04 前方物體的距離（cm，2～450，超過 400＝沒有東西），預設 100"),
  temp: z.number().optional().describe("place：DHT11 量到的溫度（0～50 °C），預設 25"),
  hum: z.number().optional().describe("place：DHT11 量到的濕度（20～90 %），預設 60"),
  kind: z.enum(["passive", "active"]).optional().describe("place：蜂鳴器是無源（passive，預設，要用 PWM）或有源（active）"),
  role: z.enum(["jumper"]).optional().describe("place：電阻當跳線用（只能是 100Ω，只用在公對公不夠時）"),
  from: z.string().optional().describe("wire：一端，例如 pin11、GPIO17、a3、top-:2"),
  to: z.string().optional().describe("wire：另一端"),
});

server.registerTool("edit_circuit", {
  title: "修改電路（插元件、接線）",
  description: "一次送多個動作修改虛擬麵包板上的電路。全部動作都正確才會套用（有一個錯就整批不套用，並說明哪一個錯、怎麼改），網頁會即時更新。會擋下實物接不出來的情況（腳沒落在孔上、一個孔插兩個東西、插在電阻或七段顯示器本體蓋住的孔、材料包沒有的阻值）。改完會列出新出現的問題，接著要用 check_circuit 驗證需求。",
  inputSchema: {
    ops: z.array(OP_SCHEMA).min(1).max(200).describe("依序執行的動作"),
  },
}, guard(async ({ ops }) => {
  const { circuit, pins } = await bridge.state();
  const r = applyOps(circuit, ops);
  if (!r.ok) return refuse(["沒有套用任何改動（整批都正確才會套用）：", ...list(r.errors)].join("\n"));

  const before = liveIssues(circuit, pins);
  await bridge.write(r.circuit);
  history.push(circuit, r.circuit);
  const after = liveIssues(r.circuit, pins);

  const c = withPins(r.circuit);
  const lines = [`已套用 ${ops.length} 個動作，網頁上的麵包板已經更新。`];
  const placed = [...r.placed, ...r.moved].map((id) => c.parts.find((p) => p.id === id));
  if (placed.length) {
    lines.push("", "元件位置：", ...list(placed.map((p) => `${partLabel(p)}：${p.pins.map((pt, i) => `${legName(p, i)} ${pointName(pt)}`).join("、")}`)));
  }
  if (r.wired.length) {
    lines.push("", "新的線：", ...list(r.wired.map((id) => c.wires.find((w) => w.id === id))
      .map((w) => `${w.id} ${WIRE_KINDS[wireKind(w.a, w.b)]}（${wireColorName(w.color)}）：${pointName(w.a)} → ${pointName(w.b)}`)));
  }
  if (r.removed.length) lines.push("", `拿掉：${r.removed.join("、")}`);
  lines.push("", "杜邦線用量：", ...inventoryReport(wireUsage(r.circuit), loadInventory()).lines);
  const fresh = formatIssues(newIssues(before, after));
  if (fresh.length) lines.push("", "這次改動新出現的問題（目前實際的腳位狀態下）：", ...fresh);
  if (r.warnings.length) lines.push("", "原本就有的實物問題：", ...list(r.warnings));
  lines.push("", "下一步：用 check_circuit 帶入需求的每個情境驗證；都正確後用 get_wiring_steps 產生接線步驟。");
  return reply(lines.join("\n"));
}));

server.registerTool("clear_circuit", {
  title: "清空電路",
  description: "拿掉麵包板上所有的元件和線。一定要先問使用者，使用者同意後才把 confirmed_by_user 設成 true。清空後可以用 undo 還原。",
  inputSchema: {
    confirmed_by_user: z.boolean().describe("使用者已經同意清空"),
  },
  annotations: { destructiveHint: true },
}, guard(async ({ confirmed_by_user }) => {
  if (confirmed_by_user !== true) return refuse("沒有清空。請先問使用者是否確定要清空麵包板，同意後再把 confirmed_by_user 設成 true。");
  const { circuit } = await bridge.state();
  if (!circuit.parts.length && !circuit.wires.length) return reply("麵包板本來就是空的。");
  const empty = emptyCircuit();
  await bridge.write(empty);
  history.push(circuit, empty);
  return reply(`已清空（拿掉 ${circuit.parts.length} 個元件、${circuit.wires.length} 條線）。要復原可以用 undo。`);
}));

server.registerTool("undo", {
  title: "還原上一步",
  description: "還原這次對話裡 AI 上一次用 edit_circuit 或 clear_circuit 做的改動（最多 20 步）。如果之後使用者在網頁上又改過電路，會先拒絕並說明；使用者確定要還原時，再用 force: true。",
  inputSchema: {
    force: z.boolean().optional().describe("使用者確定要蓋掉網頁上之後的修改"),
  },
  annotations: { destructiveHint: true },
}, guard(async ({ force }) => {
  const { circuit } = await bridge.state();
  const check = history.canUndo(circuit);
  if (!check.ok && !(check.changed && force === true)) {
    return refuse(check.reason + (check.changed ? "如果使用者確定要還原，再用 force: true 呼叫一次。" : ""));
  }
  const previous = history.pop();
  await bridge.write(previous);
  return reply(`已還原上一步：現在有 ${previous.parts.length} 個元件、${previous.wires.length} 條線。還可以再還原 ${history.size} 步。`);
}));

const SCENARIO_SCHEMA = z.object({
  name: z.string().optional().describe("情境名稱，例如「按下按鈕 A」"),
  gpio: z.record(z.string(), z.string()).optional()
    .describe('GPIO 編號 → 狀態，例如 {"17": "high", "5": "input_up"}。狀態：high、low、pwm:50（工作週期 %）、input、input_up、input_down。沒寫的腳用實際狀態'),
  pressed: z.array(z.string()).optional().describe("這個情境按下的按鈕 id"),
  pot: z.record(z.string(), z.number().min(0).max(1)).optional().describe("可變電阻 id → 旋鈕位置 0～1"),
  motion: z.array(z.string()).optional().describe("這個情境偵測到有人的 HC-SR501 id"),
  light: z.record(z.string(), z.number().min(0).max(1)).optional().describe("光敏電阻 id → 光線 0～1（0＝全暗）"),
  distance: z.record(z.string(), z.number()).optional().describe("HC-SR04 id → 前方物體的距離（cm）"),
});

server.registerTool("check_circuit", {
  title: "模擬驗證電路",
  description: "用真正的電路求解（節點電壓法）模擬目前的電路。可以一次給好幾個情境，例如「GPIO17 輸出 high、按下按鈕」和「沒按」，確認 LED 亮不亮、七段顯示器顯示什麼、電流多少、輸入腳讀到 0 還是 1、MCP3008 讀到多少、蜂鳴器響不響、HC-SR04 和 DHT11 程式量不量得到，以及危險／警告／提醒。不給情境時，用目前實際的腳位狀態（程式正在跑的話就是程式設定的狀態）。電路上有 MCP3008 時，SPI0 的腳自動當成 SPI 使用中。",
  inputSchema: {
    scenarios: z.array(SCENARIO_SCHEMA).max(20).optional().describe("要模擬的情境；省略＝目前實際狀態"),
  },
  annotations: { readOnlyHint: true },
}, guard(async ({ scenarios }) => {
  const { circuit, pins } = await bridge.state();
  if (!circuit.parts.length && !circuit.wires.length) return reply("麵包板上沒有東西。");
  const results = scenarios?.length
    ? scenarios.map((s, i) => scenarioReport(circuit, pins, s, `情境 ${i + 1}${s.name ? `：${s.name}` : ""}`))
    : [scenarioReport(circuit, pins, {}, "目前的實際狀態")];
  const text = results.map((r) => r.text).join("\n\n");
  return results.some((r) => !r.ok) ? refuse(text) : reply(text);
}));

server.registerTool("get_wiring_steps", {
  title: "產生接線步驟",
  description: "把虛擬麵包板上的電路寫成使用者照著接到真的麵包板的步驟：材料清單（元件、三種杜邦線各要幾條、夠不夠），先插元件（由左到右，註明 LED 長腳、MCP3008 缺口方向），再接 GND 和電源，最後接訊號線。位置用麵包板上印的編號。電路還有問題時會在最前面警告。",
  annotations: { readOnlyHint: true },
}, guard(async () => {
  const { circuit, pins } = await bridge.state();
  return reply(wiringSteps(circuit, pins, loadInventory()));
}));

// ------------------------------------------------------------------
// 教學模式：答案電路存在課程裡，麵包板清空讓學生一步一步自己接
// ------------------------------------------------------------------
const STEP_SCHEMA = z.object({
  id: z.string().describe("答案電路裡元件或線的 id（get_circuit、edit_circuit 的輸出裡有）"),
  note: z.string().max(400).optional().describe("給學生看的說明：這一步為什麼這樣接（一兩句話，用使用者的語言）"),
});

server.registerTool("start_lesson", {
  title: "開始教學模式",
  description: "把麵包板上目前的電路（先用 edit_circuit 接好、用 check_circuit 驗證過的答案）變成一堂課，帶學生一步一步自己接。"
    + "開始後網頁上的麵包板會清空，只顯示目前這一步（閃爍的元件或線）和步驟說明。學生可以在虛擬麵包板上照著放（接對了自動到下一步），"
    + "或接在真的麵包板上再按「我在真的麵包板接好了」。學生接錯時，網頁有「提示」和「看答案」兩個按鈕。"
    + "steps 依教學的順序排，每個元件和線剛好一步；每一步最好寫 note。使用者說想自己接、想學、要一步一步帶的時候用。",
  inputSchema: {
    title: z.string().max(60).describe("這堂課的名稱，例如「按鈕控制 LED」"),
    steps: z.array(STEP_SCHEMA).max(200).optional()
      .describe("步驟（依序）。建議先把 GND、電源接到電源軌，再一組一組接（例如電阻 → LED → GPIO 線 → GND 線）。省略時照接線步驟的順序、沒有說明"),
  },
}, guard(async ({ title, steps }) => {
  const { circuit, pins, lesson: old } = await bridge.state();
  if (validLesson(old)) {
    const p = lessonProgress(old, circuit);
    if (!p.finished) return refuse(`已經有一堂課在進行（${old.title}，第 ${p.current + 1}／${p.total} 步）。要換新的，先呼叫 end_lesson。`);
  }
  const problems = [
    ...physicalConflicts(circuit).map((x) => `- ${x.text}`),
    ...formatIssues(liveIssues(circuit, pins), ["danger"]),
  ];
  if (withPins(circuit).parts.some((p) => p.pins.some((pt) => !pt))) problems.push("- 有元件的腳沒插在孔上。");
  if (problems.length) return refuse(["答案電路還有問題，先修好再開始教學：", ...problems].join("\n"));
  const r = buildLesson(circuit, { title, steps });
  if (r.errors) return refuse(["沒有開始教學：", ...list(r.errors)].join("\n"));

  // 先清空麵包板再送課程，網頁才不會先把答案當成學生接好的
  const empty = emptyCircuit();
  await bridge.write(empty);
  history.push(circuit, empty);
  await bridge.writeLesson(r.lesson);
  return reply([
    `教學開始：「${r.lesson.title}」，共 ${r.lesson.steps.length} 步。網頁上的麵包板已經清空（答案存在課程裡），第 1 步正在閃。`,
    "",
    "帶學生的方法：",
    "- 一次只講一步：要做什麼、為什麼。",
    "- 學生說接好了：呼叫 get_lesson 看進度。在虛擬麵包板上接對了會自動到下一步；接在真的麵包板上的，請學生按網頁上的「我在真的麵包板接好了」，或由你呼叫 confirm_step。",
    "- 學生接錯：先給 get_lesson 裡的「提示」，學生要答案再給「答案」。",
    "- 全部接好後，請學生執行程式測試，再呼叫 end_lesson。",
    "",
    lessonReport(r.lesson, empty).text,
  ].join("\n"));
}));

server.registerTool("get_lesson", {
  title: "教學進度",
  description: "讀取教學模式的進度：每一步接好了沒、目前這一步要做什麼和說明、學生放錯的東西，以及「提示」（先給學生這個）和「答案」（學生要求才給）。學生說接好了、卡住了、或問下一步時呼叫。",
  annotations: { readOnlyHint: true },
}, guard(async () => {
  const { circuit, pins, lesson } = await bridge.state();
  if (!validLesson(lesson)) return reply("現在沒有在教學。要開始：先用 edit_circuit 接好答案電路、check_circuit 驗證，再呼叫 start_lesson。");
  const danger = formatIssues(liveIssues(circuit, pins), ["danger"]);
  const { text } = lessonReport(lesson, circuit);
  return reply(danger.length ? `${text}\n\n## 危險（先處理）\n${danger.join("\n")}` : text);
}));

server.registerTool("confirm_step", {
  title: "學生在真的麵包板上接好了這一步",
  description: "學生在真的麵包板上接好目前這一步、跟你說接好了的時候用：把這一步放到虛擬麵包板上（兩邊保持一樣），再回傳下一步。step 填目前的步驟編號，避免跳錯步。學生在虛擬麵包板上接的不用呼叫，網頁會自己判斷。",
  inputSchema: {
    step: z.number().int().min(1).describe("目前這一步的編號（從 1 開始，get_lesson 裡的「目前是第幾步」）"),
  },
}, guard(async ({ step }) => {
  const { circuit, lesson } = await bridge.state();
  if (!validLesson(lesson)) return refuse("現在沒有在教學。");
  const p = lessonProgress(lesson, circuit);
  if (p.finished) return refuse("全部步驟都接好了，不用再確認。");
  if (step !== p.current + 1) {
    return refuse(`目前是第 ${p.current + 1} 步，不是第 ${step} 步（可能有人在網頁上改過）。先用 get_lesson 看進度。`);
  }
  const next = addStep(lesson, circuit, p.current);
  await bridge.write(next);
  history.push(circuit, next);
  return reply(`已經把第 ${step} 步放到虛擬麵包板上。\n\n${lessonReport(lesson, next).text}`);
}));

server.registerTool("end_lesson", {
  title: "結束教學模式",
  description: "結束教學模式。show_answer: true 會把完整的答案電路放回麵包板（蓋掉學生接的，可以用 undo 還原）；省略時保留學生接的電路。",
  inputSchema: {
    show_answer: z.boolean().optional().describe("把答案電路放回麵包板"),
  },
}, guard(async ({ show_answer }) => {
  const { circuit, lesson } = await bridge.state();
  if (!lesson) return reply("現在沒有在教學。");
  const done = validLesson(lesson) ? lessonProgress(lesson, circuit) : null;
  await bridge.writeLesson(null);
  const lines = [`已結束教學「${lesson.title ?? ""}」${done ? `（接好了 ${done.doneCount}／${done.total} 步）` : ""}。`];
  if (show_answer === true && validLesson(lesson)) {
    await bridge.write(lesson.target);
    history.push(circuit, lesson.target);
    lines.push("答案電路已經放回麵包板（學生接的可以用 undo 還原）。");
  } else {
    lines.push("麵包板上保留學生接的電路。");
  }
  return reply(lines.join("\n"));
}));

// ------------------------------------------------------------------
// 啟動：AI 用戶端關掉時（stdin 結束）就結束程式
// ------------------------------------------------------------------
const quit = () => { bridge.close(); process.exit(0); };
process.stdin.on("end", quit);
process.stdin.on("close", quit);
await server.connect(new StdioServerTransport());
console.error(`pi-like-os 接線 MCP server 已啟動（sim：${WS_URL}）`);
