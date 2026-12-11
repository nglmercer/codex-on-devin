#!/usr/bin/env python3
"""Package release sources without walking private local installation data."""
import argparse
import os
from pathlib import Path
import tempfile
import zipfile

FILES = (
    'package.json', 'README.md', 'LICENSE', 'Dockerfile', 'compose.yaml',
    'Caddyfile.example', '.gitignore', '.dockerignore',
)
DIRECTORIES = (
    '.devin-plugin', '.github/workflows', 'src', 'server', 'bin', 'rules',
    'test', 'support', 'docs', 'skills',
)


def package_release(root: Path, output: Path) -> int:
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
                bundle.write(path, path.relative_to(root).as_posix())
        with zipfile.ZipFile(temporary) as bundle:
            if bundle.testzip() is not None:
                raise ValueError('Release ZIP validation failed')
        os.replace(temporary, output)
    finally:
        Path(temporary).unlink(missing_ok=True)
    return len(paths)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    root = Path(__file__).resolve().parent.parent
    count = package_release(root, args.output.resolve())
    print(f'Packaged {count} source files; private local state excluded')


if __name__ == '__main__':
    main()
