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
