"""The order list indexes are built without blocking writes (migration 0014)."""

from importlib import import_module

import pytest
from django.db import connection, migrations, models
from django.db.migrations.loader import MigrationLoader

from .models import Order

AUDIT_MIGRATION = '0013_order_audit_trail_and_list_indexes'
INDEX_MIGRATION = '0014_order_list_indexes_concurrently'
index_migration = import_module(f'apps.orders.migrations.{INDEX_MIGRATION}')
INDEX_NAMES = ('order_created_desc_idx', 'order_active_queue_idx', 'order_updated_at_idx')


def project_states(operation):
    before = MigrationLoader(connection).project_state(('orders', AUDIT_MIGRATION))
    after = before.clone()
    operation.state_forwards('orders', after)
    return before, after


def collected_sql(operation):
    before, after = project_states(operation)
    with connection.schema_editor(collect_sql=True, atomic=False) as editor:
        operation.database_forwards('orders', editor, before, after)
    return editor.collected_sql


def test_the_index_migration_runs_outside_a_transaction_and_holds_only_indexes():
    audit = import_module(f'apps.orders.migrations.{AUDIT_MIGRATION}').Migration
    migration = index_migration.Migration

    assert migration.atomic is False
    assert [type(op) for op in migration.operations] == [
        index_migration.AddIndexWithoutBlockingWrites
    ] * 3
    assert [op.index.name for op in migration.operations] == list(INDEX_NAMES)
    assert not any(isinstance(op, migrations.AddIndex) for op in audit.operations)
    assert {index.name for index in Order._meta.indexes} == set(INDEX_NAMES)


# The SQLite schema editor refuses to run inside the test case's transaction.
@pytest.mark.django_db(transaction=True)
def test_a_new_index_is_built_concurrently_only_on_postgresql():
    operation = index_migration.AddIndexWithoutBlockingWrites(
        model_name='order',
        index=models.Index(fields=['paid_at'], name='order_paid_at_probe_idx'),
    )

    sql = '\n'.join(collected_sql(operation))

    assert 'order_paid_at_probe_idx' in sql
    if connection.vendor == 'postgresql':
        assert 'CREATE INDEX CONCURRENTLY' in sql
    else:
        assert 'CONCURRENTLY' not in sql


# The SQLite schema editor refuses to run inside the test case's transaction.
@pytest.mark.django_db(transaction=True)
def test_rerunning_against_existing_valid_indexes_changes_nothing():
    # A database that applied an earlier draft of 0013 already has them.
    for operation in index_migration.Migration.operations:
        assert collected_sql(operation) == []


@pytest.mark.django_db(transaction=True)
def test_an_invalid_index_left_by_an_interrupted_build_is_rebuilt():
    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL concurrent index builds required')
    operation = index_migration.Migration.operations[2]
    before, after = project_states(operation)
    with connection.cursor() as cursor:
        # What a cancelled CREATE INDEX CONCURRENTLY leaves behind.
        cursor.execute(
            'UPDATE pg_catalog.pg_index SET indisvalid = false '
            "WHERE indexrelid = 'order_updated_at_idx'::regclass"
        )

    with connection.schema_editor(atomic=False) as editor:
        assert index_migration._postgresql_index_is_valid(editor, 'order_updated_at_idx') is False
        operation.database_forwards('orders', editor, before, after)
        assert index_migration._postgresql_index_is_valid(editor, 'order_updated_at_idx') is True
