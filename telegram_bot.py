import argparse
import getpass
import hashlib
import json
import os
import posixpath
import re
import sys
import tempfile
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from http.client import HTTPException
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit, urlunsplit
from urllib.request import Request, urlopen


TELEGRAM_API = "https://api.telegram.org"
FREE_DAILY_LIMIT = 2
FREE_QUEUE_LIMIT = 2
PREMIUM_QUEUE_LIMIT = 20
TELEGRAM_URL_UPLOAD_LIMIT = 20 * 1024 * 1024
TELEGRAM_LOCAL_UPLOAD_LIMIT = 2_000_000_000
BOT_ROLES = {"diskwala", "flezen", "terabox", "premium"}
WELCOME_IMAGE_PATH = os.path.join(
    os.path.dirname(os.path.abspath(__file__)),
    "assets",
    "telegram-welcome.png",
)
PREMIUM_PLANS = (
    ("3-Day Premium", 29, 3),
    ("7-Day Premium", 49, 7),
    ("15-Day Premium", 79, 15),
    ("30-Day Premium", 149, 30),
)
SUPPORTED_HOSTS = {
    "terabox.com",
    "teraboxapp.com",
    "terabox.app",
    "teraboxlink.com",
    "1024tera.com",
    "1024terabox.com",
    "terasharelink.com",
    "freeterabox.com",
    "mirrobox.com",
    "nephobox.com",
    "4funbox.com",
    "terabox.link",
    "teraboxshare.com",
    "tibabox.com",
    "dubox.com",
    "momerybox.com",
    "terafileshare.com",
    "flezen.com",
    "diskwala.com",
}
PROVIDER_HOSTS = {
    "diskwala": {"diskwala.com"},
    "flezen": {"flezen.com"},
    "terabox": SUPPORTED_HOSTS - {"diskwala.com", "flezen.com"},
}


class BotError(RuntimeError):
    pass


class TelegramApiError(BotError):
    def __init__(self, message, status):
        super().__init__(message)
        self.status = status


def _request_json(url, payload=None, headers=None, timeout=30, method=None):
    request_headers = {"Accept": "application/json"}
    if payload is not None:
        request_headers["Content-Type"] = "application/json"
    if headers:
        request_headers.update(headers)

    data = (
        payload
        if isinstance(payload, bytes)
        else json.dumps(payload).encode("utf-8") if payload is not None else None
    )
    try:
        request = Request(url, data=data, headers=request_headers, method=method)
        with urlopen(request, timeout=timeout) as response:
            status = response.status
            raw = response.read()
    except HTTPError as error:
        status = error.code
        raw = error.read()
    except (HTTPException, URLError, TimeoutError, OSError, ValueError) as error:
        host = urlsplit(url).hostname or "unknown host"
        reason = getattr(error, "reason", error)
        diagnostic = " ".join(str(reason).split())[:160]
        print(
            f"Network request to {host} failed ({type(error).__name__}: {diagnostic}).",
            file=sys.stderr,
        )
        raise BotError(f"Network request to {host} failed.") from None

    if not raw:
        return status, None
    try:
        body = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise BotError("The server returned an invalid response.") from None
    return status, body


def _read_value(name, secret=False):
    value = os.environ.get(name, "").strip()
    if not value:
        prompt = f"{name}: "
        value = (getpass.getpass(prompt) if secret else input(prompt)).strip()
    if not value:
        raise BotError(f"{name} is required.")
    return value


def _is_bot_token(value):
    return re.fullmatch(r"\d{6,}:[A-Za-z0-9_-]{20,}", value) is not None


def _telegram_api(config, method, payload, timeout=30, headers=None):
    url = f"{config['api_base_url']}/bot{config['token']}/{method}"
    status, body = _request_json(url, payload, headers=headers, timeout=timeout)
    if status < 200 or status >= 300 or not isinstance(body, dict) or body.get("ok") is not True:
        raise TelegramApiError(f"Telegram {method} request failed (HTTP {status}).", status)
    return body.get("result")


def _send_message(config, chat_id, text, reply_markup=None):
    payload = {"chat_id": chat_id, "text": text}
    if reply_markup:
        payload["reply_markup"] = reply_markup
    return _telegram_api(config, "sendMessage", payload)


def _send_photo(config, chat_id, photo_path, caption, reply_markup=None):
    boundary = f"----FlezenBot{uuid.uuid4().hex}"
    fields = {
        "chat_id": str(chat_id),
        "caption": caption,
    }
    if reply_markup:
        fields["reply_markup"] = json.dumps(reply_markup, ensure_ascii=False)
    parts = []
    for name, value in fields.items():
        parts.extend(
            [
                f"--{boundary}\r\n".encode("ascii"),
                f'Content-Disposition: form-data; name="{name}"\r\n\r\n'.encode("ascii"),
                value.encode("utf-8"),
                b"\r\n",
            ]
        )
    try:
        with open(photo_path, "rb") as photo_file:
            photo = photo_file.read()
    except OSError:
        raise BotError("The welcome image could not be read.") from None

    filename = os.path.basename(photo_path)
    parts.extend(
        [
            f"--{boundary}\r\n".encode("ascii"),
            (
                f'Content-Disposition: form-data; name="photo"; filename="{filename}"\r\n'
                "Content-Type: image/png\r\n\r\n"
            ).encode("ascii"),
            photo,
            b"\r\n",
            f"--{boundary}--\r\n".encode("ascii"),
        ]
    )
    return _telegram_api(
        config,
        "sendPhoto",
        b"".join(parts),
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
    )


def _supabase_request(config, path, payload=None, method=None, extra_headers=None):
    headers = {
        "apikey": config["service_role_key"],
        "Authorization": f"Bearer {config['service_role_key']}",
    }
    if extra_headers:
        headers.update(extra_headers)
    status, body = _request_json(
        f"{config['supabase_url']}{path}",
        payload,
        headers=headers,
        method=method,
    )
    if status < 200 or status >= 300:
        raise BotError(f"Supabase request failed (HTTP {status}).")
    return body


def _complete_link(config, token, telegram_user_id):
    result = _supabase_request(
        config,
        "/rest/v1/rpc/complete_telegram_link",
        {
            "p_token_hash": hashlib.sha256(token.encode("utf-8")).hexdigest(),
            "p_telegram_user_id": telegram_user_id,
        },
    )
    return isinstance(result, dict) and result.get("success") is True


def _get_account(config, telegram_user_id):
    query = urlencode(
        {
            "select": "user_id",
            "telegram_user_id": f"eq.{telegram_user_id}",
            "limit": "1",
        }
    )
    accounts = _supabase_request(config, f"/rest/v1/telegram_accounts?{query}")
    if not accounts:
        return None

    user_id = accounts[0].get("user_id")
    profile_query = urlencode(
        {
            "select": "role,subscription_tier,subscription_status,subscription_end",
            "id": f"eq.{user_id}",
            "limit": "1",
        }
    )
    profiles = _supabase_request(config, f"/rest/v1/profiles?{profile_query}")
    if not profiles:
        return None
    return user_id, profiles[0]


def _enqueue_download(config, user_id, telegram_user_id, chat_id, link):
    result = _supabase_request(
        config,
        "/rest/v1/rpc/enqueue_telegram_download",
        {
            "p_user_id": user_id,
            "p_telegram_user_id": telegram_user_id,
            "p_chat_id": chat_id,
            "p_bot_role": config["role"],
            "p_source_url": link,
        },
    )
    if not isinstance(result, dict):
        raise BotError("The queue service returned an invalid response.")
    return result


def _get_queue_status(config, user_id, telegram_user_id):
    result = _supabase_request(
        config,
        "/rest/v1/rpc/get_telegram_queue_status",
        {
            "p_user_id": user_id,
            "p_telegram_user_id": telegram_user_id,
            "p_bot_role": config["role"],
        },
    )
    if not isinstance(result, dict):
        raise BotError("The queue service returned an invalid response.")
    return result


def _claim_download_job(config):
    job = _supabase_request(
        config,
        "/rest/v1/rpc/claim_telegram_download_job",
        {"p_bot_role": config["role"]},
    )
    return job if isinstance(job, dict) else None


def _finish_download_job(config, job_id, status, error_message=None):
    _supabase_request(
        config,
        "/rest/v1/rpc/finish_telegram_download_job",
        {
            "p_job_id": job_id,
            "p_status": status,
            "p_error_message": error_message,
        },
    )


def _schedule_message_expiration(config, chat_id, message_id):
    delete_at = (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat()
    _supabase_request(
        config,
        "/rest/v1/telegram_delivery_expirations",
        {
            "bot_role": config["role"],
            "chat_id": chat_id,
            "message_id": message_id,
            "delete_at": delete_at,
        },
        extra_headers={"Prefer": "return=minimal"},
    )


def _process_due_expirations(config):
    now = datetime.now(timezone.utc).isoformat()
    query = urlencode(
        {
            "select": "id,chat_id,message_id",
            "bot_role": f"eq.{config['role']}",
            "processed_at": "is.null",
            "delete_at": f"lte.{now}",
            "order": "delete_at.asc",
            "limit": "20",
        }
    )
    expirations = _supabase_request(
        config,
        f"/rest/v1/telegram_delivery_expirations?{query}",
    )
    if not isinstance(expirations, list):
        return

    for expiration in expirations:
        try:
            _telegram_api(
                config,
                "deleteMessage",
                {
                    "chat_id": expiration["chat_id"],
                    "message_id": expiration["message_id"],
                },
            )
        except TelegramApiError as error:
            print(f"Telegram message expiry failed: {error}", file=sys.stderr)
            if error.status == 429 or error.status >= 500:
                continue
        except BotError as error:
            print(f"Telegram message expiry request failed: {error}", file=sys.stderr)
            continue
        _supabase_request(
            config,
            f"/rest/v1/telegram_delivery_expirations?id=eq.{expiration['id']}",
            {"processed_at": datetime.now(timezone.utc).isoformat()},
            method="PATCH",
            extra_headers={"Prefer": "return=minimal"},
        )


def _cleanup_download_data(config):
    _supabase_request(config, "/rest/v1/rpc/cleanup_telegram_download_data", {})


def _process_download_job(config, job):
    job_id = job.get("id")
    chat_id = job.get("chat_id")
    try:
        file_limit = int(job.get("file_limit", FREE_QUEUE_LIMIT))
        files = _resolve_link(config, job["source_url"], file_limit)
        if not files:
            raise BotError("No downloadable files were found at that link.")

        for file_info in files:
            if not isinstance(file_info, dict):
                continue
            _deliver_file(config, chat_id, file_info)

        if len(files) > 1:
            _send_message(config, chat_id, f"✅ Queue item complete — sent {len(files)} files.")
        _finish_download_job(config, job_id, "completed")
    except BotError as error:
        _finish_download_job(config, job_id, "failed", str(error))
        if chat_id:
            _send_message(
                config,
                chat_id,
                f"Sorry, this link could not be processed: {str(error)[:250]}",
                reply_markup=_main_menu(config),
            )


def _queue_worker(config):
    last_expiration_check = 0
    last_cleanup = 0
    while True:
        try:
            if time.monotonic() - last_cleanup >= 3600:
                _cleanup_download_data(config)
                last_cleanup = time.monotonic()
            if time.monotonic() - last_expiration_check >= 30:
                _process_due_expirations(config)
                last_expiration_check = time.monotonic()
            job = _claim_download_job(config)
            if job:
                _process_download_job(config, job)
            else:
                time.sleep(2)
        except BotError as error:
            print(f"Queue worker error: {error}", file=sys.stderr)
            time.sleep(5)


def extract_link(text):
    match = re.search(r"(?:https?://)?[a-z0-9.-]+\.[a-z]{2,}(?:/[^\s<>\"']*)?", text, re.I)
    return match.group(0).rstrip("),.!?") if match else None


def validate_source_link(link):
    if not link or len(link) > 2048:
        return None
    formatted = link if re.match(r"^https?://", link, re.I) else f"https://{link}"
    try:
        parsed = urlsplit(formatted)
        host = (parsed.hostname or "").lower()
        if parsed.scheme not in {"http", "https"} or not host:
            return None
        if parsed.username or parsed.password:
            return None
        if parsed.port and parsed.port not in {80, 443}:
            return None
        if not any(host == domain or host.endswith(f".{domain}") for domain in SUPPORTED_HOSTS):
            return None
        return urlunsplit((parsed.scheme, parsed.netloc, parsed.path, parsed.query, ""))
    except ValueError:
        return None


def _has_more(result):
    value = result.get("has_more", result.get("hasMore", False))
    return value is True or value == 1 or (isinstance(value, str) and value.lower() in {"1", "true", "yes"})


def _resolve_link(config, link, file_limit=PREMIUM_QUEUE_LIMIT):
    files = []
    pending_directories = [""]
    visited_directories = set()
    pages_scanned = 0

    while (
        pending_directories
        and len(files) < file_limit
        and len(visited_directories) < 100
        and pages_scanned < 100
    ):
        directory = pending_directories.pop(0)
        if directory in visited_directories:
            continue
        visited_directories.add(directory)

        for page in range(1, 51):
            pages_scanned += 1
            resolver_headers = (
                {"X-Telegram-Resolver-Secret": config["resolver_secret"]}
                if config.get("resolver_secret")
                else None
            )
            status, result = _request_json(
                config["resolver_url"],
                {"url": link, "dir_path": directory, "page": page},
                headers=resolver_headers,
                timeout=60,
            )
            is_successful = isinstance(result, dict) and (
                result.get("success") is True or result.get("status") == "success"
            )
            if status < 200 or status >= 300 or not is_successful:
                detail = (
                    result.get("details") or result.get("error") or result.get("message")
                    if isinstance(result, dict)
                    else None
                )
                if isinstance(detail, str) and detail.strip():
                    raise BotError(detail.strip()[:350])
                raise BotError(
                    f"Resolver returned HTTP {status} without a supported success response. "
                    "Check that the configured resolver is available."
                )

            page_files = result.get("list")
            if not isinstance(page_files, list) or not page_files:
                video = result.get("video")
                page_files = [video] if isinstance(video, dict) else []

            for file_info in page_files:
                if not isinstance(file_info, dict):
                    continue
                is_directory = file_info.get("isDirectory") is True
                if is_directory:
                    child = file_info.get("path") or file_info.get("name") or file_info.get("filename")
                    if isinstance(child, str) and child.strip():
                        child = child.strip()
                        if directory and not child.startswith("/"):
                            child = posixpath.join(directory, child)
                        if child not in visited_directories and child not in pending_directories:
                            pending_directories.append(child)
                else:
                    files.append(file_info)
                    if len(files) >= file_limit:
                        break

            if len(files) >= file_limit or not _has_more(result) or pages_scanned >= 100:
                break

    return files


def _download_url(file_info):
    value = (
        file_info.get("downloadUrl")
        or file_info.get("normal_dlink")
        or file_info.get("streamUrl")
        or file_info.get("stream_url")
    )
    if not isinstance(value, str):
        return None
    try:
        parsed = urlsplit(value)
        if parsed.scheme not in {"http", "https"} or not parsed.hostname:
            return None
        if parsed.username or parsed.password:
            return None
        return value
    except ValueError:
        return None


def _file_size(file_info):
    try:
        return max(0, int(file_info.get("size", 0)))
    except (TypeError, ValueError):
        return 0


def _remove_temporary_file(file_path):
    try:
        os.remove(file_path)
    except FileNotFoundError:
        pass
    except OSError as error:
        print(f"Could not remove a temporary download file: {error}", file=sys.stderr)


def _download_to_temp(config, download_url, title, known_size=0):
    if known_size > TELEGRAM_LOCAL_UPLOAD_LIMIT:
        raise BotError("This file exceeds Telegram's 2 GB delivery limit.")

    os.makedirs(config["download_dir"], exist_ok=True)
    suffix = os.path.splitext(title)[1]
    if not re.fullmatch(r"\.[a-z0-9]{1,10}", suffix, re.I):
        suffix = ".bin"
    try:
        file_descriptor, file_path = tempfile.mkstemp(
            prefix=f"tw-{uuid.uuid4().hex}-",
            suffix=suffix,
            dir=config["download_dir"],
        )
    except OSError:
        raise BotError("Temporary storage is unavailable. Try again later.") from None
    request = Request(download_url, headers={"User-Agent": "TeraWalaTelegramBot/1.0"})
    total = 0
    try:
        with os.fdopen(file_descriptor, "wb") as target:
            with urlopen(request, timeout=60) as response:
                content_length = response.headers.get("Content-Length")
                if content_length:
                    try:
                        if int(content_length) > TELEGRAM_LOCAL_UPLOAD_LIMIT:
                            raise BotError("This file exceeds Telegram's 2 GB delivery limit.")
                    except ValueError:
                        pass
                while True:
                    chunk = response.read(1024 * 1024)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > TELEGRAM_LOCAL_UPLOAD_LIMIT:
                        raise BotError("This file exceeds Telegram's 2 GB delivery limit.")
                    target.write(chunk)
    except BotError:
        _remove_temporary_file(file_path)
        raise
    except (HTTPException, URLError, TimeoutError, OSError):
        _remove_temporary_file(file_path)
        host = urlsplit(download_url).hostname or "unknown host"
        raise BotError(f"Download request to {host} failed.") from None
    return file_path


def _send_download_link(config, chat_id, title, download_url):
    _send_message(
        config,
        chat_id,
        f"{title}\n{download_url}\n\n⚠️ This link is temporary and may expire.",
        reply_markup=_main_menu(config),
    )


def _deliver_file(config, chat_id, file_info):
    download_url = _download_url(file_info)
    if not download_url:
        raise BotError("I could not find a downloadable file for that link.")

    size = _file_size(file_info)
    title = file_info.get("filename") or file_info.get("name") or "Video file"
    title = re.sub(r"[\r\n\x00-\x1f]", " ", str(title))[:180]
    size_label = f"{size / (1024 * 1024):.2f} MB" if size else "Unknown"
    caption = (
        f"🎬 Video: {title}\n"
        f"📦 Size: {size_label}\n\n"
        "⚠️ Yeh file 1 ghante mein delete ho jayegi. Permanently save karne ke liye "
        "ise kisi doosre chat mein forward kar lein."
    )

    if size > TELEGRAM_LOCAL_UPLOAD_LIMIT:
        raise BotError("This file is larger than the 2 GB Telegram delivery limit.")

    if not config["local_api_enabled"] and size > TELEGRAM_URL_UPLOAD_LIMIT:
        _send_download_link(config, chat_id, title, download_url)
        return

    video_extension = re.compile(r"\.(mp4|m4v|mov|webm)(?:$|[?#])", re.I)
    is_video = bool(video_extension.search(title) or video_extension.search(download_url))
    method = "sendVideo" if is_video else "sendDocument"
    field = "video" if is_video else "document"
    file_reference = download_url
    temp_path = None

    if config["local_api_enabled"]:
        temp_path = _download_to_temp(config, download_url, title, size)
        file_reference = f"file://{os.path.abspath(temp_path)}"

    try:
        sent = _telegram_api(
            config,
            method,
            {
                "chat_id": chat_id,
                field: file_reference,
                "caption": caption,
                **({"supports_streaming": True} if is_video else {}),
            },
            timeout=600 if config["local_api_enabled"] else 60,
        )
    except BotError as error:
        print(f"Telegram sendVideo attempt failed: {error}", file=sys.stderr)
        if is_video:
            try:
                sent = _telegram_api(
                    config,
                    "sendDocument",
                    {
                        "chat_id": chat_id,
                        "document": file_reference,
                        "caption": caption,
                    },
                    timeout=600 if config["local_api_enabled"] else 60,
                )
            except BotError as fallback_error:
                print(f"Telegram sendDocument fallback failed: {fallback_error}", file=sys.stderr)
                sent = None
        else:
            sent = None
        if not sent:
            if not config["local_api_enabled"]:
                _send_download_link(config, chat_id, title, download_url)
                return
            raise BotError("Telegram could not deliver this file. Please try again later.") from None
    finally:
        if temp_path and os.path.exists(temp_path):
            _remove_temporary_file(temp_path)

    message_id = (sent or {}).get("message_id")
    if not message_id:
        raise BotError("Telegram sent the file but returned no message identifier.")

    try:
        _schedule_message_expiration(config, chat_id, message_id)
    except BotError:
        try:
            _telegram_api(
                config,
                "deleteMessage",
                {"chat_id": chat_id, "message_id": message_id},
            )
        except BotError as error:
            print(f"Could not remove a delivery with no expiry record: {error}", file=sys.stderr)
        raise BotError("I could not schedule the one-hour file expiry. The file was removed for safety.") from None


def _command(text):
    match = re.match(r"^/([a-z]+)(?:@\w+)?(?:\s+(\S+))?", text, re.I)
    if not match:
        return None, None
    return match.group(1).lower(), match.group(2)


def _main_menu(config):
    return {
        "keyboard": [
            [{"text": "🚀 Plan"}, {"text": "📋 My Queue"}],
            [{"text": "🛟 Support"}, {"text": "💎 Premium"}],
        ],
        "resize_keyboard": True,
        "is_persistent": True,
    }


def _start_menu(config):
    return {
        "inline_keyboard": [[
            {"text": "❓ Kaise use karte hain?", "callback_data": "help"},
            {"text": "🛟 Support", "url": f"{config['site_url']}/contact-us/"},
        ]]
    }


def _help_menu(config):
    support_url = config.get("support_group_url") or f"{config['site_url']}/contact-us/"
    return {
        "inline_keyboard": [
            [{"text": "💡 Tips & Tricks", "callback_data": "tips"}],
            [
                {"text": "🛟 Contact Support", "url": f"{config['site_url']}/contact-us/"},
                {"text": "👥 Support Group", "url": support_url},
            ],
            [{"text": "◀️ Back to Main Menu", "callback_data": "main_menu"}],
        ]
    }


def _send_support(config, chat_id):
    _send_message(
        config,
        chat_id,
        "🛟 Support chahiye? TeraWala support page par jao.",
        reply_markup=_help_menu(config),
    )


def _send_help_guide(config, chat_id):
    if config["role"] == "premium":
        instructions = (
            "1️⃣ Choose a Premium plan\n"
            "• Premium button se plan dekhein\n"
            "• Telegram mein seedha payment karein; website login nahi chahiye\n\n"
            "2️⃣ Download a video\n"
            "• Video link ko Diskwala, Flezen, ya TeraBox downloader bot mein bhejein"
        )
    else:
        provider = {"diskwala": "Diskwala", "terabox": "TeraBox", "flezen": "Flezen"}[config["role"]]
        instructions = (
            f"1️⃣ Send a {provider} link\n"
            f"• {provider} share link copy karein\n"
            "• Is chat mein paste karke send karein\n\n"
            "2️⃣ Get your file\n"
            "• Bot link ko process karke file ya download link dega\n"
            "• Doosre provider ka link ho to bot aapko sahi downloader par bhejega"
        )
    caption = (
        "🔍 Bot Kaise Use Karein - Simple Guide\n\n"
        "📱 Follow these simple steps:\n\n"
        f"{instructions}\n\n"
        "🔄 Troubleshooting:\n"
        "• Download fail ho to kuch der baad dobara try karein\n"
        "• Ek message mein ek hi link bhejein\n"
        "• Badi files ke liye download link mil sakta hai\n\n"
        "Kuch aur poochhna hai? Support group join karein."
    )
    _send_photo(
        config,
        chat_id,
        WELCOME_IMAGE_PATH,
        caption,
        reply_markup=_help_menu(config),
    )


def _send_tips(config, chat_id):
    _send_message(
        config,
        chat_id,
        "💡 Tips & Tricks\n\n"
        "• Share link ko poora copy karein\n"
        "• Queue dekhne ke liye My Queue dabayein\n"
        "• Ek message mein ek link bhejein\n"
        "• Badi files ke liye bot download link de sakta hai",
        reply_markup=_help_menu(config),
    )


def _show_welcome(config, chat_id):
    if config["role"] == "premium":
        caption = (
            "👋 Welcome back to TeraWala Premium! "
            "Plan ya Premium dabakar Telegram se seedha payment karein."
        )
    else:
        provider = {"diskwala": "Diskwala", "terabox": "TeraBox", "flezen": "Flezen"}[config["role"]]
        caption = f"👋 Welcome back! {provider} video link bhejo aur use queue mein add karo."
        caption += " Premium plans ke liye Premium button dabayein; login ki zaroorat nahi."
    _send_photo(
        config,
        chat_id,
        WELCOME_IMAGE_PATH,
        caption,
        reply_markup=_start_menu(config),
    )
    _send_message(config, chat_id, "👇 Quick Menu", reply_markup=_main_menu(config))


def _get_telegram_subscription(config, telegram_user_id):
    now = datetime.now(timezone.utc).isoformat()
    query = urlencode(
        {
            "select": "plan_id,subscription_end",
            "telegram_user_id": f"eq.{telegram_user_id}",
            "subscription_status": "eq.active",
            "subscription_end": f"gt.{now}",
            "limit": "1",
        }
    )
    rows = _supabase_request(config, f"/rest/v1/telegram_subscriptions?{query}")
    return rows[0] if isinstance(rows, list) and rows else None


def _send_premium_plans(config, chat_id, telegram_user_id=None):
    premium_username = config.get("bot_usernames", {}).get("premium", "")
    subscription = (
        _get_telegram_subscription(config, telegram_user_id)
        if telegram_user_id
        else None
    )
    if subscription and subscription.get("subscription_end"):
        expires = subscription["subscription_end"]
        status = f"CURRENT STATUS: PREMIUM (active until {expires[:10]})"
    else:
        status = "CURRENT STATUS: FREE"
    keyboard = {
        "inline_keyboard": [[
            {
                "text": "⭐ View Plans & Buy",
                "url": f"https://t.me/{premium_username}?start=plans",
            }]
        ]
    }
    if not premium_username:
        keyboard["inline_keyboard"] = [[
            {"text": "⭐ Premium bot is not configured", "callback_data": "premium"}
        ]]
    _send_message(
        config,
        chat_id,
        "💎 Premium loge toh kya hoga?\n\n"
        "• Roz ki download limit nahi\n"
        "• 20 links ek saath queue mein\n"
        "• Bade files ke liye download link\n"
        "• Premium teeno downloader bots par chalega\n\n"
        f"{status}\n"
        "Payment ke liye login ki zaroorat nahi.",
        reply_markup=keyboard,
    )


def _provider_role(link):
    host = (urlsplit(link).hostname or "").lower()
    for role, domains in PROVIDER_HOSTS.items():
        if any(host == domain or host.endswith(f".{domain}") for domain in domains):
            return role
    return None


def _send_provider_route(config, chat_id, role):
    labels = {"diskwala": "Diskwala", "flezen": "Flezen", "terabox": "TeraBox"}
    username = config.get("bot_usernames", {}).get(role, "")
    if not username:
        _send_message(
            config,
            chat_id,
            f"{labels[role]} link detected, but its downloader bot is not configured yet.",
            reply_markup=_main_menu(config),
        )
        return
    _send_message(
        config,
        chat_id,
        f"{labels[role]} link detected! Is link ko download karne ke liye @{username} bot use karein.",
        reply_markup={
            "inline_keyboard": [[
                {"text": f"Open {labels[role]} Bot", "url": f"https://t.me/{username}"}
            ]]
        },
    )


def _show_queue(config, chat_id, telegram_user_id):
    if config["role"] == "premium":
        _send_message(
            config,
            chat_id,
            "Queue status ke liye apne Diskwala, Flezen, ya TeraBox downloader bot mein /queue bhejein.",
        )
        return
    account = _get_account(config, telegram_user_id)
    user_id = account[0] if account else None
    status = _get_queue_status(config, user_id, telegram_user_id)
    active = int(status.get("active", 0))
    queue_limit = int(status.get("queue_limit", FREE_QUEUE_LIMIT))
    daily_limit = status.get("daily_limit")
    is_premium = daily_limit is None or queue_limit > FREE_QUEUE_LIMIT
    jobs = status.get("jobs")
    text = "📋 Your Download Queue Status\n\n"
    if not isinstance(jobs, list) or not jobs:
        text += "📋 Queue: Empty"
    else:
        text += f"📋 Queue: {active}/{queue_limit} active\n\n"
        text += "\n".join(
            f"{index}. {'⏳ Processing' if job.get('status') == 'processing' else '🕒 Waiting'}"
            for index, job in enumerate(jobs, 1)
        )
    text += "\n\n" + ("💎 Premium User" if is_premium else "🆓 Free User")
    if daily_limit is not None:
        used = int(status.get("daily_used", 0))
        text += f"\n📊 Daily Usage: {used}/{int(daily_limit)}"
    text += f"\n📊 Queue Limit: {queue_limit} URLs"
    keyboard = None
    if not is_premium:
        premium_username = config.get("bot_usernames", {}).get("premium", "")
        keyboard = {
            "inline_keyboard": [[
                {
                    "text": "💎 Upgrade to Premium",
                    "url": f"https://t.me/{premium_username}?start=plans",
                },
            ]]
        }
        if not premium_username:
            keyboard = _main_menu(config)
    _send_message(config, chat_id, text, reply_markup=keyboard or _main_menu(config))


def process_message(config, message):
    chat = message.get("chat") or {}
    chat_id = chat.get("id")
    if not chat_id:
        return
    if chat.get("type") != "private":
        _send_message(config, chat_id, "Please message me in a private chat to use the bot.")
        return
    if (message.get("from") or {}).get("is_bot"):
        return

    text = message.get("text")
    if not isinstance(text, str) or not text.strip():
        return

    menu_action = text.strip().casefold()
    if menu_action in {"🚀 plan", "plan", "💎 premium", "premium"}:
        _send_premium_plans(config, chat_id, (message.get("from") or {}).get("id"))
        return
    if menu_action in {"📋 my queue", "my queue"}:
        _show_queue(config, chat_id, (message.get("from") or {}).get("id"))
        return
    if menu_action in {"🛟 support", "support"}:
        _send_support(config, chat_id)
        return
    command, argument = _command(text)
    if menu_action in {"❓ kaise use karte hain?", "kaise use karte hain?"}:
        command = "help"
        argument = None

    if command == "start":
        token_match = re.fullmatch(r"link_([a-f0-9]{48})", argument or "", re.I)
        telegram_user_id = (message.get("from") or {}).get("id")
        if token_match and telegram_user_id:
            linked = _complete_link(config, token_match.group(1), telegram_user_id)
            _send_message(
                config,
                chat_id,
                "Telegram is now linked to your TeraWala account. Send a video link you are authorized to download."
                if linked
                else "That linking request is invalid or expired. Start a new link from your TeraWala dashboard.",
                reply_markup=_main_menu(config),
            )
            return
        _show_welcome(config, chat_id)
        return

    if command == "help":
        _send_help_guide(config, chat_id)
        return

    if command == "support":
        _send_support(config, chat_id)
        return

    if command == "premium":
        _send_premium_plans(config, chat_id, (message.get("from") or {}).get("id"))
        return

    if command in {"queue", "status"}:
        _show_queue(config, chat_id, (message.get("from") or {}).get("id"))
        return

    raw_link = extract_link(text)
    if not raw_link:
        _send_message(config, chat_id, "Send a supported video link to get started. Use /help for instructions.", reply_markup=_main_menu(config))
        return
    link = validate_source_link(raw_link)
    if not link:
        _send_message(config, chat_id, "Only supported Diskwala, Flezen, or TeraBox share links can be processed.", reply_markup=_main_menu(config))
        return

    telegram_user_id = (message.get("from") or {}).get("id")
    if not telegram_user_id:
        _send_message(config, chat_id, "I could not identify your Telegram account. Please try again in a private chat.", reply_markup=_main_menu(config))
        return

    if config["role"] == "premium":
        download_role = _provider_role(link)
        if download_role:
            _send_provider_route(config, chat_id, download_role)
        else:
            _send_message(config, chat_id, "Yeh supported Diskwala, Flezen, ya TeraBox link nahi hai.")
        return

    link_role = _provider_role(link)
    if not link_role:
        _send_message(config, chat_id, "Only supported Diskwala, Flezen, or TeraBox share links can be processed.", reply_markup=_main_menu(config))
        return
    if link_role != config["role"]:
        _send_provider_route(config, chat_id, link_role)
        return

    account = _get_account(config, telegram_user_id)
    user_id = account[0] if account else None
    result = _enqueue_download(config, user_id, telegram_user_id, chat_id, link)
    if result.get("queued") is not True:
        if result.get("reason") == "queue_full":
            limit = int(result.get("queue_limit", FREE_QUEUE_LIMIT))
            text = f"Your queue is full ({limit} items). Check progress with /queue before adding more."
        else:
            text = "You've used today's free links. Premium mein daily limit nahi hoti."
        _send_message(config, chat_id, text, reply_markup=_main_menu(config))
        if result.get("reason") == "daily_limit":
            _send_premium_plans(config, chat_id)
        return

    position = int(result.get("queue_position", 1))
    _send_message(
        config,
        chat_id,
        f"✅ Link added to your queue (position {position}). Use /queue to check progress.",
        reply_markup=_main_menu(config),
    )


def process_callback_query(config, callback_query):
    callback_id = callback_query.get("id")
    message = callback_query.get("message") or {}
    chat_id = (message.get("chat") or {}).get("id")
    telegram_user_id = (callback_query.get("from") or {}).get("id")
    if callback_id:
        _telegram_api(config, "answerCallbackQuery", {"callback_query_id": callback_id})
    action = callback_query.get("data")
    if not chat_id:
        return
    if action == "queue":
        _show_queue(config, chat_id, telegram_user_id)
    elif action == "premium":
        _send_premium_plans(config, chat_id, telegram_user_id)
    elif action == "help":
        _send_help_guide(config, chat_id)
    elif action == "tips":
        _send_tips(config, chat_id)
    elif action == "main_menu":
        _show_welcome(config, chat_id)


def _cleanup_stale_downloads(download_dir):
    if not os.path.isdir(download_dir):
        return
    stale_before = time.time() - 2 * 60 * 60
    for name in os.listdir(download_dir):
        path = os.path.join(download_dir, name)
        try:
            if os.path.isfile(path) and os.path.getmtime(path) < stale_before:
                os.remove(path)
        except OSError:
            print("Could not remove a stale temporary download file.", file=sys.stderr)


def main():
    parser = argparse.ArgumentParser(description="TeraWala multi-role Telegram bot (Python polling).")
    migration = parser.add_mutually_exclusive_group()
    migration.add_argument(
        "--delete-webhook",
        action="store_true",
        help="Remove this bot's webhook to enable polling; pending updates are preserved.",
    )
    migration.add_argument(
        "--logout-from-cloud",
        action="store_true",
        help="Log this bot out from Telegram's hosted Bot API before moving it to a local Bot API server.",
    )
    args = parser.parse_args()

    token = _read_value("TELEGRAM_BOT_TOKEN", secret=True)
    if not _is_bot_token(token):
        raise BotError("Invalid bot token format. Enter only the full token from BotFather.")
    api_base_url = os.environ.get("TELEGRAM_API_BASE_URL", TELEGRAM_API).strip().rstrip("/")
    local_api_enabled = os.environ.get("TELEGRAM_LOCAL_API", "").strip().lower() in {"1", "true", "yes"}
    api_parts = urlsplit(api_base_url)
    if (
        not api_parts.hostname
        or api_parts.username
        or api_parts.password
        or (local_api_enabled and api_parts.scheme != "http")
        or (not local_api_enabled and api_parts.scheme != "https")
    ):
        raise BotError("Telegram API base URL must be valid; local mode uses a private HTTP URL.")
    config = {
        "token": token,
        "api_base_url": api_base_url,
        "local_api_enabled": local_api_enabled,
    }
    if args.logout_from_cloud:
        _telegram_api(
            {"token": token, "api_base_url": TELEGRAM_API},
            "logOut",
            {},
        )
        print("Bot logged out from Telegram's hosted API. Start it on the local Bot API server within 10 minutes.")
        return 0
    if args.delete_webhook:
        _telegram_api(config, "deleteWebhook", {"drop_pending_updates": False})
        print("Webhook removed. Polling is not running yet; start the bot with: python telegram_bot.py")
        return 0

    config["service_role_key"] = _read_value("SUPABASE_SERVICE_ROLE_KEY", secret=True)
    config["supabase_url"] = _read_value("PUBLIC_SUPABASE_URL").rstrip("/")
    config["site_url"] = _read_value("PUBLIC_SITE_URL").rstrip("/")
    config["support_group_url"] = os.environ.get("TELEGRAM_SUPPORT_GROUP_URL", "").strip()
    config["role"] = os.environ.get("BOT_ROLE", "flezen").strip().lower()
    if config["role"] not in BOT_ROLES:
        raise BotError("BOT_ROLE must be diskwala, flezen, terabox, or premium.")
    if config["role"] != "premium" and not config["local_api_enabled"]:
        print(
            "Warning: local Telegram Bot API is disabled; large files will use a download-link fallback.",
            file=sys.stderr,
        )
    config["download_dir"] = os.environ.get(
        "TELEGRAM_DOWNLOAD_DIR",
        os.path.join(os.getcwd(), "telegram-downloads"),
    ).strip()
    config["bot_usernames"] = {
        "diskwala": os.environ.get("DISKWALA_BOT_USERNAME", "").strip().lstrip("@"),
        "flezen": os.environ.get("FLEZEN_BOT_USERNAME", "").strip().lstrip("@"),
        "terabox": os.environ.get("TERABOX_BOT_USERNAME", "").strip().lstrip("@"),
        "premium": os.environ.get("PREMIUM_BOT_USERNAME", "").strip().lstrip("@"),
    }
    resolver_url = os.environ.get("TELEGRAM_RESOLVER_URL", "").strip()
    config["resolver_url"] = resolver_url or f"{config['site_url']}/api/resolve"
    config["resolver_secret"] = os.environ.get("TELEGRAM_RESOLVER_SECRET", "").strip()
    resolver_parts = urlsplit(config["resolver_url"])
    if (
        resolver_parts.scheme != "https"
        or not resolver_parts.netloc
        or resolver_parts.username
        or resolver_parts.password
    ):
        raise BotError("The video resolver URL must be a valid HTTPS URL.")

    expected_username = _read_value("TELEGRAM_BOT_USERNAME").strip().lstrip("@").lower()
    me = _telegram_api(config, "getMe", {})
    actual_username = (me or {}).get("username", "")
    if expected_username and actual_username.lower() != expected_username:
        raise BotError("The configured Telegram bot username does not match the token.")
    config["bot_usernames"][config["role"]] = actual_username

    webhook = _telegram_api(config, "getWebhookInfo", {})
    if webhook and webhook.get("url"):
        raise BotError(
            "This bot still has a webhook configured. Run `python telegram_bot.py --delete-webhook` once before starting polling."
        )

    if config["role"] != "premium":
        if config["local_api_enabled"]:
            os.makedirs(config["download_dir"], exist_ok=True)
            _cleanup_stale_downloads(config["download_dir"])
        threading.Thread(target=_queue_worker, args=(config,), daemon=True).start()

    print(f"Polling started for @{actual_username} as {config['role']}. Keep this process running while the bot is in use.")
    offset = None
    while True:
        try:
            updates_request = {"timeout": 5, "allowed_updates": ["message", "callback_query"]}
            if offset is not None:
                updates_request["offset"] = offset
            updates = _telegram_api(
                config,
                "getUpdates",
                updates_request,
                timeout=15,
            )
        except TelegramApiError as error:
            if error.status in {401, 409}:
                raise BotError(
                    "Polling stopped. Check the bot token and ensure no webhook or other poller is active."
                ) from None
            print("Telegram polling request failed; retrying shortly.", file=sys.stderr)
            time.sleep(5)
            continue
        except BotError:
            print("Network or Telegram service error; retrying shortly.", file=sys.stderr)
            time.sleep(5)
            continue

        for update in updates or []:
            update_id = update.get("update_id")
            try:
                message = update.get("message")
                if message:
                    process_message(config, message)
                callback_query = update.get("callback_query")
                if callback_query:
                    process_callback_query(config, callback_query)
            except BotError as error:
                print(f"Telegram update processing failed: {error}", file=sys.stderr)
                chat_id = (
                    ((update.get("message") or {}).get("chat") or {}).get("id")
                    or (((update.get("callback_query") or {}).get("message") or {}).get("chat") or {}).get("id")
                )
                if chat_id:
                    try:
                        _send_message(
                            config,
                            chat_id,
                            "Sorry, I could not process that message right now. Please try again.",
                        )
                    except BotError:
                        pass
            except Exception:
                print("Unexpected error while processing a Telegram update.", file=sys.stderr)
            finally:
                if isinstance(update_id, int):
                    offset = max(offset or 0, update_id + 1)


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except BotError as error:
        print(f"Bot stopped: {error}", file=sys.stderr)
        raise SystemExit(1)
