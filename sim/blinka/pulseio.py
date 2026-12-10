"""
pulseio（pi-like-os 模擬版 Adafruit-Blinka）：量測一連串脈衝的長度

真正的 Blinka 在樹莓派上用一個 C 程式（libgpiod_pulsein）記錄腳位每次變化之間的微秒數。
模擬版只支援 DHT11 溫溼度感測器（adafruit_dht）：
  resume(trigger_duration) 先把腳拉低 trigger_duration 微秒（叫醒 DHT11），再改成輸入，
  然後向虛擬麵包板查詢這支腳上接的 DHT11 現在的溫溼度，依資料手冊的時序產生脈衝長度。
  腳上沒有接好 DHT11 時收不到任何脈衝，adafruit_dht 會顯示 "DHT sensor not found, check wiring"。
"""

import collections
import random
import time

import lgpio

from adafruit_blinka import ContextManaged, gpiochip

# DHT11 資料手冊的時序（微秒）
_DHT_RESPONSE = (80, 80)      # 回應：先低 80、再高 80
_DHT_BIT_LOW = 50             # 每個位元開頭的低電位
_DHT_BIT_HIGH = (27, 70)      # 高電位的長度：0 約 26～28、1 約 70
_DHT_END = 50                 # 最後的低電位


def _dht11_pulses(temp, hum):
    """DHT11 送出的 40 位元（濕度整數、濕度小數、溫度整數、溫度小數、檢查碼）換成脈衝長度"""
    hum = max(0, min(100, int(round(hum))))
    whole = max(0, min(255, int(temp)))
    tenth = max(0, min(9, int(round((temp - whole) * 10))))
    data = [hum, 0, whole, tenth]
    data.append(sum(data) & 0xFF)
    pulses = list(_DHT_RESPONSE)
    for byte in data:
        for k in range(7, -1, -1):
            bit = (byte >> k) & 1
            pulses.append(_DHT_BIT_LOW + random.randint(-2, 3))
            pulses.append(_DHT_BIT_HIGH[bit] + random.randint(-2, 2))
    pulses.append(_DHT_END)
    return pulses


class PulseIn(ContextManaged):
    def __init__(self, pin, maxlen=2, idle_state=False):
        self._pin = pin
        self._gpio = pin.id
        self._maxlen = maxlen
        self._idle_state = bool(idle_state)
        self._pulses = collections.deque(maxlen=maxlen)   # 滿了就丟掉最舊的，跟真正的 Blinka 一樣
        self._paused = False
        self._claimed = True
        lgpio.gpio_claim_input(gpiochip(), self._gpio)

    @property
    def maxlen(self):
        return self._maxlen

    @property
    def paused(self):
        return self._paused

    def pause(self):
        self._paused = True

    def resume(self, trigger_duration=0):
        if trigger_duration:
            # 觸發訊號：輸出跟平常相反的電位 trigger_duration 微秒，再放開（改回輸入）
            h = gpiochip()
            lgpio.gpio_claim_output(h, self._gpio, 0 if self._idle_state else 1)
            time.sleep(trigger_duration / 1000000)
            lgpio.gpio_claim_input(h, self._gpio)
            self._receive()
        self._paused = False

    def _receive(self):
        reply = lgpio._pisim_request("dht", chip=0, gpio=self._gpio)
        dht = reply.get("dht") if reply else None
        if dht:
            self._pulses.extend(_dht11_pulses(dht["temp"], dht["hum"]))

    def clear(self):
        self._pulses.clear()

    def popleft(self):
        if not self._pulses:
            raise IndexError("pop from empty list")
        return self._pulses.popleft()

    def __len__(self):
        return len(self._pulses)

    def __getitem__(self, index):
        return self._pulses[index]

    def deinit(self):
        if self._claimed:
            self._claimed = False
            try:
                lgpio.gpio_free(gpiochip(), self._gpio)
            except lgpio.error:
                pass


class PulseOut(ContextManaged):
    def __init__(self, *args, **kwargs):
        raise NotImplementedError("pi-like-os 的模擬版 Adafruit-Blinka 還不支援 PulseOut")
