import pytest

from apps.common.phone import normalize_phone


@pytest.mark.parametrize(
    ('typed', 'stored'),
    [
        ('+998901234567', '+998901234567'),
        ('+998 (90) 123-45-67', '+998901234567'),
        ('998901234567', '+998901234567'),
        ('90 123 45 67', '+998901234567'),
        ('90\u2013123\u201345\u201367', '+998901234567'),
        ('+7 901 123-45-67', '+79011234567'),
        ('00 49 30 123456', '+4930123456'),
    ],
)
def test_callable_numbers_are_stored_in_one_format(typed, stored):
    assert normalize_phone(typed) == stored


@pytest.mark.parametrize(
    'typed',
    [
        '',
        '+',
        'hello',
        '12345',
        '+99890123456',
        '+9989012345678',
        '8 901 123 45 67',
        '+998901234567 ext 5',
        '\u0669\u0660\u0661\u0662\u0663\u0664\u0665\u0666\u0667',
    ],
)
def test_numbers_nobody_could_call_are_refused(typed):
    assert normalize_phone(typed) is None
