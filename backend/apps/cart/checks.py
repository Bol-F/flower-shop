"""Startup validation for the cart's configurable limits."""

from django.core.checks import Error

from .limits import max_item_quantity


def positive_limit_errors(setting_name: str, read_limit, check_id: str) -> list[Error]:
    """Report a limit setting that is not a whole number of at least 1.

    ``read_limit`` is the accessor the request path uses, so the check accepts
    exactly the values the shop would run with.
    """
    try:
        limit = read_limit()
    except (TypeError, ValueError):
        limit = None
    if limit is not None and limit >= 1:
        return []
    return [
        Error(
            f'{setting_name} must be a whole number of at least 1.',
            hint=f'Set {setting_name} to a positive integer, or unset it to use the default.',
            id=check_id,
        )
    ]


def check_cart_limits(app_configs=None, **kwargs) -> list[Error]:
    # A cap below 1 would reject every add-to-cart and every checkout.
    return positive_limit_errors('CART_MAX_ITEM_QUANTITY', max_item_quantity, 'cart.E001')
