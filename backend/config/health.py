import logging

from django.core.cache import cache
from django.db import connection
from django.http import JsonResponse
from django.views.decorators.http import require_safe


logger = logging.getLogger(__name__)


@require_safe
def readiness(_request):
    try:
        with connection.cursor() as cursor:
            cursor.execute('SELECT 1')
            cursor.fetchone()
        cache.get('readiness_probe')
    except Exception as exc:
        logger.warning('Readiness dependency unavailable (%s)', type(exc).__name__)
        return JsonResponse(
            {'status': 'unavailable'}, status=503, headers={'Cache-Control': 'no-store'}
        )
    return JsonResponse({'status': 'ready'}, headers={'Cache-Control': 'no-store'})
