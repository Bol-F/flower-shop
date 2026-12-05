"""Staff stock changes that never overwrite concurrent checkout reservations.

Checkout and cancellation change ``Product.stock`` under row locks. Staff edits
must not write back a stock value read before those changes, so they either
apply a relative adjustment or prove they saw the current value.
"""

from django.core.exceptions import ValidationError
from django.db import transaction
from django.db.models import F
from django.utils import timezone
from django.utils.translation import gettext_lazy as _

from .models import Product


def locked_stock(product_id) -> int:
    """Lock the product row for the current transaction and return its stock."""
    return Product.objects.select_for_update().values_list('stock', flat=True).get(pk=product_id)


def resulting_stock(current: int, adjustment: int) -> int:
    """Return ``current + adjustment`` or raise ValidationError when it is not storable."""
    new_stock = current + adjustment
    if new_stock < 0:
        raise ValidationError(
            _('Only %(stock)s in stock, so at most %(stock)s can be removed.'),
            code='insufficient_stock',
            params={'stock': current},
        )
    try:
        Product._meta.get_field('stock').run_validators(new_stock)
    except ValidationError:
        raise ValidationError(
            _('The resulting stock of %(stock)s is out of range.'),
            code='invalid_stock',
            params={'stock': new_stock},
        ) from None
    return new_stock


def adjust_stock(product_id, adjustment: int) -> tuple[int, int]:
    """Add ``adjustment`` units (negative removes) and return ``(before, after)``."""
    with transaction.atomic():
        before = locked_stock(product_id)
        after = resulting_stock(before, adjustment)
        if adjustment:
            Product.objects.filter(pk=product_id).update(
                stock=F('stock') + adjustment, updated_at=timezone.now()
            )
    return before, after
