# pi-like-os：樹莓派居家練習環境

**繁體中文** | [English](README.en.md)

![左邊在 ssh 裡執行 led.py 和 meter.py，右邊虛擬麵包板上的 LED 跟著亮；轉動可變電阻時，三顆 LED 依序亮起](docs/demo.gif)

pi-like-os 讓你用 Mac 或 Windows 做樹莓派實驗。
你不需要真的樹莓派，也不需要麵包板和零件。
你只需要 Docker Desktop。

pi-like-os 有兩個部分：

- **Pi 容器**：一台像剛灌好的 Raspberry Pi 4 的 Linux。你用 ssh 連進去，自己安裝軟體。
- **虛擬麵包板**：一個網頁。你在網頁上接線，Pi 程式控制網頁上的零件。

Pi 程式不用改。同一個程式也可以在真的樹莓派上執行。

---

## 用詞

本文件用以下的詞。每個詞只有一個意思。

| 詞 | 意思 |
|---|---|
| 電腦 | 你的 Mac 或 Windows 電腦 |
| Pi 容器 | 在電腦上執行的「樹莓派」 |
| sim 容器 | 提供虛擬麵包板網頁的程式 |
| 虛擬麵包板 | 網頁 http://localhost:8080 |
| mcp 容器 | 讓 AI 控制虛擬麵包板的程式（MCP server） |
| AI 用戶端 | Claude Code、Claude Desktop 或 Codex |
| SD 卡 | Pi 容器存放檔案的地方。你安裝的軟體都在這裡 |
| Pi 程式 | 為真的樹莓派寫的 Python 程式（例如使用 gpiozero） |
| 終端機 | Mac 的「終端機」，或 Windows 的「PowerShell」 |

---

## 1. 準備電腦

1. 安裝 [Docker Desktop](https://www.docker.com/products/docker-desktop/)。
2. 打開 Docker Desktop。
3. 等 Docker Desktop 顯示「running」。

| 電腦 | 需要的東西 |
|---|---|
| Mac（Apple M1～M4） | 只要 Docker Desktop |
| Mac（Intel） | 只要 Docker Desktop |
| Windows | Docker Desktop 和 WSL 2。BIOS 的「虛擬化」必須開啟 |

## 2. 下載 pi-like-os

1. 打開 https://github.com/Isaac-Lin-0519/pi-like-os 。
2. 按綠色的「Code」按鈕。
3. 按「Download ZIP」。
4. 把 ZIP 檔解壓縮到一個資料夾。

會用 git 的人可以改用這個指令：

```bash
git clone https://github.com/Isaac-Lin-0519/pi-like-os.git
```

## 3. 啟動

1. 打開 pi-like-os 資料夾。
2. 雙擊啟動檔：
   - Mac：`start.command`
   - Windows：`start.bat`
3. 等啟動完成。第一次要下載程式，需要幾分鐘。
4. 瀏覽器會自動打開虛擬麵包板。

你也可以在終端機裡啟動：

```bash
docker compose up -d
```

## 4. 連進 Pi 容器

1. 打開終端機。
2. 輸入這個指令：

```bash
ssh pi@localhost -p 2222
```

3. 密碼是 `raspberry`。

| 用途 | 網址 |
|---|---|
| 虛擬麵包板 | http://localhost:8080 |
| phpMyAdmin（你自己安裝） | http://localhost:8081/phpmyadmin |
| Jupyter（你自己安裝） | http://localhost:8888 |
| Gradio（你自己執行） | http://localhost:7860 |

只有你的電腦可以連到這些網址。同一個網路的其他電腦不能連。

用 FileZilla 傳檔案：協定選 SFTP，主機 `localhost`，連接埠 `2222`，使用者 `pi`，密碼 `raspberry`。

---

## 5. 安裝軟體

Pi 容器裡**沒有**預先安裝實驗用的軟體。請照你的實驗步驟安裝。
以下是一個例子。請在 Pi 容器裡執行。

1. 安裝系統套件：

```bash
sudo apt update
sudo apt install -y mariadb-server virtualenvwrapper
```

2. 設定 virtualenvwrapper：

```bash
echo 'export WORKON_HOME=$HOME/.virtualenvs' >> ~/.bashrc
echo 'source /usr/share/virtualenvwrapper/virtualenvwrapper.sh' >> ~/.bashrc
source ~/.bashrc
```

3. 建立 `ai` 環境，並安裝 Python 套件：

```bash
mkvirtualenv ai
workon ai
pip install gpiozero lgpio pymysql
pip install gradio jupyter
```

4. 安裝 phpMyAdmin。安裝畫面問網頁伺服器時，選 `apache2`：

```bash
sudo apt install -y phpmyadmin
```

MariaDB 和 apache2 安裝後會自動啟動。Pi 容器重新開機後，它們也會自動啟動。

## 6. 執行 LED 程式

1. 打開虛擬麵包板。
2. 在「範例電路」選「LED 閃爍（GPIO18）」。
   電路是：GPIO18（實體腳位 12）→ 220Ω 電阻 → LED 長腳。LED 短腳 → GND。
3. 在 Pi 容器裡執行：

```bash
workon ai
cd ~/shared/examples
python led.py
```

4. 看虛擬麵包板。LED 亮 3 秒，暗 1 秒。
5. 按 `Ctrl+C` 停止程式。程式顯示「實驗已停止。」。

如果接錯，LED 不會亮。「電路提示」會說明錯在哪裡。

`shared/examples/led_savetodb.py` 把 LED 的狀態寫進 MariaDB。檔案開頭有建立資料庫、帳號和資料表的 SQL。

## 7. 和電腦共用檔案

電腦上的 `shared` 資料夾，就是 Pi 容器裡的 `/home/pi/shared`。

1. 在電腦上用 VS Code 編輯 `shared` 裡的檔案。
2. 在 Pi 容器裡執行這個檔案。

---

## 8. 使用虛擬麵包板

網頁會依瀏覽器的語言顯示繁體中文或英文。

| 要做的事 | 方法 |
|---|---|
| 放零件 | 把零件從左邊的工具箱拖到麵包板上。零件的腳會自動對準孔 |
| 接杜邦線 | 從排針或孔拖到另一個孔。或：按起點，再按終點 |
| 選杜邦線顏色 | 接線前，在「杜邦線」選顏色 |
| 看哪些孔相通 | 把滑鼠移到孔上。相通的孔有綠色圓圈，並顯示電壓 |
| 移動零件 | 拖零件 |
| 移動杜邦線的一端 | 選杜邦線，拖它的端點 |
| 旋轉零件 | 選零件，按 `R` |
| 刪除 | 選零件或杜邦線，按 `Delete` |
| 改電阻值、LED 顏色 | 選零件，在「選取的元件」裡改 |
| 按按鈕 | 在按鈕上按住滑鼠 = 按下。放開滑鼠 = 放開 |
| 轉可變電阻 | 在旋鈕上上下拖。或用滑鼠滾輪。或在「選取的元件」裡拉滑桿 |
| 模擬有人經過（HC-SR501） | 在感測器上點一下。或選感測器，按「模擬有人經過」。OUT 變成高電位 5 秒 |
| 改距離、光線、溫度、濕度 | 選 HC-SR04、光敏電阻或 DHT11，在「選取的元件」裡拉滑桿 |
| 聽蜂鳴器的聲音 | 選蜂鳴器，勾「用電腦喇叭播放聲音」 |
| 載入範例 | 在「範例電路」選一個 |
| 存檔 | 不用做。電路自動存檔 |
| 存成檔案 | 按「匯出」。按「匯入」可以載入檔案 |
| 換語言 | 按右上角的「English」或「中文」。網頁會記住你的選擇 |

### 零件

麵包板是標準尺寸（63 行）。樹莓派在麵包板下方。

| 零件 | 說明 |
|---|---|
| LED | 紅、綠、黃、藍。白色在「選取的元件」裡選 |
| RGB LED | 4 支腳：紅 R、共同腳（最長）、綠 G、藍 B。預設是共陰極 |
| 電阻 | 100Ω、220Ω、330Ω、1kΩ、10kΩ、47kΩ、100kΩ、1MΩ。色環和材料包的電阻一樣 |
| 精密電阻 | 藍色、五環（誤差 1%）。工具箱有 220Ω、1kΩ 和 2kΩ，在「選取的元件」可以改阻值 |
| 光敏電阻 | 2 支腳，不分方向。光線越亮，電阻越小（全暗約 1MΩ） |
| 按鈕 | 4 支腳。按鈕要跨在麵包板中間的溝上 |
| 可變電阻 | 旋轉式，10kΩ（B10K）。3 支腳：兩側的腳和中間的腳（滑動端） |
| MCP3008 | 8 通道類比轉數位晶片。晶片要跨在麵包板中間的溝上 |
| 七段顯示器 | 5161AS，共陰極。10 支腳，要跨在麵包板中間的溝上。上排左到右 g、f、COM、a、b；下排左到右 e、d、COM、c、dp |
| HC-SR04 超音波感測器 | 腳位左到右：Gnd、Echo、Trig、Vcc。Vcc 接 5V。Echo 輸出 5V，要用 1kΩ 和 2kΩ 分壓再接 GPIO |
| HC-SR501 人體感測器 | 腳位左到右：VCC、OUT、GND。VCC 接 5V。OUT 輸出 3.3V，可以直接接 GPIO |
| 蜂鳴器模組 | 低電位觸發（S8550）。腳位左到右：VCC、I/O、GND。可以選無源（要用 PWM）或有源 |
| DHT11 溫溼度感測器 | Grove 接頭，4 條線：SIG（黃）、NC（白）、VCC（紅）、GND（黑）。VCC 接 3.3V |

### 電路提示

虛擬麵包板用「節點電壓法」計算整個電路。它依計算結果顯示提示：

| 狀況 | 提示 |
|---|---|
| LED 正常亮 | 電流，和 `(3.3V − 2V) ÷ 220Ω ≈ 5.9mA` 的估算 |
| 沒有限流電阻 | 電流超過 16mA。真的 GPIO 可能燒壞 |
| 電阻太大（例如 1MΩ） | 電流只有幾 µA。LED 幾乎不亮 |
| LED 接反 | 長腳（＋）要接 GPIO 或 3V3 那一側 |
| 零件的兩支腳在同一排 | 零件被短路 |
| GPIO 輸出接 GND、3V3 接 GND | 短路 |
| 5V 接到 GPIO | 會燒壞樹莓派 |
| 輸入腳沒有接到確定的電壓（浮接） | 讀值會亂跳。請用上拉或下拉 |
| MCP3008 接錯 | 指出哪一支腳接錯，要接到哪裡 |
| 可變電阻的中間腳接到電源 | 轉到底時會短路 |
| 七段顯示器 | 顯示的字。也指出少了電阻、接反、COM 沒接 GND |
| HC-SR04 的 Echo 直接接 GPIO | Echo 輸出 5V，會燒壞樹莓派。要用 1kΩ 和 2kΩ 分壓 |
| 蜂鳴器或 DHT11 的 VCC 接 5V | 蜂鳴器關不掉；DHT11 的 SIG 變成 5V |
| 模組沒有電、訊號腳沒接 GPIO | 指出要接到哪裡 |

### 模組的程式

課堂的程式不用改，直接執行：

| 模組 | 程式 |
|---|---|
| DHT11 | `adafruit_dht.DHT11(board.D4)`。請先執行 `pip install adafruit-circuitpython-dht`，會一起安裝模擬版的 Adafruit-Blinka |
| HC-SR04 | 課堂的 `read_distance()`（`OutputDevice` 和 `InputDevice` 的 `when_changed`），或 gpiozero 的 `DistanceSensor` |
| HC-SR501 | gpiozero 的 `MotionSensor` |
| 蜂鳴器模組 | `PWMOutputDevice(18, active_high=False, initial_value=0, frequency=2000)`。網頁顯示頻率 |
| 七段顯示器 | gpiozero 的 `LEDCharDisplay` |

---

## 9. MCP3008 與可變電阻

1. 在「範例電路」選「三段旋鈕儀表」。電路如下：

   | MCP3008 腳 | 名稱 | 接到 | Pi 實體腳位 |
   |---|---|---|---|
   | 16 | VDD | 3.3V | 1 |
   | 15 | VREF | 3.3V | 1 |
   | 14 | AGND | GND | 6 |
   | 13 | CLK | GPIO11（SCLK） | 23 |
   | 12 | DOUT | GPIO9（MISO） | 21 |
   | 11 | DIN | GPIO10（MOSI） | 19 |
   | 10 | CS/SHDN | GPIO8（CE0） | 24 |
   | 9 | DGND | GND | 6 |
   | 1 | CH0 | 可變電阻的中間腳 | — |

2. 執行 Pi 程式。gpiozero 的寫法：

```python
from gpiozero import MCP3008
pot = MCP3008(channel=0)
print(pot.value)
```

3. 在虛擬麵包板上轉可變電阻。程式讀到的值會改變。
4. 選 MCP3008。「選取的元件」顯示每個通道的電壓、讀值，和程式讀到的值。

`shared/examples/meter.py` 是完整的例子：轉可變電阻，GPIO17、27、22 的三顆 LED 依序亮起。

spidev 的寫法也可以用。請先執行 `pip install spidev`：

```python
import spidev
spi = spidev.SpiDev()
spi.open(0, 0)
r = spi.xfer2([1, (8 + 0) << 4, 0])
value = ((r[1] & 3) << 8) + r[2]
```

真的樹莓派要先開啟 SPI：`sudo raspi-config` → Interface Options → SPI → Yes。
Pi 容器的 SPI 已經開啟。在 Pi 容器裡執行 `raspi-config`，只會顯示說明。

---

## 10. 用 AI 接線

AI 可以幫你接線。你給 AI 需求，AI 選 GPIO 和零件，在虛擬麵包板上接好。
然後 AI 給你接線步驟。你照著步驟，接到真的麵包板。

例如，你可以對 AI 說：

> 按一下按鈕，LED 亮。再按一下，LED 暗。

AI 用 mcp 容器控制虛擬麵包板。你不用安裝其他軟體。
請先照第 3 節啟動 pi-like-os。

### Claude Code

1. 在 pi-like-os 資料夾執行 Claude Code。
2. Claude Code 問你要不要使用 `breadboard` 這個 MCP server。選允許。
3. 告訴 Claude 你的需求。

設定寫在 `.mcp.json`。你不用改它。

### Claude Desktop

1. 在 Claude Desktop 按 Settings → Developer → Edit Config。它會打開 `claude_desktop_config.json`。
2. 加入下面的內容。檔案裡已經有 `mcpServers` 時，只加 `breadboard` 那一段。

   Mac：

   ```json
   {
     "mcpServers": {
       "breadboard": {
         "command": "/usr/local/bin/docker",
         "args": ["exec", "-i", "pi-like-os-mcp-1", "node", "/opt/pisim/mcp/server.mjs"]
       }
     }
   }
   ```

   Windows：把 `"/usr/local/bin/docker"` 改成 `"docker"`。

3. 關閉 Claude Desktop，再打開。
4. 告訴 Claude 你的需求。

Mac 要寫 docker 的完整路徑。只寫 `docker` 的話，Claude Desktop 找不到這個指令。

### Codex

1. 打開 `~/.codex/config.toml`（Windows：`%USERPROFILE%\.codex\config.toml`）。沒有這個檔案時，建立一個。
2. 加入下面的內容：

   ```toml
   [mcp_servers.breadboard]
   command = "docker"
   args = ["exec", "-i", "pi-like-os-mcp-1", "node", "/opt/pisim/mcp/server.mjs"]
   ```

3. 重新啟動 Codex。

Codex 的設定還沒有實際測試過。不能用時，請回報。

ChatGPT 不能用。ChatGPT 只能連到網路上的 MCP server，連不到你電腦上的虛擬麵包板。請改用 Codex。

### AI 會做的事

1. 第一次使用時，AI 問你有幾條杜邦線（公對公、公對母、母對母）。AI 會記住。
2. 虛擬麵包板上已經有電路時，AI 問你要保留還是清空。
3. AI 在虛擬麵包板上接線。網頁馬上更新。
4. AI 計算電路，檢查需求的每一種情況。例如：按下按鈕時 GPIO 讀到什麼、LED 亮不亮、有沒有短路。
5. AI 給你接線步驟：
   - 材料：零件，和每一種杜邦線要幾條。
   - 順序：先插零件，再接 GND 和電源，最後接訊號線。
   - 位置：用麵包板上印的字母和數字，例如 `a10`。Pi 的腳位用實體腳位，例如「實體 11（GPIO17）」。

照著接的時候，Pi 放在麵包板下方，排針靠近麵包板。這和虛擬麵包板的畫面一樣。

| 杜邦線 | 用在 |
|---|---|
| 公對母 | Pi 排針 ↔ 麵包板 |
| 公對公 | 麵包板 ↔ 麵包板 |
| 母對母 | Pi 排針 ↔ Pi 排針 |

杜邦線不夠時，AI 依照這個順序處理：

1. 改變排法，少用線。例如 GND 只從 Pi 接一條到電源軌。
2. 公對母不夠：把母對母和公對公接在一起，當一條公對母。
3. 公對公不夠：用 100Ω 電阻當跳線。接線步驟會寫「當跳線用」。
4. 還是不夠：AI 告訴你最少要幾條。

AI 可以還原上一步。你在網頁上改過電路時，AI 會先問你，再還原。

### 教學模式：AI 一步一步帶你接

想自己動手接，可以這樣跟 AI 說：

> 用教學模式帶我接：按一下按鈕，LED 亮。

1. AI 先接好整個電路並檢查（這是答案）。然後開始教學。麵包板會清空。
2. 網頁上方顯示「教學模式」：現在是第幾步、要做什麼、為什麼這樣接。麵包板上只有這一步會閃爍，橘色圈是要插的孔。
3. 照著接。兩種接法都可以：

   | 接在 | 做法 |
   |---|---|
   | 虛擬麵包板 | 照閃爍的位置放元件或拉線。接對了，網頁自動到下一步 |
   | 真的麵包板 | 接好後，按「我在真的麵包板接好了」。網頁把這一步放上虛擬麵包板，然後到下一步。也可以直接跟 AI 說「接好了」 |

4. 接錯時，紅圈標出放錯的東西。你可以選：

   | 按鈕 | 顯示 |
   |---|---|
   | 提示 | 哪裡不對，但不說孔的位置。例如「LED 的方向反了」、「整個要往左移 1 行」 |
   | 看答案 | 正確的孔，和你現在插的孔 |

   也可以問 AI。AI 也是先給提示，你要答案時才說答案。
5. 全部接好後，「電路提示」會檢查整個電路。執行程式試試看，再按「結束教學」。麵包板上接好的東西會留著。

比對的規則：電氣上相通的孔都算對。例如同一行 a～e 的 5 個孔、同一條電源軌、Pi 上任何一支 GND。
教學進行中，「電路提示」只顯示危險的問題（電路還沒接完，其他提示沒有意義）。

---

## 11. SD 卡：保存你安裝的軟體

Pi 容器把 `/etc`、`/usr`、`/var`、`/home`、`/root`、`/opt`、`/srv` 存在 SD 卡。

| 動作 | SD 卡的資料 |
|---|---|
| 在 Pi 容器裡執行 `sudo reboot` | 保留。Pi 容器約 10 秒後自動開機 |
| 在 Pi 容器裡執行 `sudo poweroff` | 保留。用 `docker compose start` 開機 |
| `docker compose stop` 或 `docker compose down` | 保留 |
| 重新開機電腦、重新開啟 Docker Desktop | 保留 |
| **`docker compose down -v`** | **全部刪除** |

### 重灌 Pi 容器

> **警告**：重灌會刪除你安裝的所有軟體、資料庫和麵包板上的電路。`shared` 資料夾不會被刪除。

1. 執行：

```bash
docker compose down -v
docker compose up -d
```

2. ssh 會顯示 `REMOTE HOST IDENTIFICATION HAS CHANGED`。執行這個指令，然後再連一次：

```bash
ssh-keygen -R "[localhost]:2222"
```

### 備份 SD 卡

這些步驟把 SD 卡存成 `backup/sd-card.tar.gz`。

1. 停止 Pi 容器：

```bash
docker compose stop pi
```

2. 備份：

```bash
docker run --rm -v pi-like-os_sd-etc:/sd/etc -v pi-like-os_sd-usr:/sd/usr -v pi-like-os_sd-var:/sd/var -v pi-like-os_sd-home:/sd/home -v pi-like-os_sd-root:/sd/root -v pi-like-os_sd-opt:/sd/opt -v pi-like-os_sd-srv:/sd/srv -v "$PWD/backup:/backup" debian:trixie-20261104 tar czf /backup/sd-card.tar.gz -C /sd .
```

3. 啟動 Pi 容器：

```bash
docker compose start pi
```

## 12. 更新到新版

新版的版本號寫在 GitHub 的 Releases 頁面，例如 0.2.0。

1. 下載新版的 pi-like-os（第 2 節）。用 git 的人執行 `git pull`。
2. 如果下載的是 ZIP，把舊資料夾 `shared` 裡你自己的檔案複製到新資料夾的 `shared`。
3. 在新資料夾啟動（雙擊啟動檔，或執行下面的指令）：

```bash
docker compose up -d
```

新版的 `docker-compose.yml` 寫著新的版本號。電腦上沒有這個版本，所以 Docker 自動下載它。
SD 卡的資料會保留。

用這個指令看目前的版本：

```bash
docker compose images
```

---

## 13. 和真的樹莓派不同的地方

### 沒有 systemd

Pi 容器沒有 systemd。請用 `service` 指令：

| 真的樹莓派 | Pi 容器 |
|---|---|
| `sudo systemctl start mariadb` | `sudo service mariadb start` |
| `sudo systemctl stop mariadb` | `sudo service mariadb stop` |
| `sudo systemctl restart apache2` | `sudo service apache2 restart` |
| `systemctl status mariadb` | `sudo service mariadb status` |
| `sudo systemctl enable mariadb` | `sudo update-rc.d mariadb enable` |
| `sudo systemctl disable mariadb` | `sudo update-rc.d mariadb disable` |
| `journalctl -u mariadb` | 看 `/var/log/` 裡的記錄檔 |

你也可以打 `systemctl`。Pi 容器把它改成 `service`，並顯示實際執行的指令。
`journalctl` 和 `systemctl list-timers` 不能用。

### 其他不同

| 項目 | Pi 容器 |
|---|---|
| `uname -m` | Mac 是 `aarch64`（和 64 位元 Pi OS 相同）。Windows 是 `x86_64` |
| `free`、`/proc/meminfo` | 顯示 Docker 的記憶體，不是 2GB |
| `/dev/gpiochip*`、`/dev/spidev*` | 不存在。GPIO 和 SPI 的資料送到虛擬麵包板 |
| SPI | 只有 SPI0（CE0、CE1）上的 MCP3008 |
| I2C、序列埠 | 還沒有 |
| Adafruit-Blinka | 模擬版。只有 `board`、`digitalio`、`pulseio`（DHT11 用）。`busio`（I2C、SPI）還沒有 |
| `raspi-config` | 只顯示說明。`raspi-config nonint get_spi` 回傳 0（SPI 已開啟） |
| `pinctrl`、`vcgencmd`、相機 | 還沒有。`pinout` 可以用 |
| 電路 | 只計算直流電。PWM 用平均亮度表示。零件不會燒壞，只會顯示提示 |
| apt 套件來源 | 只有 Debian。沒有 archive.raspberrypi.com |
| `pip install` | 顯示 `Looking in indexes: http://sim:8000/simple`。真的樹莓派是 piwheels |
| 時區 | Asia/Taipei |

## 14. 疑難排解

| 問題 | 解決方法 |
|---|---|
| 程式顯示「連不到虛擬麵包板」 | sim 容器沒有執行。執行 `docker compose up -d` |
| `pip install` 或 `apt update` 很慢或失敗 | 確認電腦的網路正常。可以換一個網路試試 |
| `python: command not found` | 先進入虛擬環境（`workon ai`）。系統只有 `python3` |
| ssh 顯示 `Connection refused` | Pi 容器還在開機。等 10 秒再試。用 `docker compose ps` 看狀態 |
| 2222 或 8080 已經被使用 | 改 `docker-compose.yml` 裡 `ports` 冒號左邊的數字 |
| 程式顯示 `lgpio.error: 'GPIO busy'` | 另一個程式在用同一支腳。停止那個程式。真的樹莓派也會這樣 |
| MCP3008 讀到的都是 0 | 看「電路提示」。晶片沒有接好時，程式讀到 0 |
| Jupyter 打不開 | 用終端機顯示的網址。網址裡有 `token=` |
| 虛擬麵包板沒有更新 | 重新整理網頁 |
| AI 說「連不到虛擬麵包板」 | pi-like-os 沒有啟動。照第 3 節啟動 |
| AI 用戶端顯示 `No such container: pi-like-os-mcp-1` | mcp 容器沒有執行。執行 `docker compose up -d` |
| Claude Desktop 顯示 `spawn docker ENOENT` | 設定檔的 `command` 要寫 docker 的完整路徑（Mac：`/usr/local/bin/docker`） |
| Pi 容器沒有開，網頁卻顯示「已連線」 | 這是正常的。「已連線」是網頁和 sim 容器的連線。「執行中的程式」才顯示正在使用 GPIO 的 Pi 程式 |

---

## 15. 開發者須知

### 運作方式

```
電腦
├─ 瀏覽器：虛擬麵包板
│     ▲ WebSocket
├─ sim 容器：網頁、腳位橋接、pip 套件來源
│     ▲ TCP（腳位、SPI 資料）       ▲ WebSocket
├─ Pi 容器：Pi 程式 → gpiozero → lgpio（模擬版）
└─ mcp 容器：接線 MCP server ◀ docker exec（stdio）◀ AI 用戶端
```

- gpiozero 優先使用 lgpio。
- Pi 容器的 `/etc/pip.conf` 把 pip 的來源設成 sim 容器。
  `pip install lgpio`、`pip install spidev` 和 `pip install adafruit-blinka` 安裝模擬版。其他套件從 PyPI 下載。
- 模擬版 lgpio 的函式、常數和錯誤訊息都和真的 lgpio 相同。它把腳位的變化送到虛擬麵包板。
- gpiozero 的 `MCP3008` 用 lgpio 的 `spi_open` 和 `spi_xfer`。sim 容器依照 MCP3008 資料手冊的時序，回覆每一個位元。
- HC-SR04：程式把 Trig 從高電位拉回低電位時，sim 容器請 Echo 腳所在的程式產生一個脈衝。脈衝的長度＝網頁上的距離 × 2 ÷ 34300。
  lgpio 用排定的時間戳記呼叫回呼函式，所以量到的距離不受 Docker 的延遲影響。
- DHT11：模擬版 Adafruit-Blinka 的 `pulseio.PulseIn` 向 sim 容器問網頁上的溫度、濕度，再照 DHT11 資料手冊產生 40 個位元的脈衝。
  `adafruit_dht` 照常解碼。
- `/proc/cpuinfo` 和 `/proc/device-tree/model` 是 Pi 4B rev 1.5 的內容。
- `pinout` 的輸出由真的 gpiozero 預先產生。
- 虛擬麵包板在瀏覽器裡計算電路。網頁沒有打開時，輸入腳和 MCP3008 不會更新。
- 教學模式：課程（答案電路和步驟）存在 sim 容器的 `/data/lesson.json`。進度不存檔：網頁和 MCP 每次都用 `sim/static/lesson.js` 比對學生的電路和答案，所以結果一樣。
- 接線 MCP server（`mcp/`）用 Node.js 寫。它直接 import 網頁的 `board.js` 和 `circuit.js`，所以零件位置和電路計算都和網頁一樣。
  它像另一個網頁分頁一樣連到 sim 容器的 WebSocket，讀寫電路。mcp 容器不開 port。
- 網頁上的所有文字都在 `sim/static/i18n.js`。要加一種語言，就加一組相同 key 的字串。測試會檢查每種語言的 key 都相同。

### 在電腦上開發

1. 把開發設定複製成 `docker-compose.override.yml`：

```bash
cp docker-compose.override.example.yml docker-compose.override.yml
```

2. 從原始碼建立並啟動：

```bash
docker compose up -d --build
```

3. 執行電路計算的測試（需要 Node.js）：

```bash
node sim/tests/circuit.test.mjs
node sim/tests/lesson.test.mjs
node mcp/tests/model.test.mjs
```

`docker-compose.override.yml` 不會上傳到 GitHub。沒有這個檔案的電腦會下載建好的 image。

### 版本規則

所有版本都固定。不使用 `latest`，也不使用 `>=` 這種範圍。

| 東西 | 固定的方法 | 位置 |
|---|---|---|
| pi-like-os 的 image | 版本號，例如 `0.1.0` | `docker-compose.yml` |
| 基底 image | 固定的標籤和 `@sha256` | `pi/Dockerfile`、`sim/Dockerfile`、`mcp/Dockerfile` |
| Python 套件 | `==` 版本號，包含間接依賴 | `sim/requirements.txt`、`pi/Dockerfile` |
| Node.js 套件 | 版本號；間接依賴由 `package-lock.json` 固定 | `mcp/package.json`、`mcp/package-lock.json` |
| GitHub Actions | commit SHA，註解寫版本號 | `.github/workflows/images.yml` |

apt 套件沒有固定版本。基底 image 固定在一個 Debian 13 版本，`apt install` 從 Debian 13 的套件來源安裝。
Debian 13 的套件只更新安全修正，不換新版。

要升級一個東西時：改版本號 → 重新建立 → 測試 → 發布新版。

### 發布新版

1. commit 所有修改。
2. 執行發布腳本。腳本改 `docker-compose.yml` 的版本號、執行測試、commit，並加上標籤：

```bash
scripts/release.sh 0.2.0
```

3. 推送：

```bash
git push && git push origin v0.2.0
```

4. GitHub Actions 執行測試，然後建立 amd64 和 arm64 的 image。約需 10～20 分鐘。
5. image 推到 `ghcr.io/isaac-lin-0519/pi-like-os/pi:0.2.0`、`ghcr.io/isaac-lin-0519/pi-like-os/sim:0.2.0` 和 `ghcr.io/isaac-lin-0519/pi-like-os/mcp:0.2.0`。
6. 在 GitHub 建立 Release，寫上新的版本號和修改內容。使用者照第 12 節更新。

推到 `main` 但沒有加標籤時，GitHub Actions 只執行測試和建立，不推送 image。
`docker-compose.yml` 的版本號和標籤不同時，GitHub Actions 會失敗，不會推送。

第一次發布後，確認 image 是公開的：
GitHub → 你的頭像 → Your packages → `pi-like-os/pi` → Package settings → Change visibility → Public。
`pi-like-os/sim` 和 `pi-like-os/mcp` 也做一樣的設定。

---

## 授權

pi-like-os 使用 [MIT 授權](LICENSE)。其他專案的授權列在 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

Raspberry Pi 是 Raspberry Pi Ltd 的商標。pi-like-os 和 Raspberry Pi Ltd 沒有關係。
