"""Preview, run local multi-device sync server, or package the Acornly release."""
import argparse
from functools import partial
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from ipaddress import ip_address
import json
import mimetypes
from pathlib import Path
import ssl
import threading
from urllib.parse import parse_qs, unquote, urlsplit
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

PROJECT = Path(__file__).resolve().parent.parent
WEB_FILES = (
    'index.html', 'styles.css', 'sw.js', 'app.webmanifest', '.nojekyll',
    'assets/pet.svg', 'assets/icon-192.png', 'assets/icon-512.png',
    'assets/fonts/ibm-plex-sans-latin-400-normal.woff2',
    'assets/fonts/ibm-plex-sans-latin-500-normal.woff2',
    'assets/fonts/ibm-plex-sans-latin-600-normal.woff2',
    'assets/fonts/ibm-plex-sans-latin-700-normal.woff2',
    'src/ai.js', 'src/app.js', 'src/avatar.js', 'src/calendar.js', 'src/domain.js', 'src/i18n.js',
    'src/icons.js', 'src/photo.js', 'src/quick-parse.js', 'src/repository.js', 'src/scene.js',
    'src/sync-engine.js', 'src/sync-client.js',
)
RELEASE_FILES = WEB_FILES + (
    'README.md', 'docs/ACCEPTANCE.md', 'docs/ARCHITECTURE.md', 'docs/SPEC.md',
    'docs/DEMO.md', 'docs/NEXT.md', 'docs/ROADMAP.md', 'demo/task-bunny-demo.json', 'tools/local.py',
    'tests/domain.test.mjs', 'tests/sync.test.mjs', 'tests/tier1.test.mjs', 'tests/browser.mjs', 'tests/browser-sync.mjs',
    'cloud/supabase-schema.sql', 'cloud/cloudflare-worker.js',
)
RELEASE_VERSION = 'rc4'
MAX_BODY_BYTES = 16 * 1024 * 1024


class LocalSyncHub:
    """Thread-safe atomic Route A sync server for real local/LAN multi-device verification."""

    def __init__(self):
        self._lock = threading.Lock()
        self._spaces = {}

    def _space(self, account):
        key = (account or 'default')[:80]
        if key not in self._spaces:
            self._spaces[key] = {
                'events': {},      # id -> event dict + rev
                'tombstones': {},  # id -> { deletedAt, rev, opId }
                'pet': {'feeds': 0, 'exchanges': 0, 'name': '', 'fur': 'cream', 'face': 'happy', 'outfit': 'plain', 'portraitRef': None},
                'language': None,
                'applied': set(),
                'log': [],         # [{ cursor, op }]
                'media': {},       # sha256 -> { dataUrl, mime, bytes }
            }
        return self._spaces[key]

    def _totals(self, sp):
        full = 0
        frags = 0
        for ev in sp['events'].values():
            comp = ev.get('completion')
            if comp:
                if comp.get('reward') == 'fragment':
                    frags += 1
                else:
                    full += 1
        pet = sp['pet']
        foods = full + pet['exchanges'] - pet['feeds']
        pieces = frags - pet['exchanges'] * 5
        level = 1 + pet['feeds'] // 3
        return foods, pieces, level

    def put_media(self, account, digest, payload):
        with self._lock:
            sp = self._space(account)
            if digest not in sp['media']:
                sp['media'][digest] = {
                    'dataUrl': payload.get('dataUrl'),
                    'mime': payload.get('mime', 'image/jpeg'),
                    'bytes': payload.get('bytes', 0),
                }
            return {'ok': True, 'hash': digest}

    def get_media(self, account, digest):
        with self._lock:
            return self._space(account)['media'].get(digest)

    def push(self, account, ops):
        with self._lock:
            sp = self._space(account)
            results = []
            for op in ops:
                op_id = op.get('opId')
                if not op_id:
                    continue
                if op_id in sp['applied']:
                    results.append({'opId': op_id, 'status': 'duplicate', 'reason': 'duplicateOp'})
                    continue
                kind = op.get('kind')
                eid = op.get('entityId')
                base_rev = int(op.get('baseRev') or 0)
                payload = op.get('payload') or {}
                at = op.get('at') or ''
                outcome = self._apply(sp, op_id, kind, eid, base_rev, payload, at)
                if outcome['status'] == 'accepted':
                    cursor = len(sp['log']) + 1
                    sp['log'].append({'cursor': cursor, 'op': op})
                    outcome['cursor'] = cursor
                results.append({'opId': op_id, **outcome})
            return {'results': results, 'cursor': len(sp['log'])}

    def _apply(self, sp, op_id, kind, eid, base_rev, p, at):
        tomb = sp['tombstones'].get(eid) if eid else None
        ev = sp['events'].get(eid) if eid else None

        if kind == 'event.create':
            target_id = eid or p.get('id')
            if target_id in sp['tombstones']:
                return {'status': 'rejected', 'reason': 'deleted'}
            if target_id in sp['events']:
                sp['applied'].add(op_id)
                return {'status': 'duplicate', 'reason': 'alreadyExists'}
            sp['events'][target_id] = {
                'id': target_id, 'rev': 1, 'title': p.get('title', ''), 'details': p.get('details', ''),
                'important': bool(p.get('important')), 'due': p.get('due', ''), 'days': int(p.get('days', 3)),
                'tags': list(p.get('tags') or []), 'changes': list(p.get('changes') or []),
                'trashedAt': p.get('trashedAt'), 'completion': p.get('completion'), 'photoRef': p.get('photoRef'),
                **({'repeat': p['repeat']} if p.get('repeat') and p.get('repeat') != 'none' else {}),
            }
            sp['applied'].add(op_id)
            return {'status': 'accepted', 'eventRev': 1}

        if kind == 'event.update':
            if tomb:
                return {'status': 'rejected', 'reason': 'deleted'}
            if not ev:
                return {'status': 'rejected', 'reason': 'missingEvent'}
            new_due = p.get('due', ev['due'])
            new_days = int(p['days']) if 'days' in p else ev['days']
            date_changed = (new_due != ev['due']) or (new_days != ev['days'])
            if date_changed and base_rev < ev['rev'] and not p.get('forceResolve'):
                return {
                    'status': 'conflict',
                    'reason': 'rescheduleConflict',
                    'conflict': {
                        'id': f'conflict-{op_id}', 'kind': 'reschedule', 'eventId': eid, 'title': ev['title'],
                        'opId': op_id, 'baseRev': base_rev, 'currentRev': ev['rev'],
                        'remote': {'due': ev['due'], 'days': ev['days']},
                        'local': {'due': new_due, 'days': new_days},
                        'candidateFields': {
                            'title': p.get('title', ev['title']), 'details': p.get('details', ev['details']),
                            'important': bool(p.get('important', ev['important'])), 'tags': list(p.get('tags', ev['tags'])),
                        },
                        'createdAt': at,
                    },
                }
            if date_changed:
                ev['changes'].append({'at': at, 'oldDue': ev['due'], 'due': new_due, 'oldDays': ev['days'], 'days': new_days})
            for k in ('title', 'details', 'due'):
                if k in p:
                    ev[k] = p[k]
            if 'important' in p:
                ev['important'] = bool(p['important'])
            if 'days' in p:
                ev['days'] = int(p['days'])
            if 'tags' in p:
                ev['tags'] = list(p['tags'])
            if 'repeat' in p:
                if p['repeat'] and p['repeat'] != 'none':
                    ev['repeat'] = p['repeat']
                else:
                    ev.pop('repeat', None)
            ev['rev'] += 1
            sp['applied'].add(op_id)
            return {'status': 'accepted', 'eventRev': ev['rev']}

        if kind == 'event.complete':
            if tomb:
                return {'status': 'rejected', 'reason': 'deleted'}
            if not ev:
                return {'status': 'rejected', 'reason': 'missingEvent'}
            if ev.get('trashedAt'):
                return {'status': 'rejected', 'reason': 'trashed'}
            if ev.get('completion'):
                cand_ref = p.get('photoRef')
                conflict = None
                if cand_ref and cand_ref != ev.get('photoRef'):
                    conflict = {
                        'id': f'photo-{op_id}', 'kind': 'duplicateCompletionPhoto', 'eventId': eid,
                        'title': ev['title'], 'opId': op_id, 'photoRef': cand_ref, 'createdAt': at,
                    }
                sp['applied'].add(op_id)
                return {'status': 'rejected', 'reason': 'alreadyCompleted', 'conflict': conflict}
            ev['completion'] = p.get('completion')
            if p.get('photoRef'):
                ev['photoRef'] = p['photoRef']
            ev['rev'] += 1
            sp['applied'].add(op_id)
            return {'status': 'accepted', 'eventRev': ev['rev']}

        if kind == 'event.photo':
            if tomb or not ev or not ev.get('completion'):
                return {'status': 'rejected', 'reason': 'missingEvent'}
            ev['photoRef'] = p.get('photoRef')
            ev['rev'] += 1
            sp['applied'].add(op_id)
            return {'status': 'accepted', 'eventRev': ev['rev']}

        if kind == 'event.trash':
            if tomb or not ev:
                return {'status': 'rejected', 'reason': 'missingEvent'}
            if ev.get('completion'):
                return {'status': 'rejected', 'reason': 'completedProtected'}
            ev['trashedAt'] = p.get('trashedAt') or at
            ev['rev'] += 1
            sp['applied'].add(op_id)
            return {'status': 'accepted', 'eventRev': ev['rev']}

        if kind == 'event.restore':
            if tomb:
                return {'status': 'rejected', 'reason': 'deleted'}
            if not ev:
                return {'status': 'rejected', 'reason': 'missingEvent'}
            ev['trashedAt'] = None
            ev['rev'] += 1
            sp['applied'].add(op_id)
            return {'status': 'accepted', 'eventRev': ev['rev']}

        if kind == 'event.delete':
            if tomb:
                sp['applied'].add(op_id)
                return {'status': 'duplicate', 'reason': 'alreadyDeleted'}
            if ev and ev.get('completion'):
                sp['applied'].add(op_id)
                return {'status': 'rejected', 'reason': 'completedProtected'}
            next_rev = (ev['rev'] + 1) if ev else 1
            sp['events'].pop(eid, None)
            sp['tombstones'][eid] = {'deletedAt': at, 'rev': next_rev, 'opId': op_id}
            sp['applied'].add(op_id)
            return {'status': 'accepted', 'eventRev': next_rev}

        if kind == 'pet.exchange':
            _, pieces, _ = self._totals(sp)
            if pieces < 5:
                sp['applied'].add(op_id)
                return {'status': 'rejected', 'reason': 'needFragments'}
            sp['pet']['exchanges'] += 1
            sp['applied'].add(op_id)
            return {'status': 'accepted'}

        if kind == 'pet.feed':
            foods, _, _ = self._totals(sp)
            if foods < 1:
                sp['applied'].add(op_id)
                return {'status': 'rejected', 'reason': 'needFood'}
            sp['pet']['feeds'] += 1
            sp['applied'].add(op_id)
            return {'status': 'accepted'}

        if kind == 'pet.outfit':
            _, _, level = self._totals(sp)
            req = {'plain': 1, 'bow': 2, 'star': 3}.get(p.get('outfit'), 99)
            if req > level:
                sp['applied'].add(op_id)
                return {'status': 'rejected', 'reason': 'locked'}
            sp['pet']['outfit'] = p['outfit']
            sp['applied'].add(op_id)
            return {'status': 'accepted'}

        if kind == 'pet.look':
            sp['pet']['name'] = p.get('name', '')
            if p.get('fur') in ('cream', 'peach', 'slate'):
                sp['pet']['fur'] = p['fur']
            if p.get('face') in ('happy', 'curious', 'sleepy'):
                sp['pet']['face'] = p['face']
            if p.get('outfit') in ('plain', 'bow', 'star'):
                sp['pet']['outfit'] = p['outfit']
            sp['pet']['portraitRef'] = p.get('portraitRef')
            sp['applied'].add(op_id)
            return {'status': 'accepted'}

        if kind == 'language.set':
            sp['language'] = p.get('language')
            sp['applied'].add(op_id)
            return {'status': 'accepted'}

        return {'status': 'rejected', 'reason': 'unknownOp'}

    def pull(self, account, since_cursor=0):
        with self._lock:
            sp = self._space(account)
            entries = [item for item in sp['log'] if item['cursor'] > since_cursor]
            return {'entries': entries, 'cursor': len(sp['log'])}


def file_in_root(root, name):
    path = root / name
    if not path.resolve().is_relative_to(root) or not path.is_file():
        raise FileNotFoundError(name)
    return path


class PreviewServer(ThreadingHTTPServer):
    request_queue_size = 32


class Preview(BaseHTTPRequestHandler):
    def __init__(self, *args, root, prefix, sync_hub=None, **kwargs):
        self.root, self.prefix, self.sync_hub = root, prefix, sync_hub
        super().__init__(*args, **kwargs)

    def _cors_headers(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, Authorization, Idempotency-Key')

    def _send_json(self, code, data):
        body = json.dumps(data).encode('utf-8')
        self.send_response(code)
        self._cors_headers()
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self):
        length = int(self.headers.get('Content-Length', '0'))
        if length > MAX_BODY_BYTES:
            return None
        raw = self.rfile.read(length) if length else b'{}'
        return json.loads(raw.decode('utf-8'))

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors_headers()
        self.end_headers()

    def do_POST(self):
        parsed = urlsplit(self.path)
        if self.sync_hub and parsed.path == '/api/sync/push':
            data = self._read_json()
            if data is None:
                self.send_error(413)
                return
            self._send_json(200, self.sync_hub.push(data.get('account', 'default'), data.get('ops') or []))
            return
        self.send_error(404)

    def do_PUT(self):
        parsed = urlsplit(self.path)
        if self.sync_hub and parsed.path.startswith('/api/sync/media/'):
            digest = unquote(parsed.path[len('/api/sync/media/'):])
            qs = parse_qs(parsed.query)
            account = qs.get('account', ['default'])[0]
            data = self._read_json()
            if data is None:
                self.send_error(413)
                return
            self._send_json(200, self.sync_hub.put_media(account, digest, data))
            return
        self.send_error(404)

    def do_HEAD(self):
        self.respond(False)

    def do_GET(self):
        parsed = urlsplit(self.path)
        if self.sync_hub and parsed.path == '/api/sync/pull':
            qs = parse_qs(parsed.query)
            account = qs.get('account', ['default'])[0]
            since = int(qs.get('since', ['0'])[0])
            self._send_json(200, self.sync_hub.pull(account, since))
            return
        if self.sync_hub and parsed.path.startswith('/api/sync/media/'):
            digest = unquote(parsed.path[len('/api/sync/media/'):])
            qs = parse_qs(parsed.query)
            account = qs.get('account', ['default'])[0]
            media = self.sync_hub.get_media(account, digest)
            if not media:
                self.send_error(404)
                return
            self._send_json(200, media)
            return
        self.respond(True)

    def respond(self, send_body):
        path = unquote(urlsplit(self.path).path)
        if not path.startswith(self.prefix):
            self.send_error(404)
            return
        name = path[len(self.prefix):] or 'index.html'
        if name not in WEB_FILES:
            self.send_error(404)
            return
        try:
            body = file_in_root(self.root, name).read_bytes()
        except OSError:
            self.send_error(404)
            return
        content_type = {
            'js': 'text/javascript',
            'webmanifest': 'application/manifest+json',
            'woff2': 'font/woff2',
        }.get(name.rsplit('.', 1)[-1], mimetypes.guess_type(name)[0] or 'application/octet-stream')
        self.send_response(200)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-cache')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.end_headers()
        if send_body:
            self.wfile.write(body)


def preview(args):
    address = ip_address(args.host)
    if address.version != 4 or not (address.is_private and not address.is_unspecified) or address.is_link_local:
        raise SystemExit('Choose a specific private IPv4 address or 127.0.0.1.')
    if bool(args.cert) != bool(args.key):
        raise SystemExit('Supply both --cert and --key for HTTPS.')
    prefix = '/' + args.prefix.strip('/') + '/' if args.prefix.strip('/') else '/'
    root = args.root.resolve()
    if not root.is_relative_to(PROJECT):
        raise SystemExit('Choose a preview directory inside this project.')
    hub = LocalSyncHub() if args.sync else None
    handler = partial(Preview, root=root, prefix=prefix, sync_hub=hub)
    with PreviewServer((args.host, args.port), handler) as server:
        if args.cert:
            tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            tls.load_cert_chain(args.cert, args.key)
            server.socket = tls.wrap_socket(server.socket, server_side=True)
        protocol = 'https' if args.cert else 'http'
        print(f'{protocol}://{args.host}:{server.server_port}{prefix}', flush=True)
        if args.sync:
            print(f'Local sync API enabled at {protocol}://{args.host}:{server.server_port}/api/sync/', flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


def release():
    output = PROJECT / 'release' / f'task-bunny-{RELEASE_VERSION}.zip'
    contents = {name: file_in_root(PROJECT, name).read_bytes() for name in RELEASE_FILES}
    output.parent.mkdir(exist_ok=True)
    if not output.resolve().is_relative_to(PROJECT):
        raise SystemExit('Choose a release directory inside this project.')
    with ZipFile(output, 'w') as archive:
        for name, data in sorted(contents.items()):
            archive.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED)
    with ZipFile(output) as archive:
        if archive.testzip() or set(archive.namelist()) != set(RELEASE_FILES):
            raise SystemExit('Release verification failed.')
    print(output)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('release')
    server = commands.add_parser('serve')
    server.add_argument('--host', default='127.0.0.1')
    server.add_argument('--port', type=int, default=4173)
    server.add_argument('--root', type=Path, default=PROJECT)
    server.add_argument('--prefix', default='/')
    server.add_argument('--cert', type=Path)
    server.add_argument('--key', type=Path)
    server.add_argument('--sync', action='store_true', help='Enable local multi-device sync API endpoints')
    args = parser.parse_args()
    if args.command == 'serve':
        preview(args)
    else:
        release()


if __name__ == '__main__':
    main()
