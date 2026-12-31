"""Run locally in a private terminal. Only the verifier goes to stdout."""
import getpass
import hashlib
import hmac
import secrets
import warnings

warnings.simplefilter("error", getpass.GetPassWarning)
password = getpass.getpass("Owner password (use a password manager): ")
if not 20 <= len(password.encode()) <= 512 or len(password) < 20:
    raise SystemExit("Use at least 20 characters and at most 512 UTF-8 bytes.")
if password != getpass.getpass("Repeat password: "):
    raise SystemExit("Passwords did not match.")
salt = secrets.token_bytes(16)
key = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 100_000, 32)
verifier = hmac.digest(key, b"tact-owner-v1", "sha256")
print(f"v1:{salt.hex()}:{verifier.hex()}")
