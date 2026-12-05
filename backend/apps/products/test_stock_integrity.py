"""Staff product edits must never undo stock that checkout or cancellation changed."""

from datetime import timedelta
from decimal import Decimal
from html.parser import HTMLParser
from uuid import uuid4

import pytest
from django.contrib.admin.models import LogEntry
from django.db import connection
from django.db.models import F
from django.test.utils import CaptureQueriesContext
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from apps.cart.models import Cart, CartItem
from apps.orders.models import Order
from apps.orders.payments import cancel_unpaid_order
from apps.orders.services import create_order_from_cart
from apps.products.models import Product
from apps.products.serializers import ProductDetailSerializer
from apps.users.models import User


class BrowserForm(HTMLParser):
    """Collect the fields a browser would submit for one rendered <form>."""

    def __init__(self, html, form_id):
        super().__init__()
        self.form_id = form_id
        self.inside = False
        self.data = {}
        self._textarea = None
        self._select = None
        self.feed(html)

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == 'form':
            self.inside = attrs.get('id') == self.form_id
            return
        name = attrs.get('name')
        if not self.inside:
            return
        if tag == 'input' and name:
            kind = attrs.get('type', 'text')
            if kind in ('checkbox', 'radio'):
                if 'checked' in attrs:
                    self.data[name] = attrs.get('value') or 'on'
            elif kind not in ('submit', 'button', 'reset', 'image', 'file'):
                self.data[name] = attrs.get('value') or ''
        elif tag == 'textarea' and name:
            self._textarea = [name, '']
        elif tag == 'select' and name:
            self._select = name
            self.data.setdefault(name, '')
        elif tag == 'option' and self._select and 'selected' in attrs:
            self.data[self._select] = attrs.get('value') or ''

    def handle_data(self, data):
        if self._textarea is not None:
            self._textarea[1] += data

    def handle_endtag(self, tag):
        if tag == 'form':
            self.inside = False
        elif tag == 'textarea' and self._textarea is not None:
            name, value = self._textarea
            # Browsers drop the newline Django emits right after <textarea>.
            self.data[name] = value[1:] if value.startswith('\n') else value
            self._textarea = None
        elif tag == 'select':
            self._select = None


@pytest.fixture
def staff_client(client):
    staff = User.objects.create_superuser(
        username='stock-admin', email='stock-admin@example.test', password='test-only-password'
    )
    client.force_login(staff)
    return client


def bouquet(name, stock, price='20.00'):
    return Product.objects.create(name=name, description='Fresh flowers', price=price, stock=stock)


def checkout(product, quantity):
    """Reserve stock through the real checkout service."""
    name = f'buyer-{uuid4().hex[:12]}'
    user = User.objects.create_user(username=name, email=f'{name}@example.test')
    cart, _ = Cart.objects.get_or_create(user=user)
    CartItem.objects.create(cart=cart, product=product, quantity=quantity)
    return create_order_from_cart(
        user=user,
        shipping_address='Flower street',
        phone='+998901234567',
        delivery_address='Flower street',
        delivery_date=timezone.localdate() + timedelta(days=1),
        delivery_time_slot=Order.DeliveryTimeSlot.MIDDAY,
        recipient_name='Recipient',
        recipient_phone='+998901234567',
    )


def change_form(client, product):
    url = reverse('admin:products_product_change', args=[product.pk])
    response = client.get(url)
    assert response.status_code == 200
    return url, BrowserForm(response.content.decode(), 'product_form').data


def changelist_form(client):
    url = reverse('admin:products_product_changelist')
    response = client.get(url)
    assert response.status_code == 200
    return url, BrowserForm(response.content.decode(), 'changelist-form').data


def changelist_row(data, product):
    for key, value in data.items():
        if key.endswith('-id') and value == str(product.pk):
            return key[: -len('id')]
    raise AssertionError(f'{product} is not on the changelist page')


@pytest.mark.django_db
class TestAdminChangeForm:
    def test_saving_a_page_opened_before_a_checkout_keeps_the_reservation(self, staff_client):
        product = bouquet('Lilies', stock=5)
        url, data = change_form(staff_client, product)
        checkout(product, 2)

        data['description'] = 'Updated copy only'
        response = staff_client.post(url, {**data, '_save': 'Save'})

        assert response.status_code == 302
        product.refresh_from_db()
        assert product.description == 'Updated copy only'
        assert product.stock == 3

    def test_saving_a_page_opened_before_a_cancellation_keeps_the_released_units(
        self, staff_client
    ):
        product = bouquet('Tulips', stock=5)
        order = checkout(product, 2)
        url, data = change_form(staff_client, product)
        cancel_unpaid_order(order)

        data['price'] = '25.00'
        response = staff_client.post(url, {**data, '_save': 'Save'})

        assert response.status_code == 302
        product.refresh_from_db()
        assert product.price == Decimal('25.00')
        assert product.stock == 5

    def test_stock_is_read_only_and_a_posted_absolute_value_is_ignored(self, staff_client):
        product = bouquet('Peonies', stock=5)
        url, data = change_form(staff_client, product)
        assert 'stock' not in data
        checkout(product, 1)

        response = staff_client.post(url, {**data, 'stock': '50', '_save': 'Save'})

        assert response.status_code == 302
        product.refresh_from_db()
        assert product.stock == 4

    def test_adjustment_applies_to_the_stock_current_at_save_time(self, staff_client):
        product = bouquet('Roses', stock=5)
        url, data = change_form(staff_client, product)
        checkout(product, 2)

        response = staff_client.post(url, {**data, 'stock_adjustment': '10', '_save': 'Save'})

        assert response.status_code == 302
        product.refresh_from_db()
        assert product.stock == 13
        entry = LogEntry.objects.get(object_id=str(product.pk))
        assert 'stock from 3 to 13' in entry.get_change_message()

    def test_removal_larger_than_the_current_stock_is_rejected(self, staff_client):
        product = bouquet('Orchids', stock=5)
        url, data = change_form(staff_client, product)
        checkout(product, 4)

        response = staff_client.post(url, {**data, 'stock_adjustment': '-3', '_save': 'Save'})

        assert response.status_code == 200
        errors = response.context['adminform'].form.errors
        assert errors['stock_adjustment'] == ['Only 1 in stock, so at most 1 can be removed.']
        product.refresh_from_db()
        assert product.stock == 1

    def test_untouched_fields_do_not_overwrite_a_newer_edit(self, staff_client):
        product = bouquet('Sunflowers', stock=5)
        url, data = change_form(staff_client, product)
        # Another staff member hides the bouquet and reprices it meanwhile.
        Product.objects.filter(pk=product.pk).update(is_available=False, price='30.00')

        data['description'] = 'New copy'
        response = staff_client.post(url, {**data, '_save': 'Save'})

        assert response.status_code == 302
        product.refresh_from_db()
        assert product.description == 'New copy'
        assert product.is_available is False
        assert product.price == Decimal('30.00')

    def test_new_products_still_set_their_initial_stock(self, staff_client):
        url = reverse('admin:products_product_add')
        data = BrowserForm(staff_client.get(url).content.decode(), 'product_form').data
        assert 'stock_adjustment' not in data
        data.update(name='Fresh peonies', slug='', description='Pink', price='31.00', stock='7')

        response = staff_client.post(url, {**data, '_save': 'Save'})

        assert response.status_code == 302
        product = Product.objects.get(name='Fresh peonies')
        assert product.stock == 7
        assert product.slug == 'fresh-peonies'


@pytest.mark.django_db
class TestAdminChangelist:
    def test_stock_is_not_bulk_editable(self, staff_client):
        product = bouquet('Lilies', stock=5)
        _, data = changelist_form(staff_client)
        prefix = changelist_row(data, product)
        assert f'{prefix}stock' not in data
        assert f'{prefix}price' in data

    def test_saving_another_row_does_not_revert_sold_or_released_stock(self, staff_client):
        sold = bouquet('Lilies', stock=5)
        released = bouquet('Roses', stock=5)
        edited = bouquet('Daisies', stock=10, price='10.00')
        order = checkout(released, 2)
        url, data = changelist_form(staff_client)
        checkout(sold, 4)
        cancel_unpaid_order(order)

        data[f'{changelist_row(data, edited)}price'] = '12.00'
        response = staff_client.post(url, {**data, '_save': 'Save'})

        assert response.status_code == 302
        sold.refresh_from_db()
        released.refresh_from_db()
        edited.refresh_from_db()
        assert sold.stock == 1
        assert released.stock == 5
        assert edited.price == Decimal('12.00')

    def test_untouched_rows_keep_newer_price_and_visibility(self, staff_client):
        hidden = bouquet('Lilies', stock=5)
        edited = bouquet('Daisies', stock=10, price='10.00')
        url, data = changelist_form(staff_client)
        Product.objects.filter(pk=hidden.pk).update(is_available=False, price='33.00')

        data[f'{changelist_row(data, edited)}price'] = '12.00'
        response = staff_client.post(url, {**data, '_save': 'Save'})

        assert response.status_code == 302
        hidden.refresh_from_db()
        assert hidden.is_available is False
        assert hidden.price == Decimal('33.00')
        assert LogEntry.objects.filter(object_id=str(hidden.pk)).count() == 0


@pytest.fixture
def staff_api():
    client = APIClient()
    client.force_authenticate(
        User.objects.create_superuser(username='stock-api', email='stock-api@example.test')
    )
    return client


def change_after_load(monkeypatch, apply_change):
    """Run ``apply_change`` after the view loaded the product, before it saves."""
    original_validate = ProductDetailSerializer.validate

    def validate_then_race(self, attrs):
        attrs = original_validate(self, attrs)
        apply_change()
        return attrs

    monkeypatch.setattr(ProductDetailSerializer, 'validate', validate_then_race)


@pytest.mark.django_db
class TestProductApi:
    def detail_url(self, product):
        return reverse('product-detail', args=[product.slug])

    def test_price_only_patch_does_not_write_stock(self, staff_api, monkeypatch):
        product = bouquet('Lilies', stock=10)
        change_after_load(monkeypatch, lambda: checkout(Product.objects.get(pk=product.pk), 6))

        with CaptureQueriesContext(connection) as queries:
            response = staff_api.patch(self.detail_url(product), {'price': '12.00'}, format='json')

        assert response.status_code == 200, response.data
        product.refresh_from_db()
        assert product.stock == 4
        assert product.price == Decimal('12.00')
        assert response.data['stock'] == 4
        updates = [q['sql'] for q in queries if q['sql'].startswith('UPDATE "products_product"')]
        staff_updates = [sql for sql in updates if '"price"' in sql]
        assert staff_updates and all('"stock"' not in sql for sql in staff_updates)

    def test_absolute_stock_requires_the_value_the_client_loaded(self, staff_api):
        product = bouquet('Roses', stock=10)

        response = staff_api.patch(self.detail_url(product), {'stock': 3}, format='json')

        assert response.status_code == 400
        assert 'expected_stock' in response.data
        product.refresh_from_db()
        assert product.stock == 10

    def test_stale_expected_stock_is_rejected_without_changes(self, staff_api):
        product = bouquet('Roses', stock=10)
        checkout(product, 6)

        response = staff_api.patch(
            self.detail_url(product),
            {'stock': 12, 'expected_stock': 10, 'price': '15.00'},
            format='json',
        )

        assert response.status_code == 409
        message = (
            'Stock is now 4, not 10: orders or cancellations changed it. '
            'Reload the product and try again.'
        )
        # Contract C-D: a machine-readable code, the message, and the field error.
        assert response.json() == {
            'code': 'stock_conflict',
            'detail': message,
            'expected_stock': [message],
        }
        product.refresh_from_db()
        assert product.stock == 4
        assert product.price == Decimal('20.00')

    def test_matching_expected_stock_sets_the_new_value(self, staff_api):
        product = bouquet('Roses', stock=10)

        response = staff_api.patch(
            self.detail_url(product), {'stock': 12, 'expected_stock': 10}, format='json'
        )

        assert response.status_code == 200, response.data
        assert response.data['stock'] == 12
        product.refresh_from_db()
        assert product.stock == 12

    def test_adjustment_applies_to_the_stock_current_at_save_time(self, staff_api, monkeypatch):
        product = bouquet('Tulips', stock=10)
        change_after_load(monkeypatch, lambda: checkout(Product.objects.get(pk=product.pk), 6))

        response = staff_api.patch(self.detail_url(product), {'stock_adjustment': 5}, format='json')

        assert response.status_code == 200, response.data
        assert response.data['stock'] == 9
        product.refresh_from_db()
        assert product.stock == 9

    def test_adjustment_cannot_remove_more_than_the_current_stock(self, staff_api):
        product = bouquet('Tulips', stock=10)
        Product.objects.filter(pk=product.pk).update(stock=F('stock') - 8)

        response = staff_api.patch(
            self.detail_url(product), {'stock_adjustment': -3}, format='json'
        )

        assert response.status_code == 400
        assert response.data['stock_adjustment'] == [
            'Only 2 in stock, so at most 2 can be removed.'
        ]
        product.refresh_from_db()
        assert product.stock == 2

    @pytest.mark.parametrize(
        'payload',
        [
            {'stock': 3, 'stock_adjustment': 1, 'expected_stock': 10},
            {'expected_stock': 10},
        ],
    )
    def test_ambiguous_stock_payloads_are_rejected(self, staff_api, payload):
        product = bouquet('Tulips', stock=10)

        response = staff_api.patch(self.detail_url(product), payload, format='json')

        assert response.status_code == 400
        product.refresh_from_db()
        assert product.stock == 10

    def test_create_sets_initial_stock_and_rejects_update_only_fields(self, staff_api):
        payload = {'name': 'New bouquet', 'description': 'Fresh', 'price': '35.00', 'stock': 8}

        created = staff_api.post(reverse('product-list'), payload, format='json')
        rejected = staff_api.post(
            reverse('product-list'),
            {**payload, 'name': 'Other bouquet', 'stock_adjustment': 2},
            format='json',
        )

        assert created.status_code == 201
        assert Product.objects.get(name='New bouquet').stock == 8
        assert rejected.status_code == 400
        assert 'stock_adjustment' in rejected.data
