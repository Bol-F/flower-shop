import uuid
from decimal import Decimal

from django.conf import settings
from django.core.validators import MinValueValidator
from django.db import models
from django.utils import timezone
from django.utils.translation import gettext_lazy as _

from apps.products.models import Product

# Orders the staff delivery queue shows. The partial index below is defined over
# exactly these values so the queue query can use it; change both together.
ACTIVE_FULFILLMENT_STATUSES = ('pending', 'confirmed', 'preparing', 'courier_picked_up')


class Order(models.Model):
    class Status(models.TextChoices):
        PENDING = 'pending', _('Pending')
        CONFIRMED = 'confirmed', _('Confirmed')
        PREPARING = 'preparing', _('Preparing')
        COURIER_PICKED_UP = 'courier_picked_up', _('Courier picked up')
        PROCESSING = 'processing', _('Processing')
        SHIPPED = 'shipped', _('Shipped')
        DELIVERED = 'delivered', _('Delivered')
        CANCELLED = 'cancelled', _('Cancelled')

    class PaymentMethod(models.TextChoices):
        CASH = 'cash', _('Cash')
        CARD = 'card', _('Card')
        ONLINE = 'online', _('Online payment')

    class PaymentStatus(models.TextChoices):
        UNPAID = 'unpaid', _('Unpaid')
        PENDING = 'pending', _('Pending')
        PAID = 'paid', _('Paid')
        FAILED = 'failed', _('Failed')
        REFUNDED = 'refunded', _('Refunded')
        NOT_REQUIRED = 'not_required', _('No payment required')

    class DeliveryTimeSlot(models.TextChoices):
        MORNING = '09:00-12:00', _('09:00-12:00')
        MIDDAY = '12:00-15:00', _('12:00-15:00')
        AFTERNOON = '15:00-18:00', _('15:00-18:00')
        EVENING = '18:00-21:00', _('18:00-21:00')

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='orders',
        verbose_name=_('user'),
    )
    city = models.ForeignKey(
        'marketplace.City',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='orders',
        verbose_name=_('city'),
    )
    vendor = models.ForeignKey(
        'marketplace.Vendor',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='orders',
        verbose_name=_('vendor'),
    )
    assigned_courier = models.ForeignKey(
        'marketplace.Courier',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='orders',
        verbose_name=_('assigned courier'),
    )
    status = models.CharField(
        _('status'), max_length=20, choices=Status.choices, default=Status.PENDING
    )
    total_price = models.DecimalField(_('total price'), max_digits=10, decimal_places=2)
    shipping_address = models.TextField(_('shipping address'))
    phone = models.CharField(_('phone'), max_length=20)
    payment_method = models.CharField(
        _('payment method'),
        max_length=20,
        choices=PaymentMethod.choices,
        default=PaymentMethod.CASH,
    )
    payment_status = models.CharField(
        _('payment status'),
        max_length=20,
        choices=PaymentStatus.choices,
        default=PaymentStatus.UNPAID,
    )
    payment_provider = models.CharField(
        _('payment provider'),
        max_length=60,
        blank=True,
        default='',
    )
    payment_reference = models.CharField(
        _('payment reference'),
        max_length=120,
        blank=True,
        default='',
    )
    paid_at = models.DateTimeField(_('paid at'), null=True, blank=True)
    inventory_released_at = models.DateTimeField(
        _('inventory released at'),
        null=True,
        blank=True,
    )
    promo_code = models.ForeignKey(
        'marketplace.PromoCode',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='orders',
        verbose_name=_('promo code'),
    )
    discount_amount = models.DecimalField(
        _('discount amount'),
        max_digits=10,
        decimal_places=2,
        default=0,
    )
    delivery_address = models.TextField(_('delivery address'), blank=True)
    delivery_lat = models.DecimalField(
        _('delivery latitude'),
        max_digits=9,
        decimal_places=6,
        null=True,
        blank=True,
    )
    delivery_lng = models.DecimalField(
        _('delivery longitude'),
        max_digits=9,
        decimal_places=6,
        null=True,
        blank=True,
    )
    delivery_date = models.DateField(_('delivery date'), null=True, blank=True)
    delivery_time_slot = models.CharField(
        _('delivery time slot'),
        max_length=20,
        choices=DeliveryTimeSlot.choices,
        blank=True,
    )
    delivery_zone = models.ForeignKey(
        'DeliveryZone',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='orders',
        verbose_name=_('delivery zone'),
    )
    delivery_requires_confirmation = models.BooleanField(
        _('delivery requires confirmation'),
        default=False,
    )
    courier_assigned_at = models.DateTimeField(_('courier assigned at'), null=True, blank=True)
    courier_picked_up_at = models.DateTimeField(_('courier picked up at'), null=True, blank=True)
    delivered_at = models.DateTimeField(_('delivered at'), null=True, blank=True)
    recipient_name = models.CharField(_('recipient name'), max_length=150, blank=True)
    recipient_phone = models.CharField(_('recipient phone'), max_length=20, blank=True)
    gift_note = models.TextField(_('gift note'), blank=True)
    call_recipient_before_delivery = models.BooleanField(
        _('call recipient before delivery'),
        default=False,
    )
    delivery_fee = models.DecimalField(
        _('delivery fee'),
        max_digits=10,
        decimal_places=2,
        default=0,
    )
    notes = models.TextField(_('notes'), blank=True)
    loyalty_points_earned = models.PositiveIntegerField(_('loyalty points earned'), default=0)
    checkout_id = models.UUIDField(null=True, blank=True, editable=False)
    checkout_fingerprint = models.CharField(max_length=64, blank=True, editable=False)
    created_at = models.DateTimeField(_('created at'), auto_now_add=True)
    updated_at = models.DateTimeField(_('updated at'), auto_now=True)

    class Meta:
        verbose_name = _('Order')
        verbose_name_plural = _('Orders')
        # The id tiebreaker keeps offset pagination stable for equal timestamps.
        ordering = ['-created_at', '-id']
        indexes = [
            # Staff order list and admin changelist: newest first, paginated.
            models.Index(fields=['-created_at', '-id'], name='order_created_desc_idx'),
            # Dashboard delivery queue: newest active orders, LIMIT 10.
            models.Index(
                fields=['-created_at', '-id'],
                condition=models.Q(status__in=ACTIVE_FULFILLMENT_STATUSES),
                name='order_active_queue_idx',
            ),
            # Dashboard analytics cache fingerprint (MAX) and the reservation sweep.
            models.Index(fields=['updated_at'], name='order_updated_at_idx'),
        ]
        constraints = [
            models.UniqueConstraint(fields=('user', 'checkout_id'), name='order_user_checkout_id'),
            models.CheckConstraint(
                condition=~models.Q(payment_status='not_required')
                | models.Q(total_price=0, payment_provider='', payment_reference='', paid_at=None),
                name='order_no_payment_has_zero_total',
            ),
        ]

    def __str__(self):
        return f'Order #{self.id} by {self.user.email}'

    def save(self, *args, **kwargs):
        if self.payment_status == self.PaymentStatus.PAID and self.paid_at is None:
            self.paid_at = timezone.now()
            update_fields = kwargs.get('update_fields')
            if update_fields is not None:
                kwargs['update_fields'] = set(update_fields) | {'paid_at'}
        super().save(*args, **kwargs)


class OrderEvent(models.Model):
    """Append-only order history: what changed, from which state, by whom and why."""

    class Kind(models.TextChoices):
        NO_PAYMENT_REQUIRED = 'no_payment_required', _('No payment required')
        STATUS_CHANGED = 'status_changed', _('Status changed')
        CANCELLED = 'cancelled', _('Cancelled')

    class Source(models.TextChoices):
        CUSTOMER = 'customer', _('Customer')
        ADMIN = 'admin', _('Staff')
        SYSTEM = 'system', _('System')
        PROVIDER = 'provider', _('Payment provider')

    order = models.ForeignKey(Order, on_delete=models.CASCADE, related_name='order_events')
    kind = models.CharField(max_length=32, choices=Kind.choices)
    source = models.CharField(max_length=20, choices=Source.choices, default=Source.SYSTEM)
    status_from = models.CharField(max_length=20, blank=True, default='')
    status_to = models.CharField(max_length=20, blank=True, default='')
    actor = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='order_events',
    )
    note = models.CharField(max_length=500, blank=True, default='')
    metadata = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ('created_at', 'id')
        constraints = [
            models.UniqueConstraint(
                fields=('order', 'kind'),
                condition=models.Q(kind='no_payment_required'),
                name='order_event_one_no_payment',
            ),
        ]

    def __str__(self):
        return f'{self.order_id}:{self.kind}'

    @classmethod
    def record(
        cls,
        order: Order,
        kind: str,
        *,
        source: str,
        actor=None,
        status_from: str = '',
        status_to: str = '',
        note: str = '',
        metadata: dict | None = None,
    ) -> 'OrderEvent':
        """Write one audit row; callers do so inside the transaction that made the change."""
        return cls.objects.create(
            order=order,
            kind=kind,
            source=source,
            actor=actor if getattr(actor, 'is_authenticated', False) else None,
            status_from=status_from,
            status_to=status_to,
            note=(note or '').strip()[:500],
            metadata=metadata or {},
        )


class DeliveryZone(models.Model):
    name = models.CharField(_('name'), max_length=120, unique=True)
    city = models.ForeignKey(
        'marketplace.City',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='delivery_zones',
        verbose_name=_('city'),
    )
    fee = models.DecimalField(
        _('fee'),
        max_digits=10,
        decimal_places=2,
        default=0,
        validators=[MinValueValidator(Decimal('0.00'))],
    )
    is_active = models.BooleanField(_('is active'), default=True)
    requires_manual_confirmation = models.BooleanField(
        _('requires manual confirmation'),
        default=False,
    )
    description = models.TextField(_('description'), blank=True)
    polygon = models.JSONField(_('polygon'), blank=True, null=True)
    created_at = models.DateTimeField(_('created at'), auto_now_add=True)
    updated_at = models.DateTimeField(_('updated at'), auto_now=True)

    class Meta:
        verbose_name = _('Delivery zone')
        verbose_name_plural = _('Delivery zones')
        ordering = ['name']

    def __str__(self):
        return self.name

    @property
    def has_polygon(self):
        return bool(self.polygon)


class NotificationLog(models.Model):
    class Event(models.TextChoices):
        ORDER_CREATED = 'order_created', _('Order created')
        ORDER_CONFIRMED = 'order_confirmed', _('Order confirmed')
        ORDER_PREPARING = 'order_preparing', _('Order preparing')
        COURIER_PICKED_UP = 'courier_picked_up', _('Courier picked up')
        ORDER_DELIVERED = 'order_delivered', _('Order delivered')
        PAYMENT_PAID = 'payment_paid', _('Payment paid')
        PAYMENT_FAILED = 'payment_failed', _('Payment failed')
        PAYMENT_REFUNDED = 'payment_refunded', _('Payment refunded')
        PAYMENT_STATUS_CHANGED = 'payment_status_changed', _('Payment status changed')
        SUPPORT_MESSAGE_CREATED = 'support_message_created', _('Support message created')

    class Channel(models.TextChoices):
        CONSOLE = 'console', _('Console')
        EMAIL = 'email', _('Email')
        # A product name, the same in every language (like SocialIdentity.Provider).
        TELEGRAM = 'telegram', 'Telegram'

    class Status(models.TextChoices):
        PENDING = 'pending', _('Pending')
        SENT = 'sent', _('Sent')
        FAILED = 'failed', _('Failed')
        SKIPPED = 'skipped', _('Skipped')

    related_order = models.ForeignKey(
        Order,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='notification_logs',
        verbose_name=_('related order'),
    )
    event_type = models.CharField(_('event type'), max_length=40, choices=Event.choices)
    channel = models.CharField(_('channel'), max_length=20, choices=Channel.choices)
    status = models.CharField(_('status'), max_length=20, choices=Status.choices)
    recipient = models.CharField(_('recipient'), max_length=255, blank=True)
    subject = models.CharField(_('subject'), max_length=255, blank=True)
    message = models.TextField(_('message'), blank=True)
    error_message = models.TextField(_('error message'), blank=True)
    created_at = models.DateTimeField(_('created at'), auto_now_add=True)
    sent_at = models.DateTimeField(_('sent at'), null=True, blank=True)

    class Meta:
        verbose_name = _('Notification log')
        verbose_name_plural = _('Notification logs')
        ordering = ['-created_at']

    def __str__(self):
        return f'{self.get_event_type_display()} via {self.get_channel_display()}'

    @property
    def order(self):
        return self.related_order

    @property
    def event(self):
        return self.event_type

    @property
    def error(self):
        return self.error_message


class OrderItem(models.Model):
    order = models.ForeignKey(
        Order, on_delete=models.CASCADE, related_name='items', verbose_name=_('order')
    )
    product = models.ForeignKey(
        Product, on_delete=models.SET_NULL, null=True, verbose_name=_('product')
    )
    product_name = models.CharField(_('product name'), max_length=200)
    product_price = models.DecimalField(_('product price'), max_digits=10, decimal_places=2)
    quantity = models.PositiveIntegerField(_('quantity'))

    class Meta:
        verbose_name = _('Order item')
        verbose_name_plural = _('Order items')

    def __str__(self):
        return f'{self.quantity}x {self.product_name}'

    @property
    def subtotal(self):
        return self.product_price * self.quantity


class PaymentAttempt(models.Model):
    class Status(models.TextChoices):
        CREATED = 'created', _('Created')
        PENDING = 'pending', _('Pending')
        PROCESSING = 'processing', _('Processing')
        PAID = 'paid', _('Paid')
        FAILED = 'failed', _('Failed')
        CANCELLED = 'cancelled', _('Cancelled')
        REFUNDED = 'refunded', _('Refunded')

    order = models.ForeignKey(Order, on_delete=models.CASCADE, related_name='payments')
    public_id = models.UUIDField(default=uuid.uuid4, unique=True, editable=False)
    provider = models.CharField(max_length=20)
    amount = models.DecimalField(max_digits=14, decimal_places=2)
    currency = models.CharField(max_length=3, default='UZS')
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.CREATED)
    idempotency_key = models.CharField(max_length=128)
    external_payment_id = models.CharField(max_length=128, blank=True, default='')
    provider_reference = models.CharField(max_length=128, blank=True, default='')
    checkout_url = models.URLField(max_length=2000, blank=True, default='')
    failure_code = models.CharField(max_length=80, blank=True, default='')
    failure_message = models.CharField(max_length=500, blank=True, default='')
    provider_create_time = models.BigIntegerField(null=True, blank=True)
    provider_perform_time = models.BigIntegerField(null=True, blank=True)
    provider_cancel_time = models.BigIntegerField(null=True, blank=True)
    cancellation_reason = models.SmallIntegerField(null=True, blank=True)
    paid_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ('-created_at',)
        constraints = [
            models.UniqueConstraint(
                fields=('order', 'provider', 'idempotency_key'),
                name='unique_payment_idempotency_key',
            ),
            models.UniqueConstraint(
                fields=('provider', 'external_payment_id'),
                condition=~models.Q(external_payment_id=''),
                name='unique_provider_external_payment_id',
            ),
        ]

    def __str__(self):
        return f'{self.provider} {self.public_id} ({self.status})'


class PaymentEvent(models.Model):
    class Source(models.TextChoices):
        PROVIDER = 'provider', _('Provider')
        CUSTOMER = 'customer', _('Customer')
        ADMIN = 'admin', _('Admin')
        SYSTEM = 'system', _('System')

    payment = models.ForeignKey(
        PaymentAttempt,
        on_delete=models.CASCADE,
        related_name='events',
    )
    source = models.CharField(max_length=20, choices=Source.choices)
    event_type = models.CharField(max_length=80)
    external_event_id = models.CharField(max_length=160, blank=True, default='')
    status_from = models.CharField(max_length=20, blank=True, default='')
    status_to = models.CharField(max_length=20, blank=True, default='')
    message = models.CharField(max_length=500, blank=True, default='')
    metadata = models.JSONField(default=dict, blank=True)
    actor = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='payment_events',
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ('created_at',)
        constraints = [
            models.UniqueConstraint(
                fields=('payment', 'external_event_id'),
                condition=~models.Q(external_event_id=''),
                name='unique_payment_external_event',
            ),
        ]

    def __str__(self):
        return f'{self.payment_id}:{self.event_type}'
