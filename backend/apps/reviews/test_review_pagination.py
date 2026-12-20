from datetime import timedelta
from importlib import import_module
from types import SimpleNamespace

import pytest
from django.db import IntegrityError, connection, models, transaction
from django.test.utils import isolate_apps
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from apps.products.models import Product
from apps.reviews.models import REVIEW_BODY_MAX_LENGTH, Review
from apps.users.models import User

PRODUCT = 'pagination-roses'


@pytest.fixture(autouse=True)
def catalog_product(db):
    return Product.objects.create(
        name='Pagination roses', slug=PRODUCT, description='Fresh flowers', price='25.00'
    )


def add_reviews(count, *, product=PRODUCT, same_timestamp=False):
    """Create ``count`` reviews; the last one created is the newest."""
    now = timezone.now()
    reviews = []
    for index in range(count):
        user = User.objects.create_user(
            username=f'reviewer-{product}-{index}', email=f'reviewer-{product}-{index}@example.test'
        )
        review = Review.objects.create(
            product=product, user=user, rating=1 + index % 5, body=f'Review {index}'
        )
        created_at = now if same_timestamp else now - timedelta(minutes=count - index)
        Review.objects.filter(pk=review.pk).update(created_at=created_at)
        reviews.append(review)
    return reviews


def newest_first(reviews):
    return [review.body for review in reversed(reviews)]


@pytest.mark.django_db
class TestReviewBodyLimit:
    def url(self):
        return reverse('product-review', args=[PRODUCT])

    @pytest.fixture
    def client(self, order_product):
        user = User.objects.create_user(username='writer', email='writer@example.test')
        order_product(user, PRODUCT)
        client = APIClient()
        client.force_authenticate(user)
        return client

    def test_body_over_the_limit_is_rejected(self, client):
        response = client.post(
            self.url(), {'rating': 5, 'body': 'a' * (REVIEW_BODY_MAX_LENGTH + 1)}, format='json'
        )

        assert REVIEW_BODY_MAX_LENGTH == 2000
        assert response.status_code == 400
        assert 'body' in response.data
        assert not Review.objects.exists()

    def test_body_at_the_limit_is_accepted(self, client):
        response = client.post(
            self.url(), {'rating': 5, 'body': 'a' * REVIEW_BODY_MAX_LENGTH}, format='json'
        )

        assert response.status_code == 201
        assert len(Review.objects.get().body) == REVIEW_BODY_MAX_LENGTH

    def test_database_rejects_oversized_bodies_written_around_the_api(self):
        user = User.objects.create_user(username='raw-writer', email='raw-writer@example.test')

        with pytest.raises(IntegrityError), transaction.atomic():
            Review.objects.create(
                product=PRODUCT, user=user, rating=5, body='a' * (REVIEW_BODY_MAX_LENGTH + 1)
            )


@pytest.mark.django_db
class TestCappedSummary:
    def summary(self, client=None):
        client = client or APIClient()
        return client.get(reverse('product-social', args=[PRODUCT]))

    def test_summary_returns_the_newest_page_and_aggregates_over_all_reviews(self):
        reviews = add_reviews(23)

        response = self.summary()

        assert response.status_code == 200
        assert [item['body'] for item in response.data['reviews']] == newest_first(reviews)[:10]
        assert response.data['reviews_next_page'] == 2
        assert response.data['rating_count'] == 23
        expected_average = round(sum(review.rating for review in reviews) / 23, 1)
        assert response.data['rating_average'] == expected_average

    def test_summary_has_no_next_page_when_everything_fits(self):
        add_reviews(10)

        response = self.summary()

        assert len(response.data['reviews']) == 10
        assert response.data['reviews_next_page'] is None

    def test_my_review_is_found_beyond_the_first_page(self):
        reviews = add_reviews(12)
        oldest = reviews[0]
        client = APIClient()
        client.force_authenticate(oldest.user)

        response = self.summary(client)

        assert response.data['my_review'] == {'rating': oldest.rating, 'body': oldest.body}
        assert oldest.body not in [item['body'] for item in response.data['reviews']]

    def test_review_writes_return_the_same_capped_summary(self, order_product):
        add_reviews(11)
        writer = User.objects.create_user(username='late-writer', email='late-writer@example.test')
        order_product(writer, PRODUCT)
        client = APIClient()
        client.force_authenticate(writer)
        url = reverse('product-review', args=[PRODUCT])

        created = client.post(url, {'rating': 4, 'body': 'Newest'}, format='json')
        deleted = client.delete(url)

        assert created.status_code == 201
        assert len(created.data['reviews']) == 10
        assert created.data['reviews'][0]['body'] == 'Newest'
        assert created.data['reviews_next_page'] == 2
        assert created.data['rating_count'] == 12
        assert len(deleted.data['reviews']) == 10
        assert deleted.data['rating_count'] == 11
        assert deleted.data['reviews_next_page'] == 2


@pytest.mark.django_db
class TestReviewPages:
    def page(self, page=None, product=PRODUCT, client=None):
        client = client or APIClient()
        params = {'page': page} if page is not None else {}
        return client.get(reverse('product-reviews', args=[product]), params)

    def test_pages_continue_after_the_summary_in_the_same_order(self):
        reviews = add_reviews(23)
        expected = newest_first(reviews)

        first = self.page()
        second = self.page(2)
        third = self.page(3)

        assert first.status_code == second.status_code == third.status_code == 200
        assert first.data['count'] == 23
        assert first.data['previous'] is None
        assert first.data['next'].endswith('?page=2')
        assert [item['body'] for item in first.data['results']] == expected[:10]
        assert [item['body'] for item in second.data['results']] == expected[10:20]
        assert [item['body'] for item in third.data['results']] == expected[20:]
        assert third.data['next'] is None
        assert set(first.data['results'][0]) == {
            'id',
            'author',
            'rating',
            'body',
            'created_at',
            'is_mine',
        }

    def test_identical_timestamps_are_ordered_by_newest_id(self):
        reviews = add_reviews(12, same_timestamp=True)

        bodies = [item['body'] for item in self.page().data['results']]
        bodies += [item['body'] for item in self.page(2).data['results']]

        assert bodies == newest_first(reviews)

    def test_page_marks_the_callers_review(self):
        reviews = add_reviews(3)
        client = APIClient()
        client.force_authenticate(reviews[1].user)

        results = self.page(client=client).data['results']

        assert [item['is_mine'] for item in results] == [False, True, False]

    def test_client_cannot_change_the_order_or_page_size(self):
        reviews = add_reviews(12)

        response = APIClient().get(
            reverse('product-reviews', args=[PRODUCT]), {'ordering': 'id', 'page_size': 50}
        )

        assert [item['body'] for item in response.data['results']] == newest_first(reviews)[:10]

    def test_hidden_products_and_missing_pages_are_not_found(self):
        Product.objects.create(
            name='Hidden roses',
            slug='hidden-roses',
            description='Flowers',
            price=25,
            is_available=False,
        )
        add_reviews(1, product='hidden-roses')
        add_reviews(2)

        assert self.page(product='hidden-roses').status_code == 404
        assert self.page(5).status_code == 404


@pytest.mark.django_db(transaction=True)
@isolate_apps()
def test_migration_truncates_existing_oversized_bodies():
    migration = import_module('apps.reviews.migrations.0003_truncate_oversized_review_bodies')

    class LegacyReview(models.Model):
        body = models.TextField(blank=True)

        class Meta:
            app_label = 'reviews'
            db_table = 'test_legacy_review_body_limit'

    # A separate table models the unconstrained schema without migrating backwards.
    with connection.schema_editor() as editor:
        editor.create_model(LegacyReview)
    try:
        long_body = 'Lovely bouquet. ' * 200
        LegacyReview.objects.bulk_create(
            [LegacyReview(body=long_body), LegacyReview(body='Short and sweet')]
        )
        historical_apps = SimpleNamespace(get_model=lambda app_label, model_name: LegacyReview)

        migration.truncate_oversized_bodies(historical_apps, SimpleNamespace(connection=connection))

        assert list(LegacyReview.objects.order_by('pk').values_list('body', flat=True)) == [
            long_body[:REVIEW_BODY_MAX_LENGTH],
            'Short and sweet',
        ]
    finally:
        with connection.schema_editor() as editor:
            editor.delete_model(LegacyReview)
