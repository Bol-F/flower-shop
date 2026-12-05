"""The shop's business calendar: Asia/Tashkent days, whatever the server TIME_ZONE says.

``TIME_ZONE`` stays UTC for storage and logs. Every "today", calendar date or
day boundary that staff or customers see, or that a business rule compares with
a delivery date, comes from these helpers, so a moment between 00:00 and 05:00
in Tashkent never lands on the previous (UTC) day.
"""

from contextlib import contextmanager
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from django.utils import timezone

BUSINESS_TIME_ZONE = ZoneInfo('Asia/Tashkent')


def business_now(now: datetime | None = None) -> datetime:
    """``now`` (default: the current moment) as an aware Tashkent datetime."""
    return timezone.localtime(now or timezone.now(), BUSINESS_TIME_ZONE)


def business_today(now: datetime | None = None) -> date:
    """The Tashkent calendar date of ``now`` (default: the current moment)."""
    return business_now(now).date()


def business_day_start(day: date) -> datetime:
    """The aware moment a Tashkent calendar day begins."""
    return datetime.combine(day, time.min, tzinfo=BUSINESS_TIME_ZONE)


def business_day_bounds(day: date) -> tuple[datetime, datetime]:
    """``[start, end)`` of a Tashkent calendar day, for range filters on timestamps.

    Prefer this to ``__date`` lookups, which use the server's TIME_ZONE (UTC).
    """
    return business_day_start(day), business_day_start(day + timedelta(days=1))


@contextmanager
def business_time_zone():
    """Make Tashkent the current time zone, for code that relies on it implicitly.

    Django admin date filters ("Today"), the date hierarchy and datetime display
    all use the current time zone.
    """
    with timezone.override(BUSINESS_TIME_ZONE):
        yield


class BusinessTimeZoneAdminMixin:
    """Show a ModelAdmin's dates and times on the business calendar (Asia/Tashkent).

    Admin date filters ("Today", "Past 7 days"), the date hierarchy and
    datetime display follow the current time zone, which is TIME_ZONE (UTC)
    unless overridden: the first five hours of every Tashkent day would land on
    the previous date. The response is rendered inside the override because the
    date hierarchy runs its queries while the template renders. List it before
    ``admin.ModelAdmin`` in the bases.
    """

    def changelist_view(self, request, extra_context=None):
        with business_time_zone():
            return _rendered(super().changelist_view(request, extra_context))

    def changeform_view(self, request, object_id=None, form_url='', extra_context=None):
        with business_time_zone():
            return _rendered(super().changeform_view(request, object_id, form_url, extra_context))


def _rendered(response):
    if callable(getattr(response, 'render', None)) and not response.is_rendered:
        response.render()
    return response
