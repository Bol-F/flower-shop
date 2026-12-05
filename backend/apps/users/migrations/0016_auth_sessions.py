"""Session ids for immediate sign-out, and the private table that tracks them."""

from importlib import import_module

import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models

protect_django_tables = import_module(
    'apps.users.migrations.0012_private_database_tables'
).protect_django_tables


class Migration(migrations.Migration):
    dependencies = [
        ('users', '0015_oauth_client_challenge'),
    ]

    operations = [
        migrations.AddField(
            model_name='user',
            name='sessions_revoked_at',
            field=models.DateTimeField(
                blank=True, editable=False, null=True, verbose_name='sessions revoked at'
            ),
        ),
        migrations.CreateModel(
            name='AuthSession',
            fields=[
                (
                    'id',
                    models.BigAutoField(
                        auto_created=True, primary_key=True, serialize=False, verbose_name='ID'
                    ),
                ),
                ('sid', models.CharField(max_length=32, unique=True)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('expires_at', models.DateTimeField(db_index=True)),
                ('revoked_at', models.DateTimeField(blank=True, null=True)),
                (
                    'revocation_reason',
                    models.CharField(
                        blank=True,
                        choices=[
                            ('logout', 'Signed out'),
                            ('revoke_all', 'All sessions ended'),
                            ('token_reuse', 'Replaced refresh token used again'),
                        ],
                        default='',
                        max_length=20,
                    ),
                ),
                (
                    'user',
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.CASCADE,
                        related_name='auth_sessions',
                        to=settings.AUTH_USER_MODEL,
                    ),
                ),
            ],
            options={
                'ordering': ('-created_at',),
            },
        ),
        # The new table holds session state: apply the private-table policy
        # (no Supabase API role access, RLS enabled). Rolling back application
        # code must never reopen it.
        migrations.RunPython(protect_django_tables, migrations.RunPython.noop),
    ]
