from django.core.management.base import BaseCommand

from apps.orders.tasks import release_expired_reservations


class Command(BaseCommand):
    help = (
        'Cancel unpaid online orders whose payment reservation expired or whose delivery '
        'window ended, and return their stock. '
        'Runs the same idempotent logic as the expire_unpaid_orders Celery beat task, '
        'in this process, so it works without a Celery worker (for example from cron).'
    )

    def handle(self, *args, **options):
        released = release_expired_reservations()
        noun = 'reservation' if released == 1 else 'reservations'
        self.stdout.write(f'Released {released} expired {noun}.')
