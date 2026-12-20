"""Staff rescheduling follows checkout's Asia/Tashkent date and delivery-window rules."""

from datetime import date, datetime
from datetime import timezone as dt_timezone
from decimal import Decimal

import pytest
from django.contrib import admin
from django.contrib.admin.models import LogEntry
from django.contrib.messages import get_messages
from django.test import RequestFactory
from django.urls import reverse
from django.utils import timezone, translation

from apps.orders.models import Order
from apps.orders.tasks import release_expired_reservations
from apps.users.models import User

# 20:30 UTC on 5 Dec is 01:30 on 6 Dec in Tashkent (UTC+5).
TASHKENT_AFTER_MIDNIGHT = datetime(2026, 12, 5, 20, 30, tzinfo=dt_timezone.utc)
# 13:00 UTC on 6 Dec is 18:00 in Tashkent: only the evening window is still open.
TASHKENT_EVENING = datetime(2026, 12, 6, 13, 0, tzinfo=dt_timezone.utc)


@pytest.fixture
def manager(db):
    return User.objects.create_superuser(
        username='reschedule-manager',
        email='reschedule-manager@example.test',
        password='unused-password',
    )


@pytest.fixture
def freeze(monkeypatch):
    def apply(moment):
        monkeypatch.setattr(timezone, 'now', lambda: moment)

    return apply


def make_order(manager, **kwargs):
    customer = User.objects.create_user(
        username=f'reschedule-customer-{Order.objects.count()}',
        email=f'reschedule-customer-{Order.objects.count()}@example.test',
        password='unused-password',
    )
    return Order.objects.create(
        user=customer,
        total_price=Decimal('25.00'),
        shipping_address='Flower Street',
        phone='+998901234567',
        **kwargs,
    )


def bound_form(manager, order, **changes):
    request = RequestFactory().post('/admin/orders/order/')
    request.user = manager
    data = {
        'shipping_address': order.shipping_address,
        'phone': order.phone,
        'delivery_address': order.delivery_address,
        'delivery_date': order.delivery_date.isoformat() if order.delivery_date else '',
        'delivery_time_slot': order.delivery_time_slot,
        'delivery_lat': '',
        'delivery_lng': '',
        'notes': order.notes,
        'recipient_name': order.recipient_name,
        'recipient_phone': order.recipient_phone,
        'gift_note': order.gift_note,
        **changes,
    }
    form_type = admin.site._registry[Order].get_form(request, obj=order)
    return form_type(data=data, instance=order)


def opened_form_data(page, **changes):
    """What the browser submits from this rendered change page."""
    form = page.context['adminform'].form
    data = {
        field.html_name: field.field.widget.format_value(field.value()) or ''
        for field in form
        if field.name != 'call_recipient_before_delivery'
    }
    for inline in page.context['inline_admin_formsets']:
        for field in inline.formset.management_form:
            data[field.html_name] = field.value()
    return {**data, '_save': 'Save', **changes}


@pytest.mark.django_db
class TestAdminReschedule:
    def test_rejects_previous_tashkent_day_while_utc_date_still_matches(self, manager, freeze):
        freeze(TASHKENT_AFTER_MIDNIGHT)
        order = make_order(
            manager,
            delivery_date=date(2026, 12, 8),
            delivery_time_slot=Order.DeliveryTimeSlot.MORNING,
        )

        form = bound_form(manager, order, delivery_date='2026-12-05')

        assert not form.is_valid()
        assert 'delivery_date' in form.errors

    def test_rejects_window_that_already_ended_today(self, manager, freeze):
        freeze(TASHKENT_EVENING)
        order = make_order(
            manager,
            delivery_date=date(2026, 12, 8),
            delivery_time_slot=Order.DeliveryTimeSlot.MORNING,
        )

        ended = bound_form(manager, order, delivery_date='2026-12-06')
        still_open = bound_form(
            manager,
            order,
            delivery_date='2026-12-06',
            delivery_time_slot=Order.DeliveryTimeSlot.EVENING,
        )

        assert not ended.is_valid()
        assert set(ended.errors) == {'delivery_time_slot'}
        assert still_open.is_valid(), still_open.errors

    def test_staff_may_book_past_checkouts_preparation_time_and_latest_date(self, manager, freeze):
        # 20:00 in Tashkent: one hour of the evening window is left.
        freeze(datetime(2026, 12, 6, 15, 0, tzinfo=dt_timezone.utc))
        order = make_order(
            manager,
            delivery_date=date(2026, 12, 8),
            delivery_time_slot=Order.DeliveryTimeSlot.EVENING,
        )

        for delivery_date in ('2026-12-06', '2027-06-01'):
            form = bound_form(manager, order, delivery_date=delivery_date)
            assert form.is_valid(), form.errors

    def test_changing_only_the_window_of_an_overdue_order_asks_for_a_new_date(
        self, manager, freeze
    ):
        freeze(TASHKENT_EVENING)
        order = make_order(
            manager,
            delivery_date=date(2026, 12, 5),
            delivery_time_slot=Order.DeliveryTimeSlot.MORNING,
        )

        form = bound_form(manager, order, delivery_time_slot=Order.DeliveryTimeSlot.EVENING)

        assert not form.is_valid()
        assert set(form.errors) == {'delivery_time_slot'}

    def test_unrelated_edit_to_an_overdue_order_still_saves(self, manager, freeze):
        freeze(TASHKENT_EVENING)
        order = make_order(
            manager,
            delivery_date=date(2026, 12, 6),
            delivery_time_slot=Order.DeliveryTimeSlot.MORNING,
        )

        form = bound_form(manager, order, phone='+998907654321', notes='Call the concierge')

        assert form.is_valid(), form.errors

    def test_change_view_rejects_ended_window(self, manager, freeze, client):
        freeze(TASHKENT_EVENING)
        order = make_order(
            manager,
            delivery_date=date(2026, 12, 8),
            delivery_time_slot=Order.DeliveryTimeSlot.MIDDAY,
        )
        client.force_login(manager)
        url = reverse('admin:orders_order_change', args=[order.pk])
        data = opened_form_data(
            client.get(url),
            delivery_date='2026-12-06',
            delivery_time_slot=Order.DeliveryTimeSlot.MORNING,
        )

        response = client.post(url, data)

        assert response.status_code == 200
        assert 'delivery_time_slot' in response.context['adminform'].form.errors
        order.refresh_from_db()
        assert order.delivery_date == date(2026, 12, 8)
        assert order.delivery_time_slot == Order.DeliveryTimeSlot.MIDDAY

    def test_overdue_filter_uses_the_tashkent_calendar(self, manager, freeze, client):
        freeze(TASHKENT_AFTER_MIDNIGHT)
        overdue = make_order(manager, delivery_date=date(2026, 12, 5))
        today = make_order(manager, delivery_date=date(2026, 12, 6))
        client.force_login(manager)

        response = client.get(reverse('admin:orders_order_changelist'), {'attention': 'overdue'})

        listed = {order.pk for order in response.context['cl'].result_list}
        assert overdue.pk in listed
        assert today.pk not in listed


CLOSED_ORDER_ERROR = {
    'en': (
        'Nothing was saved. This order is now marked "Cancelled", so its delivery and recipient '
        'details can no longer be changed. You can still edit its notes.'
    ),
    'ru': (
        'Ничего не сохранено. Текущий статус заказа — «Отменён», поэтому данные доставки и '
        'получателя больше нельзя изменить. Примечания по-прежнему можно редактировать.'
    ),
    'uz': (
        'Hech narsa saqlanmadi. Buyurtmaning hozirgi holati — «Bekor qilingan», shuning uchun '
        'yetkazib berish va qabul qiluvchi ma’lumotlarini endi o‘zgartirib bo‘lmaydi. '
        'Izohlarni esa tahrirlash mumkin.'
    ),
}


@pytest.mark.django_db
class TestOrderClosedWhileItsFormIsOpen:
    """Delivery details sent for an order that closed meanwhile must not vanish silently."""

    @pytest.fixture
    def order(self, manager, freeze, client):
        """An overdue unpaid online order, which the reservation sweep will cancel."""
        freeze(TASHKENT_EVENING)
        client.force_login(manager)
        return make_order(
            manager,
            payment_method=Order.PaymentMethod.CARD,
            payment_status=Order.PaymentStatus.PENDING,
            delivery_date=date(2026, 12, 5),
            delivery_time_slot=Order.DeliveryTimeSlot.EVENING,
            notes='Ring twice',
        )

    @staticmethod
    def assert_nothing_saved(order, response, *, status):
        assert [str(message) for message in get_messages(response.wsgi_request)] == []
        assert response.status_code == 200
        assert not LogEntry.objects.exists()
        order.refresh_from_db()
        assert order.status == status
        assert order.delivery_date == date(2026, 12, 5)
        assert order.delivery_time_slot == Order.DeliveryTimeSlot.EVENING
        assert order.shipping_address == 'Flower Street'
        assert order.notes == 'Ring twice'

    @pytest.mark.parametrize('language', ['en', 'ru', 'uz'])
    def test_reschedule_after_the_sweep_cancelled_the_order_is_refused(
        self, order, client, language
    ):
        with translation.override(language):
            url = reverse('admin:orders_order_change', args=[order.pk])
        data = opened_form_data(
            client.get(url), delivery_date='2026-12-08', notes='Moved to Tuesday'
        )
        assert release_expired_reservations() == 1

        response = client.post(url, data)

        self.assert_nothing_saved(order, response, status=Order.Status.CANCELLED)
        form = response.context['adminform'].form
        assert form.non_field_errors() == [CLOSED_ORDER_ERROR[language]]
        # The page now shows the saved schedule, and keeps the note staff typed.
        assert 'delivery_date' not in form.fields
        assert form['notes'].value() == 'Moved to Tuesday'

    def test_any_delivery_detail_of_a_delivered_order_is_refused(self, order, client):
        url = reverse('admin:orders_order_change', args=[order.pk])
        data = opened_form_data(client.get(url), shipping_address='New Street')
        Order.objects.filter(pk=order.pk).update(status=Order.Status.DELIVERED)

        response = client.post(url, data)

        self.assert_nothing_saved(order, response, status=Order.Status.DELIVERED)
        (error,) = response.context['adminform'].form.non_field_errors()
        assert 'Nothing was saved. This order is now marked "Delivered"' in error

    def test_notes_still_save_from_the_page_that_shows_the_error(self, order, client):
        url = reverse('admin:orders_order_change', args=[order.pk])
        data = opened_form_data(client.get(url), delivery_date='2026-12-08', notes='Call back')
        assert release_expired_reservations() == 1
        refused = client.post(url, data)

        response = client.post(url, opened_form_data(refused))

        assert response.status_code == 302
        order.refresh_from_db()
        assert order.notes == 'Call back'
        assert order.status == Order.Status.CANCELLED
        assert order.delivery_date == date(2026, 12, 5)
