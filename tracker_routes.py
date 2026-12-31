"""Authenticated endpoints for selecting catalog entries and saving snapshots."""
import json
import logging
import os
import re
import unicodedata
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from uuid import UUID

from bottle import request, response, route

from apple_music import artists, charts, songs
from apple_music.fetch import api_get
from scraper_errors import BadRequest, NotFound
from tracker_auth import InvalidTrackerToken, TrackerAuthUnavailable, user_id_from_token
import tracker_store


logger = logging.getLogger(__name__)
_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$")
_STOREFRONT_RE = re.compile(r"^[a-z]{2}$")
_ALLOWED_ADD_FIELDS = {"kind", "catalog_id", "storefront"}


def _json_response(data, status=200):
    response.status = status
    response.content_type = "application/json; charset=utf-8"
    return json.dumps(data, ensure_ascii=False)


def _auth_user():
    header = request.get_header("Authorization", "")
    scheme, separator, token = header.partition(" ")
    if not separator or scheme.lower() != "bearer" or not token.strip():
        return None, _json_response({"error": "Sign in to use your personal tracker."}, 401)
    try:
        return user_id_from_token(token.strip()), None
    except InvalidTrackerToken:
        return None, _json_response({"error": "Your session is invalid or expired. Please sign in again."}, 401)
    except TrackerAuthUnavailable:
        logger.exception("Neon Auth verification is unavailable")
        return None, _json_response({"error": "Sign-in verification is temporarily unavailable."}, 503)


def _body_object(allowed_fields):
    if request.content_length and request.content_length > 8192:
        return None, _json_response({"error": "Request body is too large."}, 413)
    body = request.json
    if not isinstance(body, dict) or not set(body).issubset(allowed_fields):
        return None, _json_response({"error": "Invalid request body."}, 400)
    return body, None


def _artwork_url(details):
    artwork = details.get("artwork") or {}
    url = artwork.get("link") if isinstance(artwork, dict) else None
    return url if isinstance(url, str) and url.startswith("https://") else None


def _latest_release(details):
    release = details.get("latest_release") or {}
    if not isinstance(release, dict):
        return None
    return {
        "id": release.get("id"),
        "name": release.get("name"),
        "release_date": release.get("release_date"),
        "track_count": release.get("track_count"),
        "artwork_url": _artwork_url(release),
    }


def _resolve_details(kind, catalog_id, storefront):
    if kind == "song":
        details = songs.details({"id": catalog_id}, country=storefront)
        album = details.get("album") or {}
        payload = {
            "name": details.get("name"),
            "artist_name": details.get("artist_name"),
            "album_name": album.get("name") or details.get("album_name"),
            "release_date": details.get("release_date"),
            "isrc": details.get("isrc"),
            "duration": details.get("duration"),
            "genres": details.get("genres") or [],
            "has_lyrics": bool(details.get("has_lyrics")),
            "has_time_synced_lyrics": bool(details.get("has_time_synced_lyrics")),
            "link": details.get("link"),
            "artwork_url": _artwork_url(details),
        }
        item = {
            "kind": kind,
            "catalog_id": str(details.get("id") or catalog_id),
            "name": payload["name"] or "Untitled song",
            "artist_name": payload["artist_name"],
            "artwork_url": payload["artwork_url"],
            "storefront": storefront,
        }
        return item, payload

    details = artists.details({"id": catalog_id}, country=storefront)
    top_songs = []
    for index, song in enumerate(details.get("top_songs") or []):
        if index >= 10:
            break
        top_songs.append({
            "id": str(song.get("id") or ""),
            "name": song.get("name"),
            "artist_name": song.get("artist_name"),
            "album_name": song.get("album_name"),
            "link": song.get("link"),
            "artwork_url": _artwork_url(song),
            "position": index + 1,
        })
    payload = {
        "name": details.get("name"),
        "origin": details.get("origin"),
        "born_or_formed": details.get("born_or_formed"),
        "is_group": details.get("is_group"),
        "genres": details.get("genres") or [],
        "latest_release": _latest_release(details),
        "top_songs": top_songs,
        "link": details.get("link"),
        "artwork_url": _artwork_url(details),
    }
    item = {
        "kind": kind,
        "catalog_id": str(details.get("id") or catalog_id),
        "name": payload["name"] or "Unknown artist",
        "artist_name": None,
        "artwork_url": payload["artwork_url"],
        "storefront": storefront,
    }
    return item, payload


def _validated_item_id(raw_id):
    try:
        return UUID(raw_id)
    except (ValueError, TypeError, AttributeError):
        return None


def _lookup_error(error):
    if isinstance(error, NotFound):
        return _json_response({"error": "That item could not be found in this Apple Music storefront."}, 404)
    if isinstance(error, (BadRequest, ValueError)):
        return _json_response({"error": "Apple Music could not accept that item or storefront."}, 400)
    logger.exception("Apple Music tracker lookup failed", exc_info=error)
    return _json_response({"error": "Apple Music is temporarily unavailable. Please try again."}, 502)


@route("/tracker/auth-config", method="GET")
def tracker_auth_config():
    auth_url = os.environ.get("NEON_AUTH_BASE_URL")
    if not auth_url:
        return _json_response({"error": "Neon Auth is not configured."}, 503)
    return _json_response({"auth_url": auth_url})


@route("/tracker/items", method="GET")
def tracker_items():
    user_id, error = _auth_user()
    if error:
        return error
    try:
        return _json_response({"items": tracker_store.list_items(user_id)})
    except Exception:
        logger.exception("Could not load tracker items")
        return _json_response({"error": "Your tracker is temporarily unavailable."}, 503)


@route("/tracker/items", method="POST")
def tracker_add_item():
    user_id, error = _auth_user()
    if error:
        return error
    body, error = _body_object(_ALLOWED_ADD_FIELDS)
    if error:
        return error
    kind = body.get("kind")
    catalog_id = body.get("catalog_id")
    storefront = body.get("storefront", "us")
    if kind not in {"song", "artist"}:
        return _json_response({"error": "Choose a song or artist."}, 400)
    if not isinstance(catalog_id, str) or not _ID_RE.fullmatch(catalog_id):
        return _json_response({"error": "Choose a valid Apple Music search result."}, 400)
    if not isinstance(storefront, str) or not _STOREFRONT_RE.fullmatch(storefront):
        return _json_response({"error": "Choose a two-letter storefront code."}, 400)
    try:
        item, payload = _resolve_details(kind, catalog_id, storefront)
    except Exception as lookup_error:
        return _lookup_error(lookup_error)
    try:
        stored = tracker_store.add_item_and_snapshot(user_id, item, payload)
        return _json_response({"item": stored, "snapshot_saved": True}, 201)
    except Exception:
        logger.exception("Could not save tracker item")
        return _json_response({"error": "Your tracker could not save this item right now."}, 503)


@route("/tracker/items/<raw_id>/history", method="GET")
def tracker_item_history(raw_id):
    user_id, error = _auth_user()
    if error:
        return error
    item_id = _validated_item_id(raw_id)
    if item_id is None:
        return _json_response({"error": "That tracker item does not exist."}, 404)
    try:
        if not tracker_store.get_item(user_id, item_id):
            return _json_response({"error": "That tracker item does not exist."}, 404)
        raw_limit = request.query.getunicode("limit") or "30"
        if not raw_limit.isdigit():
            return _json_response({"error": "History limit must be a number."}, 400)
        limit = max(1, min(int(raw_limit), 100))
        return _json_response({"snapshots": tracker_store.history(user_id, item_id, limit)})
    except Exception:
        logger.exception("Could not load tracker history")
        return _json_response({"error": "History is temporarily unavailable."}, 503)


@route("/tracker/items/<raw_id>/refresh", method="POST")
def tracker_refresh_item(raw_id):
    user_id, error = _auth_user()
    if error:
        return error
    item_id = _validated_item_id(raw_id)
    if item_id is None:
        return _json_response({"error": "That tracker item does not exist."}, 404)
    try:
        existing = tracker_store.get_item(user_id, item_id)
        if not existing:
            return _json_response({"error": "That tracker item does not exist."}, 404)
    except Exception:
        logger.exception("Could not load tracker item")
        return _json_response({"error": "Your tracker is temporarily unavailable."}, 503)
    try:
        item, payload = _resolve_details(existing["kind"], existing["catalog_id"], existing["storefront"])
    except Exception as lookup_error:
        return _lookup_error(lookup_error)
    try:
        changes = tracker_store.add_snapshot(user_id, item_id, item, payload)
        return _json_response({"snapshot_saved": True, "changes": changes})
    except Exception:
        logger.exception("Could not save tracker snapshot")
        return _json_response({"error": "The latest snapshot could not be saved."}, 503)


@route("/tracker/items/<raw_id>", method="DELETE")
def tracker_remove_item(raw_id):
    user_id, error = _auth_user()
    if error:
        return error
    item_id = _validated_item_id(raw_id)
    if item_id is None:
        return _json_response({"error": "That tracker item does not exist."}, 404)
    try:
        removed = tracker_store.delete_item(user_id, item_id)
    except Exception:
        logger.exception("Could not remove tracker item")
        return _json_response({"error": "The tracker item could not be removed."}, 503)
    if not removed:
        return _json_response({"error": "That tracker item does not exist."}, 404)
    return _json_response({"removed": True})


def _chart_match_key(value):
    normalized = unicodedata.normalize("NFKD", value or "")
    normalized = "".join(character for character in normalized if not unicodedata.combining(character))
    normalized = unicodedata.normalize("NFC", normalized)
    return " ".join("".join(character.casefold() if character.isalnum() else " " for character in normalized).split())


DAILY_TOP_100 = "daily_top_100"


def _eligible_chart_regions(regions=None):
    regions = regions if regions is not None else charts._top_100_entries()
    return [region for region in regions if region[1] == "global" or
            (isinstance(region[1], str) and re.fullmatch(r"[a-z]{2}", region[1]))]


def _fetch_region_chart(region):
    region_name, country_code, _playlist = region
    chart = charts.daily_top_100(country_code)
    return region_name, country_code, chart.get("songs") or []


def _tracked_matches_for_song(song, songs_by_id, songs_by_name, artists_by_name):
    song_id = str(song.get("id") or "")
    title_key = _chart_match_key(song.get("name"))
    artist_key = _chart_match_key(song.get("artist_name"))
    matched_items = list(songs_by_id.get(song_id, []))
    if not matched_items:
        matched_items.extend(songs_by_name.get((title_key, artist_key), []))
    matched_items.extend(artists_by_name.get(artist_key, []))
    return list({item["id"]: item for item in matched_items}.values())


@route("/tracker/live-filter", method="GET")
def tracker_live_filter():
    user_id, error = _auth_user()
    if error:
        return error
    chart_mode = request.query.getunicode("chart_mode")
    if chart_mode not in (None, DAILY_TOP_100):
        return _json_response({"error": "Only the Daily Top 100 chart is available."}, 400)
    try:
        tracked_items = tracker_store.list_items(user_id)
        chart_regions = charts._top_100_entries()
        eligible_regions = _eligible_chart_regions(chart_regions)
    except Exception:
        logger.exception("Could not prepare live chart scan")
        return _json_response({"error": "The live chart scan is temporarily unavailable."}, 503)

    unresolved_regions = sum(
        1 for region in chart_regions
        if region[1] != "global" and not (isinstance(region[1], str) and re.fullmatch(r"[a-z]{2}", region[1]))
    )
    songs_by_id = {}
    songs_by_name = {}
    artists_by_name = {}
    for item in tracked_items:
        if item["kind"] == "song":
            songs_by_id.setdefault(item["catalog_id"], []).append(item)
            songs_by_name.setdefault((_chart_match_key(item["name"]), _chart_match_key(item.get("artist_name"))), []).append(item)
        elif item["kind"] == "artist":
            artists_by_name.setdefault(_chart_match_key(item["name"]), []).append(item)

    matches = []
    failed_regions = []
    if eligible_regions:
        with ThreadPoolExecutor(max_workers=min(10, len(eligible_regions))) as executor:
            futures = {executor.submit(_fetch_region_chart, region): region for region in eligible_regions}
            for future in as_completed(futures):
                fallback_region, fallback_code, _ = futures[future]
                try:
                    region_name, country_code, chart_songs = future.result()
                except Exception:
                    logger.exception("Could not load Daily Top 100 for %s", fallback_region)
                    failed_regions.append({"region": fallback_region, "country_code": fallback_code})
                    continue
                for song in chart_songs:
                    unique_items = _tracked_matches_for_song(
                        song, songs_by_id, songs_by_name, artists_by_name
                    )
                    if unique_items:
                        song_id = str(song.get("id") or "")
                        matches.append({
                            "region": region_name,
                            "country_code": country_code.upper() if country_code != "global" else "global",
                            "rank": song.get("rank"),
                            "song": {
                                "id": song_id,
                                "name": song.get("name"),
                                "artist_name": song.get("artist_name"),
                                "artwork_url": ((song.get("artwork") or {}).get("link")),
                                "link": song.get("link"),
                            },
                            "matched_items": unique_items,
                        })

    matches.sort(key=lambda match: (match["region"].casefold(), match["rank"] or 999))
    return _json_response({
        "matches": matches,
        "chart_mode": DAILY_TOP_100,
        "total_regions": len(eligible_regions) + unresolved_regions,
        "scanned_regions": len(eligible_regions) - len(failed_regions),
        "unavailable_regions": len(failed_regions) + unresolved_regions,
        "failed_regions": failed_regions,
        "scanned_at": datetime.now(timezone.utc).isoformat(),
        "tracked_count": len(tracked_items),
    })


@route("/tracker/public/items", method="GET")
def public_tracker_items():
    try:
        return _json_response({"items": tracker_store.list_shared_items()})
    except Exception:
        logger.exception("Could not load the shared tracker")
        return _json_response({"error": "The shared tracker is temporarily unavailable."}, 503)


@route("/tracker/public/items/<raw_id>/history", method="GET")
def public_tracker_item_history(raw_id):
    item_id = _validated_item_id(raw_id)
    if item_id is None:
        return _json_response({"error": "That shared tracker item does not exist."}, 404)
    raw_limit = request.query.getunicode("limit") or "30"
    if not raw_limit.isdigit():
        return _json_response({"error": "History limit must be a number."}, 400)
    limit = max(1, min(int(raw_limit), 100))
    try:
        return _json_response({"snapshots": tracker_store.shared_history(item_id, limit)})
    except Exception:
        logger.exception("Could not load shared tracker history")
        return _json_response({"error": "Shared history is temporarily unavailable."}, 503)


CHART_MODES = {
    DAILY_TOP_100: ("Daily Top 100", "daily"),
    "city_top_25": ("City Top 25", "city"),
    "top_songs": ("Top Songs", "songs"),
    "top_albums": ("Top Albums", "albums"),
    "top_playlists": ("Top Playlists", "playlists"),
    "top_music_videos": ("Top Music Videos", "music-videos"),
}


def _chart_scan_regions(chart_mode):
    if chart_mode == DAILY_TOP_100:
        return _eligible_chart_regions(charts._top_100_entries())
    if chart_mode == "city_top_25":
        return [(city, "city", obj) for city, obj in charts._city_entries()]
    names_by_code = {}
    for name, storefront in charts._country_codes().items():
        if isinstance(storefront, str) and re.fullmatch(r"[a-z]{2}", storefront):
            if storefront not in names_by_code or len(name) > len(names_by_code[storefront]):
                names_by_code[storefront] = name
    return [("South Korea" if code == "kr" else name.title(), code, {}) for code, name in names_by_code.items()]


def _fetch_shared_chart(region, chart_mode, include_artist_ids=False):
    region_name, country_code, chart_ref = region
    if chart_mode == DAILY_TOP_100:
        return _fetch_region_chart(region)
    elif chart_mode == "city_top_25":
        result = charts.city_top_25(region_name)
        items = result.get("songs") or []
    else:
        fetchers = {
            "top_songs": charts.top_songs,
            "top_albums": charts.top_albums,
            "top_playlists": charts.top_playlists,
            "top_music_videos": charts.top_music_videos,
        }
        limit = 200 if chart_mode == "top_songs" else 100
        result = fetchers[chart_mode](country=country_code, limit=limit)
        field = {"top_songs": "songs", "top_albums": "albums", "top_playlists": "playlists", "top_music_videos": "music_videos"}[chart_mode]
        items = result.get(field) or []

    if include_artist_ids and chart_mode in ("top_songs", "top_music_videos") and items:
        resource_type = "songs" if chart_mode == "top_songs" else "music-videos"
        item_ids = list(dict.fromkeys(str(item.get("id")) for item in items if item.get("id")))
        if item_ids:
            try:
                body = api_get(f"/v1/catalog/{country_code}/{resource_type}", {"ids": ",".join(item_ids)})
                artist_ids_by_item = {
                    str(resource.get("id")): [str(artist.get("id")) for artist in
                        (((resource.get("relationships") or {}).get("artists") or {}).get("data") or [])
                        if artist.get("id")]
                    for resource in body.get("data") or []
                }
                for item in items:
                    item["artist_ids"] = artist_ids_by_item.get(str(item.get("id")), [])
            except Exception:
                logger.exception("Could not resolve artist IDs for %s chart in %s", chart_mode, country_code)
    return region_name, country_code, items


def _matched_chart_items(chart_mode, item, songs_by_id, songs_by_name, artists_by_name, artists_by_id=None):
    if chart_mode in (DAILY_TOP_100, "city_top_25", "top_songs", "top_music_videos"):
        matched = _tracked_matches_for_song(item, songs_by_id, songs_by_name, artists_by_name)
        for artist_id in item.get("artist_ids") or []:
            matched.extend((artists_by_id or {}).get(str(artist_id), []))
        return list({tracked["id"]: tracked for tracked in matched}.values())

    artist_keys = {_chart_match_key(item.get("artist_name"))}
    artist_keys.update(_chart_match_key(name) for name in (item.get("artist_names") or "").split(","))
    matched = []
    for key in artist_keys - {""}:
        matched.extend(artists_by_name.get(key, []))
    for tracked in songs_by_id.values():
        for song in tracked:
            if _chart_match_key(song.get("artist_name")) not in artist_keys:
                continue
            if chart_mode == "top_playlists":
                matched.append(song)
            elif chart_mode == "top_albums" and _chart_match_key((song.get("latest") or {}).get("album_name")) == _chart_match_key(item.get("name")):
                matched.append(song)
    return list({tracked["id"]: tracked for tracked in matched}.values())


def _scan_shared_batch(tracked_items, offset, limit, chart_mode=DAILY_TOP_100):
    regions = _chart_scan_regions(chart_mode)
    if offset > len(regions):
        return None, _json_response({"error": "The requested chart batch is out of range."}, 400)

    batch = regions[offset:offset + limit]
    songs_by_id = {}
    songs_by_name = {}
    artists_by_name = {}
    artists_by_id = {}
    for item in tracked_items:
        if item["kind"] == "song":
            songs_by_id.setdefault(item["catalog_id"], []).append(item)
            songs_by_name.setdefault((_chart_match_key(item["name"]), _chart_match_key(item.get("artist_name"))), []).append(item)
        elif item["kind"] == "artist":
            artists_by_name.setdefault(_chart_match_key(item["name"]), []).append(item)
            artists_by_id.setdefault(str(item["catalog_id"]), []).append(item)

    matches = []
    failed_regions = []
    if batch:
        resolve_artist_ids = bool(artists_by_id) and chart_mode in ("top_songs", "top_music_videos")
        with ThreadPoolExecutor(max_workers=min(5, len(batch))) as executor:
            futures = {executor.submit(_fetch_shared_chart, region, chart_mode, resolve_artist_ids): region for region in batch}
            for future in as_completed(futures):
                fallback_region, fallback_code, _ = futures[future]
                try:
                    region_name, country_code, chart_items = future.result()
                except Exception:
                    logger.exception("Could not load %s chart for %s", CHART_MODES[chart_mode][0], fallback_region)
                    failed_regions.append({"region": fallback_region, "country_code": fallback_code})
                    continue
                for chart_item in chart_items:
                    matched_items = _matched_chart_items(
                        chart_mode, chart_item, songs_by_id, songs_by_name, artists_by_name, artists_by_id
                    )
                    if matched_items:
                        matches.append({
                            "region": region_name,
                            "country_code": country_code.upper() if country_code not in ("global", "city") else country_code,
                            "rank": chart_item.get("rank"),
                            "song": {
                                "id": str(chart_item.get("id") or ""),
                                "name": chart_item.get("name"),
                                "artist_name": chart_item.get("artist_name") or chart_item.get("artist_names") or chart_item.get("curator_name"),
                                "artwork_url": ((chart_item.get("artwork") or {}).get("link")),
                                "link": chart_item.get("link"),
                            },
                            "matched_items": matched_items,
                        })

    matches.sort(key=lambda match: (match["region"].casefold(), match["rank"] or 999))
    next_offset = offset + len(batch)
    return {
        "matches": matches,
        "chart_mode": chart_mode,
        "chart_name": CHART_MODES[chart_mode][0],
        "total_regions": len(regions),
        "scanned_regions": len(batch) - len(failed_regions),
        "failed_regions": failed_regions,
        "next_offset": next_offset,
        "has_more": next_offset < len(regions),
        "scanned_at": datetime.now(timezone.utc).isoformat(),
        "tracked_count": len(tracked_items),
    }, None


@route("/tracker/public/live-filter", method="GET")
def public_tracker_live_filter():
    chart_mode = request.query.getunicode("chart_mode") or DAILY_TOP_100
    if chart_mode not in CHART_MODES:
        return _json_response({"error": "Choose a supported Apple Music chart."}, 400)
    raw_offset = request.query.getunicode("offset") or "0"
    raw_limit = request.query.getunicode("limit") or "10"
    if not raw_offset.isdigit() or not raw_limit.isdigit():
        return _json_response({"error": "Chart batch values must be whole numbers."}, 400)
    offset = int(raw_offset)
    limit = int(raw_limit)
    if limit < 1 or limit > 10 or offset > 10000:
        return _json_response({"error": "Chart batch values are out of range."}, 400)
    try:
        tracked_items = tracker_store.list_shared_items()
        result, error = _scan_shared_batch(tracked_items, offset, limit, chart_mode)
    except Exception:
        logger.exception("Could not prepare shared live chart scan")
        return _json_response({"error": "The shared chart scan is temporarily unavailable."}, 503)
    return error or _json_response(result)
