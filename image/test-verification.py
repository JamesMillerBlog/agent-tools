#!/usr/bin/env python3
"""Registry verifier contracts with stubbed Docker reads; no network or tokens."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile

SCRIPT = Path(__file__).with_name('verify-published.sh').resolve()


def encoded(value):
    return json.dumps(value, separators=(',', ':')).encode()


def digest(value):
    return 'sha256:' + hashlib.sha256(value).hexdigest()


def test_case(case, succeeds):
    with tempfile.TemporaryDirectory() as temporary:
        root = Path(temporary)
        binary = root / 'bin'
        binary.mkdir()
        child = encoded({'schemaVersion': 2, 'layers': []})
        child_digest = digest(child)
        manifests = [
            {'digest': child_digest, 'platform': {'os': 'linux', 'architecture': arch}}
            for arch in ['amd64', 'arm64']
        ]
        if case == 'missing-arm64':
            manifests.pop()
        index = encoded({
            'schemaVersion': 2,
            'mediaType': 'application/vnd.oci.image.index.v1+json',
            'manifests': manifests,
        })
        expected = digest(index)
        (root / 'index.json').write_bytes(index)
        (root / 'child.json').write_bytes(child)
        docker = binary / 'docker'
        docker.write_text('''#!/usr/bin/env python3
import os, pathlib, sys
root = pathlib.Path(os.environ['FAKE_ROOT'])
case = os.environ['FAKE_CASE']
count_file = root / 'count'
count = int(count_file.read_text()) if count_file.exists() else 0
count_file.write_text(str(count + 1))
ref = sys.argv[4]
if case == 'not-found' or (case == 'transient' and count < 2):
    sys.stderr.write('ERROR: registry reference not found\\n')
    sys.exit(1)
if ref.endswith(':tag'):
    data = b'{}' if case == 'wrong-tag' else (root / 'index.json').read_bytes()
elif ref.endswith('@' + os.environ['FAKE_EXPECTED']):
    data = (root / 'index.json').read_bytes()
else:
    if case == 'missing-child':
        sys.stderr.write('ERROR: child manifest not found\\n')
        sys.exit(1)
    data = (root / 'child.json').read_bytes()
sys.stdout.buffer.write(data)
''')
        docker.chmod(0o755)
        sleeper = binary / 'sleep'
        sleeper.write_text('#!/bin/sh\nexit 0\n')
        sleeper.chmod(0o755)
        env = dict(os.environ, PATH=str(binary) + os.pathsep + os.environ['PATH'],
                   FAKE_ROOT=str(root), FAKE_CASE=case, FAKE_EXPECTED=expected)
        output = root / 'result'
        result = subprocess.run(['sh', str(SCRIPT), 'example.test/org/image:tag', expected, str(output)],
                                env=env, capture_output=True, text=True, timeout=10)
        if (result.returncode == 0) != succeeds:
            raise AssertionError(f'{case}: {result.stdout} {result.stderr}')
        lock = output / 'image.lock'
        if lock.exists() != succeeds:
            raise AssertionError(f'{case}: incorrect lock presence')
        if succeeds:
            if lock.read_text() != f'digest: {expected}\n':
                raise AssertionError(f'{case}: incorrect lock digest')
        elif 'no lock written' not in result.stderr:
            raise AssertionError(result.stderr)
        if case == 'transient' and 'not found' not in (output / 'errors.log').read_text():
            raise AssertionError('lost transient diagnostic')
        print(f'PASS: {case}; lock={succeeds}')


for name, success in [('success', True), ('transient', True), ('wrong-tag', False),
                      ('missing-arm64', False), ('missing-child', False), ('not-found', False)]:
    test_case(name, success)
