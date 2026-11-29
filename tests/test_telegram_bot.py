import unittest
from unittest.mock import patch
from urllib.error import URLError

from telegram_bot import (
    TELEGRAM_LOCAL_UPLOAD_LIMIT,
    BotError,
    _deliver_file,
    _is_bot_token,
    _request_json,
    _resolve_link,
    extract_link,
    process_callback_query,
    process_message,
    validate_source_link,
)


class TelegramBotLinkTests(unittest.TestCase):
    def test_bot_token_format_check_rejects_terminal_commands(self):
        self.assertTrue(_is_bot_token("123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890"))
        self.assertFalse(_is_bot_token("$env:TELEGRAM_BOT_TOKEN = Get-Clipboard"))

    def test_extracts_supported_url_and_trims_sentence_punctuation(self):
        self.assertEqual(
            extract_link("Please process https://www.terabox.com/s/abc123."),
            "https://www.terabox.com/s/abc123",
        )

    def test_adds_https_for_bare_supported_domain(self):
        self.assertEqual(
            validate_source_link("flezen.com/s/abc123"),
            "https://flezen.com/s/abc123",
        )
        self.assertEqual(
            validate_source_link("https://teraboxlink.com/s/share-id"),
            "https://teraboxlink.com/s/share-id",
        )
        self.assertEqual(
            validate_source_link("https://diskwala.com/share/abc"),
            "https://diskwala.com/share/abc",
        )

    def test_rejects_lookalike_or_unsupported_hosts(self):
        self.assertIsNone(validate_source_link("https://terabox.com.attacker.example/s/abc"))
        self.assertIsNone(validate_source_link("https://teraboxlink.com.attacker.example/s/abc"))
        self.assertIsNone(validate_source_link("https://flezen.com.attacker.example/s/abc"))
        self.assertIsNone(validate_source_link("https://example.com/s/abc"))

    def test_rejects_credentials_and_non_http_schemes(self):
        self.assertIsNone(validate_source_link("https://user:pass@terabox.com/s/abc"))
        self.assertIsNone(validate_source_link("javascript://terabox.com/s/abc"))

    def test_network_errors_report_host_without_url_path(self):
        with patch("telegram_bot.urlopen", side_effect=URLError("offline")):
            with self.assertRaisesRegex(BotError, "Network request to api.example.com failed"):
                _request_json("https://api.example.com/bot/secret-token")

    def test_resolves_folder_pages_and_nested_directories(self):
        pages = [
            (200, {
                "success": True,
                "list": [
                    {"isDirectory": True, "path": "/folder", "name": "folder"},
                    {"filename": "root.mp4"},
                ],
                "has_more": True,
            }),
            (200, {
                "success": True,
                "list": [{"filename": "root-2.mp4"}],
                "has_more": False,
            }),
            (200, {
                "success": True,
                "list": [{"filename": "nested.mp4"}],
                "has_more": False,
            }),
        ]
        with patch("telegram_bot._request_json", side_effect=pages) as resolve_request:
            files = _resolve_link(
                {
                    "resolver_url": "https://terawala.in/api/resolve",
                    "resolver_secret": "test-resolver-secret",
                },
                "https://terabox.com/s/folder",
                10,
            )

        self.assertEqual([item["filename"] for item in files], ["root.mp4", "root-2.mp4", "nested.mp4"])
        self.assertEqual(
            resolve_request.call_args_list[0].kwargs["headers"]["X-Telegram-Resolver-Secret"],
            "test-resolver-secret",
        )
        self.assertEqual(
            resolve_request.call_args_list[1].kwargs["headers"]["X-Telegram-Resolver-Secret"],
            "test-resolver-secret",
        )

    def test_accepts_status_only_resolver_success_response(self):
        with patch(
            "telegram_bot._request_json",
            return_value=(200, {
                "status": "success",
                "list": [{"filename": "video.mp4"}],
            }),
        ):
            files = _resolve_link(
                {"resolver_url": "https://terawala.in/api/resolve"},
                "https://teraboxlink.com/s/share-id",
                10,
            )

        self.assertEqual(files, [{"filename": "video.mp4"}])

    def test_reports_resolver_http_status_when_response_has_no_error_detail(self):
        with patch(
            "telegram_bot._request_json",
            return_value=(503, {"status": "error"}),
        ):
            with self.assertRaisesRegex(BotError, "Resolver returned HTTP 503"):
                _resolve_link(
                    {"resolver_url": "https://terawala.in/api/resolve"},
                    "https://teraboxlink.com/s/share-id",
                    10,
                )

    def test_flezen_bot_routes_terabox_links_to_other_bot(self):
        config = {
            "role": "flezen",
            "site_url": "https://terawala.in",
            "bot_usernames": {"terabox": "TeraWalaTeraBoxBot"},
        }
        message = {
            "chat": {"id": 42, "type": "private"},
            "from": {"id": 42},
            "text": "https://terabox.com/s/abc",
        }
        with patch("telegram_bot._send_message") as send_message:
            process_message(config, message)

        self.assertIn("@TeraWalaTeraBoxBot", send_message.call_args.args[2])

    def test_flezen_bot_routes_diskwala_links_to_its_bot(self):
        config = {
            "role": "flezen",
            "site_url": "https://terawala.in",
            "bot_usernames": {"diskwala": "DiskwalaTeraBot"},
        }
        message = {
            "chat": {"id": 42, "type": "private"},
            "from": {"id": 42},
            "text": "https://diskwala.com/share/abc",
        }
        with patch("telegram_bot._send_message") as send_message:
            process_message(config, message)

        self.assertIn("Diskwala link detected", send_message.call_args.args[2])
        self.assertIn("@DiskwalaTeraBot", send_message.call_args.args[2])

    def test_downloader_routes_other_supported_provider_to_its_bot(self):
        config = {
            "role": "diskwala",
            "site_url": "https://terawala.in",
            "bot_usernames": {"flezen": "Flezenterabot"},
        }
        message = {
            "chat": {"id": 42, "type": "private"},
            "from": {"id": 42},
            "text": "https://flezen.com/s/abc123",
        }
        with patch("telegram_bot._send_message") as send_message:
            process_message(config, message)

        self.assertIn("Flezen link detected", send_message.call_args.args[2])
        self.assertIn("@Flezenterabot", send_message.call_args.args[2])

    def test_start_sends_welcome_banner_and_quick_menu(self):
        config = {
            "role": "flezen",
            "site_url": "https://terawala.in",
        }
        message = {
            "chat": {"id": 42, "type": "private"},
            "from": {"id": 42},
            "text": "/start",
        }
        with (
            patch("telegram_bot._send_photo") as send_photo,
            patch("telegram_bot._send_message") as send_message,
        ):
            process_message(config, message)

        self.assertIn("Welcome back! Flezen video link", send_photo.call_args.args[3])
        self.assertEqual(
            send_photo.call_args.kwargs["reply_markup"]["inline_keyboard"][0][0]["text"],
            "❓ Kaise use karte hain?",
        )
        self.assertEqual(send_message.call_args.args[2], "👇 Quick Menu")
        self.assertEqual(
            [
                [button["text"] for button in row]
                for row in send_message.call_args.kwargs["reply_markup"]["keyboard"]
            ],
            [["🚀 Plan", "📋 My Queue"], ["🛟 Support", "💎 Premium"]],
        )

    def test_quick_menu_buttons_open_plans_and_support(self):
        config = {
            "role": "flezen",
            "site_url": "https://terawala.in",
            "bot_usernames": {},
        }
        message = {
            "chat": {"id": 42, "type": "private"},
            "from": {"id": 42},
            "text": "🚀 Plan",
        }
        with patch("telegram_bot._send_premium_plans") as send_plans:
            process_message(config, message)
        send_plans.assert_called_once_with(config, 42, 42)

        message["text"] = "🛟 Support"
        with patch("telegram_bot._send_message") as send_message:
            process_message(config, message)
        self.assertEqual(
            send_message.call_args.kwargs["reply_markup"]["inline_keyboard"][1][0]["url"],
            "https://terawala.in/contact-us/",
        )

    def test_my_queue_shows_status_card_and_upgrade_button(self):
        config = {
            "role": "flezen",
            "site_url": "https://terawala.in",
            "bot_usernames": {"premium": "Terawala_premium_bot"},
        }
        message = {
            "chat": {"id": 42, "type": "private"},
            "from": {"id": 42},
            "text": "📋 My Queue",
        }
        with (
            patch("telegram_bot._get_account", return_value=None),
            patch(
                "telegram_bot._get_queue_status",
                return_value={
                    "active": 0,
                    "queue_limit": 2,
                    "daily_used": 0,
                    "daily_limit": 2,
                    "jobs": [],
                },
            ),
            patch("telegram_bot._send_message") as send_message,
        ):
            process_message(config, message)

        text = send_message.call_args.args[2]
        self.assertIn("📋 Your Download Queue Status", text)
        self.assertIn("📋 Queue: Empty", text)
        self.assertIn("🆓 Free User", text)
        self.assertIn("📊 Daily Usage: 0/2", text)
        self.assertIn("📊 Queue Limit: 2 URLs", text)
        self.assertEqual(
            send_message.call_args.kwargs["reply_markup"]["inline_keyboard"][0][0]["text"],
            "💎 Upgrade to Premium",
        )

    def test_how_to_button_sends_guide_image_and_support_links(self):
        config = {
            "role": "flezen",
            "site_url": "https://terawala.in",
        }
        message = {
            "chat": {"id": 42, "type": "private"},
            "from": {"id": 42},
            "text": "❓ Kaise use karte hain?",
        }
        with patch("telegram_bot._send_photo") as send_photo:
            process_message(config, message)

        self.assertIn("Bot Kaise Use Karein - Simple Guide", send_photo.call_args.args[3])
        keyboard = send_photo.call_args.kwargs["reply_markup"]["inline_keyboard"]
        self.assertEqual(keyboard[0][0]["text"], "💡 Tips & Tricks")
        self.assertEqual(keyboard[1][1]["text"], "👥 Support Group")
        self.assertEqual(keyboard[1][1]["url"], "https://terawala.in/contact-us/")
        self.assertEqual(keyboard[2][0]["callback_data"], "main_menu")

    def test_guide_inline_callbacks_open_tips_and_main_menu(self):
        config = {
            "role": "flezen",
            "site_url": "https://terawala.in",
        }
        callback_query = {
            "id": "callback-id",
            "message": {"chat": {"id": 42}},
            "from": {"id": 42},
            "data": "tips",
        }
        with (
            patch("telegram_bot._telegram_api"),
            patch("telegram_bot._send_message") as send_message,
            patch("telegram_bot._send_photo") as send_photo,
        ):
            process_callback_query(config, callback_query)
            self.assertIn("Tips & Tricks", send_message.call_args.args[2])

            callback_query["data"] = "main_menu"
            process_callback_query(config, callback_query)

        self.assertIn("Welcome back", send_photo.call_args.args[3])

    def test_downloads_over_two_gb_are_rejected_before_transfer(self):
        config = {
            "local_api_enabled": True,
            "download_dir": "unused",
        }
        file_info = {
            "downloadUrl": "https://download.example/video.mp4",
            "filename": "video.mp4",
            "size": TELEGRAM_LOCAL_UPLOAD_LIMIT + 1,
        }
        with self.assertRaisesRegex(BotError, "2 GB"):
            _deliver_file(config, 42, file_info)

    def test_mp4_is_sent_as_streamable_video(self):
        config = {
            "local_api_enabled": True,
            "download_dir": "unused",
        }
        file_info = {
            "downloadUrl": "https://download.example/file?id=123",
            "filename": "Big_orange_93.mp4",
            "size": int(240.17 * 1024 * 1024),
        }
        with (
            patch("telegram_bot._download_to_temp", return_value="C:\\temp\\video.mp4"),
            patch("telegram_bot._telegram_api", return_value={"message_id": 1}) as telegram_api,
            patch("telegram_bot._schedule_message_expiration"),
        ):
            _deliver_file(config, 42, file_info)

        self.assertEqual(telegram_api.call_args.args[1], "sendVideo")
        self.assertTrue(telegram_api.call_args.args[2]["supports_streaming"])
        self.assertIn("🎬 Video: Big_orange_93.mp4", telegram_api.call_args.args[2]["caption"])
        self.assertIn("📦 Size: 240.17 MB", telegram_api.call_args.args[2]["caption"])

    def test_flezen_link_submission_is_added_to_the_queue(self):
        config = {
            "role": "flezen",
            "site_url": "https://terawala.in",
            "bot_usernames": {},
        }
        message = {
            "chat": {"id": 42, "type": "private"},
            "from": {"id": 42},
            "text": "https://flezen.com/s/abc123",
        }
        with (
            patch("telegram_bot._get_account", return_value=None),
            patch("telegram_bot._enqueue_download", return_value={"queued": True, "queue_position": 1}) as enqueue,
            patch("telegram_bot._send_message") as send_message,
        ):
            process_message(config, message)

        self.assertEqual(enqueue.call_args.args[1:], (None, 42, 42, "https://flezen.com/s/abc123"))
        self.assertIn("added to your queue", send_message.call_args.args[2])


if __name__ == "__main__":
    unittest.main()
