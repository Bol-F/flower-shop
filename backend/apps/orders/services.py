from decimal import Decimal

from django.conf import settings
from django.db import transaction
from django.utils.translation import gettext, gettext_lazy
from rest_framework.exceptions import APIException, ValidationError

from apps.cart.limits import exceeds_item_quantity_limit, item_quantity_limit_message
from apps.cart.services import get_cart_for_update
from apps.marketplace.services import (
    mark_promo_used,
    resolve_city,
    validate_promo_code,
)
from apps.products.models import Product

from .models import DeliveryZone, Order, OrderEvent, OrderItem
from .notification_services import notify_order_created_on_commit
from .payments import (
    initial_payment_provider,
    initial_payment_reference,
    initial_payment_status,
    initialize_payment,
    validate_payment_method,
)
from .pricing import calculate_delivery_fee

DEFAULT_MAX_OPEN_CASH_ORDERS_PER_CUSTOMER = 3


def max_open_cash_orders_per_customer() -> int:
    """Configured cap on a customer's open unpaid cash orders (system check orders.E001)."""
    return int(
        getattr(
            settings,
            'MAX_OPEN_CASH_ORDERS_PER_CUSTOMER',
            DEFAULT_MAX_OPEN_CASH_ORDERS_PER_CUSTOMER,
        )
    )


class CheckoutQuoteChanged(APIException):
    status_code = 409
    default_detail = {
        'checkout_quote': gettext_lazy(
            'Your cart or price changed. Review the updated cart before ordering.'
        )
    }


@transaction.atomic
def create_order_from_cart(
    user,
    shipping_address: str,
    phone: str,
    delivery_address: str,
    delivery_date,
    delivery_time_slot: str,
    recipient_name: str,
    recipient_phone: str,
    payment_method: str = Order.PaymentMethod.CASH,
    delivery_zone=None,
    delivery_lat=None,
    delivery_lng=None,
    city_slug: str = '',
    promo_code: str = '',
    gift_note: str = '',
    call_recipient_before_delivery: bool = False,
    notes: str = '',
    *,
    locked_cart=None,
    checkout_id=None,
    checkout_fingerprint: str = '',
    checkout_quote=None,
) -> Order:
    cart = locked_cart if locked_cart is not None else get_cart_for_update(user)
    cart_items = list(cart.items.select_related('product').all())

    if not cart_items:
        raise ValidationError(gettext('Your cart is empty.'))

    product_ids = [item.product_id for item in cart_items]
    # NO KEY UPDATE still serializes stock changes between checkouts, but it
    # does not conflict with the KEY SHARE lock that other customers' cart-item
    # inserts take on the product through their foreign key.
    products = (
        Product.objects.storefront()
        .select_related('vendor')
        .select_for_update(no_key=True, of=('self',))
        .order_by('pk')
        .in_bulk(product_ids)
    )

    for item in cart_items:
        product = products.get(item.product_id)
        if not product or not product.is_available:
            raise ValidationError(
                gettext('"%(product)s" is no longer available.') % {'product': item.product.name}
            )
        if product.price <= 0:
            raise ValidationError(
                gettext('"%(product)s" has invalid pricing and cannot be ordered.')
                % {'product': product.name}
            )
        if item.quantity <= 0:
            raise ValidationError(
                {'quantity': gettext('Every cart item must have a positive quantity.')}
            )
        if item.quantity > product.stock:
            raise ValidationError(
                gettext('Only %(stock)s item(s) available for "%(product)s".')
                % {'stock': product.stock, 'product': product.name}
            )
        if exceeds_item_quantity_limit(item.quantity):
            raise ValidationError({'quantity': [item_quantity_limit_message(product.name)]})

    # Use the locked rows as the single price/stock snapshot.  The cart rows
    # were loaded before the locks were acquired and may contain stale product
    # values if staff edited a product while checkout was starting.
    subtotal = sum(products[item.product_id].price * item.quantity for item in cart_items)
    city = resolve_city(city_slug, user)
    if delivery_zone is not None:
        # Serializer instances can be stale; re-read the current zone for
        # eligibility, fee and confirmation. It is deliberately not locked: every
        # checkout in a zone shares this row, and the new order's foreign key
        # already stops a concurrent delete of the zone.
        delivery_zone = (
            DeliveryZone.objects.select_related('city')
            .filter(pk=delivery_zone.pk, is_active=True)
            .first()
        )
        if delivery_zone is None or (delivery_zone.city_id and not delivery_zone.city.is_active):
            raise ValidationError(
                {'delivery_zone_id': gettext('Selected delivery zone is not available.')}
            )
    if delivery_zone and delivery_zone.city_id and city and delivery_zone.city_id != city.id:
        raise ValidationError(
            {'delivery_zone_id': gettext('Delivery zone does not belong to selected city.')}
        )
    if delivery_zone and delivery_zone.city_id:
        city = delivery_zone.city

    for product in products.values():
        assigned_cities = {
            assigned
            for assigned in (product.city_id, product.vendor.city_id if product.vendor_id else None)
            if assigned is not None
        }
        if assigned_cities and (city is None or assigned_cities != {city.pk}):
            raise ValidationError(
                {
                    'city_slug': gettext(
                        '"%(product)s" is not available for delivery in the selected city.'
                    )
                    % {'product': product.name}
                }
            )

    vendor_ids = {
        products[item.product_id].vendor_id
        for item in cart_items
        if products[item.product_id].vendor_id
    }
    if len(vendor_ids) > 1:
        raise ValidationError(
            {'cart': gettext('Items from different florists must be checked out separately.')}
        )
    vendor = next(
        (
            products[item.product_id].vendor
            for item in cart_items
            if products[item.product_id].vendor_id
        ),
        None,
    )
    promo, discount_amount = validate_promo_code(promo_code, subtotal, user)
    delivery_fee = calculate_delivery_fee(subtotal, delivery_zone, city=city)
    delivery_requires_confirmation = (
        delivery_zone.requires_manual_confirmation if delivery_zone else False
    )
    validate_payment_method(payment_method)
    total = max(subtotal + delivery_fee - discount_amount, Decimal('0.00'))
    no_payment = total == 0
    if payment_method == Order.PaymentMethod.CASH and not no_payment:
        _ensure_open_cash_order_capacity(user)
    if checkout_quote is not None:
        quantities = {products[item.product_id].slug: item.quantity for item in cart_items}
        if quantities != checkout_quote['items'] or total != checkout_quote['total']:
            raise CheckoutQuoteChanged()

    order = Order.objects.create(
        user=user,
        city=city,
        vendor=vendor,
        total_price=total,
        shipping_address=shipping_address,
        phone=phone,
        payment_method=payment_method,
        payment_status=(
            Order.PaymentStatus.NOT_REQUIRED
            if no_payment
            else initial_payment_status(payment_method)
        ),
        payment_provider='' if no_payment else initial_payment_provider(payment_method),
        payment_reference=initial_payment_reference(payment_method),
        promo_code=promo,
        discount_amount=discount_amount,
        delivery_address=delivery_address,
        delivery_lat=delivery_lat,
        delivery_lng=delivery_lng,
        delivery_date=delivery_date,
        delivery_time_slot=delivery_time_slot,
        delivery_zone=delivery_zone,
        delivery_requires_confirmation=delivery_requires_confirmation,
        recipient_name=recipient_name,
        recipient_phone=recipient_phone,
        gift_note=gift_note,
        call_recipient_before_delivery=call_recipient_before_delivery,
        delivery_fee=delivery_fee,
        notes=notes,
        checkout_id=checkout_id,
        checkout_fingerprint=checkout_fingerprint,
    )
    order_items = [
        OrderItem(
            order=order,
            product=products[item.product_id],
            product_name=products[item.product_id].name,
            product_price=products[item.product_id].price,
            quantity=item.quantity,
        )
        for item in cart_items
    ]
    OrderItem.objects.bulk_create(order_items)

    for item in cart_items:
        products[item.product_id].stock -= item.quantity
    Product.objects.bulk_update(list(products.values()), ['stock'])

    # Checkout already holds this cart's lock until the outer transaction commits.
    cart.items.all().delete()
    if no_payment:
        OrderEvent.objects.create(order=order, kind=OrderEvent.Kind.NO_PAYMENT_REQUIRED)
    elif payment_method != Order.PaymentMethod.CASH:
        initialize_payment(
            order,
            provider_name=settings.PAYMENT_PROVIDER,
            idempotency_key=f'checkout-{order.id}-{settings.PAYMENT_PROVIDER}',
        )
        order.refresh_from_db()
    # Every checkout using this promo code waits on its counter row, so take
    # that lock as late as possible.
    mark_promo_used(order)
    notify_order_created_on_commit(order)

    return order


def _ensure_open_cash_order_capacity(user) -> None:
    """Cap how much stock one customer can hold with unpaid cash orders.

    Card payments expire with their reservation; cash-on-delivery orders hold
    stock until staff deliver or cancel them. Callers hold the customer's cart
    lock, which serializes that customer's checkouts, so the count cannot race.
    """
    limit = max_open_cash_orders_per_customer()
    open_orders = (
        Order.objects.filter(
            user=user,
            payment_method=Order.PaymentMethod.CASH,
            payment_status=Order.PaymentStatus.UNPAID,
            inventory_released_at__isnull=True,
        )
        .exclude(status__in=(Order.Status.DELIVERED, Order.Status.CANCELLED))
        .count()
    )
    if open_orders >= limit:
        raise ValidationError(
            {
                'payment_method': [
                    gettext(
                        'You can have at most %(limit)s unpaid cash-on-delivery orders in '
                        'progress. Wait until one is delivered or cancelled, or choose '
                        'another payment method.'
                    )
                    % {'limit': limit}
                ]
            }
        )
