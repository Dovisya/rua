"""Device settings for the private IPC runtime. No discovery or default ports."""
import json
import re
from pathlib import Path


SITE = Path(__file__).resolve().with_name('site.json')
VIDEO = '/dev/v4l/by-id/'
SERIAL = '/dev/serial/by-id/'


def read_devices(require_motion=False):
    config = json.loads(SITE.read_text(encoding='utf-8'))
    devices = config.get('devices') if isinstance(config, dict) else None
    if not isinstance(devices, dict):
        raise ValueError('Invalid site.json devices object')
    if require_motion and config.get('allowMotion') is not True:
        raise PermissionError('site.json does not allow motion')
    result = {}
    for key, directory in (('usbCamera', VIDEO), ('overviewCamera', VIDEO),
                           ('gripper', SERIAL), ('force', SERIAL)):
        path = devices.get(key)
        if path is not None:
            if not isinstance(path, str) or not re.fullmatch(
                    directory + r'[A-Za-z0-9_+-][A-Za-z0-9_.+-]*', path):
                raise ValueError('Invalid by-id path for ' + key)
            if path in result.values():
                raise ValueError('Duplicate device path for ' + key)
        result[key] = path

    identity = devices.get('usbCameraId')
    if identity is not None:
        if not isinstance(identity, list) or len(identity) != 2 or not all(
                isinstance(n, str) and re.fullmatch(r'[0-9A-Fa-f]{4}', n) for n in identity):
            raise ValueError('usbCameraId must be a USB vendor/product pair')
        identity = tuple(n.lower() for n in identity)
    elif result['usbCamera']:
        raise ValueError('usbCamera requires usbCameraId')
    result['usbCameraId'] = identity
    return result
