from django.db.models import Avg, Count
from django.shortcuts import get_object_or_404
from django.utils.translation import gettext
from rest_framework import generics, permissions, status
from rest_framework.exceptions import PermissionDenied
from rest_framework.pagination import PageNumberPagination
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView

from apps.common.permissions import staff_has_model_permissions
from apps.orders.models import Order, OrderItem
from apps.products.models import Product

from .models import Review
from .serializers import ReviewSerializer, ReviewWriteSerializer

REVIEWS_PAGE_SIZE = 10


class ReviewPagination(PageNumberPagination):
    page_size = REVIEWS_PAGE_SIZE


def product_reviews(product_id):
    return (
        Review.objects.filter(product=product_id)
        .select_related('user')
        .order_by('-created_at', '-id')
    )


def has_received_product(user, product_id):
    return OrderItem.objects.filter(
        order__user=user, order__status=Order.Status.DELIVERED, product__slug=product_id
    ).exists()


def product_summary(product_id, request):
    """Everything the product page needs in one payload: the rating aggregate
    and the caller's own review (both over all reviews) plus the newest page of
    comments. Later pages come from ProductReviewListView."""
    reviews = product_reviews(product_id)
    agg = reviews.aggregate(average=Avg('rating'), count=Count('id'))

    my_review = None
    can_review = False
    user = getattr(request, 'user', None)
    if user and user.is_authenticated:
        mine = reviews.filter(user=user).first()
        if mine:
            my_review = {'rating': mine.rating, 'body': mine.body}
        can_review = mine is not None or has_received_product(user, product_id)

    return {
        'product': product_id,
        'rating_average': round(agg['average'], 1) if agg['average'] else None,
        'rating_count': agg['count'],
        'my_review': my_review,
        'can_review': can_review,
        'reviews': ReviewSerializer(
            reviews[:REVIEWS_PAGE_SIZE], many=True, context={'request': request}
        ).data,
        'reviews_next_page': 2 if agg['count'] > REVIEWS_PAGE_SIZE else None,
    }


def require_catalog_product(product_id, request):
    products = Product.objects.all()
    if not staff_has_model_permissions(request.user, 'products.view_product'):
        products = products.storefront()
    return get_object_or_404(products, slug=product_id)


class ProductSocialView(APIView):
    """GET the public summary of ratings + comments for a product.
    Readable by anyone; write actions live on the sibling endpoint."""

    permission_classes = [permissions.IsAuthenticatedOrReadOnly]

    def get(self, request, product_id):
        require_catalog_product(product_id, request)
        return Response(product_summary(product_id, request))


class ProductReviewListView(generics.ListAPIView):
    """GET a page of a product's reviews, newest first (``?page=N``)."""

    permission_classes = [permissions.IsAuthenticatedOrReadOnly]
    serializer_class = ReviewSerializer
    pagination_class = ReviewPagination
    # The order is part of the contract with the summary's first page.
    filter_backends = []

    def get_queryset(self):
        product_id = self.kwargs['product_id']
        require_catalog_product(product_id, self.request)
        return product_reviews(product_id)


class ReviewView(APIView):
    """Create/update (POST) or remove (DELETE) the caller's own review.

    A new review needs a delivered order with the product. Reviews written
    before that rule can still be edited or removed by their authors.
    """

    permission_classes = [permissions.IsAuthenticated]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'review_write'

    def post(self, request, product_id):
        require_catalog_product(product_id, request)
        own_review = Review.objects.filter(user=request.user, product=product_id)
        if not own_review.exists() and not has_received_product(request.user, product_id):
            raise PermissionDenied(
                gettext('You can leave a review after your order with this product is delivered.')
            )
        serializer = ReviewWriteSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        Review.objects.update_or_create(
            user=request.user,
            product=product_id,
            defaults=serializer.validated_data,
        )
        return Response(product_summary(product_id, request), status=status.HTTP_201_CREATED)

    def delete(self, request, product_id):
        require_catalog_product(product_id, request)
        Review.objects.filter(user=request.user, product=product_id).delete()
        return Response(product_summary(product_id, request))
