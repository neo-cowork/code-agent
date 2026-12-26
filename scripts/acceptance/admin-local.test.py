import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("admin_local", Path(__file__).with_name("admin-local.py"))
admin = importlib.util.module_from_spec(spec)
spec.loader.exec_module(admin)


class IsolatedAdmin(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name) / "new"
        self.config = dict(API_URL=admin.API, ANON_KEY="public", SERVICE_ROLE_KEY="privileged")

    def test_no_remote_or_redirect(self):
        for url in ("https://example.org", admin.API + "@example.org", "http://localhost:54321"):
            with patch.object(admin.subprocess, "check_output", return_value=json.dumps(dict(self.config, API_URL=url))), \
                    patch.object(admin, "call") as send, self.assertRaisesRegex(RuntimeError, "local config"):
                admin.setup(self.home)
            send.assert_not_called()

    def test_nonempty_db(self):
        with patch.object(admin, "status", return_value=self.config), \
                patch.object(admin, "call", return_value=(200, [{"id": "existing"}])) as send, \
                self.assertRaisesRegex(RuntimeError, "fresh isolated"):
            admin.setup(self.home)
        self.assertEqual(send.call_count, 1)

    def test_denial_requires_real_privilege_error(self):
        for response in ((200, "ok"), (401, {}), (403, {"code": "other"}), (500, {})):
            with self.subTest(response=response), tempfile.TemporaryDirectory() as tmp:
                calls = [(200, []), (201, {"id": "m"}), (200, {"user": {"id": "m"}, "access_token": "t"}),
                         (200, False), response]
                with patch.object(admin, "status", return_value=self.config), \
                        patch.object(admin, "call", side_effect=calls), \
                        self.assertRaisesRegex(RuntimeError, "member RPC denial"):
                    admin.setup(Path(tmp) / "home")

    def test_reject_wrong_slot(self):
        data = self.home / ".code-agent-dev"
        data.mkdir(parents=True)
        (data / ".env").write_text(f"SUPABASE_URL={admin.API}\nSUPABASE_ANON_KEY=public\n")
        (data / ".dev-token").write_text("t" * 32)
        with patch.object(admin, "status", return_value=self.config), \
                patch.object(admin, "call", return_value=(200, dict(tauriBootConfigured=False))) as send, \
                self.assertRaisesRegex(RuntimeError, "wrong packaged"):
            admin.packaged(self.home, 6)
        self.assertEqual(send.call_count, 1)


if __name__ == "__main__":
    unittest.main()
