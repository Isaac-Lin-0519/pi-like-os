// ==================================================================
// 跟 sim（虛擬麵包板伺服器）的連線：當成另一個瀏覽器分頁連到 /ws
//
//   收：snapshot（第一次連上）、circuit（網頁改了電路）、pin（腳位狀態改變）、programs、lesson（教學模式）
//   送：{"type": "circuit", "circuit": {...}}，伺服器存檔後廣播給網頁，網頁馬上重畫
//       {"type": "lesson", "lesson": {...} 或 null}，開始或結束教學模式
//
// 用 Node 內建的 WebSocket，不另裝套件。
// ==================================================================

import { normalize } from "./layout.mjs";

const NOT_RUNNING = "連不到虛擬麵包板。請先啟動 pi-like-os（雙擊 start.command／start.bat，或執行 docker compose up -d），再試一次。";

export class Bridge {
  constructor(url, { timeout = 3000 } = {}) {
    this.url = url;
    this.timeout = timeout;
    this.ws = null;
    this.ready = null;       // 等待 snapshot 的 Promise
    this.circuit = null;
    this.pins = {};          // gpio → 伺服器的腳位狀態
    this.programs = [];
    this.lesson = null;      // 教學模式（沒有在教學時是 null）
  }

  // 確定已連上並收到 snapshot；連不上就丟出錯誤（訊息給 AI 看）
  async connect() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.circuit) return;
    if (!this.ready) this.ready = this.#open().finally(() => { this.ready = null; });
    await this.ready;
  }

  #open() {
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err); else resolve();
      };
      const timer = setTimeout(() => { try { ws.close(); } catch { /* 已經關了 */ } done(new Error(NOT_RUNNING)); }, this.timeout);
      let ws;
      try {
        ws = new WebSocket(this.url);
      } catch {
        done(new Error(NOT_RUNNING));
        return;
      }
      this.ws = ws;
      ws.addEventListener("message", (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (msg.type === "snapshot") {
          this.pins = {};
          for (const p of msg.pins || []) this.pins[p.gpio] = p;
          this.programs = msg.programs || [];
          this.circuit = normalize(msg.circuit);
          this.lesson = msg.lesson ?? null;
          done();
        } else if (msg.type === "circuit") {
          this.circuit = normalize(msg.circuit);
        } else if (msg.type === "pin") {
          this.pins[msg.pin.gpio] = msg.pin;
        } else if (msg.type === "programs") {
          this.programs = msg.programs || [];
        } else if (msg.type === "lesson") {
          this.lesson = msg.lesson ?? null;
        }
      });
      ws.addEventListener("error", () => done(new Error(NOT_RUNNING)));
      ws.addEventListener("close", () => {
        if (this.ws === ws) { this.ws = null; this.circuit = null; }
        done(new Error(NOT_RUNNING));
      });
    });
  }

  // 目前的電路與腳位狀態
  async state() {
    await this.connect();
    return { circuit: this.circuit, pins: this.pins, programs: this.programs, lesson: this.lesson };
  }

  // 寫入整份電路（伺服器存檔並通知網頁）
  async write(circuit) {
    await this.connect();
    const data = normalize(circuit);
    this.ws.send(JSON.stringify({ type: "circuit", circuit: data }));
    this.circuit = data;
  }

  // 開始（lesson 物件）或結束（null）教學模式
  async writeLesson(lesson) {
    await this.connect();
    this.ws.send(JSON.stringify({ type: "lesson", lesson }));
    this.lesson = lesson;
  }

  close() {
    try { this.ws?.close(); } catch { /* 已經關了 */ }
  }
}
