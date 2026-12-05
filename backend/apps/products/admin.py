from typing import ClassVar

from django import forms
from django.contrib import admin, messages
from django.db import models, transaction
from django.db.models import F
from django.utils import timezone
from django.utils.html import format_html
from django.utils.translation import gettext_lazy as _
from django.utils.translation import ngettext

from apps.common.admin_forms import AutoSlugAdminForm
from apps.orders.business_day import BusinessTimeZoneAdminMixin

from .models import Product
from .stock import adjust_stock, resulting_stock


class ProductAdminForm(AutoSlugAdminForm):
    """Existing products change stock by a relative adjustment, never an absolute value.

    An absolute stock posted from a page opened earlier would resurrect units that
    checkout reserved (or drop units a cancellation released) in the meantime.
    """

    stock_adjustment = forms.IntegerField(
        label=_('Stock adjustment'),
        required=False,
        help_text=_(
            'Units to add (for example 10) or remove (for example -3). It is applied to '
            'the stock at the moment you save, so orders and cancellations made while '
            'this page was open are kept.'
        ),
    )

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        if self.instance._state.adding:
            # New products set their initial stock directly.
            self.fields.pop('stock_adjustment', None)

    def clean_stock_adjustment(self):
        adjustment = self.cleaned_data.get('stock_adjustment') or 0
        # On submit the admin locks the row in get_object, so this is the value
        # the adjustment will be applied to.
        resulting_stock(self.instance.stock, adjustment)
        return adjustment


class StockLevelFilter(admin.SimpleListFilter):
    title = _('stock level')
    parameter_name = 'stock_level'

    def lookups(self, request, model_admin):
        return (
            ('low', _('Needs restocking')),
            ('in_stock', _('Healthy stock')),
            ('out_of_stock', _('Out of stock')),
        )

    def queryset(self, request, queryset):
        if self.value() == 'low':
            return queryset.filter(is_available=True, stock__lte=F('low_stock_threshold'))
        if self.value() == 'in_stock':
            return queryset.filter(is_available=True, stock__gt=F('low_stock_threshold'))
        if self.value() == 'out_of_stock':
            return queryset.filter(stock=0)
        return queryset


@admin.register(Product)
class ProductAdmin(BusinessTimeZoneAdminMixin, admin.ModelAdmin):
    form = ProductAdminForm
    list_display = (
        'thumbnail',
        'name',
        'category',
        'price',
        'stock',
        'stock_status',
        'is_available',
    )
    list_display_links = ('thumbnail', 'name')
    list_filter = (StockLevelFilter, 'category', 'city', 'vendor', 'is_available', 'created_at')
    search_fields = ('name', 'description', 'slug', 'vendor__name')
    search_help_text = _('Find flowers by name, description, slug, or florist.')
    prepopulated_fields: ClassVar[dict] = {'slug': ('name',)}
    autocomplete_fields = ('category', 'city', 'vendor')
    # Stock is not bulk-editable: see ProductAdminForm.
    list_editable = ('price', 'is_available')
    list_select_related = ('category', 'city', 'vendor')
    date_hierarchy = 'created_at'
    list_per_page = 25
    readonly_fields = ('preview', 'created_at', 'updated_at')
    actions = ('publish_selected', 'hide_selected')

    fieldsets = (
        (None, {'fields': ('name', 'slug', 'category', 'city', 'vendor', 'description')}),
        (
            _('Pricing & stock'),
            {
                'fields': (
                    'price',
                    ('stock', 'stock_adjustment'),
                    'low_stock_threshold',
                    'is_available',
                ),
            },
        ),
        (_('Image'), {'fields': ('image', 'preview')}),
        (_('Timestamps'), {'fields': ('created_at', 'updated_at'), 'classes': ('collapse',)}),
    )
    add_fieldsets = (
        (None, {'fields': ('name', 'slug', 'category', 'city', 'vendor', 'description')}),
        (
            _('Pricing & stock'),
            {'fields': ('price', 'stock', 'low_stock_threshold', 'is_available')},
        ),
        (_('Image'), {'fields': ('image', 'preview')}),
    )

    def get_fieldsets(self, request, obj=None):
        return self.fieldsets if obj is not None else self.add_fieldsets

    def get_readonly_fields(self, request, obj=None):
        fields = super().get_readonly_fields(request, obj)
        return (*fields, 'stock') if obj is not None else fields

    def formfield_for_dbfield(self, db_field, request, **kwargs):
        formfield = super().formfield_for_dbfield(db_field, request, **kwargs)
        if formfield is not None and not isinstance(db_field, models.FileField):
            # Render the value this editor saw so changed_data compares against it
            # rather than the row re-read on submit. Otherwise every field that
            # changed elsewhere meanwhile (e.g. a product hidden by another staff
            # member) looks edited and is overwritten, on untouched list rows too.
            formfield.show_hidden_initial = True
        return formfield

    @transaction.atomic
    def get_object(self, request, object_id, from_field=None):
        obj = super().get_object(request, object_id, from_field)
        if obj is not None and request.method == 'POST':
            # The surrounding change-form transaction keeps this lock, so the stock
            # adjustment is validated and applied against the same row.
            return (
                Product.objects.using(obj._state.db).select_for_update().filter(pk=obj.pk).first()
            )
        return obj

    @transaction.atomic
    def save_model(self, request, obj, form, change):
        if not change:
            super().save_model(request, obj, form, change)
            return
        concrete_fields = {
            field.name for field in Product._meta.concrete_fields if not field.primary_key
        }
        # Stock only moves through the relative adjustment below.
        changed_fields = (set(form.changed_data) & concrete_fields) - {'stock'}
        if changed_fields:
            # A full save would also write columns from this editor's snapshot.
            obj.save(update_fields=[*changed_fields, 'updated_at'])
        adjustment = form.cleaned_data.get('stock_adjustment') or 0
        if adjustment:
            before, after = adjust_stock(obj.pk, adjustment)
            obj.stock = after
            form.stock_change = (before, after)

    def construct_change_message(self, request, form, formsets, add=False):
        message = super().construct_change_message(request, form, formsets, add)
        stock_change = getattr(form, 'stock_change', None)
        if stock_change is not None:
            # Keep the exact quantities in the admin history as an audit trail.
            before, after = stock_change
            message.append({'changed': {'fields': [f'stock from {before} to {after}']}})
        return message

    @admin.display(description=_('Image'))
    def thumbnail(self, obj):
        if obj.image:
            return format_html(
                '<img src="{}" class="flower-product-thumb" width="48" height="48" '
                'loading="lazy" alt="{}">',
                obj.image.url,
                obj.name,
            )
        return format_html(
            '<span class="flower-product-placeholder" role="img" aria-label="{}">'
            '<svg class="flower-icon" width="24" height="24" viewBox="0 0 24 24" '
            'fill="none" stroke="currentColor" stroke-width="1.6" '
            'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
            '<path d="M12 6a3 3 0 0 1 5.2 3 3 3 0 0 1 0 6 '
            '3 3 0 0 1-5.2 3 3 3 0 0 1-5.2-3 '
            '3 3 0 0 1 0-6A3 3 0 0 1 12 6Z"/>'
            '<circle cx="12" cy="12" r="3"/></svg></span>',
            _('No flower photo'),
        )

    @admin.display(description=_('Stock status'), ordering='stock')
    def stock_status(self, obj):
        statuses = {
            'in_stock': ('success', _('In stock')),
            'low_stock': ('warning', _('Low stock')),
            'out_of_stock': ('danger', _('Out of stock')),
            'unavailable': ('neutral', _('Hidden')),
        }
        tone, label = statuses[obj.stock_status]
        return format_html('<span class="flower-badge flower-badge--{}">{}</span>', tone, label)

    @admin.display(description=_('Preview'))
    def preview(self, obj):
        if obj.image:
            return format_html(
                '<img src="{}" style="max-width:300px;width:100%;height:auto;'
                'border-radius:16px;" alt="{}">',
                obj.image.url,
                obj.name,
            )
        return _('Add a flower photo to help your team recognize this product.')

    @admin.action(description=_('Show selected flowers in the shop'), permissions=['change'])
    def publish_selected(self, request, queryset):
        updated = queryset.filter(is_available=False).update(
            is_available=True, updated_at=timezone.now()
        )
        self.message_user(
            request,
            ngettext('%d flower was made visible.', '%d flowers were made visible.', updated)
            % updated,
            level=messages.SUCCESS,
        )

    @admin.action(description=_('Hide selected flowers from the shop'), permissions=['change'])
    def hide_selected(self, request, queryset):
        updated = queryset.filter(is_available=True).update(
            is_available=False, updated_at=timezone.now()
        )
        self.message_user(
            request,
            ngettext('%d flower was hidden.', '%d flowers were hidden.', updated) % updated,
            level=messages.SUCCESS,
        )
