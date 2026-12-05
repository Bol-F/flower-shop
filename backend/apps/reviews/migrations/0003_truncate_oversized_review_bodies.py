from django.db import migrations
from django.db.models.functions import Length, Substr

# Mirrors REVIEW_BODY_MAX_LENGTH at the time of this migration.
BODY_MAX_LENGTH = 2000


def truncate_oversized_bodies(apps, schema_editor):
    """Bring existing rows within the limit before the database enforces it."""
    Review = apps.get_model('reviews', 'Review')
    Review.objects.using(schema_editor.connection.alias).annotate(
        body_length=Length('body')
    ).filter(body_length__gt=BODY_MAX_LENGTH).update(body=Substr('body', 1, BODY_MAX_LENGTH))


class Migration(migrations.Migration):
    dependencies = [
        ('reviews', '0002_delete_productlike'),
    ]

    operations = [
        migrations.RunPython(truncate_oversized_bodies, migrations.RunPython.noop),
    ]
