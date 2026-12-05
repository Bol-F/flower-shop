"""Record whether an account's email address has been verified.

Existing accounts count as verified only when a linked sign-in provider has
verified that exact address; every other account starts unverified.

A sign-in code can also carry a pending account claim: the provider identity
that verified an unverified account's address. The claim runs only when the
browser that started the sign-in redeems the code.
"""

from django.db import migrations, models

BATCH_SIZE = 1000


def mark_provider_verified_emails(apps, schema_editor):
    database = schema_editor.connection.alias
    User = apps.get_model('users', 'User')
    SocialIdentity = apps.get_model('users', 'SocialIdentity')
    identities = (
        SocialIdentity.objects.using(database)
        .filter(email_verified=True)
        .exclude(email='')
        .values_list('user_id', 'email', 'user__email')
        .order_by('pk')
    )
    # Compared in Python, not with a database case-insensitive match: some
    # collations also match look-alike characters (UPPER('ſ') is 'S').
    verified = sorted(
        {
            user_id
            for user_id, identity_email, account_email in identities.iterator(chunk_size=2000)
            if identity_email.strip().lower() == (account_email or '').strip().lower()
        }
    )
    for start in range(0, len(verified), BATCH_SIZE):
        User.objects.using(database).filter(pk__in=verified[start : start + BATCH_SIZE]).update(
            email_verified=True
        )


class Migration(migrations.Migration):
    dependencies = [
        ('users', '0016_auth_sessions'),
    ]

    operations = [
        migrations.AddField(
            model_name='user',
            name='email_verified',
            field=models.BooleanField(default=False, editable=False, verbose_name='email verified'),
        ),
        migrations.RunPython(mark_provider_verified_emails, migrations.RunPython.noop),
        migrations.AddField(
            model_name='oauthexchangecode',
            name='claim_provider',
            field=models.CharField(
                blank=True,
                choices=[('google', 'Google'), ('github', 'GitHub'), ('microsoft', 'Microsoft')],
                default='',
                max_length=20,
            ),
        ),
        migrations.AddField(
            model_name='oauthexchangecode',
            name='claim_issuer',
            field=models.CharField(blank=True, default='', max_length=255),
        ),
        migrations.AddField(
            model_name='oauthexchangecode',
            name='claim_subject',
            field=models.CharField(blank=True, default='', max_length=255),
        ),
        migrations.AddField(
            model_name='oauthexchangecode',
            name='claim_email',
            field=models.EmailField(blank=True, default='', max_length=254),
        ),
    ]
