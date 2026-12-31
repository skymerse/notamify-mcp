import pytest

import notamify_server


def test_calls_the_production_api_by_default(monkeypatch: pytest.MonkeyPatch) -> None:
    """A unit test, because the end-to-end tests always point the server at a local one."""
    monkeypatch.delenv("NOTAMIFY_BASE_URL", raising=False)

    config = notamify_server.NotamifyConfig(api_key="test-secret")

    assert config.base_url == "https://api.notamify.com/api/v2"
