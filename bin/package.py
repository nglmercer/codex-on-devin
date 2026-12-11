#!/usr/bin/env python3
"""Package release sources without walking private local installation data."""
import argparse
import os
from pathlib import Path
import tempfile
import zipfile
import json
from urllib.parse import urlsplit

FILES = (
    'package.json', 'README.md', 'LICENSE', 'Dockerfile', 'compose.yaml',
    'Caddyfile.example', '.gitignore', '.dockerignore',
)
DIRECTORIES = (
    '.devin-plugin', '.github/workflows', 'src', 'server', 'bin', 'rules',
    'test', 'support', 'docs', 'skills', 'deploy',
)


def package_release(root: Path, output: Path, cloud_url=None, session_only=False) -> int:
    if cloud_url and session_only:
        raise ValueError('Choose exactly one Cloud authentication mode')
    if cloud_url:
        url = urlsplit(cloud_url)
        _ = url.port  # Validate malformed ports before producing an unusable bundle.
        if (url.scheme != 'https' or not url.hostname or url.username or url.password
                or url.path not in ('', '/') or url.query or url.fragment
                or any(char.isspace() for char in cloud_url)):
            raise ValueError('Cloud URL must be an HTTPS origin without credentials')
        cloud_url = cloud_url.rstrip('/')
    paths = [root / name for name in FILES]
    for name in DIRECTORIES:
        directory = root / name
        if directory.is_symlink():
            raise ValueError('Release source directories must not be symlinks')
        paths.extend(path for path in directory.rglob('*')
                     if '__pycache__' not in path.relative_to(root).parts
                     and (path.is_file() or path.is_symlink()))
    paths = sorted(set(paths))
    for path in paths:
        relative = path.relative_to(root)
        if relative.as_posix() in {'deploy/cloud.json', 'deploy/session.json'}:
            raise ValueError('Package from clean source, not a previously configured Cloud distribution')
        if path.is_symlink() or any((root / Path(*relative.parts[:i])).is_symlink()
                                    for i in range(1, len(relative.parts))):
            raise ValueError('Release sources must not contain symlinks')
        if any(part in {'.local', '.devin', 'data', '__pycache__'} or part.endswith(('.env', '.local.json', '.pyc'))
               or part in {'auth.json', '.env', 'credentials.toml'} for part in relative.parts):
            raise ValueError('Private or generated file found inside release sources')
        if not path.is_file():
            raise ValueError('Required release source is missing')
    output.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(prefix='.release-', suffix='.zip', dir=output.parent)
    os.close(descriptor)
    try:
        with zipfile.ZipFile(temporary, 'w', zipfile.ZIP_DEFLATED) as bundle:
            for path in paths:
                relative = path.relative_to(root).as_posix()
                if cloud_url and relative == '.devin-plugin/plugin.json':
                    manifest = json.loads(path.read_text())
                    manifest['mcpServers']['codex-on-devin']['env'] = {
                        'CODEX_VAULT_URL': cloud_url, 'CODEX_VAULT_AUTH': 'devin-oidc',
                    }
                    manifest['platforms'] = ['cloud']
                    manifest['setup'] = {
                        'notice': 'Actual Codex CLI delegation, not native Devin GPT. Trusted private personal Cloud only; the authorized VM handles account credentials. An operator must provide private HTTPS, pin the Devin organization and user, and prepare the OIDC blueprint. No public CI or shared/untrusted VMs.',
                        'steps': ['Start with codex-on-devin-check or codex_auth_status in a new Linux VM. Reuse a saved login without prompting. Only for authorize_once, have the owner run npm run onboard -- --confirm-private-session in the trusted private VM terminal. Do not submit or relay the official device code.'],
                    }
                    bundle.writestr(relative, json.dumps(manifest, indent=2) + '\n')
                elif session_only and relative == '.devin-plugin/plugin.json':
                    manifest = json.loads(path.read_text())
                    manifest['mcpServers']['codex-on-devin'].pop('env', None)
                    manifest['platforms'] = ['cloud']
                    manifest['displayName'] = 'Codex on Devin (device login, no vault)'
                    manifest['setup'] = {
                        'notice': 'Trusted private Linux Cloud VM only. This uses official Codex device login on the VM, without a PC vault, and does not transfer login to other VMs. Choose this instead of, not alongside, the vault distribution.',
                        'steps': ['Open a new private Linux session and run codex-on-devin-check. If missing, show the owner the official link and the exact command from codex_auth_status. The owner runs it in the VM terminal, where Codex prints the code. No second download, vault, API key or PC connection is needed.'],
                    }
                    bundle.writestr(relative, json.dumps(manifest, indent=2) + '\n')
                else:
                    bundle.write(path, relative)
            if cloud_url:
                bundle.writestr('deploy/cloud.json', json.dumps({'url': cloud_url, 'auth': 'devin-oidc'}) + '\n')
            if session_only:
                bundle.writestr('deploy/session.json', json.dumps({'auth': 'session'}) + '\n')
        with zipfile.ZipFile(temporary) as bundle:
            if bundle.testzip() is not None:
                raise ValueError('Release ZIP validation failed')
        os.replace(temporary, output)
    finally:
        Path(temporary).unlink(missing_ok=True)
    return len(paths) + bool(cloud_url or session_only)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--cloud-url', help='Build a personal Cloud distribution using Devin workload identity')
    mode.add_argument('--session-only', action='store_true', help='Build a Cloud distribution that signs into the current Linux VM only')
    args = parser.parse_args()
    root = Path(__file__).resolve().parent.parent
    count = package_release(root, args.output.resolve(), args.cloud_url, args.session_only)
    print(f'Packaged {count} source files; private local state excluded')


if __name__ == '__main__':
    main()
