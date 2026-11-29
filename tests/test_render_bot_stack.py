import unittest
from unittest.mock import patch

from render_bot_stack import _bot_environment, _required_environment


class RenderBotStackTests(unittest.TestCase):
    def test_builds_role_specific_environment_with_shared_local_api(self):
        source = {
            "DISKWALA_BOT_TOKEN": "diskwala-token",
            "DISKWALA_BOT_USERNAME": "Diskwala_tera_bot",
            "PUBLIC_SUPABASE_URL": "https://supabase.example",
            "SUPABASE_SERVICE_ROLE_KEY": "service-role",
        }
        with patch.dict("os.environ", source, clear=True):
            environment = _bot_environment("diskwala")

        self.assertEqual(environment["BOT_ROLE"], "diskwala")
        self.assertEqual(environment["TELEGRAM_BOT_TOKEN"], "diskwala-token")
        self.assertEqual(environment["TELEGRAM_BOT_USERNAME"], "Diskwala_tera_bot")
        self.assertEqual(environment["TELEGRAM_API_BASE_URL"], "http://127.0.0.1:8081")
        self.assertEqual(environment["TELEGRAM_LOCAL_API"], "1")
        self.assertEqual(environment["TELEGRAM_DOWNLOAD_DIR"], "/data/downloads/diskwala")

    def test_resolver_url_uses_default_when_unset(self):
        source = {
            "TERABOX_BOT_TOKEN": "terabox-token",
            "TERABOX_BOT_USERNAME": "Terabox_tera_bot",
        }
        with patch.dict("os.environ", source, clear=True):
            environment = _bot_environment("terabox")

        self.assertEqual(environment["TELEGRAM_RESOLVER_URL"], "https://terawala.in/api/resolve")

    def test_initial_deployment_can_start_api_without_starting_pollers(self):
        source = {
            "TELEGRAM_API_ID": "12345",
            "TELEGRAM_API_HASH": "api-hash",
        }
        with patch.dict("os.environ", source, clear=True):
            _required_environment(include_bots=False)

    def test_enabling_pollers_requires_all_bot_credentials(self):
        source = {
            "TELEGRAM_API_ID": "12345",
            "TELEGRAM_API_HASH": "api-hash",
        }
        with patch.dict("os.environ", source, clear=True):
            with self.assertRaisesRegex(RuntimeError, "SUPABASE_SERVICE_ROLE_KEY"):
                _required_environment(include_bots=True)


if __name__ == "__main__":
    unittest.main()
