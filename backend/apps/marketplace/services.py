from decimal import ROUND_HALF_UP, Decimal

from django.contrib.auth import get_user_model
from django.db import transaction
from django.db.models import F, Q
from django.utils import timezone
from django.utils.translation import gettext
from rest_framework.exceptions import ValidationError

from apps.cart.limits import max_item_quantity
from apps.cart.serializers import CartSerializer
from apps.cart.services import add_item_to_cart, get_cart_for_response, get_cart_for_update
from apps.orders.models import Order
from apps.products.models import Product

from .models import City, LoyaltyEntry, PromoCode

MONEY_QUANT = Decimal('0.01')


def get_default_city() -> City | None:
    return City.objects.filter(slug='tashkent', is_active=True).first()


def resolve_city(city_slug: str | None, user=None) -> City | None:
    if city_slug:
        city = City.objects.filter(slug=city_slug, is_active=True).first()
        if not city:
            raise ValidationError({'city': gettext('Selected city is not available.')})
        return city

    user_city = getattr(user, 'city', '') if user else ''
    if user_city:
        city = City.objects.filter(name__iexact=user_city, is_active=True).first()
        if city:
            return city

    return get_default_city()


def calculate_promo_discount(promo: PromoCode, subtotal: Decimal) -> Decimal:
    if promo.discount_type == PromoCode.DiscountType.FIXED_AMOUNT:
        discount = promo.discount_value
    else:
        discount = subtotal * promo.discount_value / Decimal(100)

    if promo.max_discount_amount is not None:
        discount = min(discount, promo.max_discount_amount)

    discount = min(discount, subtotal)
    return discount.quantize(MONEY_QUANT, rounding=ROUND_HALF_UP)


def validate_promo_code(
    code: str | None, subtotal: Decimal, user=None
) -> tuple[PromoCode | None, Decimal]:
    """Return the promotion and its discount; each customer may use a code once.

    A cancelled order keeps its counted use, so its customer may spend that same
    use on one new order, even after the code has reached its limit.
    """
    if not code:
        return None, Decimal('0.00')

    normalized = code.strip().upper()
    try:
        promo = PromoCode.objects.get(code=normalized)
    except PromoCode.DoesNotExist:
        raise ValidationError({'promo_code': gettext('Promo code was not found.')})

    now = timezone.now()
    # Legacy rows or direct ORM writes may predate model/admin validation.
    # Never let malformed configuration increase a total or grant >100% off.
    if (
        promo.discount_type not in PromoCode.DiscountType.values
        or promo.discount_value <= 0
        or (
            promo.discount_type == PromoCode.DiscountType.PERCENT
            and promo.discount_value > Decimal(100)
        )
        or promo.min_order_amount < 0
        or (promo.max_discount_amount is not None and promo.max_discount_amount < 0)
        or (promo.valid_until and promo.valid_until <= promo.valid_from)
    ):
        raise ValidationError({'promo_code': gettext('Promo code configuration is invalid.')})
    if not promo.is_active:
        raise ValidationError({'promo_code': gettext('Promo code is not active.')})
    if promo.valid_from and promo.valid_from > now:
        raise ValidationError({'promo_code': gettext('Promo code is not active yet.')})
    if promo.valid_until and promo.valid_until < now:
        raise ValidationError({'promo_code': gettext('Promo code has expired.')})
    own_orders = (
        Order.objects.filter(promo_code=promo, user=user)
        if user is not None and user.is_authenticated
        else Order.objects.none()
    )
    if own_orders.exclude(status=Order.Status.CANCELLED).exists():
        raise ValidationError({'promo_code': gettext('You have already used this promo code.')})
    if (
        promo.usage_limit is not None
        and promo.used_count >= promo.usage_limit
        and not own_orders.exists()
    ):
        raise ValidationError({'promo_code': gettext('Promo code usage limit reached.')})
    if subtotal < promo.min_order_amount:
        raise ValidationError({'promo_code': gettext('Order subtotal is below promo minimum.')})

    return promo, calculate_promo_discount(promo, subtotal)


def mark_promo_used(order: Order) -> None:
    """Count a new order's promotion, unless its customer's cancelled order already did."""
    if order.promo_code_id is None:
        return
    earlier_orders = Order.objects.filter(promo_code=order.promo_code_id, user=order.user_id)
    if earlier_orders.exclude(pk=order.pk).exists():
        return
    updated = (
        PromoCode.objects.filter(pk=order.promo_code_id)
        .filter(Q(usage_limit__isnull=True) | Q(used_count__lt=F('usage_limit')))
        .update(used_count=F('used_count') + 1)
    )
    if not updated:
        raise ValidationError({'promo_code': gettext('Promo code usage limit reached.')})


@transaction.atomic
def award_loyalty_points_if_eligible(order: Order) -> Order:
    # Fulfillment and admin callers may hold stale instances. Lock the durable
    # award marker so retries cannot credit the same delivery twice.
    persisted = Order.objects.select_for_update().get(pk=order.pk)
    order.loyalty_points_earned = persisted.loyalty_points_earned
    order.updated_at = persisted.updated_at
    user_field = Order._meta.get_field('user')
    if user_field.is_cached(order):
        user_field.delete_cached_value(order)
    # Points need both a delivery and a recorded payment. A cash order earns
    # when staff record the cash as paid, never while it is merely unpaid.
    if (
        persisted.status != Order.Status.DELIVERED
        or persisted.payment_status != Order.PaymentStatus.PAID
        or persisted.loyalty_points_earned
        or persisted.total_price <= 0
    ):
        return order

    points = max(int(persisted.total_price), 1)
    LoyaltyEntry.objects.create(order=persisted, kind=LoyaltyEntry.Kind.EARNED, points=points)
    _adjust_loyalty_balance(persisted.user_id, points)
    persisted.loyalty_points_earned = points
    persisted.save(update_fields=['loyalty_points_earned', 'updated_at'])
    order.loyalty_points_earned = points
    order.updated_at = persisted.updated_at
    return order


@transaction.atomic
def reverse_order_loyalty(order: Order) -> None:
    persisted = Order.objects.select_for_update().get(pk=order.pk)
    if not persisted.loyalty_points_earned or (
        persisted.payment_status != Order.PaymentStatus.REFUNDED
        and persisted.status != Order.Status.CANCELLED
    ):
        return
    _, created = LoyaltyEntry.objects.get_or_create(
        order=persisted,
        kind=LoyaltyEntry.Kind.REVERSED,
        defaults={'points': persisted.loyalty_points_earned},
    )
    if created:
        _adjust_loyalty_balance(persisted.user_id, -persisted.loyalty_points_earned)


def _adjust_loyalty_balance(user_id: int, points: int) -> None:
    user = get_user_model().objects.select_for_update().get(pk=user_id)
    net = user.loyalty_points - user.loyalty_points_debt + points
    user.loyalty_points = max(net, 0)
    user.loyalty_points_debt = max(-net, 0)
    user.save(update_fields=('loyalty_points', 'loyalty_points_debt'))


@transaction.atomic
def repeat_order_to_cart(order: Order, user) -> dict:
    if order.user_id != user.id and not user.is_staff:
        raise ValidationError(gettext('You cannot repeat this order.'))

    cart = get_cart_for_update(user)
    quantities = dict(cart.items.values_list('product_id', 'quantity'))
    items = list(order.items.all())
    product_ids = {item.product_id for item in items if item.product_id}
    # Same lock as checkout: serializes stock reads without blocking cart inserts.
    products = (
        Product.objects.select_for_update(no_key=True)
        .filter(pk__in=product_ids)
        .order_by('pk')
        .in_bulk()
    )
    available_ids = set(
        Product.objects.storefront().filter(pk__in=product_ids).values_list('pk', flat=True)
    )
    line_limit = max_item_quantity()
    added = []
    adjusted = []
    skipped = []
    for item in items:
        product = products.get(item.product_id)
        # A cart line may hold neither more than the stock nor more than the
        # per-line cap, so clamp to both instead of letting the cart reject it.
        remaining = (
            max(min(product.stock, line_limit) - quantities.get(product.pk, 0), 0) if product else 0
        )
        if not product or product.pk not in available_ids or not remaining:
            skipped.append(item.product_name)
            continue
        quantity = min(item.quantity, remaining)
        add_item_to_cart(user, product.id, quantity)
        quantities[product.pk] = quantities.get(product.pk, 0) + quantity
        added.append({'product': product.name, 'quantity': quantity})
        if quantity < item.quantity:
            adjusted.append(product.name)

    return {
        'cart': CartSerializer(get_cart_for_response(user)).data,
        'added': added,
        'adjusted': adjusted,
        'skipped': skipped,
    }
