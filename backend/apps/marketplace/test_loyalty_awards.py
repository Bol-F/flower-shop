from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from threading import Barrier

import pytest
from django.db import close_old_connections, connection, connections

from apps.marketplace.models import LoyaltyEntry
from apps.marketplace.services import award_loyalty_points_if_eligible, reverse_order_loyalty
from apps.orders.fulfillment import change_order_status
from apps.orders.models import Order
from apps.orders.payments import update_payment_status
from apps.users.models import User


@pytest.fixture
def customer(db):
    return User.objects.create_user(username='loyalty-customer', email='loyalty@example.test')


def delivered_order(customer, total='25.00'):
    return Order.objects.create(
        user=customer,
        status=Order.Status.DELIVERED,
        total_price=Decimal(total),
        shipping_address='Tashkent',
        phone='+998901234567',
        payment_method=Order.PaymentMethod.CASH,
        payment_status=Order.PaymentStatus.PAID,
    )


@pytest.mark.django_db
def test_stale_copies_of_the_same_order_cannot_award_twice(customer):
    order = delivered_order(customer)
    first = Order.objects.select_related('user').get(pk=order.pk)
    stale = Order.objects.get(pk=order.pk)

    assert award_loyalty_points_if_eligible(first) is first
    assert first.user.loyalty_points == 25
    assert award_loyalty_points_if_eligible(stale) is stale
    customer.refresh_from_db()
    assert customer.loyalty_points == 25
    assert stale.loyalty_points_earned == 25
    assert stale.user.loyalty_points == 25


@pytest.mark.django_db
def test_orders_with_stale_user_balances_do_not_overwrite_awards(customer):
    first = delivered_order(customer, '25.00')
    second = delivered_order(customer, '40.00')
    first = Order.objects.select_related('user').get(pk=first.pk)
    second = Order.objects.select_related('user').get(pk=second.pk)

    award_loyalty_points_if_eligible(first)
    award_loyalty_points_if_eligible(second)

    customer.refresh_from_db()
    assert customer.loyalty_points == 65


@pytest.mark.django_db
def test_awards_use_persisted_order_eligibility(customer):
    stale = delivered_order(customer)
    Order.objects.filter(pk=stale.pk).update(payment_status=Order.PaymentStatus.REFUNDED)

    award_loyalty_points_if_eligible(stale)

    customer.refresh_from_db()
    stale.refresh_from_db()
    assert customer.loyalty_points == 0
    assert stale.loyalty_points_earned == 0


@pytest.mark.django_db
def test_full_refund_reverses_once_and_future_earnings_pay_down_points_debt(customer):
    order = delivered_order(customer)
    Order.objects.filter(pk=order.pk).update(
        payment_status=Order.PaymentStatus.UNPAID, paid_at=None
    )
    order = update_payment_status(order, Order.PaymentStatus.PAID, reason='Cash received')
    User.objects.filter(pk=customer.pk).update(loyalty_points=5)

    refunded = update_payment_status(order, Order.PaymentStatus.REFUNDED, reason='Full refund')
    reverse_order_loyalty(refunded)
    reverse_order_loyalty(order)  # Stale caller must not remove points twice.

    customer.refresh_from_db()
    assert (customer.loyalty_points, customer.loyalty_points_debt) == (0, 20)
    assert list(order.loyalty_entries.values_list('kind', 'points')) == [
        (LoyaltyEntry.Kind.EARNED, 25),
        (LoyaltyEntry.Kind.REVERSED, 25),
    ]
    award_loyalty_points_if_eligible(delivered_order(customer, '40.00'))
    customer.refresh_from_db()
    assert (customer.loyalty_points, customer.loyalty_points_debt) == (20, 0)


def cash_order_out_for_delivery(customer, total='25.00'):
    return Order.objects.create(
        user=customer,
        status=Order.Status.COURIER_PICKED_UP,
        total_price=Decimal(total),
        shipping_address='Tashkent',
        phone='+998901234567',
        payment_method=Order.PaymentMethod.CASH,
        payment_status=Order.PaymentStatus.UNPAID,
    )


@pytest.mark.django_db
def test_unpaid_cash_delivery_earns_nothing_until_cash_is_recorded(customer):
    order = cash_order_out_for_delivery(customer)

    change_order_status(order, Order.Status.DELIVERED)
    update_payment_status(order, Order.PaymentStatus.FAILED, reason='Cash was not collected.')

    customer.refresh_from_db()
    order.refresh_from_db()
    assert (customer.loyalty_points, customer.loyalty_points_debt) == (0, 0)
    assert order.loyalty_points_earned == 0
    assert not order.loyalty_entries.exists()

    update_payment_status(order, Order.PaymentStatus.PENDING, reason='Courier returning.')
    update_payment_status(order, Order.PaymentStatus.PAID, reason='Cash collected late.')

    customer.refresh_from_db()
    order.refresh_from_db()
    assert customer.loyalty_points == 25
    assert order.loyalty_points_earned == 25
    assert list(order.loyalty_entries.values_list('kind', 'points')) == [
        (LoyaltyEntry.Kind.EARNED, 25)
    ]


@pytest.mark.django_db
@pytest.mark.parametrize('pay_before_delivery', (True, False))
def test_paid_cash_delivery_earns_once_whichever_happens_last(customer, pay_before_delivery):
    order = cash_order_out_for_delivery(customer)

    if pay_before_delivery:
        update_payment_status(order, Order.PaymentStatus.PAID, reason='Courier collected cash.')
        change_order_status(order, Order.Status.DELIVERED)
    else:
        change_order_status(order, Order.Status.DELIVERED)
        update_payment_status(order, Order.PaymentStatus.PAID, reason='Courier collected cash.')
    change_order_status(order, Order.Status.DELIVERED)

    customer.refresh_from_db()
    assert customer.loyalty_points == 25
    assert order.loyalty_entries.count() == 1


@pytest.mark.django_db
def test_unpaid_delivered_order_is_not_eligible(customer):
    order = delivered_order(customer)
    Order.objects.filter(pk=order.pk).update(
        payment_status=Order.PaymentStatus.UNPAID, paid_at=None
    )

    award_loyalty_points_if_eligible(order)

    customer.refresh_from_db()
    assert customer.loyalty_points == 0
    assert not LoyaltyEntry.objects.filter(order=order).exists()


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize('same_order', [True, False])
def test_concurrent_loyalty_awards_use_persisted_marker_and_atomic_balance(same_order):
    if connection.vendor != 'postgresql':
        pytest.skip('Requires PostgreSQL row locks.')
    customer = User.objects.create_user(
        username='concurrent-loyalty', email='concurrent@example.test'
    )
    first = delivered_order(customer)
    second = first if same_order else delivered_order(customer, '40.00')
    barrier = Barrier(2)

    def award(order_id):
        close_old_connections()
        try:
            stale = Order.objects.select_related('user').get(pk=order_id)
            barrier.wait(timeout=10)
            award_loyalty_points_if_eligible(stale)
        finally:
            connections.close_all()

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = [pool.submit(award, order.pk) for order in (first, second)]
        for result in results:
            result.result(timeout=20)
    customer.refresh_from_db()
    assert customer.loyalty_points == (25 if same_order else 65)
    first.refresh_from_db()
    assert first.loyalty_points_earned == 25
