"""Offline Modbus tests. Only the driver class is exercised, never the CLI."""
import struct
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from ipc import gripper


def rtu(payload):
    # Generate the simulated device's CRC independently of the driver's frame().
    crc = 0xffff
    for octet in payload:
        for _ in range(8):
            low = (crc ^ octet) & 1
            crc >>= 1
            octet >>= 1
            if low:
                crc ^= 0xa001
    return payload + crc.to_bytes(2, 'little')


class Clock:
    now = 0

    def sleep(self, seconds):
        self.now += seconds

    def monotonic(self):
        return self.now


class Port:
    """An in-memory RTU slave. Feedback advances only after a motion command."""
    in_waiting = 0
    bad_crc = bad_echo = ignore_write = None

    def __init__(self, initial=(1, 1, 800), feedback=()):
        self.registers = {0x301: 0, 0x402: 0, 0x101: 75, 0x104: 60, 0x103: 800}
        self.set_feedback(*initial)
        self.feedback = iter(feedback)
        self.started = False
        self.packets = []
        self.reply = b''

    def set_feedback(self, init, state, position):
        self.registers.update({0x200: init, 0x201: state & 0xffff, 0x202: position})

    @property
    def transfers(self):
        return [struct.unpack('>BHH', packet[1:6]) for packet in self.packets]

    @property
    def writes(self):
        return [(addr, value) for fn, addr, value in self.transfers if fn == 6]

    def write(self, packet):
        self.packets.append(packet)
        if self.reply or len(packet) != 8 or packet != rtu(packet[:6]) or packet[0] != 1:
            raise AssertionError('Malformed or overlapping RTU request')
        fn, addr, value = struct.unpack('>BHH', packet[1:6])
        if fn == 3 and value == 1:
            if addr == 0x200 and self.started:
                sample = next(self.feedback, None)
                if sample is not None:
                    self.set_feedback(*sample)
            self.reply = rtu(struct.pack('>BBBH', 1, 3, 2, self.registers[addr]))
        elif fn == 6:
            if addr != self.ignore_write:
                self.registers[addr] = value
            if addr in (0x100, 0x103):
                self.started = True
            # Even a valid CRC must not make an echo of a different value valid.
            self.reply = rtu(struct.pack('>BBHH', 1, 6, addr, value ^ (addr == self.bad_echo)))
        else:
            raise AssertionError('Unexpected Modbus function or read length')
        if self.bad_crc == (fn, addr):
            self.reply = self.reply[:-1] + bytes([self.reply[-1] ^ 1])
        return len(packet)

    def read(self, size):
        result, self.reply = self.reply[:size], self.reply[size:]
        return result


class GripperTests(unittest.TestCase):
    def setUp(self):
        self.clock = Clock()
        timer = patch.object(gripper, 'time', self.clock)
        timer.start()
        self.addCleanup(timer.stop)

    def execute(self, port, operation):
        driver = gripper.Gripper(port)
        before = driver.inspect()
        return driver.execute(operation, before, self.clock.now + .35)

    def test_inspection_is_read_only_and_decodes_uncalibrated_state(self):
        port = Port((0, -1, 886))
        self.assertEqual(gripper.Gripper(port).inspect(), dict(init=0, state=-1, position=886))
        self.assertEqual(port.transfers, [(3, addr, 1) for addr in (0x200, 0x201, 0x202, 0x402, 0x301)])
        port = Port()
        self.assertEqual(gripper.Gripper(port).inspect(), dict(init=1, state=1, position=800))
        self.assertEqual(port.transfers, [(3, addr, 1) for addr in (0x200, 0x201, 0x202, 0x402)])

    def test_single_direction_init_only(self):
        port = Port((0, -1, 886), [(2, -1, 900), (1, 1, 984), (1, 1, 985), (1, 1, 987)])
        self.assertEqual(self.execute(port, 'init'), dict(init=1, state=1, position=987))
        self.assertEqual(port.writes, [(0x100, 1)])

    def test_open_and_close_set_and_verify_force_speed_and_target(self):
        for operation, target in [('open', 1000), ('close', 500)]:
            with self.subTest(operation=operation):
                port = Port(feedback=[(1, 0, 810), (1, 1, target), (1, 1, target)])
                self.assertEqual(self.execute(port, operation), dict(init=1, state=1, position=target))
                self.assertEqual(port.writes, [(0x101, 20), (0x104, 20), (0x103, target)])
                for addr, value in port.writes:
                    index = port.transfers.index((6, addr, value))
                    self.assertEqual(port.transfers[index + 1], (3, addr, 1))

    def test_stable_contact_stops_closing_without_sending_a_second_target(self):
        port = Port(feedback=[(1, 0, 790), (1, 2, 719), (1, 2, 709), (1, 2, 710), (1, 1, 500)])
        port.registers.update({0x101: 20, 0x104: 20})
        self.assertEqual(self.execute(port, 'close'), dict(init=1, state=2, position=710))
        self.assertEqual(port.writes, [(0x103, 500)])

    def test_close_tolerance_and_contact_lower_bound(self):
        for state, position in [(1, 495), (1, 505), (2, 495)]:
            with self.subTest(state=state, position=position):
                port = Port((1, 1, 506), [(1, state, position)] * 2)
                port.registers.update({0x101: 20, 0x104: 20})
                self.assertEqual(self.execute(port, 'close'), dict(init=1, state=state, position=position))
                self.assertEqual(port.writes, [(0x103, 500)])
        for state, position in [(1, 400), (1, 494), (1, 506), (2, 494)]:
            with self.subTest(state=state, position=position):
                port = Port(feedback=[(1, state, position)] * 2)
                port.registers.update({0x101: 20, 0x104: 20})
                with self.assertRaises(gripper.Fault):
                    self.execute(port, 'close')
                self.assertEqual(port.writes, [(0x103, 500)])

    def test_invalid_or_busy_state_never_writes(self):
        cases = [
            ('init', (1, 1, 800)), ('init', (2, -1, 886)), ('init', (0, 0, 886)),
            ('open', (0, -1, 886)), ('close', (0, -1, 886)),
            ('close', (1, 1, 400)), ('close', (1, 1, 495)), ('close', (1, 1, 499)),
            ('close', (1, 1, 500)), ('close', (1, 1, 505)), ('open', (1, 1, 1000)),
            ('open', (1, 0, 800)), ('close', (1, 0, 800)), ('close', (1, 2, 800)),
            ('close', (1, 3, 800)), ('close', (1, -1, 800)), ('close', (1, 1, 1001)),
            ('unknown', (1, 1, 800)),
        ]
        for operation, initial in cases:
            with self.subTest(operation=operation, initial=initial):
                port = Port(initial)
                with self.assertRaises(gripper.Fault):
                    self.execute(port, operation)
                self.assertEqual(port.writes, [])

    def test_reverse_homing_external_io_and_unread_serial_bytes_are_rejected(self):
        for addr in (0x301, 0x402):
            with self.subTest(address=addr):
                port = Port((0, -1, 886))
                port.registers[addr] = 1
                with self.assertRaises(gripper.Fault):
                    self.execute(port, 'init')
                self.assertEqual(port.writes, [])
        port = Port()
        port.in_waiting = 1
        with self.assertRaises(gripper.Fault):
            self.execute(port, 'close')
        self.assertEqual(port.packets, [])

    def test_expired_or_changed_snapshot_never_moves(self):
        for deadline, position in [(0, 800), (.012, 800), (.35, 799)]:
            with self.subTest(deadline=deadline, position=position):
                port = Port()
                port.registers.update({0x101: 20, 0x104: 20})
                before = dict(init=1, state=1, position=position)
                with self.assertRaisesRegex(gripper.Fault, '状态变化|过期'):
                    gripper.Gripper(port).execute('close', before, self.clock.now + deadline)
                self.assertEqual(port.writes, [])

    def test_bad_crc_or_incorrect_echo_fails_without_retry(self):
        port = Port()
        port.bad_crc = (3, 0x200)
        with self.assertRaisesRegex(gripper.Fault, '校验'):
            self.execute(port, 'close')
        self.assertEqual(port.transfers, [(3, 0x200, 1)])
        for operation, initial, addr, value in [('init', (0, -1, 886), 0x100, 1),
                                                 ('close', (1, 1, 800), 0x103, 500)]:
            for failure in ('crc', 'echo'):
                with self.subTest(operation=operation, failure=failure):
                    port = Port(initial)
                    port.registers.update({0x101: 20, 0x104: 20})
                    if failure == 'crc':
                        port.bad_crc = (6, addr)
                    else:
                        port.bad_echo = addr
                    with self.assertRaisesRegex(gripper.Fault, '回执'):
                        self.execute(port, operation)
                    self.assertEqual(port.writes, [(addr, value)])
                    self.assertEqual(port.transfers[-1], (6, addr, value))

    def test_readback_failure_stops_before_any_further_writes(self):
        writes = [(0x101, 20), (0x104, 20), (0x103, 500)]
        for index, (addr, _) in enumerate(writes):
            with self.subTest(address=addr):
                port = Port()
                port.ignore_write = addr
                with self.assertRaisesRegex(gripper.Fault, '核验|回读'):
                    self.execute(port, 'close')
                self.assertEqual(port.writes, writes[:index + 1])

    def test_obstruction_drop_or_timeout_never_resends_the_target(self):
        for sample, reason in [((1, 2, 900), '受阻'), ((1, 3, 900), '掉落'), ((1, 0, 900), '未确认')]:
            with self.subTest(sample=sample):
                port = Port(feedback=[sample])
                with self.assertRaisesRegex(gripper.Fault, reason):
                    self.execute(port, 'open')
                self.assertEqual(port.writes, [(0x101, 20), (0x104, 20), (0x103, 1000)])


if __name__ == '__main__':
    unittest.main()
