from django.urls import path

from .views import (
    ChangePasswordView,
    CustomTokenObtainPairView,
    CustomTokenRefreshView,
    EmailVerificationRequestView,
    EmailVerifyView,
    LogoutAllView,
    LogoutView,
    OAuthCallbackView,
    OAuthExchangeView,
    OAuthLinkExchangeView,
    OAuthLinkStartView,
    OAuthProvidersView,
    OAuthStartView,
    OAuthUnlinkView,
    ProfileView,
    RegisterView,
    SetPasswordView,
)

urlpatterns = [
    path('register/', RegisterView.as_view(), name='register'),
    path('login/', CustomTokenObtainPairView.as_view(), name='login'),
    path('token/refresh/', CustomTokenRefreshView.as_view(), name='token-refresh'),
    path('logout/', LogoutView.as_view(), name='logout'),
    path('logout-all/', LogoutAllView.as_view(), name='logout-all'),
    path('profile/', ProfileView.as_view(), name='profile'),
    path('profile/password/', ChangePasswordView.as_view(), name='profile-password'),
    path('profile/password/set/', SetPasswordView.as_view(), name='profile-password-set'),
    path('email/verify/', EmailVerifyView.as_view(), name='email-verify'),
    path(
        'email/verification/',
        EmailVerificationRequestView.as_view(),
        name='email-verification',
    ),
    path('oauth/providers/', OAuthProvidersView.as_view(), name='oauth-providers'),
    path('oauth/exchange/', OAuthExchangeView.as_view(), name='oauth-exchange'),
    path(
        'oauth/link/exchange/',
        OAuthLinkExchangeView.as_view(),
        name='oauth-link-exchange',
    ),
    path('oauth/<str:provider>/start/', OAuthStartView.as_view(), name='oauth-start'),
    path('oauth/<str:provider>/link/', OAuthLinkStartView.as_view(), name='oauth-link-start'),
    path('oauth/<str:provider>/callback/', OAuthCallbackView.as_view(), name='oauth-callback'),
    path('oauth/<str:provider>/', OAuthUnlinkView.as_view(), name='oauth-unlink'),
]
