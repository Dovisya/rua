"""One short, exclusive DH Modbus RTU session. Default invocation only reads."""
import json
import select
import struct
import subprocess
import sys
import time
from pathlib import Path

if __package__:
    from .site_config import read_devices
else:
    # Isolated Python (-I) omits the private script directory from sys.path.
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from site_config import read_devices
    sys.path.pop(0)

TARGETS = {'open': 1000, 'close': 500}
TOLERANCE = 5  # thousandths of the full opening
FORCE, SPEED = 20, 20  # % of device range. No flash writes.


class Fault(Exception):
    pass


def frame(data):
    crc = 0xffff
    for b in data:
        crc ^= b
        for _ in range(8):
            crc = (crc >> 1) ^ (0xa001 if crc & 1 else 0)
    return data + struct.pack('<H', crc)


class Gripper:
    def __init__(self, port):
        self.port = port

    def transfer(self, function, address, value):
        packet = frame(struct.pack('>BBHH', 1, function, address, value))
        time.sleep(.002)
        if self.port.in_waiting or self.port.write(packet) != len(packet):
            raise Fault('夹爪串口数据异常')
        if function == 3:
            reply = self.port.read(7)
            if len(reply) != 7 or reply[:3] != bytes([1, 3, 2]) or frame(reply[:5]) != reply:
                raise Fault('夹爪无响应或校验失败')
            return int.from_bytes(reply[3:5], 'big')
        if self.port.read(8) != packet:
            raise Fault('夹爪指令回执异常')

    def read(self, address):
        return self.transfer(3, address, 1)

    def snapshot(self):
        init = self.read(0x200)
        state = self.read(0x201)
        position = self.read(0x202)
        if init not in (0, 1, 2) or position > 1000:
            raise Fault('夹爪状态异常')
        if state == 65535 and init != 1:
            state = -1
        elif state not in (0, 1, 2, 3):
            raise Fault('夹爪反馈无效')
        return dict(init=init, state=state, position=position)

    def inspect(self):
        result = self.snapshot()
        if self.read(0x402) != 0:
            raise Fault('夹爪处于外部 IO 模式')
        if result['init'] == 0 and self.read(0x301) != 0:
            raise Fault('夹爪回零方向未设为张开')
        return result

    def execute(self, operation, before, deadline):
        # Nothing in the browser supplies raw register addresses or values.
        if self.inspect() != before or time.monotonic() >= deadline:
            raise Fault('夹爪状态变化或指令过期')
        if operation == 'init':
            if before['init'] != 0 or before['state'] != -1:
                raise Fault('当前状态不能初始化')
            self.transfer(6, 0x100, 1)  # Single-direction home only. Never re-calibrate.
        else:
            pos, state = before['position'], before['state']
            closing = operation == 'close' and pos > TARGETS['close'] + TOLERANCE and state == 1
            opening = operation == 'open' and pos < 1000 and state in (1, 2, 3)
            if before['init'] != 1 or not (closing or opening):
                raise Fault('夹爪目标与反馈不符')
            for register, setting in ((0x101, FORCE), (0x104, SPEED)):
                if self.read(register) != setting:
                    self.transfer(6, register, setting)
                if self.read(register) != setting:
                    raise Fault('夹爪力值或速度核验失败')
            if self.snapshot() != before or time.monotonic() >= deadline:
                raise Fault('夹爪状态变化或指令过期')
            self.transfer(6, 0x103, TARGETS[operation])
            if self.read(0x103) != TARGETS[operation]:
                raise Fault('夹爪目标回读不符')
        return self.wait_for_result(operation)

    def wait_for_result(self, operation):
        end = time.monotonic() + 12
        prior = None
        while time.monotonic() < end:
            time.sleep(.09)
            result = self.snapshot()
            pos, state = result['position'], result['state']
            if result['init'] != 1 or state == 0:
                prior = None
                continue
            if state == 3:
                raise Fault('夹爪报告物体掉落')
            arrived = state == 1 and (pos >= 985 if operation == 'init'
                                      else abs(pos - TARGETS[operation]) <= TOLERANCE)
            contact = operation == 'close' and state == 2 and pos >= TARGETS['close'] - TOLERANCE
            if state == 2 and not contact:
                raise Fault('夹爪运动受阻')
            if arrived or contact:
                if prior and prior['state'] == state and abs(prior['position'] - pos) <= 2:
                    return result
                prior = result
            else:
                prior = None
        raise Fault('未确认夹爪到位')


def emit(data):
    print(json.dumps(data), flush=True)


def main():
    step = sys.argv[1:] == ['--step']
    device = read_devices(require_motion=step)['gripper']
    if not device:
        raise Fault('未配置夹爪串口')
    import fcntl
    import serial
    import termios
    if subprocess.run(['/usr/bin/fuser', '-s', device], timeout=.3).returncode != 1:
        raise Fault('夹爪串口被其他程序占用')
    with serial.Serial(device, 115200, timeout=.15, write_timeout=.12, exclusive=True) as port:
        fcntl.ioctl(port.fileno(), termios.TIOCEXCL)
        try:
            driver = Gripper(port)
            before = driver.inspect()
            expires = time.monotonic() + .35
            emit(before)
            if step and select.select([sys.stdin], [], [], .35)[0]:
                operation = sys.stdin.readline(10).strip()
                if operation in ('open', 'close', 'init'):
                    emit(driver.execute(operation, before, expires))
        finally:
            fcntl.ioctl(port.fileno(), termios.TIOCNXCL)


if __name__ == '__main__':
    try:
        main()
    except Fault as exc:
        emit({'error': str(exc)})
    except Exception:
        emit({'error': '请检查夹爪串口、供电和占用状态'})
