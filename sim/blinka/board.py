"""
board（pi-like-os 模擬版 Adafruit-Blinka）：Raspberry Pi 4 Model B 的腳位名稱

board.D4 就是 GPIO4（BCM 編號，實體腳位 7），跟真正的 Blinka 一樣。
"""

from microcontroller import pin

board_id = "RASPBERRY_PI_4B"

for _n in range(28):
    globals()["D{}".format(_n)] = getattr(pin, "D{}".format(_n))
del _n

SDA = pin.SDA
SCL = pin.SCL
CE1 = pin.CE1
CE0 = pin.CE0
MISO = pin.MISO
MOSI = pin.MOSI
SCLK = pin.SCLK
SCK = pin.SCK
TXD = pin.TXD
RXD = pin.RXD
TX = pin.TXD
RX = pin.RXD
MISO_1 = pin.MISO_1
MOSI_1 = pin.MOSI_1
SCLK_1 = pin.SCLK_1
SCK_1 = pin.SCK_1


def I2C():
    """真正的 Blinka 會回傳 busio.I2C(SCL, SDA)；模擬版還不支援 I2C"""
    import busio
    return busio.I2C(SCL, SDA)


def SPI():
    """真正的 Blinka 會回傳 busio.SPI(SCLK, MOSI, MISO)；模擬版還不支援"""
    import busio
    return busio.SPI(SCLK, MOSI, MISO)
