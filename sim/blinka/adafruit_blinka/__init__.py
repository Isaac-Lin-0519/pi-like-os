"""
adafruit_blinka（pi-like-os 模擬版）

真正的 Adafruit-Blinka 讓 CircuitPython 的程式（board、digitalio、pulseio…）在樹莓派上執行，
控制腳位的方式是 /dev/gpiochip 與一個用 C 寫的 libgpiod_pulsein 小程式，在容器裡都沒有。
這個版本改用模擬版 lgpio，腳位變化會送到虛擬麵包板網頁；DHT11 的資料由虛擬麵包板提供。

名稱與介面跟真正的 Blinka 相同（課堂程式不用改），程式碼是 pi-like-os 自己寫的。
"""

import lgpio

__version__ = "10.4.0"

_handle = None


def gpiochip():
    """所有模組共用的 gpiochip0（第一次用到時才開啟）"""
    global _handle
    if _handle is None:
        _handle = lgpio.gpiochip_open(0)
    return _handle


class Enum:
    """CircuitPython 風格的列舉：Direction.INPUT 這類的值"""

    def __repr__(self):
        for cls in type(self).__mro__:
            for name, value in vars(cls).items():
                if value is self:
                    return "{}.{}".format(cls.__qualname__, name)
        return object.__repr__(self)


class ContextManaged:
    """可以用 with 自動呼叫 deinit() 的物件"""

    def deinit(self):
        pass

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        self.deinit()


class Lockable(ContextManaged):
    """I2C、SPI 這類共用匯流排的鎖"""

    _locked = False

    def try_lock(self):
        if self._locked:
            return False
        self._locked = True
        return True

    def unlock(self):
        self._locked = False


def patch_system():
    """真正的 Blinka 會在這裡修補 time 模組；模擬版不需要"""
