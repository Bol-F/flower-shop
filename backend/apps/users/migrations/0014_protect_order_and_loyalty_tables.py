"""Apply the existing private database policy to the new financial tables."""

from importlib import import_module

from django.db import migrations


protect_django_tables = import_module(
    'apps.users.migrations.0012_private_database_tables'
).protect_django_tables


class Migration(migrations.Migration):
    dependencies = [
        ('users', '0013_user_loyalty_points_debt'),
        ('orders', '0012_orderevent_order_checkout_fingerprint_and_more'),
        ('marketplace', '0003_loyaltyentry'),
    ]

    operations = [migrations.RunPython(protect_django_tables, migrations.RunPython.noop)]
