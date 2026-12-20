"""Promo admin saves never write back a stale redemption count."""

from decimal import Decimal
from unittest import mock

import pytest
from django.urls import reverse

from apps.marketplace.admin import PromoCodeAdmin
from apps.marketplace.models import PromoCode
from apps.marketplace.services import mark_promo_used
from apps.orders.models import Order
from apps.users.models import User


@pytest.fixture
def staff_client(client, db):
    admin_user = User.objects.create_superuser(
        'promo-admin', 'promo-admin@example.test', 'unused-password'
    )
    client.force_login(admin_user)
    return client


@pytest.fixture
def promo(db):
    return PromoCode.objects.create(
        code='SPRING10',
        discount_type=PromoCode.DiscountType.PERCENT,
        discount_value=Decimal('10.00'),
        used_count=3,
    )


def checkout_redeems_meanwhile():
    """A checkout redeems the code after the admin read the row, before it saves."""
    original = PromoCodeAdmin.save_model

    def save_model(self, request, obj, form, change):
        customer = User.objects.create_user('promo-buyer', 'promo-buyer@example.test')
        order = Order.objects.create(user=customer, total_price='10.00', promo_code=obj)
        mark_promo_used(order)
        return original(self, request, obj, form, change)

    return mock.patch.object(PromoCodeAdmin, 'save_model', save_model)


def test_change_form_save_keeps_concurrent_redemptions(staff_client, promo):
    with checkout_redeems_meanwhile():
        response = staff_client.post(
            reverse('admin:marketplace_promocode_change', args=[promo.pk]),
            {
                'code': 'spring10',
                'discount_type': PromoCode.DiscountType.PERCENT,
                'discount_value': '15.00',
                'min_order_amount': '0.00',
                'max_discount_amount': '',
                'is_active': 'on',
                'valid_from_0': promo.valid_from.strftime('%Y-%m-%d'),
                'valid_from_1': promo.valid_from.strftime('%H:%M:%S'),
                'valid_until_0': '',
                'valid_until_1': '',
                'usage_limit': '',
                '_save': 'Save',
            },
        )

    assert response.status_code == 302
    promo.refresh_from_db()
    assert promo.discount_value == Decimal('15.00')
    assert promo.code == 'SPRING10'
    assert promo.used_count == 4


def test_changelist_toggle_keeps_concurrent_redemptions(staff_client, promo):
    with checkout_redeems_meanwhile():
        response = staff_client.post(
            reverse('admin:marketplace_promocode_changelist'),
            {
                'form-TOTAL_FORMS': '1',
                'form-INITIAL_FORMS': '1',
                'form-MIN_NUM_FORMS': '0',
                'form-MAX_NUM_FORMS': '1000',
                'form-0-id': str(promo.pk),
                # is_active unchecked: staff switch the code off from the list.
                '_save': 'Save',
            },
        )

    assert response.status_code == 302
    promo.refresh_from_db()
    assert promo.is_active is False
    assert promo.used_count == 4


def test_new_promo_is_still_created_from_the_add_form(staff_client):
    response = staff_client.post(
        reverse('admin:marketplace_promocode_add'),
        {
            'code': 'new5',
            'discount_type': PromoCode.DiscountType.FIXED_AMOUNT,
            'discount_value': '5.00',
            'min_order_amount': '0.00',
            'max_discount_amount': '',
            'is_active': 'on',
            'valid_from_0': '2026-01-01',
            'valid_from_1': '00:00:00',
            'valid_until_0': '',
            'valid_until_1': '',
            'usage_limit': '',
            '_save': 'Save',
        },
    )

    assert response.status_code == 302
    assert PromoCode.objects.get(code='NEW5').used_count == 0
