"""Offline IPC settings and process selection. No subprocess, socket or device I/O."""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from ipc import gripper, site_config, supervise

VIDEO = '/dev/v4l/by-id/usb-Camera_Example-video-index0'
SERIAL = '/dev/serial/by-id/usb-Serial_Example-if00-port0'


class SiteTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / 'site.json'
        site = patch.object(site_config, 'SITE', self.path)
        site.start()
        self.addCleanup(site.stop)

    def devices(self, **devices):
        self.path.write_text(json.dumps({'devices': devices}))
        return site_config.read_devices()

    def test_missing_or_invalid_file_cannot_open_a_port_and_null_disables(self):
        with patch.object(gripper.subprocess, 'run') as probe, \
                patch.dict(sys.modules, {'serial': Mock()}) as modules, \
                patch.object(supervise, 'spawn') as spawn, patch.object(supervise, 'start_master') as master:
            with self.assertRaises(FileNotFoundError):
                gripper.main()
            for text in ('{}', 'null', '{', '{"devices":false}'):
                self.path.write_text(text)
                with self.assertRaises(ValueError):
                    gripper.main()
            disabled = self.devices(usbCamera=None, overviewCamera=None, force=None, gripper=None)
            self.assertFalse(any(disabled.values()))
            with self.assertRaises(gripper.Fault):
                gripper.main()
            supervise.sensors(disabled)
            modules['serial'].Serial.assert_not_called()
            probe.assert_not_called()
            master.assert_not_called()
            spawn.assert_not_called()

    def test_gripper_step_requires_explicit_boolean_and_busy_port_is_not_opened(self):
        serial = Mock()
        with patch.dict(sys.modules, {'serial': serial}), patch.object(gripper.subprocess, 'run') as probe, \
                patch.object(sys, 'argv', ['gripper.py', '--step']):
            for permission in (None, False, 1, 'true'):
                self.path.write_text(json.dumps({'devices': {'gripper': SERIAL}, 'allowMotion': permission}))
                with self.assertRaises(PermissionError):
                    gripper.main()
            probe.assert_not_called()
            self.path.write_text(json.dumps({'devices': {'gripper': SERIAL}, 'allowMotion': True}))
            probe.return_value.returncode = 0
            with self.assertRaisesRegex(gripper.Fault, '占用'):
                gripper.main()
            probe.assert_called_once_with(['/usr/bin/fuser', '-s', SERIAL], timeout=.3)
            serial.Serial.assert_not_called()

    def test_exact_by_id_paths_and_unambiguous_usb_identity(self):
        settings = self.devices(usbCamera=VIDEO, usbCameraId=['Abcd', '0123'], gripper=SERIAL)
        self.assertEqual(settings['usbCameraId'], ('abcd', '0123'))
        self.assertEqual(settings['usbCamera'], VIDEO)
        self.assertEqual(settings['gripper'], SERIAL)
        self.assertIsNone(settings['overviewCamera'])
        self.assertIsNone(settings['force'])
        for key, bad in [('force', VIDEO), ('usbCamera', SERIAL), ('overviewCamera', '/dev/video0'),
                         ('gripper', '/dev/ttyUSB0'), ('force', SERIAL + '/..'), ('force', SERIAL + '\n'),
                         ('gripper', SERIAL + ';exit'), ('force', SERIAL + '$(id)'), ('gripper', True)]:
            with self.subTest(key=key, bad=bad), self.assertRaises(ValueError):
                self.devices(**{key: bad}, usbCameraId=['abcd', '0123'])
        for bad in [None, [], 'abcd:1234', ['abcd'], ['abcd', 'fff'], [1234, 'abcd'], ['zzzz', '0123']]:
            with self.subTest(identity=bad), self.assertRaises(ValueError):
                self.devices(usbCamera=VIDEO, usbCameraId=bad)
        with self.assertRaises(ValueError):
            self.devices(usbCamera=VIDEO, usbCameraId=['abcd', '0123'], overviewCamera=VIDEO)
        with self.assertRaises(ValueError):
            self.devices(gripper=SERIAL, force=SERIAL)

    def test_standalone_video_when_force_disabled_ros_missing_or_master_unavailable(self):
        for device, installed in [(None, True), (SERIAL, False), (SERIAL, True)]:
            settings = self.devices(overviewCamera=VIDEO, force=device)
            with patch.object(supervise, 'spawn') as spawn, \
                    patch.object(supervise, 'start_master', return_value=False) as master, \
                    patch.object(supervise, 'available') as available, \
                    patch.object(Path, 'is_file', return_value=installed):
                supervise.sensors(settings)
                self.assertEqual(master.called, bool(device and installed))
                available.assert_not_called()
                spawn.assert_called_once()
                key, command, _ = spawn.call_args.args
                self.assertEqual(key, 'sensors')
                self.assertEqual(command[0], '/usr/bin/python3')
                self.assertEqual(command[-1], 'sensors.py')

    def test_force_device_is_a_separate_argument_after_exclusivity_check(self):
        with patch.object(supervise, 'spawn') as spawn, patch.object(supervise, 'say'), \
                patch.object(supervise.os, 'access', return_value=True), \
                patch.object(supervise.subprocess, 'run') as probe:
            probe.return_value.returncode = 0
            supervise.start_force(SERIAL)
            spawn.assert_not_called()
            probe.return_value.returncode = 1
            supervise.start_force(SERIAL)
            self.assertEqual(probe.call_args.args[0], ['fuser', '-s', SERIAL])
            key, command = spawn.call_args.args
            self.assertEqual(key, 'force')
            self.assertNotIn(SERIAL, command[2])
            self.assertIn('port:=' + SERIAL, command)


if __name__ == '__main__':
    unittest.main()
