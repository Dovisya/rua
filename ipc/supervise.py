#!/usr/bin/env python3
"""Private, SSH-scoped processes. No changes to ROS workspaces, login files or services."""
import fcntl
import os
import select
import signal
import subprocess
import sys
import tempfile
import time
import xmlrpc.client
from pathlib import Path

base = Path(__file__).resolve().parent
if __package__:
    from .site_config import read_devices
else:
    sys.path.insert(0, str(base))
    from site_config import read_devices
    sys.path.pop(0)

running = True
children = {}
ros_setup = Path('/opt/ros/noetic/setup.bash')
force_setup = Path.home() / 'forceDriver/devel/setup.bash'
port = 11471

def stop(*args):
    global running
    running = False

def say(text):
    print(text, file=sys.stderr, flush=True)

def spawn(key, cmd, show=False):
    out = sys.stderr if show else subprocess.DEVNULL
    children[key] = subprocess.Popen(cmd, stdin=subprocess.DEVNULL,
        stdout=out, stderr=out, start_new_session=True)

def ros_command(setup, *args):
    # The setup script expects no arguments. Never interpolate device paths in Bash.
    script = 'setup_file=$1; shift; rua_args=("$@"); set --; source "$setup_file" && exec "${rua_args[@]}"'
    return ['/bin/bash', '-c', script, 'rua', str(setup), *args]

def shutdown(names):
    targets = [children.pop(n) for n in names if n in children]
    for p in targets:
        if p.poll() is None:
            try: os.killpg(p.pid, signal.SIGINT)
            except ProcessLookupError: pass
    until = time.monotonic()+5
    for p in targets:
        try: p.wait(timeout=max(.05, until-time.monotonic()))
        except subprocess.TimeoutExpired:
            try: os.killpg(p.pid, signal.SIGTERM)
            except ProcessLookupError: pass
            p.wait(timeout=2)

def available(device):
    try:
        return bool(device) and os.access(device, os.R_OK | os.W_OK) and subprocess.run(
            ['fuser', '-s', device], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            timeout=2).returncode == 1
    except (OSError, subprocess.TimeoutExpired):
        return False

def start_force(device):
    if available(device):
        spawn('force', ros_command(force_setup, 'roslaunch', '--wait', 'forceDriver',
                                   'force_sensor.launch', 'port:=' + device, 'baudrate:=115200'))
    else:
        say('力传感器不在或忙，跳过')

def start_master():
    # Refuse to attach to someone else's master, even if it uses the same port.
    import socket
    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1)
        try: probe.bind(('127.0.0.1',port))
        except OSError:
            say('隔离 ROS 端口已占用，未接管其他服务')
            return False
    spawn('master', ros_command(ros_setup, 'roscore', '-p', str(port)))
    for _ in range(45):
        if not running or children['master'].poll() is not None: break
        time.sleep(.1)
        try:
            if xmlrpc.client.ServerProxy(os.environ['ROS_MASTER_URI']).getPid('/rua_check')[0]==1:
                return True
        except (OSError, xmlrpc.client.Error): pass
    shutdown(['master'])
    say('未能启动独立 ROS master')
    return False

def sensors(devices):
    force = devices['force']
    command = ['/usr/bin/python3', '-B', '-u', 'sensors.py']
    if force and ros_setup.is_file() and force_setup.is_file() and start_master():
        # The sourced ROS environment supplies Python modules through PYTHONPATH.
        spawn('sensors', ros_command(ros_setup, *command, '--ros'), True)
        start_force(force)
    elif running and (devices['usbCamera'] or devices['overviewCamera']):
        spawn('sensors', command, True)

def session(devices, tmp):
    conf=Path(tmp)/'console.conf'
    conf.write_text('log4j.logger.ros=ERROR\n')
    os.environ.update(ROS_HOME=tmp, ROS_LOG_DIR=tmp+'/log', ROS_IP='127.0.0.1',
        ROS_HOSTNAME='localhost',ROS_MASTER_URI='http://127.0.0.1:'+str(port),
        ROSCONSOLE_CONFIG_FILE=str(conf),ROS_NAMESPACE='/',PYTHONDONTWRITEBYTECODE='1',
        OPENBLAS_NUM_THREADS='1', OMP_NUM_THREADS='1')
    try:
        spawn('control',['/usr/bin/node', 'control.cjs'],True)
        last=time.monotonic()
        retry=last
        while running and children['control'].poll() is None and time.monotonic()-last<15:
            if not select.select([sys.stdin],[],[],1)[0]: continue
            msg=os.read(0,1024)
            if not msg: break
            last=time.monotonic()
            if msg[-1:]==b'1' and last>=retry:
                retry=last+6
                if 'sensors' not in children:
                    sensors(devices)
                elif ('master' in children and children['master'].poll() is None and
                      ('force' not in children or children['force'].poll() is not None)):
                    start_force(devices['force'])
            elif msg[-1:]==b'0' and 'sensors' in children:
                retry=last
                shutdown(['sensors','force'])
                shutdown(['master'])
                say('rua 已释放传感器')
    finally:
        shutdown(['control','sensors','force'])
        shutdown(['master'])

def main():
    os.chdir(base)
    os.umask(0o077)
    with open('.instance', 'a') as guard:
        try:
            fcntl.flock(guard.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            sys.exit('已有 rua 会话，请关闭旧终端再试。')
        devices = read_devices()
        for sig in (signal.SIGTERM, signal.SIGHUP, signal.SIGINT):
            signal.signal(sig, stop)
        with tempfile.TemporaryDirectory(prefix='rua-', dir='/dev/shm') as tmp:
            session(devices, tmp)

if __name__ == '__main__':
    main()
