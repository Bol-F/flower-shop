"""Phone numbers that customers type at checkout."""

import re

# Spaces, brackets, dots and the dashes people type or paste between digits.
_SEPARATORS = re.compile(r'[\s().\-\u2010-\u2015]+')
_UZBEK_LOCAL = re.compile(r'[2-9][0-9]{8}')
_UZBEK_PREFIX = '998'
_UZBEK_LENGTH = len('+998901234567')
_INTERNATIONAL = re.compile(r'\+[1-9][0-9]{7,14}')


def normalize_phone(value: str) -> str | None:
    """Return the number as ``+<country code><digits>``, or None if nobody could call it.

    Uzbek numbers may leave out the plus or the country code, as they are
    written locally. Buyers also send flowers from abroad, so any other country
    is accepted when its code is given.
    """
    number = _SEPARATORS.sub('', value)
    if number.startswith('00'):
        number = f'+{number[2:]}'
    elif _UZBEK_LOCAL.fullmatch(number):
        number = f'+{_UZBEK_PREFIX}{number}'
    elif number.startswith(_UZBEK_PREFIX):
        number = f'+{number}'
    if number.startswith(f'+{_UZBEK_PREFIX}') and len(number) != _UZBEK_LENGTH:
        return None
    return number if _INTERNATIONAL.fullmatch(number) else None
