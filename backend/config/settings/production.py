from decimal import Decimal, InvalidOperation
from ipaddress import ip_address
from urllib.parse import SplitResult, urlsplit

from apps.users.oauth_config import valid_microsoft_tenant
from django.core.exceptions import ImproperlyConfigured, ValidationError
from django.core.validators import URLValidator

from .base import *
from .ingress import validate_payme_ingress


def _is_local_hostname(hostname: str) -> bool:
    normalized = hostname.lower().rstrip('.')
    if normalized == 'localhost' or normalized.endswith('.localhost'):
        return True
    try:
        return ip_address(normalized).is_loopback
    except ValueError:
        return False


def _production_url(
    value: str,
    setting_name: str,
    *,
    expected_path: str | None = None,
    origin_only: bool = False,
) -> SplitResult:
    try:
        URLValidator(schemes=['https'])(value)
        parsed = urlsplit(value)
        # Accessing ``port`` also validates malformed values such as ``:abc``.
        _ = parsed.port
    except (TypeError, ValueError, ValidationError) as exc:
        raise ImproperlyConfigured(f'{setting_name} must be a valid HTTPS URL.') from exc

    if parsed.scheme.lower() != 'https' or not parsed.hostname:
        raise ImproperlyConfigured(f'{setting_name} must be a valid HTTPS URL.')
    if parsed.username is not None or parsed.password is not None:
        raise ImproperlyConfigured(f'{setting_name} must not contain user information.')
    if parsed.query or parsed.fragment:
        raise ImproperlyConfigured(f'{setting_name} must not contain a query or fragment.')
    if _is_local_hostname(parsed.hostname):
        raise ImproperlyConfigured(f'{setting_name} must not use a localhost address.')

    normalized_path = parsed.path or '/'
    if origin_only and normalized_path != '/':
        raise ImproperlyConfigured(f'{setting_name} must contain only the frontend origin.')
    if expected_path is not None and normalized_path != expected_path:
        raise ImproperlyConfigured(f'{setting_name} must use the exact path {expected_path}.')
    return parsed


def _production_origin(value: str, setting_name: str) -> SplitResult:
    parsed = _production_url(value, setting_name)
    serialized_origin = f'{parsed.scheme}://{parsed.netloc}'
    if value != serialized_origin:
        raise ImproperlyConfigured(
            f'{setting_name} must contain only an HTTPS origin without a trailing slash.'
        )
    return parsed


def _origin(parsed: SplitResult) -> tuple[str, str, int]:
    default_port = 443 if parsed.scheme.lower() == 'https' else 80
    return parsed.scheme.lower(), parsed.hostname.lower().rstrip('.'), parsed.port or default_port


def _hostname_is_allowed(hostname: str, allowed_hosts: list[str]) -> bool:
    normalized = hostname.lower().rstrip('.')
    for allowed_host in allowed_hosts:
        candidate = allowed_host.strip().lower().rstrip('.')
        if candidate.startswith('.'):
            if normalized == candidate[1:] or normalized.endswith(candidate):
                return True
        elif normalized == candidate:
            return True
    return False


DEBUG = False
PAYMENT_TEST_MODE_ENABLED = False
CACHES = {
    'default': {
        'BACKEND': 'django.core.cache.backends.redis.RedisCache',
        'LOCATION': env('REDIS_URL'),
        'KEY_PREFIX': 'flower_shop',
        'OPTIONS': {'socket_connect_timeout': 2, 'socket_timeout': 2},
    },
}
if REST_FRAMEWORK['NUM_PROXIES'] < 0:
    raise ImproperlyConfigured('API_THROTTLE_PROXY_COUNT must be nonnegative.')

# Tolerate stray spaces in comma-separated dashboard values
ALLOWED_HOSTS = [h.strip() for h in env('ALLOWED_HOSTS') if h.strip()]
CSRF_TRUSTED_ORIGINS = [o.strip() for o in CSRF_TRUSTED_ORIGINS if o.strip()]
CORS_ALLOWED_ORIGINS = [o.strip() for o in CORS_ALLOWED_ORIGINS if o.strip()]

# Render sets RENDER_EXTERNAL_HOSTNAME on every web service — trust it
# automatically so the deploy works regardless of the ALLOWED_HOSTS value.
RENDER_EXTERNAL_HOSTNAME = env('RENDER_EXTERNAL_HOSTNAME', default='')
if RENDER_EXTERNAL_HOSTNAME:
    if RENDER_EXTERNAL_HOSTNAME not in ALLOWED_HOSTS:
        ALLOWED_HOSTS.append(RENDER_EXTERNAL_HOSTNAME)
    origin = f'https://{RENDER_EXTERNAL_HOSTNAME}'
    if origin not in CSRF_TRUSTED_ORIGINS:
        CSRF_TRUSTED_ORIGINS.append(origin)

if not ALLOWED_HOSTS or '*' in ALLOWED_HOSTS:
    raise ImproperlyConfigured('Production ALLOWED_HOSTS must be explicit.')

for configured_origin in CORS_ALLOWED_ORIGINS:
    _production_origin(configured_origin, 'CORS_ALLOWED_ORIGINS entry')
for configured_origin in CSRF_TRUSTED_ORIGINS:
    _production_origin(configured_origin, 'CSRF_TRUSTED_ORIGINS entry')

if PAYMENT_PROVIDER not in {'payme', 'click'}:
    raise ImproperlyConfigured(
        'Production PAYMENT_PROVIDER must explicitly be payme or click; test fallback is forbidden.'
    )

payment_requirements = {
    'payme': {
        'PAYME_MERCHANT_ID': PAYME_MERCHANT_ID,
        'PAYME_LOGIN': PAYME_LOGIN,
        'PAYME_SECRET_KEY': PAYME_SECRET_KEY,
        'PAYME_CHECKOUT_URL': PAYME_CHECKOUT_URL,
    },
    'click': {
        'CLICK_SERVICE_ID': CLICK_SERVICE_ID,
        'CLICK_MERCHANT_ID': CLICK_MERCHANT_ID,
        'CLICK_SECRET_KEY': CLICK_SECRET_KEY,
        'CLICK_CHECKOUT_URL': CLICK_CHECKOUT_URL,
    },
}
missing_payment_settings = [
    name for name, value in payment_requirements[PAYMENT_PROVIDER].items() if not value
]
if missing_payment_settings:
    raise ImproperlyConfigured(
        f'Missing {PAYMENT_PROVIDER} settings: {", ".join(missing_payment_settings)}.'
    )

# The Payme allowlist compares the client resolved through the trusted proxy
# count. Behind a PaaS proxy a count of 0 would reject every Paycom callback.
ALLOW_DIRECT_PAYME_INGRESS = env.bool('ALLOW_DIRECT_PAYME_INGRESS', default=False)
validate_payme_ingress(
    payment_provider=PAYMENT_PROVIDER,
    payme_allowed_ips=PAYME_ALLOWED_IPS,
    proxy_count=REST_FRAMEWORK['NUM_PROXIES'],
    allow_direct_ingress=ALLOW_DIRECT_PAYME_INGRESS,
)

frontend_url = _production_url(FRONTEND_URL, 'FRONTEND_URL', origin_only=True)
if FRONTEND_URL not in CORS_ALLOWED_ORIGINS:
    raise ImproperlyConfigured('CORS_ALLOWED_ORIGINS must include the exact FRONTEND_URL origin.')

payment_frontend_return = _production_url(
    PAYMENT_FRONTEND_RETURN_URL,
    'PAYMENT_FRONTEND_RETURN_URL',
    expected_path='/payment/return',
)
if _origin(frontend_url) != _origin(payment_frontend_return):
    raise ImproperlyConfigured(
        'PAYMENT_FRONTEND_RETURN_URL must use the same origin as FRONTEND_URL.'
    )

oauth_frontend_callback = _production_url(
    OAUTH_FRONTEND_CALLBACK_URL,
    'OAUTH_FRONTEND_CALLBACK_URL',
    expected_path='/auth/callback',
)
if _origin(frontend_url) != _origin(oauth_frontend_callback):
    raise ImproperlyConfigured(
        'OAUTH_FRONTEND_CALLBACK_URL must use the same origin as FRONTEND_URL.'
    )

for provider_name, provider in OAUTH_PROVIDERS.items():
    supplied = [
        bool(str(provider.get(setting, '')).strip()) for setting in ('client_id', 'client_secret')
    ]
    if any(supplied) and not all(supplied):
        raise ImproperlyConfigured(f'{provider_name.title()} OAuth credentials are incomplete.')
    if not all(supplied):
        continue

    setting_name = f'{provider_name.upper()}_OAUTH_REDIRECT_URI'
    redirect_uri = _production_url(
        provider.get('redirect_uri', ''),
        setting_name,
        expected_path=f'/api/auth/oauth/{provider_name}/callback/',
    )
    if not _hostname_is_allowed(redirect_uri.hostname, ALLOWED_HOSTS):
        raise ImproperlyConfigured(f'{setting_name} hostname must be present in ALLOWED_HOSTS.')

microsoft_tenant = str(OAUTH_PROVIDERS['microsoft'].get('tenant', '')).strip()
if not valid_microsoft_tenant(microsoft_tenant):
    raise ImproperlyConfigured(
        'MICROSOFT_OAUTH_TENANT must be common, organizations, consumers, or a UUID.'
    )

for setting_name, value in (
    ('OAUTH_ATTEMPT_TTL_SECONDS', OAUTH_ATTEMPT_TTL_SECONDS),
    ('OAUTH_EXCHANGE_TTL_SECONDS', OAUTH_EXCHANGE_TTL_SECONDS),
    ('OAUTH_HTTP_TIMEOUT_SECONDS', OAUTH_HTTP_TIMEOUT_SECONDS),
    ('PAYMENT_RESERVATION_TTL_MINUTES', PAYMENT_RESERVATION_TTL_MINUTES),
    ('AUTH_SESSION_MAX_AGE_DAYS', AUTH_SESSION_MAX_AGE_DAYS),
    ('OAUTH_LINK_REAUTH_SECONDS', OAUTH_LINK_REAUTH_SECONDS),
    ('EMAIL_TIMEOUT', EMAIL_TIMEOUT),
    ('CART_MAX_ITEM_QUANTITY', CART_MAX_ITEM_QUANTITY),
    ('MAX_OPEN_CASH_ORDERS_PER_CUSTOMER', MAX_OPEN_CASH_ORDERS_PER_CUSTOMER),
    ('ORDER_DASHBOARD_CACHE_SECONDS', ORDER_DASHBOARD_CACHE_SECONDS),
    ('ADMIN_LOGIN_ATTEMPT_LIMIT', ADMIN_LOGIN_ATTEMPT_LIMIT),
    ('ADMIN_LOGIN_ATTEMPT_WINDOW_SECONDS', ADMIN_LOGIN_ATTEMPT_WINDOW_SECONDS),
    ('LOGIN_ATTEMPT_LIMIT', LOGIN_ATTEMPT_LIMIT),
    ('LOGIN_ATTEMPT_WINDOW_SECONDS', LOGIN_ATTEMPT_WINDOW_SECONDS),
    ('REFRESH_TOKEN_REUSE_GRACE_SECONDS', REFRESH_TOKEN_REUSE_GRACE_SECONDS),
    ('EMAIL_VERIFICATION_TTL_HOURS', EMAIL_VERIFICATION_TTL_HOURS),
):
    if value <= 0:
        raise ImproperlyConfigured(f'{setting_name} must be greater than zero.')

try:
    payment_rate = Decimal(str(PAYMENT_UZS_PER_PRICE_UNIT))
except InvalidOperation as exc:
    raise ImproperlyConfigured('PAYMENT_UZS_PER_PRICE_UNIT must be a positive number.') from exc
if not payment_rate.is_finite() or payment_rate <= 0:
    raise ImproperlyConfigured('PAYMENT_UZS_PER_PRICE_UNIT must be a positive number.')

# Static files served by WhiteNoise (hashed filenames + gzip/brotli)
STORAGES = {
    'default': {
        'BACKEND': 'django.core.files.storage.FileSystemStorage',
    },
    'staticfiles': {
        'BACKEND': 'whitenoise.storage.CompressedManifestStaticFilesStorage',
    },
}

# Behind a PaaS reverse proxy (Render / Railway / Fly), trust its TLS header.
# Health probes stay reachable over plain HTTP via base.SECURE_REDIRECT_EXEMPT.
# Never start Daphne with --proxy-headers: it trusts the left-most,
# client-controlled X-Forwarded-For entry and rewrites REMOTE_ADDR app-wide.
SECURE_PROXY_SSL_HEADER = ('HTTP_X_FORWARDED_PROTO', 'https')
SECURE_SSL_REDIRECT = True
SESSION_COOKIE_SECURE = True
CSRF_COOKIE_SECURE = True
SECURE_HSTS_SECONDS = env('SECURE_HSTS_SECONDS', default=31536000)
SECURE_HSTS_INCLUDE_SUBDOMAINS = True
SECURE_HSTS_PRELOAD = True

SECURE_BROWSER_XSS_FILTER = True
SECURE_CONTENT_TYPE_NOSNIFF = True
X_FRAME_OPTIONS = 'DENY'
