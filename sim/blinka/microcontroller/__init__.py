"""microcontroller（pi-like-os 模擬版）"""

import time

from microcontroller import pin
from microcontroller.pin import Pin

__all__ = ["Pin", "pin", "delay_us"]


def delay_us(delay):
    """暫停 delay 微秒"""
    time.sleep(delay / 1000000)
