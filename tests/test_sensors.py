"""Offline capture tests. No camera, ROS, serial port or server is used."""
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
with patch.dict(sys.modules, {'cv2': Mock()}):
    from ipc import sensors

DEVICES = {
    'usbCamera': '/dev/v4l/by-id/usb-Example_Near-video-index0',
    'usbCameraId': ('abcd', '1234'),
    'overviewCamera': '/dev/v4l/by-id/usb-Example_Overview-video-index0',
    'force': None,
}


class CaptureTests(unittest.TestCase):
    def capture_once(self, index, missing=None, busy=False):
        stop, cv2, run = Mock(), Mock(), Mock()
        stop.is_set.side_effect = lambda: stop.wait.called
        run.return_value.returncode = 0 if busy else 1
        cap = cv2.VideoCapture.return_value
        cap.isOpened.return_value = True
        cap.grab.return_value = False  # immediate disconnection
        with patch.multiple(sensors, stop=stop, cv2=cv2, warn=Mock()), \
                patch.object(sensors.subprocess, 'run', run), \
                patch('os.path.exists', side_effect=lambda path: path != missing), \
                patch.object(sensors, 'check_usb_identity') as verify:
            sensors.capture_loop(index, DEVICES)
        if index == 0 and not busy and not missing:
            verify.assert_called_once_with(DEVICES['usbCamera'], DEVICES['usbCameraId'])
        else:
            verify.assert_not_called()
        return cv2, run

    def test_identity_follows_renumbering_and_rejects_duplicates_and_wrong_device(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            devices = root / 'bus/usb/devices'
            def device(name, vendor, product):
                path = devices / name
                path.mkdir(parents=True)
                (path / 'idVendor').write_text(vendor + '\n')
                (path / 'idProduct').write_text(product + '\n')
                interface = path / (name + ':1.0')
                interface.mkdir()
                return interface
            def video(number, interface):
                name = 'video' + str(number)
                node = root / name
                node.touch()
                info = root / 'class/video4linux' / name
                info.mkdir(parents=True)
                (info / 'device').symlink_to(interface)
                return node
            identity = DEVICES['usbCameraId']
            camera = device('1-1', *identity)
            legacy = video(2, device('2-3', 'abcd', 'beef'))
            link = root / 'by-id-camera'
            for number in (4, 12):
                link.symlink_to(video(number, camera))
                sensors.check_usb_identity(link, identity, root)
                link.unlink()
            with self.assertRaises(OSError):
                sensors.check_usb_identity(legacy, identity, root)
            device('1-7', *identity)
            with self.assertRaises(OSError):
                sensors.check_usb_identity(root / 'video12', identity, root)

    def test_distinct_sources_clear_only_the_failed_feed_and_release(self):
        for index, device in enumerate((DEVICES['usbCamera'], DEVICES['overviewCamera'])):
            with self.subTest(index=index):
                feed = sensors.CAMERAS['/api/camera/' + str(index)]
                other = sensors.CAMERAS['/api/camera/' + str(1 - index)]
                with patch.object(feed, 'clear') as clear, patch.object(other, 'clear') as untouched:
                    cv2, _ = self.capture_once(index)
                cv2.VideoCapture.assert_called_once_with(device, cv2.CAP_V4L2)
                cv2.VideoWriter_fourcc.assert_called_once_with(*'MJPG')
                cap = cv2.VideoCapture.return_value
                cap.set.assert_any_call(cv2.CAP_PROP_FRAME_WIDTH, 1280)
                cap.set.assert_any_call(cv2.CAP_PROP_FRAME_HEIGHT, 720)
                cap.set.assert_any_call(cv2.CAP_PROP_FPS, 30)
                cap.grab.assert_called_once_with()
                cap.release.assert_called_once_with()
                clear.assert_called_once_with()
                untouched.assert_not_called()

    def test_busy_camera_is_never_opened(self):
        for index, device in enumerate((DEVICES['usbCamera'], DEVICES['overviewCamera'])):
            with self.subTest(index=index):
                cv2, run = self.capture_once(index, busy=True)
                self.assertIn(device, run.call_args[0][0])
                cv2.VideoCapture.assert_not_called()

    def test_missing_usb_does_not_fall_back_to_another_camera(self):
        cv2, _ = self.capture_once(0, missing=DEVICES['usbCamera'])
        cv2.VideoCapture.assert_not_called()

    def test_disabled_cameras_are_never_probed(self):
        with patch('os.path.exists') as exists, patch.object(sensors.subprocess, 'run') as run, \
                patch.object(sensors, 'cv2') as cv2:
            sensors.capture_loop(0, dict(DEVICES, usbCamera=None))
            sensors.capture_loop(0, dict(DEVICES, usbCameraId=None))
            sensors.capture_loop(1, dict(DEVICES, overviewCamera=None))
            exists.assert_not_called()
            run.assert_not_called()
            cv2.VideoCapture.assert_not_called()

    def test_only_requested_workers_start_and_video_does_not_need_ros(self):
        with patch.object(sensors.threading, 'Thread') as thread:
            sensors.start_workers(DEVICES, with_ros=True)  # No force sensor configured.
            self.assertEqual([call.kwargs['args'][0] for call in thread.call_args_list], [0, 1])
            self.assertEqual(thread.return_value.start.call_count, 2)
            thread.reset_mock()
            overview = dict(DEVICES, usbCamera=None, force='/dev/serial/by-id/usb-Example_Force')
            sensors.start_workers(overview, with_ros=False)
            thread.assert_called_once_with(target=sensors.capture_loop, args=(1, overview), daemon=True)
            thread.reset_mock()
            sensors.start_workers(dict(overview, overviewCamera=None), with_ros=True)
            thread.assert_called_once_with(target=sensors.ros_loop, daemon=True)

if __name__ == '__main__':
    unittest.main()
