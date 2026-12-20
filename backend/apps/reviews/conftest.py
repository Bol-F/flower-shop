import pytest

from apps.orders.models import Order, OrderItem
from apps.products.models import Product


@pytest.fixture
def order_product(db):
    """Give ``user`` an order with the product; only a delivered one allows a review."""

    def order(user, slug, status=Order.Status.DELIVERED):
        product = Product.objects.get(slug=slug)
        placed = Order.objects.create(
            user=user,
            total_price=product.price,
            shipping_address='Flower Street',
            phone='+998901234567',
            status=status,
        )
        OrderItem.objects.create(
            order=placed,
            product=product,
            product_name=product.name,
            product_price=product.price,
            quantity=1,
        )
        return placed

    return order
