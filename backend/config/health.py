import logging

from django.conf import settings
from django.core.cache import cache
from django.db import connection
from django.http import JsonResponse
from django.views.decorators.http import require_safe


logger = logging.getLogger(__name__)

_DIAGNOSTIC_HEADER_LIMIT = 512


def _log_forwarding_chain(request):
    """Log what the proxies forwarded, to measure API_THROTTLE_PROXY_COUNT."""
    logger.info(
        'Proxy diagnostics: REMOTE_ADDR=%r X-Forwarded-For=%r',
        request.META.get('REMOTE_ADDR', '')[:_DIAGNOSTIC_HEADER_LIMIT],
        request.META.get('HTTP_X_FORWARDED_FOR', '')[:_DIAGNOSTIC_HEADER_LIMIT],
    )


@require_safe
def readiness(request):
    if getattr(settings, 'PROXY_DIAGNOSTICS_LOGGING', False):
        _log_forwarding_chain(request)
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
