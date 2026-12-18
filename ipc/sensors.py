#!/usr/bin/env python3
"""rua IPC-side read-only sensor bridge. Start from a private directory."""
import json
import logging
import math
import os
import signal
import socketserver
import stat
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler
from pathlib import Path

if __package__:
    from .site_config import read_devices
else:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from site_config import read_devices
    sys.path.pop(0)

try:
    import cv2
except ImportError:
    cv2 = None

SOCKET = "./sensors.sock"
FRAME_INTERVAL = 1.0 / 15.0
stop = threading.Event()
log = logging.getLogger("rua.sensors")
log_times = {}
log_lock = threading.Lock()


def warn(key, error):
    now = time.monotonic()
    with log_lock:
        if now - log_times.get(key, -math.inf) < 30:
            return
        log_times[key] = now
    log.warning("%s: %s", key, str(error).split("\n")[0][:160])


class Latest:
    """One immutable payload per source, never a frame or force history."""
    def __init__(self, max_age):
        self.max_age = max_age
        self.lock = threading.Lock()
        self.seq = 0
        self.value = None
        self.at = 0.0
        self.next_frame = 0.0

    def clear(self):
        with self.lock:
            self.value = None

    def put(self, value, at):
        with self.lock:
            if at < self.at or time.monotonic() - at > self.max_age:
                return
            self.at, self.value = at, value
            self.seq += 1

    def get(self):
        with self.lock:
            age = time.monotonic() - self.at
            if self.value is None or age > self.max_age:
                self.value = None
                return None
            return self.value, max(0, int(age * 1000)), self.seq

    def due(self):
        with self.lock:
            now = time.monotonic()
            if now < self.next_frame:
                return False
            self.next_frame = now + FRAME_INTERVAL
            return True

    def encode(self, bgr, at):
        height, width = bgr.shape[:2]
        if width > 800:
            bgr = cv2.resize(bgr, (800, max(1, round(height * 800 / width))),
                             interpolation=cv2.INTER_AREA)
        ok, buf = cv2.imencode(".jpg", bgr, [cv2.IMWRITE_JPEG_QUALITY, 76])
        if not ok:
            raise ValueError("JPEG encoding failed")
        self.put(buf.tobytes(), at)


NEAR = Latest(1.0)
CAPTURE = Latest(1.0)
FORCE = Latest(0.5)
CAMERAS = {"/api/camera/0": NEAR, "/api/camera/1": CAPTURE}


def check_usb_identity(device, expected, sysfs=Path('/sys')):
    # Generic webcams can share a factory serial. Refuse ambiguous sources
    # and recheck the by-id link against the physical USB parent on each open.
    node = Path(device).resolve(strict=True).name
    parent = (sysfs / 'class/video4linux' / node / 'device').resolve(strict=True).parent
    matches = []
    for item in (sysfs / 'bus/usb/devices').iterdir():
        if not (item / 'idVendor').is_file():
            continue
        identity = tuple((item / key).read_text().strip() for key in ('idVendor', 'idProduct'))
        if identity == expected:
            matches.append(item.resolve(strict=True))
    if matches != [parent]:
        raise OSError('USB camera missing, changed or ambiguous')


def elgato_slate(frame):
    # Detect the card's dark NO SIGNAL screen with its two bright central wordmarks.
    small = cv2.resize(frame, (160,90), interpolation=cv2.INTER_AREA)
    mono = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    # The Elgato alternates its wordmark with a solid studio-black raster.
    if mono.max() <= 18 and mono.min() >= 14:
        return True
    text = mono[41:49,60:100]
    logo = mono[53:59,70:90]
    border = mono.copy()
    border[41:49,60:100] = 0
    border[53:59,70:90] = 0
    return border.max() < 75 and text.max() > 130 and logo.max() > 110


def capture_loop(index, devices):
    channel = CAMERAS['/api/camera/' + str(index)]
    label = ('usbCamera', 'overviewCamera')[index]
    device = devices[label]
    if not device or (index == 0 and not devices['usbCameraId']):
        return
    while not stop.is_set():
        cap = None
        try:
            if not os.path.exists(device):
                raise OSError('camera not connected')
            if subprocess.run(['fuser', '-s', device], timeout=2).returncode != 1:
                raise OSError('camera busy or unavailable')
            if index == 0:
                check_usb_identity(device, devices['usbCameraId'])
            cap = cv2.VideoCapture(device, cv2.CAP_V4L2)
            if not cap.isOpened():
                raise OSError("capture device unavailable")
            cap.set(cv2.CAP_PROP_FOURCC, cv2.VideoWriter_fourcc(*'MJPG'))
            cap.set(cv2.CAP_PROP_FRAME_WIDTH, 1280)
            cap.set(cv2.CAP_PROP_FRAME_HEIGHT, 720)
            cap.set(cv2.CAP_PROP_FPS, 30)
            cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
            while not stop.is_set():
                # Always drain V4L2, but only decode frames due for publication.
                started = time.monotonic()
                if not cap.grab():
                    raise OSError("capture stream disconnected")
                at = time.monotonic()
                if at - started > channel.max_age or not channel.due():
                    continue
                ok, frame = cap.retrieve()
                if not ok or frame is None:
                    raise OSError("frame unavailable")
                if index and elgato_slate(frame):
                    channel.put(b'',at)
                else:
                    channel.encode(frame, at)
        except Exception as exc:
            warn(label, exc)
        finally:
            channel.clear()
            if cap is not None:
                try:
                    cap.release()
                except Exception as exc:
                    warn(label+" release", exc)
        stop.wait(2)


def ros_loop():
    # ROS master registration may block. Keep it off HTTP and video threads.
    try:
        import rospy
        from geometry_msgs.msg import WrenchStamped
    except ImportError as exc:
        warn('ROS unavailable', exc)
        return

    rospy.init_node("rua_sensors", anonymous=True, disable_signals=True)

    def timestamp(msg, channel, label):
        received = time.monotonic()
        stamp = msg.header.stamp.to_sec()
        if not stamp:
            warn(label + " timestamp", "zero header.stamp, using receipt time")
            return received
        delay = rospy.Time.now().to_sec() - stamp
        if not math.isfinite(delay) or not -0.25 <= delay <= channel.max_age:
            raise ValueError("ROS timestamp outside freshness window (%.3f s)" % delay)
        return received - max(0, delay)

    def wrench(msg):
        try:
            at = timestamp(msg, FORCE, "wrench")
            f, t = msg.wrench.force, msg.wrench.torque
            values = (f.x, f.y, f.z, t.x, t.y, t.z)
            if not all(map(math.isfinite, values)):
                raise ValueError("invalid wrench")
            FORCE.put(values, at)
        except Exception as exc:
            FORCE.clear()
            warn("wrench", exc)

    def subscribe(topic, kind, callback, channel, size):
        # rospy reconnects publishers. Re-register after a prolonged outage in
        # case the ROS master itself restarted and lost the subscriber record.
        while not stop.is_set() and not rospy.is_shutdown():
            sub = None
            try:
                sub = rospy.Subscriber(topic, kind, callback, queue_size=1,
                                       buff_size=size, tcp_nodelay=True)
                silence = 0
                while not stop.wait(1) and not rospy.is_shutdown():
                    if not sub.get_num_connections():
                        channel.clear()
                        silence += 1
                        if silence >= 10:
                            break
                    else:
                        silence = 0
            except Exception as exc:
                warn(topic, exc)
            finally:
                channel.clear()
                if sub is not None:
                    try:
                        sub.unregister()
                    except Exception as exc:
                        warn(topic, exc)
            stop.wait(1)

    threading.Thread(target=subscribe, args=('/landian_wrench', WrenchStamped, wrench, FORCE, 64*1024), daemon=True).start()
    while not stop.wait(0.5):
        if rospy.is_shutdown():
            FORCE.clear()
            return
    rospy.signal_shutdown("rua stopping")


class Handler(BaseHTTPRequestHandler):
    timeout = 2

    def log_message(self, *args):
        pass

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        source = FORCE if path == "/api/force" else CAMERAS.get(path)
        latest = source.get() if source is not None else None
        content_type = "application/json"
        if latest is None:
            code = 503 if source is not None else 404
            body = b'{"error":"sensor offline or stale"}' if code == 503 else b'{"error":"not found"}'
        else:
            code = 200
            value, age, seq = latest
            if source is FORCE:
                body = json.dumps(dict(values=value, ageMs=age, seq=seq),
                                  allow_nan=False, separators=(",", ":")).encode()
            else:
                content_type = "image/jpeg"
                body = value
                if not value:
                    code = 503
        try:
            self.send_response(code)
            if code == 503 and not body:
                self.send_header("X-Camera-Error", "no-signal")
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            if code == 200 and source is not FORCE:
                self.send_header("X-Age-Ms", str(age))
                self.send_header("X-Frame-Id", str(seq))
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            pass


class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True
    request_queue_size = 24

    def handle_error(self, request, client_address):
        warn("socket", "request interrupted")


def start_workers(devices, with_ros):
    for index, key in enumerate(('usbCamera', 'overviewCamera')):
        if devices[key]:
            if cv2 is None:
                warn(key, 'OpenCV unavailable')
                continue
            threading.Thread(target=capture_loop, args=(index, devices), daemon=True).start()
    if with_ros and devices['force']:
        threading.Thread(target=ros_loop, daemon=True).start()


def main():
    devices = read_devices()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    if os.path.lexists(SOCKET):
        if not stat.S_ISSOCK(os.lstat(SOCKET).st_mode):
            raise RuntimeError("sensors.sock is not a socket")
        os.unlink(SOCKET)
    os.umask(0o077)
    signal.signal(signal.SIGTERM, lambda *_: stop.set())
    signal.signal(signal.SIGINT, lambda *_: stop.set())
    with Server(SOCKET, Handler) as server:
        os.chmod(SOCKET, 0o600)
        server.timeout = 0.4
        try:
            start_workers(devices, sys.argv[1:] == ['--ros'])
            log.info("sensor bridge ready on %s", SOCKET)
            while not stop.is_set():
                server.handle_request()
        finally:
            stop.set()
            if os.path.exists(SOCKET):
                os.unlink(SOCKET)


if __name__ == "__main__":
    main()
