"""Query filters for the order list (staff queue and customer history)."""

import django_filters
from django import forms
from django.utils.translation import gettext

from .fulfillment import needing_staff_decision
from .models import Order

NONE = 'none'
# Largest value a BigAutoField primary key can hold.
MAX_PRIMARY_KEY = 2**63 - 1


class IdOrNoneField(forms.CharField):
    """A positive primary key, or ``none`` for orders without the relation."""

    def clean(self, value):
        value = super().clean(value)
        if not value:
            return None
        if value == NONE:
            return NONE
        # ASCII only: str.isdigit() also accepts characters such as '²' that
        # int() rejects, and an id past the column range must not reach the query.
        if value.isascii() and value.isdigit() and 0 < int(value) <= MAX_PRIMARY_KEY:
            return int(value)
        raise forms.ValidationError(gettext('Enter a numeric id or "none".'))


class IdOrNoneFilter(django_filters.Filter):
    field_class = IdOrNoneField

    def filter(self, qs, value):
        if value is None:
            return qs
        if value == NONE:
            return qs.filter(**{f'{self.field_name}__isnull': True})
        return qs.filter(**{self.field_name: value})


class CitySlugOrNoneFilter(django_filters.CharFilter):
    def filter(self, qs, value):
        if not value:
            return qs
        if value == NONE:
            return qs.filter(city__isnull=True)
        return qs.filter(city__slug=value)


class OrderFilter(django_filters.FilterSet):
    status = django_filters.ChoiceFilter(choices=Order.Status.choices)
    payment_method = django_filters.ChoiceFilter(choices=Order.PaymentMethod.choices)
    payment_status = django_filters.ChoiceFilter(choices=Order.PaymentStatus.choices)
    delivery_date = django_filters.DateFilter()
    delivery_zone = IdOrNoneFilter(field_name='delivery_zone')
    city = CitySlugOrNoneFilter(max_length=50)
    assigned_courier = IdOrNoneFilter(field_name='assigned_courier')
    # The Django admin "Needs attention" filter attention=refund, for the staff
    # panel: "true" lists only such orders, "false" every other order.
    needs_decision = django_filters.ChoiceFilter(
        choices=(('true', 'true'), ('false', 'false')),
        method='filter_needs_decision',
    )

    class Meta:
        model = Order
        fields = [
            'status',
            'payment_method',
            'payment_status',
            'delivery_date',
            'delivery_zone',
            'city',
            'assigned_courier',
            'needs_decision',
        ]

    def filter_needs_decision(self, queryset, name, value):
        if not value:
            return queryset
        deciding = needing_staff_decision(queryset)
        if value == 'true':
            return deciding
        return queryset.exclude(pk__in=deciding.values('pk'))
