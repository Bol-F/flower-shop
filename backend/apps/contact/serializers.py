from django.utils.translation import gettext
from rest_framework import serializers

from .models import UserMessage

SUPPORT_BODY_MAX_LENGTH = 4000


class UserMessageCreateSerializer(serializers.ModelSerializer):
    body = serializers.CharField(max_length=SUPPORT_BODY_MAX_LENGTH)

    class Meta:
        model = UserMessage
        fields = [
            'id',
            'subject',
            'body',
            'is_from_admin',
            'admin_reply',
            'replied_at',
            'created_at',
        ]
        read_only_fields = ['id', 'is_from_admin', 'admin_reply', 'replied_at', 'created_at']


class UserMessageOwnSerializer(serializers.ModelSerializer):
    """What a customer sees in the support chat: own message + admin reply."""

    class Meta:
        model = UserMessage
        fields = [
            'id',
            'subject',
            'body',
            'is_from_admin',
            'admin_reply',
            'replied_at',
            'created_at',
        ]
        read_only_fields = fields


class AdminReplyCreateSerializer(serializers.Serializer):
    body = serializers.CharField(max_length=SUPPORT_BODY_MAX_LENGTH)


class UserMessageAdminSerializer(serializers.ModelSerializer):
    user_email = serializers.EmailField(source='user.email', read_only=True)
    user_username = serializers.CharField(source='user.username', read_only=True)
    admin_reply = serializers.CharField(
        max_length=SUPPORT_BODY_MAX_LENGTH, allow_blank=True, required=False
    )

    def validate(self, attrs):
        if self.instance and self.instance.is_from_admin:
            if 'admin_reply' in attrs or 'is_read' in attrs:
                raise serializers.ValidationError(
                    gettext(
                        'Outgoing support messages cannot be changed. Send a new reply instead.'
                    )
                )
        return attrs

    class Meta:
        model = UserMessage
        fields = [
            'id',
            'user_email',
            'user_username',
            'subject',
            'body',
            'is_from_admin',
            'is_read',
            'admin_reply',
            'replied_at',
            'created_at',
        ]
        read_only_fields = [
            'id',
            'user_email',
            'user_username',
            'subject',
            'body',
            'is_from_admin',
            'created_at',
            'replied_at',
        ]
