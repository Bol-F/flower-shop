from django.conf import settings
from django.utils import translation
from django.utils.translation.trans_real import language_code_re, parse_accept_lang_header


def private_api_responses(get_response):
    def middleware(request):
        response = get_response(request)
        if request.path_info.startswith('/api/') and (
            request.headers.get('Authorization') or request.user.is_authenticated
        ):
            directives = response.headers.get('Cache-Control', '').lower().split(',')
            if not any(directive.strip() == 'no-store' for directive in directives):
                response['Cache-Control'] = 'private, no-store'
        return response

    return middleware


def accept_language(request) -> str:
    """The supported language the Accept-Language header asks for, else the default.

    Only the header counts. Django's own lookup prefers the language cookie,
    which the admin's language switch sets for every path; on a same-origin
    deployment that cookie would otherwise override the storefront's choice.
    """
    for code, _quality in parse_accept_lang_header(request.headers.get('Accept-Language', '')):
        if code == '*':
            break
        if not language_code_re.search(code):
            continue
        try:
            return translation.get_supported_language_variant(code)
        except LookupError:
            continue
    return translation.get_supported_language_variant(settings.LANGUAGE_CODE)


class ApiLanguageMiddleware:
    """Answer /api/ requests in the language the client asks for.

    LocaleMiddleware pins every path without a language prefix to
    LANGUAGE_CODE, because the admin is served through
    i18n_patterns(prefix_default_language=False). The storefront sends its
    interface language as Accept-Language, so API paths take the language
    from that header instead. LocaleMiddleware.process_response still sets
    Content-Language and Vary: Accept-Language on the way out.
    """

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        if request.path_info.startswith('/api/'):
            translation.activate(accept_language(request))
            request.LANGUAGE_CODE = translation.get_language()
        return self.get_response(request)
