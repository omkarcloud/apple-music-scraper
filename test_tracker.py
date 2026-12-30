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
