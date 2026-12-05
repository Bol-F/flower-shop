"""Misconfigured checkout limits are reported at startup instead of failing every order."""

import pytest
from django.core.checks import run_checks

from apps.cart.checks import check_cart_limits
from apps.orders.checks import check_checkout_limits


def _ids(errors):
    return [error.id for error in errors]


def test_default_limits_pass():
    assert check_cart_limits() == []
    assert check_checkout_limits() == []


@pytest.mark.parametrize('value', [0, -1, 'ten', None])
def test_unusable_cart_item_cap_is_an_error(settings, value):
    settings.CART_MAX_ITEM_QUANTITY = value
    assert _ids(check_cart_limits()) == ['cart.E001']


@pytest.mark.parametrize('value', [0, -3, 'three', None])
def test_unusable_open_cash_order_cap_is_an_error(settings, value):
    settings.MAX_OPEN_CASH_ORDERS_PER_CUSTOMER = value
    assert _ids(check_checkout_limits()) == ['orders.E001']


def test_values_from_the_environment_are_accepted(settings):
    settings.CART_MAX_ITEM_QUANTITY = '25'
    settings.MAX_OPEN_CASH_ORDERS_PER_CUSTOMER = 1
    assert check_cart_limits() == []
    assert check_checkout_limits() == []


def test_checks_are_registered_with_django(settings):
    settings.CART_MAX_ITEM_QUANTITY = 0
    settings.MAX_OPEN_CASH_ORDERS_PER_CUSTOMER = 0
    reported = {error.id for error in run_checks()}
    assert {'cart.E001', 'orders.E001'} <= reported
