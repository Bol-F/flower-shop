from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from django.utils.translation import gettext
from rest_framework import serializers
from rest_framework.exceptions import APIException

from apps.categories.models import Category
from apps.categories.serializers import CategorySerializer
from apps.common.serializers import AutoSlugModelSerializer

from .models import Product
from .stock import locked_stock, resulting_stock


class StockChanged(APIException):
    """409 when the stock a staff member loaded is no longer current.

    The body carries a machine-readable ``code``, a ``detail`` message, and the
    same message under ``expected_stock`` for form-field display.
    """

    status_code = 409
    default_code = 'stock_conflict'

    def __init__(self, message: str):
        super().__init__(
            {'code': self.default_code, 'detail': message, 'expected_stock': [message]},
            code=self.default_code,
        )


class ProductListSerializer(serializers.ModelSerializer):
    category_name = serializers.CharField(source='category.name', read_only=True)
    city_name = serializers.CharField(source='city.name', read_only=True)
    city_slug = serializers.CharField(source='city.slug', read_only=True)
    vendor_name = serializers.CharField(source='vendor.name', read_only=True)
    vendor_slug = serializers.CharField(source='vendor.slug', read_only=True)
    stock_quantity = serializers.IntegerField(source='stock', read_only=True)
    rating_average = serializers.FloatField(read_only=True, allow_null=True)
    rating_count = serializers.IntegerField(read_only=True)

    class Meta:
        model = Product
        fields = (
            'id',
            'name',
            'slug',
            'price',
            'image',
            'category',
            'category_name',
            'stock_quantity',
            'city_name',
            'city_slug',
            'vendor_name',
            'vendor_slug',
            'is_available',
            'is_in_stock',
            'is_low_stock',
            'stock_status',
            'rating_average',
            'rating_count',
            'created_at',
        )


class ProductDetailSerializer(AutoSlugModelSerializer):
    category = CategorySerializer(read_only=True)
    stock_quantity = serializers.IntegerField(source='stock', read_only=True)
    city_name = serializers.CharField(source='city.name', read_only=True)
    city_slug = serializers.CharField(source='city.slug', read_only=True)
    vendor_name = serializers.CharField(source='vendor.name', read_only=True)
    vendor_slug = serializers.CharField(source='vendor.slug', read_only=True)
    category_id = serializers.PrimaryKeyRelatedField(
        source='category',
        queryset=Category.objects.all(),
        write_only=True,
        required=False,
        allow_null=True,
    )
    rating_average = serializers.FloatField(read_only=True, allow_null=True)
    rating_count = serializers.IntegerField(read_only=True)
    # Stock of an existing product changes either relative to the current value
    # or as a compare-and-set, never as a blind write of a value read earlier.
    expected_stock = serializers.IntegerField(write_only=True, required=False, min_value=0)
    stock_adjustment = serializers.IntegerField(write_only=True, required=False)

    class Meta:
        model = Product
        fields = (
            'id',
            'name',
            'slug',
            'description',
            'price',
            'category',
            'category_id',
            'image',
            'stock',
            'expected_stock',
            'stock_adjustment',
            'stock_quantity',
            'low_stock_threshold',
            'is_available',
            'is_in_stock',
            'is_low_stock',
            'stock_status',
            'rating_average',
            'rating_count',
            'city_name',
            'city_slug',
            'vendor_name',
            'vendor_slug',
            'created_at',
            'updated_at',
        )
        read_only_fields = ('slug', 'created_at', 'updated_at')

    def validate(self, attrs):
        attrs = super().validate(attrs)
        if self.instance is None:
            for field in ('expected_stock', 'stock_adjustment'):
                if field in attrs:
                    raise serializers.ValidationError(
                        {
                            field: [
                                gettext(
                                    'Set the initial stock with "stock" when creating a product.'
                                )
                            ]
                        }
                    )
            return attrs
        if 'stock' in attrs and 'stock_adjustment' in attrs:
            raise serializers.ValidationError(
                {
                    'stock_adjustment': [
                        gettext('Send either stock with expected_stock or stock_adjustment.')
                    ]
                }
            )
        if 'stock' in attrs and 'expected_stock' not in attrs:
            raise serializers.ValidationError(
                {
                    'expected_stock': [
                        gettext(
                            'Send the stock value you loaded as expected_stock, or use '
                            'stock_adjustment, so orders placed meanwhile are not overwritten.'
                        )
                    ]
                }
            )
        if 'expected_stock' in attrs and 'stock' not in attrs:
            raise serializers.ValidationError(
                {'stock': [gettext('Send the new stock together with expected_stock.')]}
            )
        return attrs

    def update(self, instance, validated_data):
        new_stock = validated_data.pop('stock', None)
        expected_stock = validated_data.pop('expected_stock', None)
        adjustment = validated_data.pop('stock_adjustment', None)
        with transaction.atomic():
            current_stock = locked_stock(instance.pk)
            if new_stock is not None and current_stock != expected_stock:
                raise StockChanged(
                    gettext(
                        'Stock is now %(current)s, not %(expected)s: orders or '
                        'cancellations changed it. Reload the product and try again.'
                    )
                    % {'current': current_stock, 'expected': expected_stock}
                )
            if adjustment is not None:
                try:
                    new_stock = resulting_stock(current_stock, adjustment)
                except DjangoValidationError as exc:
                    raise serializers.ValidationError({'stock_adjustment': exc.messages}) from None
            for attr, value in validated_data.items():
                setattr(instance, attr, value)
            update_fields = set(validated_data)
            instance.stock = current_stock if new_stock is None else new_stock
            if new_stock is not None:
                update_fields.add('stock')
            if update_fields:
                # A full save would write every column from the row read before
                # the lock, undoing checkouts that committed in between.
                instance.save(update_fields=[*update_fields, 'updated_at'])
        return instance
