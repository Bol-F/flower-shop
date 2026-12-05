from django.conf import settings
from django.urls import include, path, re_path
from django.views.static import serve
from django.conf.urls.i18n import i18n_patterns
from django.conf.urls.static import static
from django.contrib import admin
from django.utils.translation import gettext_lazy as _

from apps.common.admin_login import ThrottledAdminAuthenticationForm

from .health import readiness

admin.site.login_form = ThrottledAdminAuthenticationForm
admin.site.site_header = _('Bloom & Petal administration')
admin.site.site_title = _('Bloom & Petal admin')
admin.site.index_title = _('Dashboard')
admin.site.site_url = settings.FRONTEND_URL

urlpatterns = [
    path('health/ready/', readiness, name='readiness'),
    path('i18n/', include('django.conf.urls.i18n')),  # set_language view
    path('api/auth/', include('apps.users.urls')),
    path('api/categories/', include('apps.categories.urls')),
    path('api/products/', include('apps.products.urls')),
    path('api/cart/', include('apps.cart.urls')),
    path('api/orders/', include('apps.orders.urls')),
    path('api/marketplace/', include('apps.marketplace.urls')),
    path('api/contact/', include('apps.contact.urls')),
    path('api/reviews/', include('apps.reviews.urls')),
]

# /admin/ stays English (default), /ru/admin/ and /uz/admin/ switch language.
urlpatterns += i18n_patterns(
    path('admin/', admin.site.urls),
    prefix_default_language=False,
)

if settings.DEBUG:
    urlpatterns += static(
        settings.MEDIA_URL,
        document_root=settings.MEDIA_ROOT,
    )
elif getattr(settings, 'DEMO_SERVE_MEDIA', False):
    urlpatterns += [
        re_path(
            r'^media/(?P<path>.*)$',
            serve,
            {'document_root': settings.MEDIA_ROOT},
        ),
    ]
