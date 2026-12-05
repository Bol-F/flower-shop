from django.db import migrations, models
from django.db.models.functions import Length
from django.db.models.lookups import LessThanOrEqual


class Migration(migrations.Migration):
    dependencies = [
        ('reviews', '0003_truncate_oversized_review_bodies'),
    ]

    operations = [
        migrations.AlterModelOptions(
            name='review',
            options={
                'ordering': ['-created_at', '-id'],
                'verbose_name': 'Review',
                'verbose_name_plural': 'Reviews',
            },
        ),
        migrations.AlterField(
            model_name='review',
            name='body',
            field=models.TextField(blank=True, max_length=2000, verbose_name='comment'),
        ),
        migrations.AddIndex(
            model_name='review',
            index=models.Index(
                fields=['product', '-created_at', '-id'], name='review_product_newest_idx'
            ),
        ),
        migrations.AddConstraint(
            model_name='review',
            constraint=models.CheckConstraint(
                condition=LessThanOrEqual(Length('body'), 2000),
                name='review_body_max_length',
            ),
        ),
    ]
