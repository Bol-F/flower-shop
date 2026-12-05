"""Project-wide pytest fixtures."""

import pytest
from django.conf import settings
from django.utils import translation


@pytest.fixture(autouse=True)
def _default_language():
    """Run every test in the default language and restore it afterwards.

    API requests activate the language the client asks for (Accept-Language),
    and the test client runs them in the test thread, so a Russian or Uzbek
    request must not leak its language into the tests that follow.
    """
    with translation.override(settings.LANGUAGE_CODE):
        yield
