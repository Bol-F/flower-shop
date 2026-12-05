"""Build the order list indexes without blocking writes to the orders table.

PostgreSQL builds them with CREATE INDEX CONCURRENTLY, which cannot run inside
a transaction, so this migration is not atomic and holds nothing else. Other
databases (SQLite in tests and local development) use a plain CREATE INDEX.

Re-running is safe: an index that already exists and is valid (for example
from an earlier draft of 0013) is kept, and the INVALID index an interrupted
concurrent build leaves behind is dropped and built again.
"""

from django.db import migrations, models


def _postgresql_index_is_valid(schema_editor, name):
    """True or False for an existing index of that name, None when there is none."""
    with schema_editor.connection.cursor() as cursor:
        cursor.execute(
            """
            SELECT index_info.indisvalid
            FROM pg_catalog.pg_index AS index_info
            JOIN pg_catalog.pg_class AS index_class ON index_class.oid = index_info.indexrelid
            WHERE index_class.relname = %s
              AND pg_catalog.pg_table_is_visible(index_class.oid)
            """,
            [name],
        )
        row = cursor.fetchone()
    return None if row is None else bool(row[0])


def _index_exists(schema_editor, model, name):
    connection = schema_editor.connection
    with connection.cursor() as cursor:
        constraints = connection.introspection.get_constraints(cursor, model._meta.db_table)
    return name in constraints


class AddIndexWithoutBlockingWrites(migrations.AddIndex):
    """``AddIndex`` that builds concurrently on PostgreSQL and tolerates a re-run."""

    def database_forwards(self, app_label, schema_editor, from_state, to_state):
        model = to_state.apps.get_model(app_label, self.model_name)
        if not self.allow_migrate_model(schema_editor.connection.alias, model):
            return
        if schema_editor.connection.vendor != 'postgresql':
            if not _index_exists(schema_editor, model, self.index.name):
                schema_editor.add_index(model, self.index)
            return
        valid = _postgresql_index_is_valid(schema_editor, self.index.name)
        if valid:
            return
        if valid is False:
            schema_editor.remove_index(model, self.index, concurrently=True)
        schema_editor.add_index(model, self.index, concurrently=True)

    def database_backwards(self, app_label, schema_editor, from_state, to_state):
        model = from_state.apps.get_model(app_label, self.model_name)
        if not self.allow_migrate_model(schema_editor.connection.alias, model):
            return
        if schema_editor.connection.vendor == 'postgresql':
            schema_editor.remove_index(model, self.index, concurrently=True)
        else:
            schema_editor.remove_index(model, self.index)

    def describe(self):
        return f'{super().describe()} without blocking writes'


class Migration(migrations.Migration):
    # CREATE INDEX CONCURRENTLY cannot run inside a transaction block.
    atomic = False

    dependencies = [
        ('orders', '0013_order_audit_trail_and_list_indexes'),
    ]

    operations = [
        AddIndexWithoutBlockingWrites(
            model_name='order',
            index=models.Index(fields=['-created_at', '-id'], name='order_created_desc_idx'),
        ),
        AddIndexWithoutBlockingWrites(
            model_name='order',
            index=models.Index(
                condition=models.Q(
                    ('status__in', ('pending', 'confirmed', 'preparing', 'courier_picked_up'))
                ),
                fields=['-created_at', '-id'],
                name='order_active_queue_idx',
            ),
        ),
        AddIndexWithoutBlockingWrites(
            model_name='order',
            index=models.Index(fields=['updated_at'], name='order_updated_at_idx'),
        ),
    ]
