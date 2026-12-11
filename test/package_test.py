import importlib.util
from pathlib import Path
import tempfile
import unittest
import zipfile
import json

spec = importlib.util.spec_from_file_location('release_package', Path(__file__).resolve().parent.parent / 'bin/package.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class ReleasePackageTests(unittest.TestCase):
    def sources(self, root):
        for name in module.FILES:
            path = root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text('source')
        for name in module.DIRECTORIES:
            directory = root / name
            directory.mkdir(parents=True, exist_ok=True)
            (directory / 'source.txt').write_text('source')

    def test_local_credentials_and_project_mcp_configuration_are_not_packaged(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.sources(root)
            for name in ('.local/desktop-test/worker.env', '.devin/mcp_config.local.json', 'data/vault.enc.json'):
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text('private-sentinel')
            output = root / 'release.zip'
            module.package_release(root, output)
            with zipfile.ZipFile(output) as bundle:
                self.assertIn('.devin-plugin/source.txt', bundle.namelist())
                for name in bundle.namelist():
                    self.assertNotIn(b'private-sentinel', bundle.read(name))

    def test_private_file_in_distributed_sources_aborts_packaging(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.sources(root)
            (root / '.devin-plugin/worker.env').write_text('private-sentinel')
            with self.assertRaises(ValueError):
                module.package_release(root, root / 'release.zip')

    def test_symlink_to_private_file_aborts_packaging(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.sources(root)
            secret = root / 'private.txt'
            secret.write_text('private-sentinel')
            (root / 'src/linked.txt').symlink_to(secret)
            with self.assertRaises(ValueError):
                module.package_release(root, root / 'release.zip')

    def test_cloud_distribution_has_fixed_public_origin_and_no_manual_worker_token(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.sources(root)
            manifest = root / '.devin-plugin/plugin.json'
            manifest.write_text(json.dumps({'mcpServers': {'codex-on-devin': {'command': 'bash', 'env': {'CODEX_VAULT_TOKEN': '${CODEX_VAULT_TOKEN}'}}}}))
            output = root / 'cloud.zip'
            module.package_release(root, output, 'https://vault.example.com/')
            with zipfile.ZipFile(output) as bundle:
                settings = json.loads(bundle.read('deploy/cloud.json'))
                self.assertEqual(settings, {'url': 'https://vault.example.com', 'auth': 'devin-oidc'})
                installed = json.loads(bundle.read('.devin-plugin/plugin.json'))
                self.assertNotIn('CODEX_VAULT_TOKEN', installed['mcpServers']['codex-on-devin']['env'])
                self.assertEqual(installed['platforms'], ['cloud'])
                self.assertIn('authorize_once', installed['setup']['steps'][0])
            for invalid in ('http://remote.example.com', 'https://u:p@vault.example.com', 'https://vault.example.com/path'):
                with self.assertRaises(ValueError):
                    module.package_release(root, root / 'bad.zip', invalid)

    def test_session_distribution_has_no_vault_placeholders_and_cannot_mix_modes(self):
        root = Path(__file__).resolve().parent.parent
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp) / 'cloud-session.zip'
            with self.assertRaises(ValueError):
                module.package_release(root, output, 'https://vault.example.com', session_only=True)
            module.package_release(root, output, session_only=True)
            with zipfile.ZipFile(output) as bundle:
                manifest = json.loads(bundle.read('.devin-plugin/plugin.json'))
                self.assertEqual(manifest['name'], 'codex-on-devin')
                self.assertEqual(manifest['platforms'], ['cloud'])
                self.assertNotIn('env', manifest['mcpServers']['codex-on-devin'])
                self.assertEqual(json.loads(bundle.read('deploy/session.json')), {'auth': 'session'})
                self.assertNotIn('deploy/cloud.json', bundle.namelist())
                self.assertIn('bin/session-login.mjs', bundle.namelist())
                self.assertIn(b'--device-login', bundle.read('server/launch.sh'))
                self.assertIn('no vault', manifest['displayName'])


if __name__ == '__main__':
    unittest.main()
