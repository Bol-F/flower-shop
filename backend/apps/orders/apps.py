from django.apps import AppConfig
from django.utils.translation import gettext_lazy as _


class OrdersConfig(AppConfig):
    default_auto_field = 'django.db.models.BigAutoField'
    name = 'apps.orders'
    label = 'orders'
    verbose_name = _('Orders')

    def ready(self):
        from django.core.checks import register

        from .checks import check_checkout_limits

        register(check_checkout_limits)
