"""microcontroller.pin（pi-like-os 模擬版）：BCM2711 的 GPIO，Pin 的 id 就是 BCM 編號"""


class Pin:
    """一支 GPIO 腳；board.D4 就是 Pin(4)"""

    def __init__(self, bcm_number):
        self.id = bcm_number

    def __repr__(self):
        return str(self.id)

    def __eq__(self, other):
        return self.id == getattr(other, "id", other)

    def __hash__(self):
        return hash(self.id)


for _n in range(28):
    globals()["D{}".format(_n)] = Pin(_n)
del _n

SDA, SCL = D2, D3                     # noqa: F821（上面的迴圈建立了 D0～D27）
SDA0, SCL0 = D0, D1                   # noqa: F821
CE1, CE0, MISO, MOSI, SCLK = D7, D8, D9, D10, D11   # noqa: F821
SCK = SCLK
TXD, RXD = D14, D15                   # noqa: F821
MISO_1, MOSI_1, SCLK_1 = D19, D20, D21   # noqa: F821
SCK_1 = SCLK_1
