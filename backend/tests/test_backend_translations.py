"""Russian and Uzbek translations of backend messages.

Covers the compiled catalogs in backend/locale (tracked .mo files must match
their .po sources), the messages added for sign-in sessions, email
verification, Click refunds, cart limits, checkout and stock, and the call
sites that now pass those messages through gettext with named placeholders.
"""

import ast
import gettext as gettext_module
import io
import re
import struct
from decimal import Decimal
from pathlib import Path

import pytest
from django.conf import settings
from django.core import mail
from django.core.exceptions import ValidationError as DjangoValidationError
from django.test import override_settings
from django.urls import reverse
from django.utils import translation
from rest_framework.exceptions import ValidationError
from rest_framework.test import APIRequestFactory, force_authenticate

from apps.cart.limits import item_quantity_limit_message
from apps.cart.services import _ensure_stock
from apps.orders.models import NotificationLog, Order
from apps.orders.payments import record_click_refund
from apps.orders.services import _ensure_open_cash_order_capacity
from apps.products.models import Product
from apps.products.serializers import ProductDetailSerializer, StockChanged
from apps.products.stock import resulting_stock
from apps.users.email_verification import VerificationExpired, send_verification_email
from apps.users.models import User
from apps.users.oauth import OAuthError, provider_config
from apps.users.serializers import LoginRateLimited, TokenReused, TokenRotated, served_city_name
from apps.users.tokens import SessionRevoked
from apps.users.views import EmailVerificationRequestView, _reauthentication_failure

LOCALE_DIR = Path(settings.BASE_DIR) / 'locale'
LANGUAGES = ('ru', 'uz')
MO_MAGIC = 0x950412DE
CLICK_REFUND_SINGULAR = 'Record a Click refund for %(count)s selected order.'
CLICK_REFUND_PLURAL = 'Record Click refunds for %(count)s selected orders.'

_KEYWORD = re.compile(r'^(msgctxt|msgid_plural|msgid|msgstr)(?:\[(\d+)\])?\s+(".*")$')
_PLACEHOLDER = re.compile(r'%\((\w+)\)[#0 +-]*\d*(?:\.\d+)?[sdifr]')


def read_po(path):
    """Read the entries of one of our catalogs (comments and obsolete entries skipped)."""
    entries = []
    current = None
    field = None
    flags = set()
    for raw in path.read_text(encoding='utf-8').splitlines():
        line = raw.strip()
        if line.startswith('#,'):
            flags = {flag.strip() for flag in line[2:].split(',')}
            continue
        if not line or line.startswith('#'):
            continue
        match = _KEYWORD.match(line)
        if match:
            keyword, index, literal = match.groups()
            if keyword in ('msgctxt', 'msgid') and (
                current is None or 'msgstr' in current or 'msgstr_plural' in current
            ):
                current = {'flags': flags}
                flags = set()
                entries.append(current)
            value = ast.literal_eval(literal)
            if index is not None:
                current.setdefault('msgstr_plural', {})[int(index)] = value
                field = ('msgstr_plural', int(index))
            else:
                current[keyword] = value
                field = (keyword, None)
            continue
        name, index = field
        if index is None:
            current[name] += ast.literal_eval(line)
        else:
            current[name][index] += ast.literal_eval(line)
    return entries


def is_translated(entry):
    if 'fuzzy' in entry['flags']:
        return False
    if 'msgid_plural' in entry:
        forms = entry.get('msgstr_plural', {})
        return bool(forms) and all(forms.values())
    return bool(entry.get('msgstr'))


def placeholder_names(text):
    return set(_PLACEHOLDER.findall(text))


@pytest.fixture(autouse=True)
def isolated_language():
    """Start each test in the default language and restore the caller's afterwards.

    LocaleMiddleware leaves the language of the last request active in the
    thread, so a /ru/ or /uz/ admin request must not leak into later tests.
    """
    with translation.override(settings.LANGUAGE_CODE):
        yield


# --- Catalog files -------------------------------------------------------------


@pytest.mark.parametrize('language', LANGUAGES)
def test_compiled_catalog_matches_its_source(language):
    po_path = LOCALE_DIR / language / 'LC_MESSAGES' / 'django.po'
    mo_bytes = po_path.with_suffix('.mo').read_bytes()
    entries = [entry for entry in read_po(po_path) if is_translated(entry)]
    magic, _revision, count = struct.unpack('<3I', mo_bytes[:12])
    catalog = gettext_module.GNUTranslations(io.BytesIO(mo_bytes))

    # A .po edit without recompiling the tracked .mo fails here.
    assert magic == MO_MAGIC
    assert count == len(entries)
    keys = [(entry.get('msgctxt'), entry['msgid']) for entry in entries]
    assert len(keys) == len(set(keys)), 'duplicate messages'
    for entry in entries:
        msgid = entry['msgid']
        if not msgid:
            continue
        if 'msgid_plural' in entry:
            for index, form in entry['msgstr_plural'].items():
                sample = next((n for n in range(200) if catalog.plural(n) == index), None)
                if sample is not None:
                    assert catalog.ngettext(msgid, entry['msgid_plural'], sample) == form
        elif entry.get('msgctxt') is not None:
            assert catalog.pgettext(entry['msgctxt'], msgid) == entry['msgstr']
        else:
            assert catalog.gettext(msgid) == entry['msgstr'], msgid


@pytest.mark.parametrize('language', LANGUAGES)
def test_translations_keep_the_named_placeholders(language):
    po_path = LOCALE_DIR / language / 'LC_MESSAGES' / 'django.po'
    for entry in read_po(po_path):
        if not is_translated(entry) or not entry['msgid']:
            continue
        source = placeholder_names(entry['msgid'] + entry.get('msgid_plural', ''))
        if source:
            assert 'python-format' in entry['flags'], entry['msgid']
        if 'msgid_plural' in entry:
            for form in entry['msgstr_plural'].values():
                assert placeholder_names(form) <= source, entry['msgid']
        else:
            assert placeholder_names(entry['msgstr']) == source, entry['msgid']


@pytest.mark.parametrize(
    'language, forms',
    [
        (
            'ru',
            {
                1: 'Записать возврат Click по 1 выбранному заказу.',
                3: 'Записать возвраты Click по 3 выбранным заказам.',
                5: 'Записать возвраты Click по 5 выбранным заказам.',
                21: 'Записать возврат Click по 21 выбранному заказу.',
            },
        ),
        (
            'uz',
            {
                1: 'Tanlangan 1 ta buyurtma bo‘yicha Click orqali pul qaytarilganini qayd etish.',
                5: 'Tanlangan 5 ta buyurtma bo‘yicha Click orqali pul qaytarilganini qayd etish.',
            },
        ),
    ],
)
def test_plural_forms_follow_the_language_rules(language, forms):
    with translation.override(language):
        for count, expected in forms.items():
            text = translation.ngettext(CLICK_REFUND_SINGULAR, CLICK_REFUND_PLURAL, count)
            assert text % {'count': count} == expected


@pytest.mark.parametrize(
    'msgid, russian, uzbek',
    [
        ('Payment refunded', 'Платёж возвращён', 'To‘lov qaytarildi'),
        ('Click refund reference', 'Номер возврата в Click', 'Click’dagi qaytarish raqami'),
        (
            'Give a reason for the refund.',
            'Укажите причину возврата.',
            'Qaytarish sababini kiriting.',
        ),
        ('email verified', 'email подтверждён', 'email tasdiqlangan'),
        ('All sessions ended', 'Все сеансы завершены', 'Barcha seanslar yakunlandi'),
        (
            'Token is blacklisted',
            'Токен занесён в чёрный список',
            'Token qora ro‘yxatga kiritilgan',
        ),
        ('Your cart is empty.', 'Ваша корзина пуста.', 'Savatingiz bo‘sh.'),
        (
            'This email address is already verified.',
            'Этот адрес электронной почты уже подтверждён.',
            'Bu elektron pochta manzili allaqachon tasdiqlangan.',
        ),
    ],
)
def test_new_messages_are_translated(msgid, russian, uzbek):
    for language, expected in (('ru', russian), ('uz', uzbek)):
        with translation.override(language):
            assert translation.gettext(msgid) == expected
    with translation.override('en'):
        assert translation.gettext(msgid) == msgid


def test_model_labels_are_translated():
    with translation.override('ru'):
        assert str(NotificationLog.Event.PAYMENT_REFUNDED.label) == 'Платёж возвращён'
        assert str(User._meta.get_field('email_verified').verbose_name) == 'email подтверждён'
    with translation.override('uz'):
        assert str(User._meta.get_field('sessions_revoked_at').verbose_name) == (
            'barcha seanslar yakunlangan vaqt'
        )


# --- Call sites ------------------------------------------------------------------


def test_cart_limit_and_stock_messages_use_named_placeholders():
    with translation.override('ru'):
        assert item_quantity_limit_message('Rose') == (
            'За один раз можно заказать не более 10 шт. «Rose».'
        )
        assert item_quantity_limit_message() == (
            'За один раз можно заказать не более 10 шт. одного товара.'
        )
        with pytest.raises(ValidationError) as excinfo:
            _ensure_stock(Product(name='Rose', stock=2), 5)
    assert str(excinfo.value.detail[0]) == 'Доступно только 2 шт. «Rose».'

    with translation.override('uz'):
        with pytest.raises(DjangoValidationError) as stock_error:
            resulting_stock(2, -5)
        # Django formats its lazy message when the messages are read.
        assert stock_error.value.messages == [
            'Zaxirada faqat 2 ta bor, shuning uchun ko‘pi bilan 2 ta olib tashlash mumkin.'
        ]

    # English stays the source text.
    with translation.override('en'):
        assert item_quantity_limit_message('Rose') == (
            'You can order at most 10 of "Rose" at a time.'
        )


@pytest.mark.django_db
@override_settings(MAX_OPEN_CASH_ORDERS_PER_CUSTOMER=1)
def test_open_cash_order_cap_is_translated():
    customer = User.objects.create_user('cash-cap', 'cash-cap@example.test', 'unused-pass-1')
    Order.objects.create(
        user=customer,
        total_price=Decimal('10.00'),
        shipping_address='Tashkent',
        phone='+998901234567',
        payment_method=Order.PaymentMethod.CASH,
        payment_status=Order.PaymentStatus.UNPAID,
    )
    with translation.override('uz'), pytest.raises(ValidationError) as excinfo:
        _ensure_open_cash_order_capacity(customer)
    assert str(excinfo.value.detail['payment_method'][0]).startswith(
        'Yetkazib berishda naqd to‘lanadigan to‘lanmagan buyurtmalar chegarasi: 1 ta.'
    )


@pytest.mark.django_db
def test_stock_conflict_message_is_translated():
    product = Product.objects.create(name='Roses', description='Fresh', price='20.00', stock=4)
    serializer = ProductDetailSerializer(
        product, data={'stock': 12, 'expected_stock': 10}, partial=True
    )
    assert serializer.is_valid(), serializer.errors
    with translation.override('ru'), pytest.raises(StockChanged) as excinfo:
        serializer.save()
    message = 'Сейчас остаток 4, а не 10: его изменили заказы или отмены. Обновите товар и попробуйте снова.'
    assert excinfo.value.detail['code'] == 'stock_conflict'
    assert excinfo.value.detail['detail'] == message
    assert excinfo.value.detail['expected_stock'] == [message]


@pytest.mark.django_db
def test_click_refund_validation_is_translated():
    with translation.override('ru'), pytest.raises(ValidationError) as excinfo:
        record_click_refund(Order(), actor=None, reason='   ')
    assert str(excinfo.value.detail['reason']) == (
        'Чтобы записать возврат через Click, укажите причину.'
    )


def test_session_errors_are_translated():
    with translation.override('ru'):
        assert str(SessionRevoked().detail['detail']) == 'Этот сеанс входа завершён. Войдите снова.'
        assert str(LoginRateLimited(30).detail['detail']) == (
            'Слишком много неудачных попыток входа. Подождите и попробуйте снова.'
        )
    with translation.override('uz'):
        assert str(TokenRotated().detail['detail']) == (
            'Bu yangilash tokeni hozirgina almashtirildi. Yangi token bilan qayta urinib ko‘ring.'
        )
        assert str(TokenReused().detail['code']) == 'token_reused'
        assert str(TokenReused().detail['detail']).startswith('Eski yangilash tokeni')
        assert str(VerificationExpired.detail) == (
            'Bu tasdiqlash havolasining muddati tugagan. Profilingizdan yangisini so‘rang.'
        )
    # Class-level messages stay lazy: the language is chosen when they are shown.
    with translation.override('en'):
        assert str(SessionRevoked().detail['detail']) == (
            'This sign-in session has ended. Please sign in again.'
        )


@override_settings(OAUTH_PROVIDERS={})
def test_oauth_provider_messages_use_named_placeholders():
    with translation.override('ru'), pytest.raises(OAuthError) as excinfo:
        provider_config('google')
    assert excinfo.value.code == 'provider_unavailable'
    assert excinfo.value.message == 'Вход через Google не настроен.'


@pytest.mark.django_db
def test_registration_city_error_is_translated():
    with translation.override('uz'), pytest.raises(ValidationError) as excinfo:
        served_city_name('Atlantis')
    assert str(excinfo.value.detail[0]) == 'Biz yetkazib beradigan shaharlardan birini tanlang.'


@pytest.mark.django_db
def test_account_views_answer_in_the_active_language():
    account = User.objects.create_user('verified-reader', 'verified@example.test', 'unused-pass-1')
    account.email_verified = True
    account.save(update_fields=['email_verified'])
    request = APIRequestFactory().post('/api/auth/email/verification/', {}, format='json')
    force_authenticate(request, user=account)
    with translation.override('ru'):
        response = EmailVerificationRequestView.as_view()(request)
        reauthentication = _reauthentication_failure(account)
    assert response.status_code == 409
    assert response.data == {
        'code': 'already_verified',
        'detail': 'Этот адрес электронной почты уже подтверждён.',
    }
    assert reauthentication.data['detail'] == 'Чтобы продолжить, подтвердите текущий пароль.'


@pytest.mark.django_db
@override_settings(
    DEFAULT_FROM_EMAIL='Bloom & Petal <hello@shop.example.test>',
    EMAIL_BACKEND='django.core.mail.backends.locmem.EmailBackend',
    FRONTEND_URL='https://shop.example.test',
    EMAIL_VERIFICATION_TTL_HOURS=48,
)
@pytest.mark.parametrize(
    'language, subject, lines',
    [
        (
            'RU',
            'Подтвердите адрес электронной почты для Bloom & Petal',
            [
                'Здравствуйте,',
                'Подтвердите адрес электронной почты вашего аккаунта Bloom & Petal, '
                'открыв эту ссылку:',
                'Ссылка действует 48 ч. Новую ссылку можно запросить в профиле.',
            ],
        ),
        (
            'UZ',
            'Bloom & Petal uchun elektron pochta manzilingizni tasdiqlang',
            [
                'Assalomu alaykum,',
                'Havola 48 soat davomida amal qiladi. Yangisini profilingizdan so‘rashingiz mumkin.',
            ],
        ),
    ],
)
def test_verification_email_uses_the_account_language(language, subject, lines):
    account = User.objects.create_user(
        f'reader-{language.lower()}', f'reader-{language.lower()}@example.test', language=language
    )
    assert send_verification_email(account) is True
    message = mail.outbox[-1]
    assert message.subject == subject
    body_lines = message.body.splitlines()
    for line in lines:
        assert line in body_lines
    assert 'https://shop.example.test/verify-email#token=' in message.body


@pytest.mark.django_db
@pytest.mark.parametrize(
    'language, expected',
    [
        (
            'ru',
            [
                'Записать возвраты Click по 2 выбранным заказам.',
                'Сначала верните платёж в кабинете продавца Click',
                'Номер возврата в Click',
                'Эти платежи уже возвращены в кабинете продавца Click.',
                'Записать возвраты',
            ],
        ),
        (
            'uz',
            [
                'Tanlangan 2 ta buyurtma bo‘yicha Click orqali pul qaytarilganini qayd etish.',
                'Avval to‘lovni Click sotuvchi kabinetida qaytaring',
                'Click’dagi qaytarish raqami',
                'Qaytarishlarni qayd etish',
            ],
        ),
    ],
)
def test_click_refund_admin_page_is_translated(client, language, expected):
    manager = User.objects.create_superuser(
        f'refund-{language}', f'refund-{language}@example.test', 'unused-pass-1'
    )
    orders = [
        Order.objects.create(
            user=manager,
            total_price=Decimal('10.00'),
            shipping_address='Tashkent',
            phone='+998901234567',
        )
        for _ in range(2)
    ]
    client.force_login(manager)
    with translation.override(language):
        url = reverse('admin:orders_order_changelist')
    assert url.startswith(f'/{language}/admin/')

    response = client.post(
        url,
        {
            'action': 'record_click_refunds',
            '_selected_action': [str(order.pk) for order in orders],
        },
    )

    assert response.status_code == 200
    body = response.content.decode('utf-8')
    for text in expected:
        assert text in body
    assert 'Record Click refunds for 2 selected orders.' not in body


# --- Language of API answers and customer email -------------------------------------

INVALID_LINK = {
    'en': 'This verification link is not valid. Request a new one from your profile.',
    'ru': 'Эта ссылка для подтверждения недействительна. Запросите новую в профиле.',
    'uz': 'Bu tasdiqlash havolasi yaroqsiz. Profilingizdan yangisini so‘rang.',
}


@pytest.mark.django_db
@pytest.mark.parametrize(
    'accept_language, language',
    [
        ('ru', 'ru'),
        ('uz', 'uz'),
        ('ru-RU,ru;q=0.9,en;q=0.8', 'ru'),
        ('de', 'en'),
        (None, 'en'),
    ],
)
def test_api_answers_in_the_language_the_client_asks_for(client, accept_language, language):
    extra = {'HTTP_ACCEPT_LANGUAGE': accept_language} if accept_language else {}
    response = client.post(
        '/api/auth/email/verify/',
        {'token': 'not-a-real-token'},
        content_type='application/json',
        **extra,
    )
    assert response.status_code == 400
    assert response.json() == {'code': 'invalid_token', 'detail': INVALID_LINK[language]}
    assert response['Content-Language'].startswith(language)
    assert 'Accept-Language' in response['Vary']


def test_unprefixed_admin_stays_in_the_default_language(client):
    response = client.get('/admin/login/', HTTP_ACCEPT_LANGUAGE='ru')
    assert response.status_code == 200
    assert response['Content-Language'].startswith('en')


@pytest.fixture
def customer_email(settings):
    settings.NOTIFICATIONS_ENABLED = True
    settings.NOTIFICATIONS_ASYNC = False
    settings.EMAIL_NOTIFICATIONS_ENABLED = True
    settings.TELEGRAM_NOTIFICATIONS_ENABLED = False
    settings.EMAIL_BACKEND = 'django.core.mail.backends.locmem.EmailBackend'
    settings.EMAIL_HOST = 'smtp.example.test'
    settings.EMAIL_HOST_USER = 'orders@example.test'
    settings.EMAIL_HOST_PASSWORD = 'not-a-real-password'
    settings.DEFAULT_FROM_EMAIL = 'orders@example.test'


@pytest.mark.django_db
@pytest.mark.parametrize(
    'language, subject, lines',
    [
        (
            'RU',
            'Bloom & Petal: ваш заказ #{id} подтверждён',
            [
                'Наша команда подтвердила ваш заказ.',
                'Заказ: #{id}',
                'Статус заказа: Подтверждён',
                'Статус оплаты: Не оплачен',
                'Получатель: Не указан',
            ],
        ),
        (
            'UZ',
            'Bloom & Petal: #{id} buyurtmangiz tasdiqlandi',
            [
                'Jamoamiz buyurtmangizni tasdiqladi.',
                'Buyurtma holati: Tasdiqlangan',
                'To‘lov holati: To‘lanmagan',
                'Qabul qiluvchi: Ko‘rsatilmagan',
            ],
        ),
        (
            'EN',
            'Bloom & Petal: Your order #{id} is confirmed',
            [
                'Your order has been confirmed by our team.',
                'Order status: Confirmed',
                'Recipient: Not provided',
            ],
        ),
    ],
)
def test_customer_email_is_in_the_customer_language(customer_email, language, subject, lines):
    from apps.orders.notification_services import notify_order_status_changed

    customer = User.objects.create_user(
        f'buyer-{language.lower()}', f'buyer-{language.lower()}@example.test', language=language
    )
    order = Order.objects.create(
        user=customer,
        total_price=Decimal('10.00'),
        shipping_address='Amir Temur 1, Tashkent',
        delivery_address='Amir Temur 1, Tashkent',
        phone='+998901112233',
        status=Order.Status.CONFIRMED,
        payment_method=Order.PaymentMethod.CASH,
        payment_status=Order.PaymentStatus.UNPAID,
    )
    # Staff working in another language trigger it; only the email follows the customer.
    with translation.override('uz' if language != 'UZ' else 'ru'):
        notify_order_status_changed(order)

    message = mail.outbox[-1]
    assert message.subject == subject.format(id=order.id)
    body_lines = message.body.splitlines()
    for line in lines:
        assert line.format(id=order.id) in body_lines
    console = NotificationLog.objects.get(
        related_order=order, channel=NotificationLog.Channel.CONSOLE
    )
    assert console.subject == f'Order #{order.id} Confirmed'
    assert console.message.startswith(
        f'Order confirmed: Order #{order.id} (Confirmed, payment Unpaid)'
    )


@pytest.mark.django_db
@pytest.mark.parametrize(
    'cookie, accept_language, language',
    [('uz', 'ru', 'ru'), ('ru', 'en', 'en'), ('ru', None, 'en'), ('en', 'uz-UZ,uz;q=0.9', 'uz')],
)
def test_the_admin_language_cookie_never_overrides_the_storefront_language(
    client, cookie, accept_language, language
):
    # The admin's language switch sets this cookie for every path; on a
    # same-origin deployment the browser sends it with storefront API calls.
    client.cookies[settings.LANGUAGE_COOKIE_NAME] = cookie
    extra = {'HTTP_ACCEPT_LANGUAGE': accept_language} if accept_language else {}
    response = client.post(
        '/api/auth/email/verify/',
        {'token': 'not-a-real-token'},
        content_type='application/json',
        **extra,
    )
    assert response.status_code == 400
    assert response.json()['detail'] == INVALID_LINK[language]
    assert response['Content-Language'].startswith(language)
