import tracker_routes
from tracker_routes import _chart_match_key, _tracked_matches_for_song
from tracker_store import _diff_payload


def test_first_snapshot_is_marked_as_baseline():
    assert _diff_payload("song", None, {"name": "Example"}) == {
        "baseline": True,
        "fields": [],
        "top_songs": None,
    }


def test_song_snapshot_reports_catalog_field_changes():
    previous = {"name": "Old title", "release_date": "2020-01-01", "genres": ["Pop"]}
    current = {"name": "New title", "release_date": "2020-01-01", "genres": ["Pop"]}

    changes = _diff_payload("song", previous, current)

    assert changes["baseline"] is False
    assert changes["fields"] == [
        {"field": "name", "before": "Old title", "after": "New title"}
    ]
    assert changes["top_songs"] is None


def test_live_filter_matches_songs_across_storefront_ids_and_tracked_artists():
    song_item = {
        "id": "saved-song",
        "kind": "song",
        "catalog_id": "storefront-specific-id",
        "name": "Crazy in Love",
        "artist_name": "Beyoncé",
    }
    artist_item = {
        "id": "saved-artist",
        "kind": "artist",
        "catalog_id": "artist-id",
        "name": "Beyoncé",
    }
    songs_by_id = {song_item["catalog_id"]: [song_item]}
    songs_by_name = {
        (_chart_match_key(song_item["name"]), _chart_match_key(song_item["artist_name"])): [song_item]
    }
    artists_by_name = {_chart_match_key(artist_item["name"]): [artist_item]}

    matches = _tracked_matches_for_song(
        {"id": "another-storefront-id", "name": "Crazy in Love", "artist_name": "Beyonce"},
        songs_by_id,
        songs_by_name,
        artists_by_name,
    )

    assert {item["id"] for item in matches} == {"saved-song", "saved-artist"}


def test_chart_artist_id_matches_localized_artist_name(monkeypatch):
    artist = {"id": "saved-artist", "kind": "artist", "catalog_id": "1734551937", "name": "ILLIT"}
    chart_song = {"id": "6818511627", "name": "체포하겠어", "artist_name": "아일릿", "rank": 2}
    chart_limits = []
    monkeypatch.setattr(
        tracker_routes.charts,
        "top_songs",
        lambda country, limit: chart_limits.append(limit) or {"songs": [chart_song]},
    )
    monkeypatch.setattr(
        tracker_routes,
        "api_get",
        lambda path, params: {
            "data": [{
                "id": "6818511627",
                "relationships": {"artists": {"data": [{"id": "1734551937"}]}},
            }]
        },
    )

    region, code, items = tracker_routes._fetch_shared_chart(
        ("South Korea", "kr", {}), "top_songs", include_artist_ids=True
    )
    matches = tracker_routes._matched_chart_items(
        "top_songs", items[0], {}, {}, {}, {"1734551937": [artist]}
    )

    assert (region, code) == ("South Korea", "kr")
    assert chart_limits == [200]
    assert items[0]["artist_ids"] == ["1734551937"]
    assert matches == [artist]
    assert tracker_routes._chart_match_key("아일릿") == "아일릿"
    monkeypatch.setattr(tracker_routes.charts, "_country_codes", lambda: {"korea republic of": "kr"})
    assert ("South Korea", "kr") in [
        (name, code) for name, code, _ in tracker_routes._chart_scan_regions("top_songs")
    ]


def test_artist_snapshot_reports_new_and_reordered_top_songs():
    previous = {
        "name": "Example Artist",
        "top_songs": [
            {"id": "1", "name": "First"},
            {"id": "2", "name": "Second"},
        ],
    }
    current = {
        "name": "Example Artist",
        "top_songs": [
            {"id": "2", "name": "Second"},
            {"id": "1", "name": "First"},
            {"id": "3", "name": "New song"},
        ],
    }

    changes = _diff_payload("artist", previous, current)

    assert changes["fields"] == []
    assert changes["top_songs"]["added"] == ["New song"]
    assert changes["top_songs"]["removed"] == []
    assert changes["top_songs"]["reordered"] == [
        {"name": "Second", "from": 2, "to": 1},
        {"name": "First", "from": 1, "to": 2},
    ]


def test_daily_top_100_fetches_chart_for_storefront(monkeypatch):
    calls = []
    expected_songs = [{"id": "song-id", "rank": 1}]

    def fake_daily_top_100(country_code):
        calls.append(country_code)
        return {"songs": expected_songs}

    monkeypatch.setattr(tracker_routes.charts, "daily_top_100", fake_daily_top_100)
    region = ("United States", "us", {})

    result = tracker_routes._fetch_region_chart(region)

    assert result == ("United States", "us", expected_songs)
    assert calls == ["us"]


def test_shared_live_filter_batch_returns_matched_items_as_a_list(monkeypatch):
    item = {
        "id": "shared-song",
        "kind": "song",
        "catalog_id": "song-id",
        "name": "Example Song",
        "artist_name": "Example Artist",
    }
    regions = [("Global", "global", {}), ("United States", "us", {})]
    monkeypatch.setattr(tracker_routes.charts, "_top_100_entries", lambda: regions)
    monkeypatch.setattr(
        tracker_routes,
        "_fetch_region_chart",
        lambda region: (region[0], region[1], [{"id": "song-id", "name": "Example Song", "artist_name": "Example Artist", "rank": 1}]),
    )

    result, error = tracker_routes._scan_shared_batch([item], 0, 10)

    assert error is None
    assert result["matches"][0]["matched_items"] == [item]
    assert result["chart_mode"] == tracker_routes.DAILY_TOP_100
    assert result["total_regions"] == 2


def test_chart_mode_uses_catalog_top_chart_and_matches_tracked_artist(monkeypatch):
    artist = {"id": "saved-artist", "kind": "artist", "name": "Example Artist"}
    album = {
        "id": "album-id",
        "name": "Example Album",
        "artist_name": "Example Artist",
        "rank": 4,
    }
    chart_limits = []
    monkeypatch.setattr(
        tracker_routes.charts,
        "top_albums",
        lambda country, limit: chart_limits.append(limit) or {"albums": [album]},
    )

    region, code, items = tracker_routes._fetch_shared_chart(
        ("United States", "us", {}), "top_albums"
    )
    matches = tracker_routes._matched_chart_items(
        "top_albums", items[0], {}, {}, {"example artist": [artist]}
    )

    assert (region, code, items) == ("United States", "us", [album])
    assert chart_limits == [100]
    assert matches == [artist]


def test_city_top_25_scan_uses_city_chart_list(monkeypatch):
    cities = [("New York City", {"id": "new-york"}), ("Tokyo", {"id": "tokyo"})]
    monkeypatch.setattr(tracker_routes.charts, "_city_entries", lambda: cities)

    regions = tracker_routes._chart_scan_regions("city_top_25")

    assert [(region, code) for region, code, _ in regions] == [
        ("New York City", "city"),
        ("Tokyo", "city"),
    ]
