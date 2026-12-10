"""
busio（pi-like-os 模擬版）：I2C、SPI、UART 還不支援

虛擬麵包板目前沒有 I2C、UART 的元件；SPI 的 MCP3008 請用 gpiozero 的 MCP3008 或 spidev。
"""

from adafruit_blinka import Lockable

_MESSAGE = "pi-like-os 的模擬版 Adafruit-Blinka 還不支援 {}（目前只支援 digitalio 與 DHT11）"


class I2C(Lockable):
    def __init__(self, scl, sda, frequency=100000):
        raise NotImplementedError(_MESSAGE.format("I2C"))


class SPI(Lockable):
    def __init__(self, clock, MOSI=None, MISO=None):
        raise NotImplementedError(_MESSAGE.format("SPI"))


class UART(Lockable):
    def __init__(self, tx, rx, baudrate=9600, **kwargs):
        raise NotImplementedError(_MESSAGE.format("UART"))
