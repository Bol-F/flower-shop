from datetime import timedelta

from django import forms
from django.conf import settings
from django.contrib import admin, messages
from django.contrib.admin import helpers
from django.core.exceptions import PermissionDenied
from django.db import transaction
from django.template.response import TemplateResponse
from django.urls import path
from django.utils import translation
from django.utils.formats import date_format
from django.utils.html import format_html
from django.utils.translation import gettext_lazy as _
from rest_framework.exceptions import ValidationError

from apps.marketplace.models import Courier

from . import notifications
from .business_day import BusinessTimeZoneAdminMixin, business_now, business_today
from .delivery_schedule import available_delivery_slots
from .fulfillment import (
    IN_FULFILLMENT_STATUSES,
    TERMINAL_STATUSES,
    assign_order_courier,
    cancel_order,
    change_order_status,
    needing_staff_decision,
)
from .models import (
    DeliveryZone,
    NotificationLog,
    Order,
    OrderEvent,
    OrderItem,
    PaymentAttempt,
    PaymentEvent,
)
from .payments import record_click_refund, update_payment_status

# Delivery and recipient details are history once an order is delivered or cancelled.
CLOSED_ORDER_READONLY_FIELDS = (
    'delivery_date',
    'delivery_time_slot',
    'delivery_address',
    'delivery_lat',
    'delivery_lng',
    'shipping_address',
    'phone',
    'recipient_name',
    'recipient_phone',
    'gift_note',
    'call_recipient_before_delivery',
)


def _history_status(order):
    """An order's status label for the admin history, which stays in English.

    LogEntry change messages are stored text, so they are written in the
    default language whatever language the staff member works in.
    """
    with translation.override(settings.LANGUAGE_CODE):
        return str(order.get_status_display())


class AssignCourierForm(forms.Form):
    courier = forms.ModelChoiceField(
        label=_('On-duty courier'),
        queryset=Courier.objects.filter(is_active=True)
        .exclude(current_status=Courier.Status.OFFLINE)
        .select_related('user', 'city'),
    )


class CancelStartedOrdersForm(forms.Form):
    reason = forms.CharField(
        label=_('Reason'),
        max_length=500,
        widget=forms.Textarea(attrs={'rows': 3}),
        help_text=_('Recorded in the order history, for example "Refunded by Payme".'),
    )
    restock = forms.TypedChoiceField(
        label=_('Items'),
        choices=(
            ('1', _('Return the items to stock')),
            ('0', _('Write the items off (already used or lost)')),
        ),
        coerce=lambda value: value == '1',
        widget=forms.RadioSelect,
    )


class RecordClickRefundForm(forms.Form):
    reason = forms.CharField(
        label=_('Reason'),
        max_length=500,
        widget=forms.Textarea(attrs={'rows': 3}),
        help_text=_('Recorded in the payment history, for example "Bouquet unavailable".'),
    )
    refund_reference = forms.CharField(
        label=_('Click refund reference'),
        max_length=100,
        required=False,
        help_text=_('Optional: the reference the Click merchant cabinet shows for the refund.'),
    )
    confirm = forms.BooleanField(
        label=_('I have already refunded these payments in the Click merchant cabinet.'),
    )

    def clean_reason(self):
        reason = self.cleaned_data['reason'].strip()
        if not reason:
            raise forms.ValidationError(_('Give a reason for the refund.'))
        return reason


class OrderAdminForm(forms.ModelForm):
    class Meta:
        model = Order
        fields = '__all__'

    def clean(self):
        cleaned = super().clean()
        self._refuse_details_of_closed_order()
        if {'delivery_date', 'delivery_time_slot'} & set(self.changed_data):
            self._clean_delivery_schedule(cleaned)
        if {'delivery_lat', 'delivery_lng'} & set(self.changed_data):
            lat = cleaned.get('delivery_lat')
            lng = cleaned.get('delivery_lng')
            if (lat is None) != (lng is None):
                self.add_error('delivery_lat', _('Set both map coordinates, or clear both.'))
        return cleaned

    def _refuse_details_of_closed_order(self):
        """Refuse delivery details sent for an order that closed while its page was open.

        The page of a delivered or cancelled order has no inputs for them, so they
        come from a page opened earlier, for example before the reservation sweep
        cancelled the order. The form ignores read-only fields, so without this
        check the admin would report a dropped reschedule as saved.
        """
        if self.instance.status in TERMINAL_STATUSES and any(
            self.add_prefix(name) in self.data for name in CLOSED_ORDER_READONLY_FIELDS
        ):
            raise forms.ValidationError(
                _(
                    'Nothing was saved. This order is now marked "%(status)s", so its delivery '
                    'and recipient details can no longer be changed. You can still edit its notes.'
                ),
                code='order_closed',
                params={'status': self.instance.get_status_display()},
            )

    def _clean_delivery_schedule(self, cleaned):
        """Apply checkout's Asia/Tashkent date and delivery-window rules to a reschedule.

        Runs only when staff change the date or window, so unrelated edits to an
        overdue order still save. Checkout's preparation time and latest date do
        not apply: staff know what the florist can still manage.
        """
        now = business_now()
        delivery_date = cleaned.get('delivery_date')
        delivery_time_slot = cleaned.get('delivery_time_slot')
        if (
            'delivery_date' in self.changed_data
            and delivery_date
            and delivery_date < business_today(now)
        ):
            self.add_error('delivery_date', _('Delivery date cannot be in the past.'))
            return
        if (
            delivery_date
            and delivery_time_slot
            and delivery_time_slot
            not in available_delivery_slots(delivery_date, now=now, lead_time=timedelta(0))
        ):
            self.add_error(
                'delivery_time_slot',
                _('This delivery window has ended. Choose another time or date (Tashkent time).'),
            )


class OrderItemInline(admin.TabularInline):
    model = OrderItem
    extra = 0
    readonly_fields = ('product', 'product_name', 'product_price', 'quantity', 'subtotal')
    can_delete = False

    def get_queryset(self, request):
        return super().get_queryset(request).select_related('product')

    @admin.display(description=_('Subtotal'))
    def subtotal(self, obj):
        return obj.subtotal

    def has_add_permission(self, request, obj=None):
        return False


class NotificationLogInline(admin.TabularInline):
    model = NotificationLog
    extra = 0
    readonly_fields = (
        'event_type',
        'channel',
        'recipient',
        'subject',
        'status',
        'message',
        'error_message',
        'created_at',
        'sent_at',
    )
    can_delete = False

    def has_add_permission(self, request, obj=None):
        return False


class OrderEventInline(admin.TabularInline):
    model = OrderEvent
    extra = 0
    fields = (
        'kind',
        'source',
        'status_from',
        'status_to',
        'actor',
        'note',
        'metadata',
        'created_at',
    )
    readonly_fields = fields
    can_delete = False

    def get_queryset(self, request):
        return super().get_queryset(request).select_related('actor')

    def has_add_permission(self, request, obj=None):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


class PaymentAttemptInline(admin.TabularInline):
    model = PaymentAttempt
    extra = 0
    fields = ('public_id', 'provider', 'amount', 'currency', 'status', 'paid_at', 'created_at')
    readonly_fields = fields
    can_delete = False
    show_change_link = True

    def has_add_permission(self, request, obj=None):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


class PaymentEventInline(admin.TabularInline):
    model = PaymentEvent
    extra = 0
    fields = ('source', 'event_type', 'status_from', 'status_to', 'message', 'actor', 'created_at')
    readonly_fields = fields
    can_delete = False
    ordering = ('-created_at',)

    def get_queryset(self, request):
        return super().get_queryset(request).select_related('actor')

    def has_add_permission(self, request, obj=None):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


class CourierListFilter(admin.RelatedFieldListFilter):
    """Courier choices without one user query per courier (Courier.__str__ reads the email)."""

    def field_choices(self, field, request, model_admin):
        couriers = Courier.objects.select_related('user').complex_filter(
            field.get_limit_choices_to()
        )
        ordering = self.field_admin_ordering(field, request, model_admin)
        if ordering:
            couriers = couriers.order_by(*ordering)
        return [(courier.pk, str(courier)) for courier in couriers]


class OrderAttentionFilter(admin.SimpleListFilter):
    title = _('Needs attention')
    parameter_name = 'attention'

    def lookups(self, request, model_admin):
        return (
            ('payment', _('Awaiting card payment')),
            ('cash', _('Cash to collect')),
            ('courier', _('Courier not assigned')),
            ('overdue', _('Delivery overdue')),
            ('refund', _('Refunded or unpaid in fulfilment: needs a staff decision')),
        )

    def queryset(self, request, queryset):
        if self.value() not in {'payment', 'cash', 'courier', 'overdue', 'refund'}:
            return queryset
        active = queryset.exclude(status__in=(Order.Status.DELIVERED, Order.Status.CANCELLED))
        if self.value() == 'refund':
            # Such orders can neither advance nor be paid again, and keep their
            # stock reserved until staff cancel them. The staff order list
            # offers the same set as needs_decision=true.
            return needing_staff_decision(queryset)
        if self.value() == 'payment':
            return active.exclude(payment_method=Order.PaymentMethod.CASH).filter(
                payment_status__in=(
                    Order.PaymentStatus.UNPAID,
                    Order.PaymentStatus.PENDING,
                    Order.PaymentStatus.FAILED,
                )
            )
        if self.value() == 'cash':
            return queryset.filter(
                payment_method=Order.PaymentMethod.CASH,
                payment_status=Order.PaymentStatus.UNPAID,
            ).exclude(status=Order.Status.CANCELLED)
        if self.value() == 'courier':
            return active.filter(assigned_courier__isnull=True)
        return active.filter(delivery_date__lt=business_today())


@admin.register(DeliveryZone)
class DeliveryZoneAdmin(admin.ModelAdmin):
    list_display = ('name', 'city', 'fee', 'is_active', 'requires_manual_confirmation')
    list_filter = ('city', 'is_active', 'requires_manual_confirmation')
    search_fields = ('name', 'city__name', 'description')
    search_help_text = _('Find delivery zones by name, city, or description.')
    list_per_page = 25
    list_editable = ('city', 'fee', 'is_active', 'requires_manual_confirmation')
    list_select_related = ('city',)

    def formfield_for_foreignkey(self, db_field, request, **kwargs):
        formfield = super().formfield_for_foreignkey(db_field, request, **kwargs)
        if db_field.name == 'city' and formfield is not None:
            # list_editable copies this field into every row; evaluate the
            # cities once per request instead of once per rendered select.
            formfield.choices = list(formfield.choices)
        return formfield


@admin.register(NotificationLog)
class NotificationLogAdmin(BusinessTimeZoneAdminMixin, admin.ModelAdmin):
    list_display = (
        'id',
        'related_order',
        'event_type',
        'channel',
        'recipient',
        'status',
        'created_at',
        'sent_at',
    )
    list_filter = ('event_type', 'channel', 'status', 'created_at')
    list_select_related = ('related_order__user',)
    list_per_page = 25
    search_help_text = _('Find notifications by order number, recipient, or message.')
    search_fields = (
        'related_order__id',
        'recipient',
        'subject',
        'message',
        'error_message',
    )
    readonly_fields = (
        'related_order',
        'event_type',
        'channel',
        'recipient',
        'subject',
        'status',
        'message',
        'error_message',
        'created_at',
        'sent_at',
    )

    def has_add_permission(self, request):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


@admin.register(Order)
class OrderAdmin(BusinessTimeZoneAdminMixin, admin.ModelAdmin):
    change_list_template = 'admin/orders/order/change_list.html'
    form = OrderAdminForm
    list_display = (
        'id',
        'recipient_name',
        'status',
        'payment_badge',
        'delivery_schedule',
        'assigned_courier',
        'total_price',
    )
    list_display_links = ('id', 'recipient_name')
    list_filter = (
        OrderAttentionFilter,
        'city',
        'vendor',
        ('assigned_courier', CourierListFilter),
        'status',
        'payment_method',
        'payment_status',
        'payment_provider',
        'delivery_zone',
        'delivery_requires_confirmation',
        'delivery_date',
        'delivery_time_slot',
        'created_at',
    )
    search_fields = (
        'id',
        'user__email',
        'user__username',
        'phone',
        'shipping_address',
        'delivery_address',
        'recipient_name',
        'recipient_phone',
        'delivery_zone__name',
        'city__name',
        'vendor__name',
    )
    search_help_text = _(
        'Find an order by number, customer, recipient, phone, address, or florist.'
    )
    date_hierarchy = 'created_at'
    list_per_page = 25
    readonly_fields = (
        'user',
        'city',
        'vendor',
        'status',
        'payment_method',
        'promo_code',
        'delivery_zone',
        'delivery_requires_confirmation',
        'assigned_courier',
        'courier_assigned_at',
        'courier_picked_up_at',
        'delivered_at',
        'delivery_fee',
        'discount_amount',
        'total_price',
        'loyalty_points_earned',
        'map_preview',
        'payment_status',
        'payment_provider',
        'payment_reference',
        'paid_at',
        'inventory_released_at',
        'created_at',
        'updated_at',
    )
    inlines = (OrderItemInline, PaymentAttemptInline, OrderEventInline, NotificationLogInline)
    actions = (
        'mark_cash_paid',
        'assign_courier',
        'mark_confirmed',
        'mark_preparing',
        'mark_courier_picked_up',
        'mark_delivered',
        'cancel_started_orders',
        'record_click_refunds',
    )

    fieldsets = (
        (
            _('Order details'),
            {
                'fields': (
                    'user',
                    'city',
                    'vendor',
                    'status',
                ),
            },
        ),
        (
            _('Payment & totals'),
            {
                'fields': (
                    'payment_method',
                    'payment_status',
                    'payment_provider',
                    'payment_reference',
                    'paid_at',
                    'promo_code',
                    'discount_amount',
                    'delivery_fee',
                    'total_price',
                    'loyalty_points_earned',
                ),
            },
        ),
        (
            _('Delivery'),
            {
                'fields': (
                    'assigned_courier',
                    'courier_assigned_at',
                    'courier_picked_up_at',
                    'delivered_at',
                    'delivery_date',
                    'delivery_time_slot',
                    'delivery_address',
                    'delivery_zone',
                    'delivery_requires_confirmation',
                    ('delivery_lat', 'delivery_lng'),
                    'map_preview',
                    'shipping_address',
                    'phone',
                    'notes',
                ),
            },
        ),
        (
            _('Recipient'),
            {
                'fields': (
                    'recipient_name',
                    'recipient_phone',
                    'gift_note',
                    'call_recipient_before_delivery',
                ),
            },
        ),
        (_('Timestamps'), {'fields': ('created_at', 'updated_at'), 'classes': ('collapse',)}),
    )

    def get_queryset(self, request):
        # ChangeList skips list_select_related once a queryset already has
        # select_related, so every join the list rows and __str__ need is here.
        # Keep aggregates out: the dashboard and every changelist count reuse
        # this queryset.
        return (
            super()
            .get_queryset(request)
            .select_related('user', 'city', 'vendor', 'assigned_courier__user', 'delivery_zone')
        )

    @transaction.atomic
    def get_object(self, request, object_id, from_field=None):
        obj = super().get_object(request, object_id, from_field)
        if obj is not None and request.method == 'POST':
            # The surrounding Django change-form transaction retains this lock.
            # Lock only the order row: FOR UPDATE cannot target the nullable
            # side of the list queryset's outer joins on PostgreSQL.
            return Order.objects.using(obj._state.db).select_for_update().filter(pk=obj.pk).first()
        return obj

    @transaction.atomic
    def save_model(self, request, obj, form, change):
        if not change:
            raise PermissionDenied
        current = Order.objects.select_for_update().get(pk=obj.pk)
        editable = set(form.fields) - set(self.get_readonly_fields(request, current))
        concrete_fields = {
            field.name for field in Order._meta.concrete_fields if not field.primary_key
        }
        changed_fields = set(form.changed_data) & editable & concrete_fields
        if changed_fields:
            for field in changed_fields:
                setattr(current, field, getattr(obj, field))
            # A full model save also writes readonly columns from its old
            # snapshot, potentially undoing payment or fulfillment updates.
            current.save(update_fields=changed_fields | {'updated_at'})
        obj.refresh_from_db()

    def has_delete_permission(self, request, obj=None):
        """Keep order and payment audit history intact."""
        return False

    def has_add_permission(self, request):
        """Orders must reserve inventory and calculate totals through checkout."""
        return False

    def get_readonly_fields(self, request, obj=None):
        fields = super().get_readonly_fields(request, obj)
        if obj and obj.status in TERMINAL_STATUSES:
            return (*fields, *CLOSED_ORDER_READONLY_FIELDS)
        return fields

    def get_urls(self):
        urls = super().get_urls()
        custom_urls = [
            path(
                'delivery-map/',
                self.admin_site.admin_view(self.delivery_map_view),
                name='orders_order_delivery_map',
            ),
        ]
        return custom_urls + urls

    def delivery_map_view(self, request):
        if not self.has_module_permission(request) or not self.has_view_or_change_permission(
            request
        ):
            raise PermissionDenied

        orders = (
            self.get_queryset(request)
            .select_related('user')
            .exclude(delivery_lat__isnull=True)
            .exclude(delivery_lng__isnull=True)
            .order_by('-created_at')[:200]
        )
        orders_data = [
            {
                'id': order.id,
                'label': _('Order #%(number)s') % {'number': order.id},
                'customer': order.user.email,
                'status': order.get_status_display(),
                'address': order.delivery_address or order.shipping_address,
                'lat': float(order.delivery_lat),
                'lng': float(order.delivery_lng),
            }
            for order in orders
        ]
        context = {
            **self.admin_site.each_context(request),
            'title': _('Delivery map'),
            'orders_data': orders_data,
            'opts': self.model._meta,
        }
        return TemplateResponse(request, 'admin/orders/order/delivery_map.html', context)

    @admin.display(description=_('Map'))
    def map_preview(self, obj):
        if obj.delivery_lat is None or obj.delivery_lng is None:
            return _('No map point selected')

        lat = float(obj.delivery_lat)
        lng = float(obj.delivery_lng)
        bbox = f'{lng - 0.01},{lat - 0.01},{lng + 0.01},{lat + 0.01}'
        embed_url = (
            'https://www.openstreetmap.org/export/embed.html'
            f'?bbox={bbox}&layer=mapnik&marker={lat},{lng}'
        )
        open_url = f'https://www.openstreetmap.org/?mlat={lat}&mlon={lng}#map=16/{lat}/{lng}'
        return format_html(
            '<p><a href="{}" target="_blank" rel="noopener">{}</a></p>'
            '<iframe src="{}" width="100%" height="240" '
            'style="border:1px solid #ddd;border-radius:8px"></iframe>',
            open_url,
            _('Open in OpenStreetMap'),
            embed_url,
        )

    @admin.display(description=_('Delivery'), ordering='delivery_date')
    def delivery_schedule(self, obj):
        return format_html(
            '<span class="flower-delivery-date">{}</span><small class="flower-delivery-slot">{}</small>',
            date_format(obj.delivery_date, 'j M Y') if obj.delivery_date else '—',
            obj.get_delivery_time_slot_display(),
        )

    @admin.display(description=_('Payment'), ordering='payment_status')
    def payment_badge(self, obj):
        tones = {
            Order.PaymentStatus.PAID: 'success',
            Order.PaymentStatus.FAILED: 'danger',
            Order.PaymentStatus.PENDING: 'warning',
            Order.PaymentStatus.UNPAID: 'warning',
            Order.PaymentStatus.REFUNDED: 'neutral',
        }
        return format_html(
            '<span class="flower-badge flower-badge--{}">{} · {}</span>',
            tones.get(obj.payment_status, 'neutral'),
            obj.get_payment_method_display(),
            obj.get_payment_status_display(),
        )

    @admin.action(description=_('Mark selected cash orders as paid'), permissions=['change'])
    def mark_cash_paid(self, request, queryset):
        updated = 0
        skipped = []
        for order in queryset.select_related('user'):
            if (
                order.payment_method != Order.PaymentMethod.CASH
                or order.payment_status == Order.PaymentStatus.PAID
            ):
                skipped.append(order.id)
                continue
            try:
                order = update_payment_status(
                    order,
                    Order.PaymentStatus.PAID,
                    payment_provider='cash',
                    actor=request.user,
                    # Stored in the payment history, which stays in English.
                    reason='Cash payment recorded in Django administration.',
                )
            except ValidationError:
                skipped.append(order.id)
                continue
            notifications.notify_committed_payment_status(order)
            self.log_change(request, order, 'Cash payment marked paid')
            updated += 1
        self._action_feedback(request, updated, skipped, _('Cash payment recorded'))

    @admin.action(
        description=_('Assign an on-duty courier to selected orders'), permissions=['change']
    )
    def assign_courier(self, request, queryset):
        selected_ids = list(queryset.values_list('pk', flat=True))
        if not selected_ids:
            return None
        if len(selected_ids) > 200:
            self.message_user(request, _('Select at most 200 orders at a time.'), messages.ERROR)
            return None
        form = AssignCourierForm(request.POST if 'apply' in request.POST else None)
        if 'apply' in request.POST and form.is_valid():
            courier = form.cleaned_data['courier']
            updated = 0
            skipped = []
            for order in queryset:
                try:
                    order, changed = assign_order_courier(order, courier)
                except ValidationError:
                    skipped.append(order.id)
                    continue
                if changed:
                    self.log_change(request, order, 'Courier assigned')
                    updated += 1
                else:
                    skipped.append(order.id)
            self._action_feedback(request, updated, skipped, _('Courier assigned'))
            return None
        context = {
            **self.admin_site.each_context(request),
            'title': _('Assign courier'),
            'opts': self.model._meta,
            'form': form,
            'orders': queryset,
            'selected_ids': selected_ids,
            'action_checkbox_name': helpers.ACTION_CHECKBOX_NAME,
        }
        return TemplateResponse(request, 'admin/orders/order/assign_courier.html', context)

    @admin.action(description=_('Mark selected orders as confirmed'), permissions=['change'])
    def mark_confirmed(self, request, queryset):
        self._mark_status(request, queryset, Order.Status.CONFIRMED)

    @admin.action(description=_('Mark selected orders as preparing'), permissions=['change'])
    def mark_preparing(self, request, queryset):
        self._mark_status(request, queryset, Order.Status.PREPARING)

    @admin.action(
        description=_('Mark selected orders as courier picked up'), permissions=['change']
    )
    def mark_courier_picked_up(self, request, queryset):
        self._mark_status(request, queryset, Order.Status.COURIER_PICKED_UP)

    @admin.action(description=_('Mark selected orders as delivered'), permissions=['change'])
    def mark_delivered(self, request, queryset):
        self._mark_status(request, queryset, Order.Status.DELIVERED)

    def _mark_status(self, request, queryset, status):
        updated = 0
        skipped = []
        for order in queryset:
            try:
                order, changed = change_order_status(
                    order, status, actor=request.user, source=OrderEvent.Source.ADMIN
                )
            except ValidationError:
                skipped.append(order.id)
                continue
            if changed:
                self.log_change(
                    request, order, f'Fulfillment status changed to {_history_status(order)}'
                )
                updated += 1
            else:
                skipped.append(order.id)
        self._action_feedback(request, updated, skipped, _('Fulfillment status updated'))

    @admin.action(
        description=_('Cancel selected orders in fulfilment (refunded or failed delivery)'),
        permissions=['change'],
    )
    def cancel_started_orders(self, request, queryset):
        """Close preparing or courier orders whose payment no longer stands.

        Staff give a reason and decide whether the items return to stock; paid
        orders and orders with a payment confirmation in progress are skipped.
        """
        selected_ids = list(queryset.order_by('pk').values_list('pk', flat=True))
        if not selected_ids:
            return None
        if len(selected_ids) > 200:
            self.message_user(request, _('Select at most 200 orders at a time.'), messages.ERROR)
            return None
        form = CancelStartedOrdersForm(request.POST if 'apply' in request.POST else None)
        if 'apply' in request.POST and form.is_valid():
            reason = form.cleaned_data['reason']
            restock = form.cleaned_data['restock']
            updated = 0
            skipped = []
            for order in queryset.order_by('pk'):
                if order.status not in IN_FULFILLMENT_STATUSES:
                    skipped.append(order.id)
                    continue
                try:
                    order = cancel_order(
                        order,
                        source=OrderEvent.Source.ADMIN,
                        actor=request.user,
                        reason=reason,
                        restock=restock,
                    )
                except ValidationError:
                    skipped.append(order.id)
                    continue
                outcome = 'items returned to stock' if restock else 'items written off'
                self.log_change(
                    request, order, f'Cancelled during fulfilment ({outcome}): {reason}'
                )
                updated += 1
            self._action_feedback(request, updated, skipped, _('Order cancelled'))
            return None
        context = {
            **self.admin_site.each_context(request),
            'title': _('Cancel orders in fulfilment'),
            'opts': self.model._meta,
            'form': form,
            'orders': queryset.order_by('pk'),
            'selected_ids': selected_ids,
            'action_checkbox_name': helpers.ACTION_CHECKBOX_NAME,
        }
        return TemplateResponse(request, 'admin/orders/order/cancel_started_orders.html', context)

    def has_record_refund_permission(self, request):
        """Recording a refund changes the order and its payment attempt."""
        return request.user.has_perms(('orders.change_order', 'orders.change_paymentattempt'))

    @admin.action(
        description=_('Record a refund made in the Click merchant cabinet'),
        permissions=['record_refund'],
    )
    def record_click_refunds(self, request, queryset):
        """Mark completed Click payments refunded after staff refunded them in Click.

        Click sends no callback for a refund and this shop never asks Click to
        refund, so a person records it with a reason; the refund policy then
        settles each order and the customer is notified.
        """
        selected_ids = list(queryset.order_by('pk').values_list('pk', flat=True))
        if not selected_ids:
            return None
        if len(selected_ids) > 200:
            self.message_user(request, _('Select at most 200 orders at a time.'), messages.ERROR)
            return None
        form = RecordClickRefundForm(request.POST if 'apply' in request.POST else None)
        if 'apply' in request.POST and form.is_valid():
            reason = form.cleaned_data['reason']
            updated = 0
            skipped = []
            for order in queryset.order_by('pk'):
                try:
                    order, changed = record_click_refund(
                        order,
                        actor=request.user,
                        reason=reason,
                        refund_reference=form.cleaned_data['refund_reference'],
                    )
                except ValidationError:
                    skipped.append(order.id)
                    continue
                if not changed:
                    skipped.append(order.id)
                    continue
                self.log_change(request, order, f'Click refund recorded: {reason}')
                updated += 1
            self._action_feedback(request, updated, skipped, _('Click refund recorded'))
            return None
        context = {
            **self.admin_site.each_context(request),
            'title': _('Record Click refunds'),
            'opts': self.model._meta,
            'form': form,
            'orders': queryset.order_by('pk'),
            'selected_ids': selected_ids,
            'action_checkbox_name': helpers.ACTION_CHECKBOX_NAME,
        }
        return TemplateResponse(request, 'admin/orders/order/record_click_refund.html', context)

    def _action_feedback(self, request, updated, skipped, action):
        if updated:
            self.message_user(
                request,
                _('%(action)s for %(count)d order(s).') % {'action': action, 'count': updated},
                messages.SUCCESS,
            )
        if skipped:
            sample = ', '.join(str(pk) for pk in skipped[:5])
            self.message_user(
                request,
                _(
                    '%(count)d order(s) skipped (including #%(sample)s): already updated or ineligible.'
                )
                % {'count': len(skipped), 'sample': sample},
                messages.WARNING,
            )


@admin.register(PaymentAttempt)
class PaymentAttemptAdmin(BusinessTimeZoneAdminMixin, admin.ModelAdmin):
    list_display = ('public_id', 'order', 'provider', 'amount', 'currency', 'status', 'created_at')
    list_filter = ('provider', 'status', 'currency', 'created_at')
    search_fields = ('public_id', 'external_payment_id', 'provider_reference', 'order__id')
    search_help_text = _('Find a payment by reference or order number.')
    list_select_related = ('order__user',)
    list_per_page = 25
    readonly_fields = tuple(field.name for field in PaymentAttempt._meta.fields)
    inlines = (PaymentEventInline,)

    def has_add_permission(self, request):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


@admin.register(PaymentEvent)
class PaymentEventAdmin(BusinessTimeZoneAdminMixin, admin.ModelAdmin):
    list_display = ('payment', 'source', 'event_type', 'status_from', 'status_to', 'created_at')
    list_filter = ('source', 'event_type', 'status_to', 'created_at')
    search_fields = ('payment__public_id', 'external_event_id', 'message')
    search_help_text = _('Find an event by payment reference, event ID, or message.')
    list_select_related = ('payment',)
    list_per_page = 25
    readonly_fields = tuple(field.name for field in PaymentEvent._meta.fields)

    def has_add_permission(self, request):
        return False

    def has_delete_permission(self, request, obj=None):
        return False
