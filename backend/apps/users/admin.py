from django.contrib import admin, messages
from django.contrib.auth.admin import UserAdmin as BaseUserAdmin
from django.contrib.auth.forms import UserCreationForm
from django.core.exceptions import PermissionDenied, ValidationError
from django.db import router, transaction
from django.utils.translation import gettext_lazy as _

from .models import SocialIdentity, User

# Balances change only through the locked loyalty ledger workflow
# (apps.marketplace.services); an admin form would write a stale snapshot.
LEDGER_MANAGED_FIELDS = ('loyalty_points', 'loyalty_points_debt')


class FlowerUserCreationForm(UserCreationForm):
    """Require the email login identity and reject case-variant duplicates."""

    class Meta(UserCreationForm.Meta):
        model = User
        fields = ('email', 'username')

    def clean_email(self):
        email = User.objects.normalize_email(self.cleaned_data['email']).strip().lower()
        if User.objects.filter(email__iexact=email).exists():
            raise ValidationError(_('A user with this email already exists.'))
        return email


class SocialIdentityInline(admin.TabularInline):
    model = SocialIdentity
    extra = 0
    fields = ('provider', 'email', 'email_verified', 'issuer', 'created_at')
    readonly_fields = fields
    can_delete = False
    show_change_link = True

    def has_add_permission(self, request, obj=None):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


@admin.register(User)
class UserAdmin(BaseUserAdmin):
    inlines = (SocialIdentityInline,)

    def get_inlines(self, request, obj=None):
        return self.inlines if obj is not None else ()

    add_form = FlowerUserCreationForm
    add_fieldsets = (
        (
            None,
            {'classes': ('wide',), 'fields': ('email', 'username', 'password1', 'password2')},
        ),
    )
    list_display = (
        'email',
        'email_verified',
        'username',
        'city',
        'loyalty_points',
        'is_active',
        'is_staff',
        'date_joined',
    )
    list_filter = ('is_active', 'is_staff', 'email_verified', 'language', 'currency')
    search_fields = ('email', 'username', 'phone')
    ordering = ('-date_joined',)
    # email_verified changes only through a verification link or a provider
    # that verified the address; editing the email resets it (save_model).
    readonly_fields = ('last_login', 'date_joined', 'email_verified', *LEDGER_MANAGED_FIELDS)
    fieldsets = BaseUserAdmin.fieldsets + (
        (
            _('Extra info'),
            {
                'fields': (
                    'email_verified',
                    'phone',
                    'address',
                    'city',
                    'language',
                    'currency',
                    *LEDGER_MANAGED_FIELDS,
                )
            },
        ),
    )

    def get_queryset(self, request):
        queryset = super().get_queryset(request)
        return (
            queryset
            if request.user.is_superuser
            else queryset.filter(is_staff=False, is_superuser=False)
        )

    @transaction.atomic
    def save_model(self, request, obj, form, change):
        if not change:
            return super().save_model(request, obj, form, change)
        current = User.objects.select_for_update().get(pk=obj.pk)
        if not self.has_change_permission(request, current):
            raise PermissionDenied
        editable_fields = {
            field.name
            for field in obj._meta.concrete_fields
            if field.editable
            and not field.primary_key
            and field.name != 'password'
            and field.name not in LEDGER_MANAGED_FIELDS
        }
        changed_fields = editable_fields.intersection(form.changed_data)
        if 'email' in changed_fields and obj.email.strip().lower() != current.email.lower():
            # Nobody has confirmed the new address yet.
            obj.email_verified = False
            changed_fields.add('email_verified')
        # Admin password reset has its own form/view. A normal account edit
        # must not restore an old password or unrelated permission fields.
        if changed_fields:
            obj.save(update_fields=changed_fields)

    def save_related(self, request, form, formsets, change):
        unchanged_relations = {}
        if change:
            for field in ('groups', 'user_permissions'):
                if field not in form.changed_data and field in form.cleaned_data:
                    unchanged_relations[field] = form.cleaned_data.pop(field)
        try:
            # ModelForm otherwise writes even unchanged many-to-many fields
            # and can undo permissions granted after this form was loaded.
            return super().save_related(request, form, formsets, change)
        finally:
            form.cleaned_data.update(unchanged_relations)

    def get_readonly_fields(self, request, obj=None):
        fields = super().get_readonly_fields(request, obj)
        if request.user.is_superuser:
            return fields
        return (*fields, 'is_staff', 'is_superuser', 'groups', 'user_permissions')

    def has_change_permission(self, request, obj=None):
        if obj is not None and (obj.is_staff or obj.is_superuser) and not request.user.is_superuser:
            return False
        return super().has_change_permission(request, obj)

    def has_delete_permission(self, request, obj=None):
        if obj is not None and (obj.is_staff or obj.is_superuser) and not request.user.is_superuser:
            return False
        return super().has_delete_permission(request, obj)


@admin.register(SocialIdentity)
class SocialIdentityAdmin(admin.ModelAdmin):
    list_display = (
        'provider',
        'issuer',
        'subject',
        'user',
        'email',
        'email_verified',
        'created_at',
    )
    list_filter = ('provider', 'email_verified', 'created_at')
    search_fields = ('issuer', 'subject', 'email', 'user__email', 'user__username')
    list_select_related = ('user',)
    readonly_fields = tuple(field.name for field in SocialIdentity._meta.fields)

    def has_add_permission(self, request):
        return False

    def has_delete_permission(self, request, obj=None):
        # Superusers can remove an identity linked without the owner's consent.
        return request.user.is_active and request.user.is_superuser

    def delete_model(self, request, obj):
        self._delete_identities(request, [obj])

    def delete_queryset(self, request, queryset):
        self._delete_identities(request, list(queryset))

    def _delete_identities(self, request, identities):
        """Delete identities and end every session they could have started.

        Account rows are locked first (in primary-key order), then credentials
        change, matching the OAuth exchange and password-change lock order.
        """
        database = router.db_for_write(SocialIdentity)
        stranded = []
        with transaction.atomic(using=database):
            users = list(
                User.objects.using(database)
                .select_for_update()
                .filter(pk__in={identity.user_id for identity in identities})
                .order_by('pk')
            )
            SocialIdentity.objects.using(database).filter(
                pk__in=[identity.pk for identity in identities]
            ).delete()
            for user in users:
                user.revoke_all_credentials(database)
                if (
                    not user.has_usable_password()
                    and not SocialIdentity.objects.using(database).filter(user=user).exists()
                ):
                    stranded.append(user.email)
        for email in stranded:
            self.message_user(
                request,
                _('%(email)s has no remaining sign-in method until a password is set.')
                % {'email': email},
                messages.WARNING,
            )
