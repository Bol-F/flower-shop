"""Existing delivery windows evaluated on the shop's business calendar (Asia/Tashkent)."""

from datetime import datetime, time, timedelta

from django.db.models import Q

from .business_day import BUSINESS_TIME_ZONE, business_now, business_today
from .models import Order

# The storefront offers the same choices: keep frontend/lib/delivery-slots.ts in step.
# Time to make and deliver a bouquet, counted back from the end of its window.
CHECKOUT_LEAD_TIME = timedelta(hours=2)
CHECKOUT_MAX_DAYS_AHEAD = 60


def latest_delivery_date(*, now=None):
    return business_today(now) + timedelta(days=CHECKOUT_MAX_DAYS_AHEAD)


def available_delivery_slots(delivery_date, *, now=None, lead_time=CHECKOUT_LEAD_TIME):
    """Windows of ``delivery_date`` that end more than ``lead_time`` from now."""
    current = business_now(now)
    if delivery_date < business_today(current):
        return []
    slots = []
    for slot, _label in Order.DeliveryTimeSlot.choices:
        window_end = datetime.combine(
            delivery_date,
            time.fromisoformat(slot.split('-')[1]),
            tzinfo=BUSINESS_TIME_ZONE,
        )
        if window_end > current + lead_time:
            slots.append(slot)
    return slots


def delivery_window_ended(order, *, now=None):
    """Whether the window of ``order`` is over, so it can no longer be paid online.

    No lead time: staff may move an order to a shorter window than checkout
    allows. An order without a date or a window has nothing to miss.
    """
    if not order.delivery_date or not order.delivery_time_slot:
        return False
    return order.delivery_time_slot not in available_delivery_slots(
        order.delivery_date, now=now, lead_time=timedelta(0)
    )


def delivery_window_ended_q(*, now=None):
    """The rule of :func:`delivery_window_ended` as an ``Order`` filter."""
    current = business_now(now)
    today = business_today(current)
    open_slots = available_delivery_slots(today, now=current, lead_time=timedelta(0))
    return ~Q(delivery_time_slot='') & (
        Q(delivery_date__lt=today)
        | (Q(delivery_date=today) & ~Q(delivery_time_slot__in=open_slots))
    )


def default_delivery_selection(*, now=None):
    current = business_now(now)
    date = business_today(current)
    slots = available_delivery_slots(date, now=current)
    if not slots:
        date += timedelta(days=1)
        slots = available_delivery_slots(date, now=current)
    slot = Order.DeliveryTimeSlot.MIDDAY if Order.DeliveryTimeSlot.MIDDAY in slots else slots[0]
    return date, slot
