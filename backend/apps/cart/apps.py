from django.apps import AppConfig
from django.utils.translation import gettext_lazy as _


class CartConfig(AppConfig):
    default_auto_field = 'django.db.models.BigAutoField'
    name = 'apps.cart'
    label = 'cart'
    verbose_name = _('Cart')

    def ready(self):
        from django.core.checks import register

        from .checks import check_cart_limits

        register(check_cart_limits)
