import hashlib
import ipaddress
import json
import logging
from collections.abc import Mapping
from decimal import Decimal

from django.conf import settings
from django.core.cache import cache
from django.core.serializers.json import DjangoJSONEncoder
from django.db import transaction
from django.db.models import (
    Count,
    DecimalField,
    ExpressionWrapper,
    F,
    Max,
    Prefetch,
    Q,
    Sum,
    Value,
)
from django.db.models.functions import Coalesce, TruncDate
from django.shortcuts import get_object_or_404
from django.utils.translation import gettext
from rest_framework import generics, permissions, serializers, status
from rest_framework.parsers import FormParser
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView

from apps.cart.services import get_cart_for_update
from apps.common.client_ip import get_client_ip, trusted_proxy_count
from apps.common.permissions import (
    HasStaffModelPermissions,
    IsOwnerOrAdmin,
    staff_has_model_permissions,
)
from apps.marketplace.models import Courier
from apps.marketplace.services import repeat_order_to_cart
from apps.products.models import Product

from . import notifications, services
from .business_day import (
    BUSINESS_TIME_ZONE,
    business_day_bounds,
    business_day_start,
    business_today,
)
from .filters import OrderFilter
from .fulfillment import assign_order_courier, cancel_order, change_order_status
from .models import (
    ACTIVE_FULFILLMENT_STATUSES,
    DeliveryZone,
    Order,
    OrderEvent,
    OrderItem,
    PaymentAttempt,
)
from .payment_providers import get_payment_provider
from .payment_webhooks import (
    click_response,
    payme_authenticated,
    payme_error,
)
from .payments import (
    available_payment_methods,
    initialize_payment,
    pay_test_order,
    update_payment_status,
)
from .serializers import (
    AssignCourierSerializer,
    CreateOrderSerializer,
    DeliveryZoneSerializer,
    InitializePaymentSerializer,
    OrderSerializer,
    PaymentAttemptSerializer,
    UpdateOrderStatusSerializer,
    UpdatePaymentStatusSerializer,
)

logger = logging.getLogger(__name__)

DASHBOARD_ANALYTICS_CACHE_SECONDS = 60
# v2: city_order_summary rows keep a missing city as None (labelled per request).
_DASHBOARD_ANALYTICS_CACHE_PREFIX = 'orders:dashboard-analytics:v2'


def order_queryset(user=None):
    queryset = Order.objects.select_related(
        'user',
        'city',
        'vendor',
        'assigned_courier__user',
        'delivery_zone',
        'delivery_zone__city',
        'promo_code',
    ).prefetch_related(
        Prefetch('items', queryset=OrderItem.objects.select_related('product')),
        'payments',
    )
    if staff_has_model_permissions(user, 'orders.view_notificationlog'):
        queryset = queryset.prefetch_related('notification_logs')
    return queryset


def serialize_order(request, instance, *, many=False):
    return OrderSerializer(instance, many=many, context={'request': request}).data


class DeliveryZoneListView(generics.ListAPIView):
    serializer_class = DeliveryZoneSerializer
    permission_classes = [permissions.AllowAny]

    def get_queryset(self):
        queryset = DeliveryZone.objects.filter(is_active=True).select_related('city')
        city = self.request.query_params.get('city')
        if city:
            queryset = queryset.filter(city__slug=city)
        return queryset.order_by('name')


class OrderListView(generics.ListAPIView):
    serializer_class = OrderSerializer
    permission_classes = [permissions.IsAuthenticated]
    # Server-side filters let staff reach any order, not only the newest pages.
    filterset_class = OrderFilter

    def get_queryset(self):
        user = self.request.user
        queryset = order_queryset(user)
        if staff_has_model_permissions(user, 'orders.view_order'):
            return queryset
        return queryset.filter(user=user)


class CreateOrderView(APIView):
    permission_classes = [permissions.IsAuthenticated]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'order_create'

    @transaction.atomic
    def post(self, request):
        checkout_id = None
        fingerprint = ''
        cart = None
        if isinstance(request.data, Mapping) and 'checkout_id' in request.data:
            try:
                checkout_id = serializers.UUIDField().run_validation(request.data['checkout_id'])
            except serializers.ValidationError as exc:
                raise serializers.ValidationError({'checkout_id': exc.detail}) from exc
            try:
                encoded = json.dumps(
                    request.data, cls=DjangoJSONEncoder, sort_keys=True, separators=(',', ':')
                )
            except (TypeError, ValueError) as exc:
                raise serializers.ValidationError(
                    gettext('Checkout must contain serializable fields.')
                ) from exc
            fingerprint = hashlib.sha256(encoded.encode()).hexdigest()
            # The cart is the checkout mutex for this customer, including replays.
            cart = get_cart_for_update(request.user)
            existing = Order.objects.filter(user=request.user, checkout_id=checkout_id).first()
            if existing is not None:
                if existing.checkout_fingerprint != fingerprint:
                    return Response(
                        {
                            'checkout_id': [
                                gettext('This checkout ID was already used for a different order.')
                            ]
                        },
                        status=status.HTTP_409_CONFLICT,
                    )
                return Response(serialize_order(request, existing))

        serializer = CreateOrderSerializer(
            data=request.data,
            context={'request': request},
        )
        serializer.is_valid(raise_exception=True)

        order = services.create_order_from_cart(
            user=request.user,
            locked_cart=cart,
            checkout_id=checkout_id,
            checkout_fingerprint=fingerprint,
            **serializer.validated_data,
        )
        return Response(serialize_order(request, order), status=status.HTTP_201_CREATED)


class OrderDetailView(generics.RetrieveAPIView):
    serializer_class = OrderSerializer
    permission_classes = [permissions.IsAuthenticated, IsOwnerOrAdmin]
    staff_permissions = ('orders.view_order',)
    queryset = order_queryset()


class CancelOrderRequestSerializer(serializers.Serializer):
    reason = serializers.CharField(max_length=500, required=False, allow_blank=True, default='')
    # Only consulted for staff cancelling an order already in fulfillment, where
    # the choice is mandatory. None (not False) when omitted, also for form posts.
    restock = serializers.BooleanField(required=False, allow_null=True, default=None)


class CancelOrderView(APIView):
    """Customers cancel before fulfillment; staff may also close a started order.

    Staff with ``orders.change_order`` can cancel an order that is preparing or
    with the courier when its payment is not ``paid`` (refunded, or a failed
    delivery), giving ``reason`` and ``restock``. Every cancellation is recorded
    in the order history with its actor.
    """

    permission_classes = [permissions.IsAuthenticated, IsOwnerOrAdmin]
    staff_permissions = ('orders.change_order',)
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'order_create'

    def post(self, request, pk):
        order = get_object_or_404(order_queryset(), pk=pk)
        self.check_object_permissions(request, order)
        serializer = CancelOrderRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        as_staff = staff_has_model_permissions(request.user, *self.staff_permissions)
        order = cancel_order(
            order,
            source=OrderEvent.Source.ADMIN if as_staff else OrderEvent.Source.CUSTOMER,
            actor=request.user,
            reason=serializer.validated_data['reason'],
            restock=serializer.validated_data['restock'],
        )
        return Response(serialize_order(request, order_queryset().get(pk=order.pk)))


class UpdateOrderStatusView(generics.UpdateAPIView):
    serializer_class = UpdateOrderStatusSerializer
    permission_classes = [HasStaffModelPermissions]
    staff_permissions = ('orders.change_order',)
    queryset = Order.objects.all()
    http_method_names = ['patch']

    def patch(self, request, *args, **kwargs):
        order = self.get_object()
        serializer = self.get_serializer(order, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        if 'status' not in serializer.validated_data:
            return Response(
                {'status': gettext('A status is required.')}, status=status.HTTP_400_BAD_REQUEST
            )
        change_order_status(
            order,
            serializer.validated_data['status'],
            actor=request.user,
            source=OrderEvent.Source.ADMIN,
        )
        order = order_queryset().get(pk=order.pk)
        return Response(serialize_order(request, order))


class UpdatePaymentStatusView(APIView):
    permission_classes = [HasStaffModelPermissions]
    staff_permissions = ('orders.change_order',)

    def patch(self, request, pk):
        order = get_object_or_404(Order, pk=pk)
        serializer = UpdatePaymentStatusSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        order = update_payment_status(
            order,
            serializer.validated_data['payment_status'],
            payment_provider=serializer.validated_data.get('payment_provider', ''),
            payment_reference=serializer.validated_data.get('payment_reference', ''),
            actor=request.user,
            reason=serializer.validated_data['reason'],
        )
        notifications.notify_committed_payment_status(order)
        order = order_queryset().get(pk=order.pk)
        return Response(serialize_order(request, order))


class PayTestOrderView(APIView):
    permission_classes = [permissions.IsAuthenticated]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'test_payment'

    def post(self, request, pk):
        order = get_object_or_404(Order, pk=pk, user=request.user)
        order = pay_test_order(order)
        notifications.notify_committed_payment_status(order)
        order = order_queryset().get(pk=order.pk)
        return Response(serialize_order(request, order))


class PaymentMethodsView(APIView):
    permission_classes = [permissions.AllowAny]

    def get(self, request):
        return Response(
            {
                'methods': available_payment_methods(),
                'uzs_per_price_unit': str(settings.PAYMENT_UZS_PER_PRICE_UNIT),
            }
        )


class InitializePaymentView(APIView):
    permission_classes = [permissions.IsAuthenticated]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'payment_create'

    def post(self, request, pk):
        order = get_object_or_404(Order, pk=pk, user=request.user)
        serializer = InitializePaymentSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        idempotency_key = request.headers.get('Idempotency-Key') or serializer.validated_data.get(
            'idempotency_key', ''
        )
        payment, created = initialize_payment(
            order,
            provider_name=serializer.validated_data.get('provider', ''),
            idempotency_key=idempotency_key,
        )
        return Response(
            PaymentAttemptSerializer(payment).data,
            status=status.HTTP_201_CREATED if created else status.HTTP_200_OK,
        )


class PaymentDetailView(generics.RetrieveAPIView):
    permission_classes = [permissions.IsAuthenticated]
    serializer_class = PaymentAttemptSerializer
    lookup_field = 'public_id'
    lookup_url_kwarg = 'payment_id'

    def get_queryset(self):
        queryset = PaymentAttempt.objects.select_related('order').filter(
            order_id=self.kwargs['pk'],
        )
        if staff_has_model_permissions(self.request.user, 'orders.view_order'):
            return queryset
        return queryset.filter(order__user=self.request.user)


class PaymeWebhookView(APIView):
    authentication_classes = []
    permission_classes = [permissions.AllowAny]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'payment_webhook'

    def http_method_not_allowed(self, request, *args, **kwargs):
        return Response(payme_error(None, -32300, 'Only POST requests are accepted.'))

    def post(self, request):
        try:
            payload = json.loads(request.body.decode('utf-8'))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return Response(payme_error(None, -32700, 'JSON parsing error.'))
        request_id = payload.get('id') if isinstance(payload, dict) else None
        provider = get_payment_provider('payme')
        if not provider.is_configured():
            return Response(payme_error(request_id, -32504, 'Authentication failed.'))
        authorization = request.META.get('HTTP_AUTHORIZATION', '')
        if not payme_authenticated(authorization):
            return Response(payme_error(request_id, -32504, 'Authentication failed.'))
        if not settings.DEBUG and settings.PAYME_ALLOWED_IPS and not payme_source_allowed(request):
            return Response(payme_error(request_id, -32504, 'Authentication failed.'))
        return Response(provider.handle_webhook(payload))


def payme_source_allowed(request) -> bool:
    """Whether the caller, resolved through the trusted proxies, is a Paycom address.

    The address comes from ``get_client_ip``: the X-Forwarded-For entry that the
    outermost trusted proxy appended (``API_THROTTLE_PROXY_COUNT`` from the
    right), or the socket peer when no proxy is configured. A chain shorter than
    the proxy count means a trusted hop did not append, leaving only
    caller-supplied entries, so the request is rejected rather than falling back
    to one of them. Allowlist entries may be addresses or CIDR networks.
    """
    proxies = trusted_proxy_count()
    if proxies:
        chain = [
            hop for hop in request.META.get('HTTP_X_FORWARDED_FOR', '').split(',') if hop.strip()
        ]
        if len(chain) < proxies:
            return False
    address = _parse_ip_address(get_client_ip(request))
    if address is None:
        return False
    return any(address in network for network in _payme_allowed_networks())


def _parse_ip_address(value):
    try:
        address = ipaddress.ip_address((value or '').strip())
    except ValueError:
        return None
    if address.version == 6 and address.ipv4_mapped:
        return address.ipv4_mapped
    return address


def _payme_allowed_networks():
    networks = []
    for entry in settings.PAYME_ALLOWED_IPS:
        try:
            networks.append(ipaddress.ip_network(str(entry).strip(), strict=False))
        except ValueError:
            logger.warning('Ignoring invalid PAYME_ALLOWED_IPS entry %r.', entry)
    return networks


class ClickWebhookBaseView(APIView):
    authentication_classes = []
    permission_classes = [permissions.AllowAny]
    parser_classes = [FormParser]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'payment_webhook'


class ClickPrepareWebhookView(ClickWebhookBaseView):
    def post(self, request):
        provider = get_payment_provider('click')
        if not provider.is_configured():
            return Response(click_response(-8))
        return Response(provider.handle_webhook(request.data.dict()))


class ClickCompleteWebhookView(ClickWebhookBaseView):
    def post(self, request):
        provider = get_payment_provider('click')
        if not provider.is_configured():
            return Response(click_response(-8))
        return Response(provider.handle_webhook(request.data.dict()))


class AssignCourierView(APIView):
    permission_classes = [HasStaffModelPermissions]
    staff_permissions = ('orders.change_order',)

    def patch(self, request, pk):
        order = get_object_or_404(Order, pk=pk)
        serializer = AssignCourierSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        courier_id = serializer.validated_data.get('courier_id')
        courier = None
        if courier_id:
            courier = get_object_or_404(Courier, pk=courier_id, is_active=True)
        assign_order_courier(order, courier)
        order = order_queryset().get(pk=order.pk)
        return Response(serialize_order(request, order))


class RepeatOrderView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsOwnerOrAdmin]
    staff_permissions = ('orders.view_order',)

    def post(self, request, pk):
        order = get_object_or_404(order_queryset(), pk=pk)
        self.check_object_permissions(request, order)
        return Response(repeat_order_to_cart(order, request.user))


class AdminDashboardView(APIView):
    permission_classes = [HasStaffModelPermissions]
    staff_permissions = ('orders.view_order', 'products.view_product')

    def get(self, request):
        # The shop's business day, the same Asia/Tashkent calendar as delivery
        # dates and the admin's overdue filter, not the server's UTC date.
        analytics = dashboard_analytics(business_today())
        # Live on every poll: the queue's serialization depends on the viewer's
        # permissions, and the product lists change without touching orders.
        delivery_queue = order_queryset(request.user).filter(
            status__in=ACTIVE_FULFILLMENT_STATUSES
        )[:10]
        low_stock_products = Product.objects.filter(
            is_available=True,
            stock__gt=0,
            stock__lte=F('low_stock_threshold'),
        ).order_by('stock', 'name')[:10]
        out_of_stock_products = Product.objects.filter(
            is_available=True,
            stock=0,
        ).order_by('name')[:10]
        unavailable_products = Product.objects.filter(
            is_available=False,
        ).order_by('name')[:10]

        data = {
            **analytics['overview'],
            'low_stock_products': [_product_summary(product) for product in low_stock_products],
            'out_of_stock_products': [
                _product_summary(product) for product in out_of_stock_products
            ],
            'unavailable_products': [_product_summary(product) for product in unavailable_products],
            'best_selling_products': analytics['best_selling_products'],
            'revenue_by_day': analytics['revenue_by_day'],
            'orders_by_status': analytics['orders_by_status'],
            'payment_status_summary': analytics['payment_status_summary'],
            'city_order_summary': _city_order_summary(analytics['city_order_summary']),
            'top_customers': analytics['top_customers'],
            'delivery_queue': serialize_order(request, delivery_queue, many=True),
        }
        return Response(data)


def dashboard_analytics(today) -> dict:
    """Order analytics for the staff dashboard, reused until any order changes.

    The cache key combines the business date with the newest order id and the
    latest ``updated_at``. Both are index-backed MAX lookups, so a poll that
    finds nothing new costs one cheap query instead of several full-table
    aggregates, while a created or saved order normally yields a new key at
    once. Changes that move neither marker (writes that bypass ``save()``, or a
    transaction committing after a later one) show up within the cache
    timeout. The analytics are computed after the key, so a cached value is
    never older than its key. Only global figures are cached, nothing that
    depends on the viewer.
    """
    marker = Order.objects.aggregate(last_id=Max('id'), last_change=Max('updated_at'))
    last_change = marker['last_change']
    key = ':'.join(
        (
            _DASHBOARD_ANALYTICS_CACHE_PREFIX,
            today.isoformat(),
            str(marker['last_id'] or 0),
            last_change.isoformat() if last_change else '-',
        )
    )
    analytics = _cache_get(key)
    if analytics is None:
        analytics = _compute_dashboard_analytics(today)
        timeout = getattr(
            settings, 'ORDER_DASHBOARD_CACHE_SECONDS', DASHBOARD_ANALYTICS_CACHE_SECONDS
        )
        _cache_set(key, analytics, timeout)
    return analytics


def _compute_dashboard_analytics(today) -> dict:
    # Explicit Asia/Tashkent boundaries: ``__date`` lookups would use the
    # server's TIME_ZONE (UTC) and put 00:00-05:00 local orders on the wrong day.
    today_start, tomorrow_start = business_day_bounds(today)
    month_start = business_day_start(today.replace(day=1))
    created_today = Q(created_at__gte=today_start, created_at__lt=tomorrow_start)
    paid_today = Q(paid_at__gte=today_start, paid_at__lt=tomorrow_start)
    active_orders = Order.objects.exclude(status=Order.Status.CANCELLED)
    paid = Q(payment_status=Order.PaymentStatus.PAID)
    paid_orders = active_orders.filter(paid)
    statuses = [value for value in Order.Status.values if value != Order.Status.CANCELLED]
    payment_statuses = list(Order.PaymentStatus.values)
    # One scan for the headline figures and both status breakdowns.
    totals = active_orders.aggregate(
        today_orders=Count('pk', filter=created_today),
        total_revenue_today=Sum('total_price', filter=paid & paid_today),
        total_revenue_month=Sum('total_price', filter=paid & Q(paid_at__gte=month_start)),
        **{f'count_status_{value}': Count('pk', filter=Q(status=value)) for value in statuses},
        **{
            f'count_payment_{value}': Count('pk', filter=Q(payment_status=value))
            for value in payment_statuses
        },
    )
    best_selling = (
        OrderItem.objects.filter(order__in=paid_orders)
        .values('product_name')
        .annotate(
            quantity_sold=Sum('quantity'),
            revenue=Sum(
                ExpressionWrapper(
                    F('product_price') * F('quantity'),
                    output_field=DecimalField(max_digits=12, decimal_places=2),
                )
            ),
        )
        .order_by('-quantity_sold')[:10]
    )
    revenue_by_day = (
        paid_orders.annotate(day=TruncDate('paid_at', tzinfo=BUSINESS_TIME_ZONE))
        .values('day')
        .annotate(
            revenue=Coalesce(
                Sum('total_price'),
                Value(Decimal('0.00'), output_field=DecimalField()),
            ),
            orders=Count('id'),
        )
        .order_by('-day')[:14]
    )
    city_order_summary = (
        active_orders.values('city__name').annotate(count=Count('id')).order_by('-count')[:10]
    )
    top_customers = (
        paid_orders.values('user__email', 'user__username')
        .annotate(
            orders=Count('id'),
            revenue=Coalesce(
                Sum('total_price'),
                Value(Decimal('0.00'), output_field=DecimalField()),
            ),
        )
        .order_by('-revenue', 'user__email')[:10]
    )
    status_counts = {value: totals[f'count_status_{value}'] for value in statuses}
    payment_counts = {value: totals[f'count_payment_{value}'] for value in payment_statuses}
    return {
        'overview': {
            'today_orders': totals['today_orders'],
            'pending_orders': status_counts[Order.Status.PENDING],
            'confirmed_orders': status_counts[Order.Status.CONFIRMED],
            'preparing_orders': status_counts[Order.Status.PREPARING],
            'delivered_orders': status_counts[Order.Status.DELIVERED],
            'total_revenue_today': _money(totals['total_revenue_today']),
            'total_revenue_month': _money(totals['total_revenue_month']),
        },
        'best_selling_products': [
            {
                'product_name': item['product_name'],
                'quantity_sold': item['quantity_sold'] or 0,
                'revenue': _money(item['revenue']),
            }
            for item in best_selling
        ],
        'revenue_by_day': [
            {
                'date': item['day'].isoformat() if item['day'] else None,
                'revenue': _money(item['revenue']),
                'orders': item['orders'],
            }
            for item in revenue_by_day
        ],
        # Like a GROUP BY, list only the values that occur.
        'orders_by_status': [
            {'status': value, 'count': count} for value, count in status_counts.items() if count
        ],
        'payment_status_summary': [
            {'payment_status': value, 'count': count}
            for value, count in payment_counts.items()
            if count
        ],
        # No label for orders without a city: the cached figures are shared by
        # viewers in every language, so _city_order_summary adds it per request.
        'city_order_summary': [
            {'city': item['city__name'], 'count': item['count']} for item in city_order_summary
        ],
        'top_customers': [
            {
                'email': item['user__email'],
                'username': item['user__username'],
                'orders': item['orders'],
                'revenue': _money(item['revenue']),
            }
            for item in top_customers
        ],
    }


def _city_order_summary(rows):
    """The cached city counts, with orders without a city labelled in the request language."""
    return [{'city': row['city'] or gettext('Unassigned'), 'count': row['count']} for row in rows]


def _cache_get(key):
    # The dashboard must keep working when the shared cache is unreachable.
    try:
        return cache.get(key)
    except Exception:
        logger.warning('Dashboard analytics cache read failed; computing live.', exc_info=True)
        return None


def _cache_set(key, value, timeout) -> None:
    try:
        cache.set(key, value, timeout)
    except Exception:
        logger.warning('Dashboard analytics cache write failed.', exc_info=True)


def _product_summary(product):
    return {
        'id': product.id,
        'name': product.name,
        'slug': product.slug,
        'stock': product.stock,
        'low_stock_threshold': product.low_stock_threshold,
        'is_available': product.is_available,
        'stock_status': product.stock_status,
    }


def _money(value):
    return f'{Decimal(value or 0):.2f}'
