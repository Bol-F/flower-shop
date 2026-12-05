import pytest
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APIClient

from apps.marketplace.models import City
from apps.users.models import User


@pytest.fixture
def api_client():
    return APIClient()


@pytest.fixture
def user_data():
    return {
        'username': 'testuser',
        'email': 'test@example.com',
        'password': 'StrongPass123!',
        'password_confirm': 'StrongPass123!',
    }


@pytest.fixture
def created_user(db, user_data):
    user = User.objects.create_user(
        username=user_data['username'],
        email=user_data['email'],
        password=user_data['password'],
    )
    return user


@pytest.mark.django_db
class TestRegistration:
    def test_register_success(self, api_client, user_data):
        url = reverse('register')
        response = api_client.post(url, user_data, format='json')
        assert response.status_code == status.HTTP_201_CREATED
        assert response.data['email'] == user_data['email']
        assert User.objects.filter(email=user_data['email']).exists()

    def test_register_password_mismatch(self, api_client, user_data):
        user_data['password_confirm'] = 'WrongPassword'
        url = reverse('register')
        response = api_client.post(url, user_data, format='json')
        assert response.status_code == status.HTTP_400_BAD_REQUEST

    def test_register_duplicate_email(self, api_client, user_data, created_user):
        url = reverse('register')
        response = api_client.post(url, user_data, format='json')
        assert response.status_code == status.HTTP_400_BAD_REQUEST

    def test_register_rejects_case_variant_duplicate_email(
        self, api_client, user_data, created_user
    ):
        user_data['email'] = created_user.email.upper()
        response = api_client.post(reverse('register'), user_data, format='json')
        assert response.status_code == status.HTTP_400_BAD_REQUEST
        assert User.objects.filter(email__iexact=created_user.email).count() == 1


@pytest.mark.django_db
class TestLogin:
    def test_refresh_rotation_blacklists_old_token_and_prevents_caching(
        self, api_client, created_user, user_data
    ):
        login = api_client.post(
            reverse('login'),
            {
                'email': user_data['email'],
                'password': user_data['password'],
            },
            format='json',
        )
        assert login['Cache-Control'] == 'no-store'
        original = login.data['refresh']
        refreshed = api_client.post(reverse('token-refresh'), {'refresh': original}, format='json')
        assert refreshed.status_code == 200
        assert refreshed['Cache-Control'] == 'no-store'
        assert refreshed.data['refresh'] != original
        replay = api_client.post(reverse('token-refresh'), {'refresh': original}, format='json')
        assert replay.status_code == 401
        assert replay['Cache-Control'] == 'no-store'

    def test_login_success(self, api_client, created_user, user_data):
        url = reverse('login')
        response = api_client.post(
            url,
            {'email': user_data['email'], 'password': user_data['password']},
            format='json',
        )
        assert response.status_code == status.HTTP_200_OK
        assert 'access' in response.data
        assert 'refresh' in response.data

    def test_login_wrong_password(self, api_client, created_user, user_data):
        url = reverse('login')
        response = api_client.post(
            url,
            {'email': user_data['email'], 'password': 'wrongpassword'},
            format='json',
        )
        assert response.status_code == status.HTTP_401_UNAUTHORIZED

    def test_profile_requires_auth(self, api_client):
        url = reverse('profile')
        response = api_client.get(url)
        assert response.status_code == status.HTTP_401_UNAUTHORIZED

    def test_profile_authenticated(self, api_client, created_user):
        api_client.force_authenticate(user=created_user)
        url = reverse('profile')
        response = api_client.get(url)
        assert response.status_code == status.HTTP_200_OK
        assert response.data['email'] == created_user.email

    def test_profile_update_preferences(self, api_client, created_user):
        City.objects.create(name='Samarkand', slug='samarkand')
        api_client.force_authenticate(user=created_user)
        url = reverse('profile')
        response = api_client.patch(
            url,
            {
                'username': 'Flower Lover',
                'phone': '+998 90 123 45 67',
                'bio': 'I like pink roses and morning delivery.',
                'city': 'Samarkand',
                'language': 'UZ',
                'currency': 'UZS',
            },
            format='json',
        )
        assert response.status_code == status.HTTP_200_OK
        assert response.data['username'] == 'Flower Lover'
        assert response.data['language'] == 'UZ'
        assert response.data['currency'] == 'UZS'
        assert response.data['city'] == 'Samarkand'
        assert response.data['bio'] == 'I like pink roses and morning delivery.'

    @pytest.mark.parametrize('city', ('Bukhara', 'Samarkand', 'Atlantis', '   '))
    def test_profile_rejects_cities_the_shop_does_not_serve(self, api_client, created_user, city):
        City.objects.create(name='Bukhara', slug='bukhara', is_active=False)
        api_client.force_authenticate(user=created_user)
        response = api_client.patch(
            reverse('profile'), {'city': city, 'bio': 'Changed'}, format='json'
        )
        assert response.status_code == status.HTTP_400_BAD_REQUEST
        assert 'city' in response.data
        created_user.refresh_from_db()
        assert created_user.city == 'Tashkent'
        assert created_user.bio != 'Changed'

    @pytest.mark.parametrize('city', ('SAMARKAND', 'samarkand-city', 'Samarkand-City'))
    def test_profile_city_is_stored_as_the_served_city_name(self, api_client, created_user, city):
        City.objects.create(name='Samarkand', slug='samarkand-city')
        api_client.force_authenticate(user=created_user)
        response = api_client.patch(reverse('profile'), {'city': city}, format='json')
        assert response.status_code == status.HTTP_200_OK
        assert response.data['city'] == 'Samarkand'
        created_user.refresh_from_db()
        assert created_user.city == 'Samarkand'

    def test_profile_keeps_an_unchanged_city_that_is_no_longer_served(
        self, api_client, created_user
    ):
        City.objects.filter(slug='tashkent').update(is_active=False)
        api_client.force_authenticate(user=created_user)
        response = api_client.patch(
            reverse('profile'), {'city': 'Tashkent', 'bio': 'Still here'}, format='json'
        )
        assert response.status_code == status.HTTP_200_OK
        assert response.data['city'] == 'Tashkent'
        assert response.data['bio'] == 'Still here'

    def test_change_password_success(self, api_client, created_user, user_data):
        api_client.force_authenticate(user=created_user)
        url = reverse('profile-password')
        response = api_client.post(
            url,
            {
                'old_password': user_data['password'],
                'new_password': 'NewStrongPass123!',
                'new_password_confirm': 'NewStrongPass123!',
            },
            format='json',
        )
        assert response.status_code == status.HTTP_200_OK
        assert set(response.data) == {'access', 'refresh'}
        created_user.refresh_from_db()
        assert created_user.check_password('NewStrongPass123!')

    def test_change_password_wrong_current_password(self, api_client, created_user):
        api_client.force_authenticate(user=created_user)
        url = reverse('profile-password')
        response = api_client.post(
            url,
            {
                'old_password': 'wrong',
                'new_password': 'NewStrongPass123!',
                'new_password_confirm': 'NewStrongPass123!',
            },
            format='json',
        )
        assert response.status_code == status.HTTP_400_BAD_REQUEST
