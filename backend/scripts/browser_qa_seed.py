"""Create synthetic browser-test fixtures in a local disposable SQLite database."""

import os

from django.conf import settings
from django.core.management import call_command

from apps.marketplace.models import PromoCode
from apps.users.models import User


def seed():
    if (
        os.environ.get('DJANGO_SETTINGS_MODULE') != 'config.settings.test'
        or settings.DATABASES['default']['ENGINE'] != 'django.db.backends.sqlite3'
        or not os.environ.get('BROWSER_DATABASE_PATH')
        or settings.PAYMENT_PROVIDER != 'test'
        or not settings.PAYMENT_TEST_MODE_ENABLED
        or settings.NOTIFICATIONS_ENABLED
    ):
        raise RuntimeError('Use the documented isolated browser QA configuration.')

    password = os.environ['FLOWER_QA_PASSWORD']
    call_command('seed_demo')
    for username, staff in (('qa-buyer', False), ('qa-other', False), ('qa-staff', True)):
        user, _ = User.objects.get_or_create(
            email=f'{username}@example.test', defaults={'username': username}
        )
        user.set_password(password)
        user.is_staff = user.is_superuser = staff
        user.save(update_fields=('password', 'is_staff', 'is_superuser'))
    PromoCode.objects.update_or_create(
        code='QA100',
        defaults={'discount_type': PromoCode.DiscountType.PERCENT, 'discount_value': '100.00'},
    )
