// ==================================================================
// 教學模式（MCP 這邊）：把 AI 接好的答案電路變成一堂課、產生給 AI 看的進度報告
//
// 比對學生電路的規則和給學生看的文字在 sim/static/lesson.js（網頁用同一份），
// 這裡只多了：檢查 AI 給的步驟、產生報告、學生在實物上接好時把那一步放到虛擬麵包板上。
// ==================================================================

import { pinsToPoints } from "../sim/static/board.js";
import { lessonProgress, stepHelp, stepItem, stepText } from "../sim/static/lesson.js";
import { pointName } from "./labels.mjs";
import { normalize, partLabel } from "./layout.mjs";
import { wiringOrder } from "./report.mjs";

const TITLE_MAX = 60;
const NOTE_MAX = 400;

// 用答案電路開一堂課
//   steps：[{ id, note? }]，依教學的順序；每個元件和線剛好一步
//   省略 steps 時照接線步驟的順序（元件由左到右 → GND 和電源 → 訊號線），沒有說明
// 回傳 { lesson } 或 { errors }（給 AI 看，寫出怎麼改）
export function buildLesson(circuit, { title, steps } = {}, now = Date.now()) {
  const target = normalize(circuit);
  const ids = [...target.parts.map((p) => p.id), ...target.wires.map((w) => w.id)];
  if (!ids.length) return { errors: ["麵包板上沒有東西。先用 edit_circuit 接好答案電路（並用 check_circuit 驗證），再開始教學。"] };
  const dup = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
  if (dup.length) return { errors: [`答案電路裡的元件和線有重複的 id：${dup.join("、")}。請用 edit_circuit 移除再重新接。`] };

  const errors = [];
  let list;
  if (steps?.length) {
    list = [];
    const seen = new Set();
    steps.forEach((s, i) => {
      const id = s?.id;
      if (!ids.includes(id)) errors.push(`第 ${i + 1} 步的「${id}」不在電路裡。元件和線的 id 可以用 get_circuit 看。`);
      else if (seen.has(id)) errors.push(`第 ${i + 1} 步的「${id}」重複了。每個元件和線只能排一步。`);
      else {
        seen.add(id);
        const note = typeof s.note === "string" ? s.note.trim().slice(0, NOTE_MAX) : "";
        list.push(note ? { ref: id, note } : { ref: id });
      }
    });
    const missing = ids.filter((id) => !seen.has(id));
    if (missing.length) errors.push(`這些元件或線沒有排進步驟：${missing.join("、")}。每個元件和線都要剛好一步，學生才能接出完整的電路。`);
  } else {
    const { parts, wires } = wiringOrder(target);
    list = [...parts, ...wires].map((x) => ({ ref: x.id }));
  }
  if (errors.length) return { errors };
  const name = typeof title === "string" ? title.trim().slice(0, TITLE_MAX) : "";
  return { lesson: { id: now, title: name || "接線練習", target, steps: list } };
}

const where = (x) => (x.kind === "part"
  ? `${partLabel(x.item)}：${pinsToPoints(x.item).map((pt) => (pt ? pointName(pt) : "沒插在孔上")).join("、")}`
  : `線 ${x.item.id}：${pointName(x.item.a)} → ${pointName(x.item.b)}`);

// 給 AI 看的進度報告
export function lessonReport(lesson, circuit) {
  const c = normalize(circuit);
  const p = lessonProgress(lesson, c);
  const lines = [
    `# 教學模式：${lesson.title}`,
    `進度：${p.doneCount}／${p.total} 步接好了` + (p.finished ? "（全部完成）" : `，目前是第 ${p.current + 1} 步`),
    "", "## 步驟（✓ 接好了、→ 目前這一步）",
  ];
  lesson.steps.forEach((s, i) => {
    const mark = p.done[i] !== null ? "✓" : i === p.current ? "→" : " ";
    lines.push(`${mark} ${i + 1}. ${stepText(lesson, i)}（答案裡的 ${s.ref}）`);
  });
  if (p.finished) {
    lines.push("", "全部接好了。請學生執行程式測試；結束時呼叫 end_lesson。");
  } else {
    const note = lesson.steps[p.current].note;
    const hint = stepHelp(lesson, p, "hint");
    lines.push("", `## 目前這一步（第 ${p.current + 1} 步）`, `- 要做的事：${stepText(lesson, p.current)}`);
    if (note) lines.push(`- 說明：${note}`);
    if (hint.attempt) {
      lines.push(
        `- 學生放的 ${hint.attempt.id} 不對。`,
        `- 提示（先說這個）：${hint.text}`,
        `- 答案（學生要求才說）：${stepHelp(lesson, p, "answer").text}`,
      );
    } else {
      lines.push("- 虛擬麵包板上還沒有這一步。學生如果是接在真的麵包板上、說接好了，就呼叫 confirm_step。");
    }
  }
  if (p.extras.length) lines.push("", "## 不在步驟裡的東西（網頁上畫紅圈）", ...p.extras.map((x) => `- ${where(x)}`));
  return { text: lines.join("\n"), progress: p };
}

// 學生在真的麵包板上接好了第 index 步：放到虛擬麵包板上（id 盡量跟答案一樣）
export function addStep(lesson, circuit, index) {
  const { kind, item } = stepItem(lesson, index);
  const c = normalize(circuit);
  const used = new Set([...c.parts.map((p) => p.id), ...c.wires.map((w) => w.id)]);
  let id = item.id;
  for (let n = 2; used.has(id); n++) id = `${item.id}_${n}`;
  if (kind === "part") c.parts.push({ ...item, id });
  else c.wires.push({ ...item, id });
  return c;
}
