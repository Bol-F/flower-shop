"""Startup validation for checkout's configurable limits."""

from django.core.checks import Error

from apps.cart.checks import positive_limit_errors


def check_checkout_limits(app_configs=None, **kwargs) -> list[Error]:
    # Imported lazily: services imports models, which must not load at app import.
    from .services import max_open_cash_orders_per_customer

    # A cap below 1 would refuse every cash-on-delivery checkout.
    return positive_limit_errors(
        'MAX_OPEN_CASH_ORDERS_PER_CUSTOMER', max_open_cash_orders_per_customer, 'orders.E001'
    )
