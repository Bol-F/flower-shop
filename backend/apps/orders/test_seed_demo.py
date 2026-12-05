from datetime import timedelta
from decimal import Decimal
from io import StringIO

import pytest
from django.contrib.auth.models import Group, Permission
from django.core.management import call_command
from django.test import override_settings
from django.utils import timezone

from apps.cart.models import Cart, CartItem
from apps.contact.models import UserMessage
from apps.marketplace.models import City, PromoCode
from apps.marketplace.services import validate_promo_code
from apps.orders.models import DeliveryZone, Order
from apps.orders.payments import cancel_unpaid_order
from apps.orders.services import create_order_from_cart
from apps.products.models import Product
from apps.reviews.models import Review
from apps.users.models import User


@pytest.mark.django_db
def test_seed_demo_runs_idempotently(tmp_path):
    with override_settings(MEDIA_ROOT=tmp_path):
        call_command('seed_demo', stdout=StringIO())
        first_counts = {
            'users': User.objects.filter(
                email__in=['customer@example.com', 'staff@example.com']
            ).count(),
            'products': Product.objects.filter(
                slug__in=[
                    'red-rose-bouquet',
                    'white-lily-bouquet',
                    'tulip-spring-mix',
                    'birthday-flower-box',
                    'romantic-pink-roses',
                    'premium-orchid-basket',
                    'wedding-bouquet',
                    'sunflower-joy-bouquet',
                ]
            ).count(),
            'orders': Order.objects.filter(notes__startswith='Demo seed:').count(),
            'reviews': Review.objects.count(),
            'messages': UserMessage.objects.count(),
            'promos': PromoCode.objects.filter(code__in=['DEMO10', 'BLOOM5']).count(),
        }
        demo_products = Product.objects.filter(
            slug__in=[
                'red-rose-bouquet',
                'white-lily-bouquet',
                'tulip-spring-mix',
                'birthday-flower-box',
                'romantic-pink-roses',
                'premium-orchid-basket',
                'wedding-bouquet',
                'sunflower-joy-bouquet',
            ]
        )
        first_image_names = {product.slug: product.image.name for product in demo_products}
        for product in demo_products:
            image_path = tmp_path / product.image.name
            assert product.image.name.endswith('-v2.webp')
            assert image_path.is_file()
            image_bytes = image_path.read_bytes()
            assert image_bytes[:4] == b'RIFF'
            assert image_bytes[8:12] == b'WEBP'

        call_command('seed_demo', stdout=StringIO())
        second_counts = {
            'users': User.objects.filter(
                email__in=['customer@example.com', 'staff@example.com']
            ).count(),
            'products': Product.objects.filter(
                slug__in=[
                    'red-rose-bouquet',
                    'white-lily-bouquet',
                    'tulip-spring-mix',
                    'birthday-flower-box',
                    'romantic-pink-roses',
                    'premium-orchid-basket',
                    'wedding-bouquet',
                    'sunflower-joy-bouquet',
                ]
            ).count(),
            'orders': Order.objects.filter(notes__startswith='Demo seed:').count(),
            'reviews': Review.objects.count(),
            'messages': UserMessage.objects.count(),
            'promos': PromoCode.objects.filter(code__in=['DEMO10', 'BLOOM5']).count(),
        }
        second_image_names = {
            product.slug: product.image.name
            for product in Product.objects.filter(slug__in=first_image_names)
        }

    assert first_counts == {
        'users': 0,
        'products': 8,
        'orders': 0,
        'reviews': 0,
        'messages': 0,
        'promos': 2,
    }
    assert second_counts == first_counts
    assert second_image_names == first_image_names
    assert not Group.objects.filter(name='Demo flower shop operations').exists()
    assert Product.objects.get(slug='romantic-pink-roses').stock_status == 'low_stock'
    assert Product.objects.get(slug='wedding-bouquet').stock_status == 'out_of_stock'
    assert Order.objects.filter(notes__startswith='Demo seed:').count() == 0


@pytest.mark.django_db
def test_seed_demo_does_not_grant_or_remove_permissions_from_other_staff(tmp_path):
    unrelated = User.objects.create_user(
        'real-manager', 'real-manager@example.test', 'private-password', is_staff=True
    )
    unrelated.user_permissions.add(
        Permission.objects.get(content_type__app_label='products', codename='change_product')
    )
    existing_group = Group.objects.create(name='Real managers')
    unrelated.groups.add(existing_group)

    with override_settings(MEDIA_ROOT=tmp_path):
        call_command('seed_demo', stdout=StringIO())

    unrelated.refresh_from_db()
    assert unrelated.get_all_permissions() == {'products.change_product'}
    assert list(unrelated.groups.values_list('name', flat=True)) == ['Real managers']
    assert unrelated.check_password('private-password')


def reserve(product, quantity):
    """Reserve stock through the real checkout service, as a storefront order does."""
    buyer = User.objects.create_user(username='seed-buyer', email='seed-buyer@example.test')
    cart = Cart.objects.create(user=buyer)
    CartItem.objects.create(cart=cart, product=product, quantity=quantity)
    return create_order_from_cart(
        user=buyer,
        shipping_address='Flower street',
        phone='+998901234567',
        delivery_address='Flower street',
        delivery_date=timezone.localdate() + timedelta(days=1),
        delivery_time_slot=Order.DeliveryTimeSlot.MIDDAY,
        recipient_name='Recipient',
        recipient_phone='+998901234567',
        city_slug='tashkent',
    )


@pytest.mark.django_db
def test_seed_demo_restart_keeps_reservations_and_staff_edits(tmp_path):
    with override_settings(MEDIA_ROOT=tmp_path):
        call_command('seed_demo', stdout=StringIO())
        roses = Product.objects.get(slug='red-rose-bouquet')
        assert roses.stock == 24
        order = reserve(roses, 3)
        Product.objects.filter(slug='white-lily-bouquet').update(
            price=Decimal('99.00'), is_available=False, stock=7
        )
        PromoCode.objects.filter(code='DEMO10').update(is_active=False)
        DeliveryZone.objects.filter(name='Outer Tashkent').update(is_active=False)
        City.objects.filter(slug='tashkent').update(default_delivery_fee=Decimal('3.00'))

        # Simulates the startup command after the service sleeps and wakes up.
        call_command('seed_demo', stdout=StringIO())

        roses.refresh_from_db()
        assert roses.stock == 21
        lilies = Product.objects.get(slug='white-lily-bouquet')
        assert (lilies.price, lilies.is_available, lilies.stock) == (Decimal('99.00'), False, 7)
        assert PromoCode.objects.get(code='DEMO10').is_active is False
        assert DeliveryZone.objects.get(name='Outer Tashkent').is_active is False
        assert City.objects.get(slug='tashkent').default_delivery_fee == Decimal('3.00')

        cancel_unpaid_order(order)
        roses.refresh_from_db()
        assert roses.stock == 24


@pytest.mark.django_db
def test_seed_demo_reset_flag_restores_the_seed_values(tmp_path):
    with override_settings(MEDIA_ROOT=tmp_path):
        call_command('seed_demo', stdout=StringIO())
        Product.objects.filter(slug='white-lily-bouquet').update(
            price=Decimal('99.00'), is_available=False, stock=7
        )
        PromoCode.objects.filter(code='DEMO10').update(is_active=False)

        call_command('seed_demo', '--reset', stdout=StringIO())

    lilies = Product.objects.get(slug='white-lily-bouquet')
    assert (lilies.price, lilies.is_available, lilies.stock) == (Decimal('52.00'), True, 16)
    assert PromoCode.objects.get(code='DEMO10').is_active is True


@pytest.mark.django_db
def test_seed_demo_moves_legacy_demo_images_but_keeps_staff_photos(tmp_path):
    with override_settings(MEDIA_ROOT=tmp_path):
        call_command('seed_demo', stdout=StringIO())
        Product.objects.filter(slug='red-rose-bouquet').update(
            image='products/demo/red-rose-bouquet.webp'
        )
        Product.objects.filter(slug='tulip-spring-mix').update(image='products/staff-photo.jpg')

        call_command('seed_demo', stdout=StringIO())

        roses = Product.objects.get(slug='red-rose-bouquet')
        assert roses.image.name == 'products/demo/red-rose-bouquet-v2.webp'
        assert (tmp_path / roses.image.name).is_file()
        assert Product.objects.get(slug='tulip-spring-mix').image.name == (
            'products/staff-photo.jpg'
        )


@pytest.mark.django_db
def test_seed_demo_restart_renews_the_demo_promo_window(tmp_path):
    with override_settings(MEDIA_ROOT=tmp_path):
        call_command('seed_demo', stdout=StringIO())
        # A year of uptime later the window from the first boot has run out.
        PromoCode.objects.filter(code='DEMO10').update(
            valid_until=timezone.now() - timedelta(days=1), used_count=4
        )
        PromoCode.objects.filter(code='BLOOM5').update(
            valid_until=timezone.now() + timedelta(days=5), is_active=False
        )

        call_command('seed_demo', stdout=StringIO())

    demo10 = PromoCode.objects.get(code='DEMO10')
    assert demo10.valid_until > timezone.now() + timedelta(days=360)
    assert demo10.used_count == 4
    promo, discount = validate_promo_code('DEMO10', Decimal('50.00'))
    assert (promo, discount) == (demo10, Decimal('5.00'))
    # Renewal never reactivates a promo staff switched off.
    bloom5 = PromoCode.objects.get(code='BLOOM5')
    assert bloom5.valid_until > timezone.now() + timedelta(days=360)
    assert bloom5.is_active is False


@pytest.mark.django_db
def test_seed_demo_restart_leaves_a_distant_promo_end_date_alone(tmp_path):
    custom_end = timezone.now() + timedelta(days=90)
    with override_settings(MEDIA_ROOT=tmp_path):
        call_command('seed_demo', stdout=StringIO())
        PromoCode.objects.filter(code='DEMO10').update(valid_until=custom_end)

        call_command('seed_demo', stdout=StringIO())

    assert PromoCode.objects.get(code='DEMO10').valid_until == custom_end
