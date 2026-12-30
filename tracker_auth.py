"""Verify Neon Auth bearer tokens for personal tracker endpoints."""
import os
from urllib.parse import urlsplit
from uuid import UUID

import jwt
from jwt import PyJWKClient, PyJWTError


class InvalidTrackerToken(Exception):
    pass


class TrackerAuthUnavailable(Exception):
    pass


def _auth_settings():
    base_url = os.environ.get("NEON_AUTH_BASE_URL")
    jwks_url = os.environ.get("NEON_AUTH_JWKS_URL")
    if not base_url or not jwks_url:
        raise TrackerAuthUnavailable("Neon Auth is not configured")
    parsed = urlsplit(base_url)
    if parsed.scheme != "https" or not parsed.netloc:
        raise TrackerAuthUnavailable("Neon Auth is not configured")
    origin = f"{parsed.scheme}://{parsed.netloc}"
    return origin, jwks_url


def user_id_from_token(token):
    issuer, jwks_url = _auth_settings()
    try:
        key = PyJWKClient(jwks_url, cache_keys=True, lifespan=300).get_signing_key_from_jwt(token)
        claims = jwt.decode(
            token,
            key.key,
            algorithms=["EdDSA"],
            issuer=issuer,
            audience=issuer,
            options={"require": ["exp", "iat", "iss", "aud", "sub"]},
        )
        return UUID(claims["sub"])
    except PyJWTError as error:
        raise InvalidTrackerToken() from error
    except (ValueError, TypeError, KeyError) as error:
        raise InvalidTrackerToken() from error
    except Exception as error:
        raise TrackerAuthUnavailable() from error
