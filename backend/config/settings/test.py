import os

os.environ.setdefault('SECRET_KEY', 'test-only-secret-key-that-is-at-least-32-bytes')

from .base import *  # noqa: E402,F403


DEBUG = True
PAYMENT_TEST_MODE_ENABLED = True
DATABASES = {
    'default': {
        'ENGINE': 'django.db.backends.sqlite3',
        'NAME': os.environ.get('BROWSER_DATABASE_PATH', ':memory:'),
    }
}
PASSWORD_HASHERS = ['django.contrib.auth.hashers.MD5PasswordHasher']
MIDDLEWARE = [
    middleware
    for middleware in MIDDLEWARE
    if middleware != 'whitenoise.middleware.WhiteNoiseMiddleware'
]
EMAIL_BACKEND = 'django.core.mail.backends.locmem.EmailBackend'
CELERY_TASK_ALWAYS_EAGER = True
CHANNEL_LAYERS = {'default': {'BACKEND': 'channels.layers.InMemoryChannelLayer'}}
REST_FRAMEWORK['DEFAULT_THROTTLE_RATES'] = {
    scope: '10000/minute' for scope in REST_FRAMEWORK['DEFAULT_THROTTLE_RATES']
}
# Failed API sign-ins are counted per client address in the process-wide cache,
# and every test client shares one address. Like the throttles above, the
# budget is raised so unrelated tests cannot exhaust it; the login limit tests
# set their own limit and clear the cache.
LOGIN_ATTEMPT_LIMIT = 10000
