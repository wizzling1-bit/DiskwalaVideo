import os
import signal
import socket
import subprocess
import sys
import time


ROLES = {
    "diskwala": ("DISKWALA_BOT_TOKEN", "DISKWALA_BOT_USERNAME"),
    "terabox": ("TERABOX_BOT_TOKEN", "TERABOX_BOT_USERNAME"),
    "flezen": ("FLEZEN_BOT_TOKEN", "FLEZEN_BOT_USERNAME"),
}
stopping = False


def _request_shutdown(_signum, _frame):
    global stopping
    stopping = True


def _required_environment(include_bots):
    required = (
        "TELEGRAM_API_ID",
        "TELEGRAM_API_HASH",
    )
    if include_bots:
        required += (
            "SUPABASE_SERVICE_ROLE_KEY",
            "PUBLIC_SUPABASE_URL",
            "PUBLIC_SITE_URL",
            "TELEGRAM_RESOLVER_SECRET",
        )
    missing = [key for key in required if not os.environ.get(key, "").strip()]
    if include_bots:
        for token_key, username_key in ROLES.values():
            if not os.environ.get(token_key, "").strip():
                missing.append(token_key)
            if not os.environ.get(username_key, "").strip():
                missing.append(username_key)
    if missing:
        raise RuntimeError("Missing required Render environment variable(s): " + ", ".join(missing))


def _bot_environment(role):
    environment = os.environ.copy()
    token_key, username_key = ROLES[role]
    environment.update(
        {
            "BOT_ROLE": role,
            "TELEGRAM_BOT_TOKEN": environment[token_key],
            "TELEGRAM_BOT_USERNAME": environment[username_key],
            "TELEGRAM_API_BASE_URL": "http://127.0.0.1:8081",
            "TELEGRAM_LOCAL_API": "1",
            "TELEGRAM_DOWNLOAD_DIR": f"/data/downloads/{role}",
            "TELEGRAM_RESOLVER_URL": environment.get(
                "TELEGRAM_RESOLVER_URL",
                "https://terawala.in/api/resolve",
            ),
        }
    )
    return environment


def _wait_for_local_api(process, timeout=120):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError("Telegram Bot API server exited during startup.")
        try:
            with socket.create_connection(("127.0.0.1", 8081), timeout=1):
                return
        except OSError:
            time.sleep(1)
    raise RuntimeError("Telegram Bot API server did not become ready in time.")


def _stop_processes(processes):
    for _, process in processes:
        if process.poll() is None:
            process.terminate()
    deadline = time.monotonic() + 10
    for _, process in processes:
        if process.poll() is None:
            try:
                process.wait(timeout=max(0.1, deadline - time.monotonic()))
            except subprocess.TimeoutExpired:
                process.kill()


def main():
    global stopping
    signal.signal(signal.SIGTERM, _request_shutdown)
    signal.signal(signal.SIGINT, _request_shutdown)
    start_bots = os.environ.get("START_BOTS", "false").strip().lower() in {"1", "true", "yes"}
    try:
        _required_environment(start_bots)
    except RuntimeError as error:
        print(str(error), file=sys.stderr, flush=True)
        return 1

    processes = []
    try:
        api = subprocess.Popen(
            [
                "/usr/local/bin/telegram-bot-api",
                f"--api-id={os.environ['TELEGRAM_API_ID']}",
                f"--api-hash={os.environ['TELEGRAM_API_HASH']}",
                "--local",
                "--http-ip-address=127.0.0.1",
                "--http-port=8081",
                "--dir=/data/bot-api",
            ]
        )
        processes.append(("telegram-api", api))
        _wait_for_local_api(api)

        if start_bots:
            for role in ROLES:
                bot = subprocess.Popen(
                    [sys.executable, "/app/telegram_bot.py"],
                    env=_bot_environment(role),
                )
                processes.append((f"bot-{role}", bot))
            print("Render bot stack started: Telegram Bot API and all three downloader bots.", flush=True)
        else:
            print("Telegram Bot API is ready; downloader pollers are disabled until START_BOTS=true.", flush=True)
        while not stopping:
            for name, process in processes:
                exit_code = process.poll()
                if exit_code is not None:
                    print(f"{name} exited unexpectedly (code {exit_code}).", file=sys.stderr, flush=True)
                    return 1
            time.sleep(1)
        return 0
    except Exception as error:
        print(f"Render bot stack startup/runtime error: {error}", file=sys.stderr, flush=True)
        return 1
    finally:
        _stop_processes(processes)


if __name__ == "__main__":
    raise SystemExit(main())
