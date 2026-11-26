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
import { Bridge } from "./bridge.mjs";
import { pointName } from "./labels.mjs";
import { EditHistory, WIRE_KINDS, applyOps, emptyCircuit, legName, partLabel, wireKind, withPins } from "./layout.mjs";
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
  ohms: z.number().optional().describe("place：resistor 的阻值（材料包：100、220、330、1000、10000、47000、100000、1000000）；pot 的阻值（1000、10000、100000）"),
  color: z.string().optional().describe("place：LED 的顏色（red、green、yellow、blue）；wire：線色（red、black、yellow、green、blue、orange、white、purple，省略時 GND 黑、電源紅、其他自動選）"),
  common: z.enum(["cathode", "anode"]).optional().describe("place：RGB LED 是共陰極或共陽極，預設 cathode"),
  pos: z.number().min(0).max(1).optional().describe("place：可變電阻的旋鈕位置 0～1，預設 0.5"),
  role: z.enum(["jumper"]).optional().describe("place：電阻當跳線用（只能是 100Ω，只用在公對公不夠時）"),
  from: z.string().optional().describe("wire：一端，例如 pin11、GPIO17、a3、top-:2"),
  to: z.string().optional().describe("wire：另一端"),
});

server.registerTool("edit_circuit", {
  title: "修改電路（插元件、接線）",
  description: "一次送多個動作修改虛擬麵包板上的電路。全部動作都正確才會套用（有一個錯就整批不套用，並說明哪一個錯、怎麼改），網頁會即時更新。會擋下實物接不出來的情況（腳沒落在孔上、一個孔插兩個東西、插在電阻本體蓋住的孔、材料包沒有的阻值）。改完會列出新出現的問題，接著要用 check_circuit 驗證需求。",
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
});

server.registerTool("check_circuit", {
  title: "模擬驗證電路",
  description: "用真正的電路求解（節點電壓法）模擬目前的電路。可以一次給好幾個情境，例如「GPIO17 輸出 high、按下按鈕」和「沒按」，確認 LED 亮不亮、電流多少、輸入腳讀到 0 還是 1、MCP3008 讀到多少，以及危險／警告／提醒。不給情境時，用目前實際的腳位狀態（程式正在跑的話就是程式設定的狀態）。電路上有 MCP3008 時，SPI0 的腳自動當成 SPI 使用中。",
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
// 啟動：AI 用戶端關掉時（stdin 結束）就結束程式
// ------------------------------------------------------------------
const quit = () => { bridge.close(); process.exit(0); };
process.stdin.on("end", quit);
process.stdin.on("close", quit);
await server.connect(new StdioServerTransport());
console.error(`pi-like-os 接線 MCP server 已啟動（sim：${WS_URL}）`);
