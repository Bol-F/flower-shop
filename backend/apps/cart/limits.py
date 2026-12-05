"""Per-line quantity policy shared by the cart API, the cart admin and checkout.

Checkout reserves stock for every payment method, and cash-on-delivery orders
are never expired automatically, so a single cart line must not be able to take
a bouquet's whole inventory off sale.
"""

from django.conf import settings
from django.utils.translation import gettext

DEFAULT_MAX_ITEM_QUANTITY = 10


def max_item_quantity() -> int:
    """Configured per-line cap (CART_MAX_ITEM_QUANTITY); validated by system check cart.E001."""
    return int(getattr(settings, 'CART_MAX_ITEM_QUANTITY', DEFAULT_MAX_ITEM_QUANTITY))


def exceeds_item_quantity_limit(quantity: int) -> bool:
    return quantity > max_item_quantity()


def item_quantity_limit_message(product_name: str = '') -> str:
    limit = max_item_quantity()
    if product_name:
        return gettext('You can order at most %(limit)s of "%(product)s" at a time.') % {
            'limit': limit,
            'product': product_name,
        }
    return gettext('You can order at most %(limit)s of one item at a time.') % {'limit': limit}
