"""
digitalio（pi-like-os 模擬版 Adafruit-Blinka）：用模擬版 lgpio 控制一支 GPIO

    from digitalio import DigitalInOut, Direction
    led = DigitalInOut(board.D17)
    led.direction = Direction.OUTPUT
    led.value = True
"""

import lgpio

from adafruit_blinka import ContextManaged, Enum, gpiochip


class Direction(Enum):
    pass


Direction.INPUT = Direction()
Direction.OUTPUT = Direction()


class Pull(Enum):
    pass


Pull.UP = Pull()
Pull.DOWN = Pull()


class DriveMode(Enum):
    pass


DriveMode.PUSH_PULL = DriveMode()
DriveMode.OPEN_DRAIN = DriveMode()

_PULL_FLAGS = {None: lgpio.SET_PULL_NONE, Pull.UP: lgpio.SET_PULL_UP, Pull.DOWN: lgpio.SET_PULL_DOWN}


class DigitalInOut(ContextManaged):
    """一支數位輸入／輸出腳；建立時是輸入（不接上拉／下拉）"""

    def __init__(self, pin):
        self._pin = pin
        self._gpio = pin.id
        self._direction = None
        self._pull = None
        self._drive_mode = DriveMode.PUSH_PULL
        self.direction = Direction.INPUT

    def __repr__(self):
        return "DigitalInOut(board.D{})".format(self._gpio)

    def switch_to_output(self, value=False, drive_mode=DriveMode.PUSH_PULL):
        self._drive_mode = drive_mode
        flags = lgpio.SET_OPEN_DRAIN if drive_mode is DriveMode.OPEN_DRAIN else 0
        lgpio.gpio_claim_output(gpiochip(), self._gpio, 1 if value else 0, flags)
        self._direction = Direction.OUTPUT
        self._pull = None

    def switch_to_input(self, pull=None):
        lgpio.gpio_claim_input(gpiochip(), self._gpio, _PULL_FLAGS[pull])
        self._direction = Direction.INPUT
        self._pull = pull

    @property
    def direction(self):
        return self._direction

    @direction.setter
    def direction(self, value):
        if value is Direction.OUTPUT:
            self.switch_to_output()
        elif value is Direction.INPUT:
            self.switch_to_input()
        else:
            raise AttributeError("Not a Direction")

    @property
    def value(self):
        return bool(lgpio.gpio_read(gpiochip(), self._gpio))

    @value.setter
    def value(self, val):
        if self._direction is not Direction.OUTPUT:
            raise AttributeError("Not an output")
        lgpio.gpio_write(gpiochip(), self._gpio, 1 if val else 0)

    @property
    def pull(self):
        if self._direction is not Direction.INPUT:
            raise AttributeError("Not an input")
        return self._pull

    @pull.setter
    def pull(self, pul):
        if self._direction is not Direction.INPUT:
            raise AttributeError("Not an input")
        if pul not in _PULL_FLAGS:
            raise AttributeError("Not a Pull")
        self.switch_to_input(pul)

    @property
    def drive_mode(self):
        if self._direction is not Direction.OUTPUT:
            raise AttributeError("Not an output")
        return self._drive_mode

    @drive_mode.setter
    def drive_mode(self, mode):
        self.switch_to_output(self.value, mode)

    def deinit(self):
        if self._direction is not None:
            try:
                lgpio.gpio_free(gpiochip(), self._gpio)
            except lgpio.error:
                pass
            self._direction = None
