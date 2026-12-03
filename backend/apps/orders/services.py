from decimal import Decimal

from django.conf import settings
from django.db import transaction
from rest_framework.exceptions import APIException, ValidationError

from apps.cart.services import get_cart_for_update
from apps.marketplace.services import (
    mark_promo_used,
    resolve_city,
    validate_promo_code,
)
from apps.products.models import Product

from . import notifications
from .models import DeliveryZone, Order, OrderEvent, OrderItem
from .payments import (
    initial_payment_provider,
    initial_payment_reference,
    initial_payment_status,
    initialize_payment,
    validate_payment_method,
)
from .pricing import calculate_delivery_fee


class CheckoutQuoteChanged(APIException):
    status_code = 409
    default_detail = {
        'checkout_quote': 'Your cart or price changed. Review the updated cart before ordering.'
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
        raise ValidationError('Your cart is empty.')

    product_ids = [item.product_id for item in cart_items]
    products = (
        Product.objects.storefront()
        .select_related('vendor')
        .select_for_update(of=('self',))
        .order_by('pk')
        .in_bulk(product_ids)
    )

    for item in cart_items:
        product = products.get(item.product_id)
        if not product or not product.is_available:
            raise ValidationError(f'"{item.product.name}" is no longer available.')
        if product.price <= 0:
            raise ValidationError(f'"{product.name}" has invalid pricing and cannot be ordered.')
        if item.quantity <= 0:
            raise ValidationError({'quantity': 'Every cart item must have a positive quantity.'})
        if item.quantity > product.stock:
            raise ValidationError(f'Only {product.stock} item(s) available for "{product.name}".')

    # Use the locked rows as the single price/stock snapshot.  The cart rows
    # were loaded before the locks were acquired and may contain stale product
    # values if staff edited a product while checkout was starting.
    subtotal = sum(products[item.product_id].price * item.quantity for item in cart_items)
    city = resolve_city(city_slug, user)
    if delivery_zone is not None:
        # Serializer instances can be stale by the time checkout acquires its
        # locks. The current zone determines eligibility, fee and confirmation.
        delivery_zone = (
            DeliveryZone.objects.select_for_update(of=('self',))
            .select_related('city')
            .filter(pk=delivery_zone.pk, is_active=True)
            .first()
        )
        if delivery_zone is None or (delivery_zone.city_id and not delivery_zone.city.is_active):
            raise ValidationError({'delivery_zone_id': 'Selected delivery zone is not available.'})
    if delivery_zone and delivery_zone.city_id and city and delivery_zone.city_id != city.id:
        raise ValidationError(
            {'delivery_zone_id': 'Delivery zone does not belong to selected city.'}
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
                    'city_slug': f'"{product.name}" is not available for delivery in the selected city.'
                }
            )

    vendor_ids = {
        products[item.product_id].vendor_id
        for item in cart_items
        if products[item.product_id].vendor_id
    }
    if len(vendor_ids) > 1:
        raise ValidationError(
            {'cart': 'Items from different florists must be checked out separately.'}
        )
    vendor = next(
        (
            products[item.product_id].vendor
            for item in cart_items
            if products[item.product_id].vendor_id
        ),
        None,
    )
    promo, discount_amount = validate_promo_code(promo_code, subtotal)
    delivery_fee = calculate_delivery_fee(subtotal, delivery_zone, city=city)
    delivery_requires_confirmation = (
        delivery_zone.requires_manual_confirmation if delivery_zone else False
    )
    validate_payment_method(payment_method)
    total = max(subtotal + delivery_fee - discount_amount, Decimal('0.00'))
    if checkout_quote is not None:
        quantities = {products[item.product_id].slug: item.quantity for item in cart_items}
        if quantities != checkout_quote['items'] or total != checkout_quote['total']:
            raise CheckoutQuoteChanged()
    no_payment = total == 0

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

    mark_promo_used(promo)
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
    notifications.notify_order_created(order)

    return order
