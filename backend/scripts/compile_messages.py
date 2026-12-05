"""Compile backend/locale/**/django.po into .mo files without GNU gettext.

Django's `compilemessages` needs msgfmt, which isn't always installed
(notably on Windows). This is a small pure-Python stand-in for msgfmt. It
supports msgctxt, msgid_plural / msgstr[N], C string escapes and multi-line
strings, and skips fuzzy, obsolete (#~) and untranslated entries as msgfmt
does. Python-format entries are checked so that every placeholder in a
translation exists in its source string.

Usage:
    python scripts/compile_messages.py                  # compile every catalog
    python scripts/compile_messages.py compile FILE.po  # compile the given catalogs
    python scripts/compile_messages.py check [FILE.po]  # parse and validate only

tests/test_backend_translations.py fails when a tracked .mo is stale.
"""

import array
import re
import struct
import sys
from dataclasses import dataclass, field
from pathlib import Path

MO_MAGIC = 0x950412DE
CONTEXT_SEPARATOR = '\x04'

_SIMPLE_ESCAPES = {
    'n': b'\n',
    't': b'\t',
    'r': b'\r',
    'a': b'\a',
    'b': b'\b',
    'f': b'\f',
    'v': b'\v',
    '\\': b'\\',
    '"': b'"',
    "'": b"'",
    '?': b'?',
}


class PoError(ValueError):
    pass


def unescape(literal: str, where: str) -> str:
    """Decode one quoted C string literal from a .po file (without its quotes)."""
    out = bytearray()
    i = 0
    n = len(literal)
    while i < n:
        ch = literal[i]
        if ch == '"':
            raise PoError(f'{where}: unescaped quote inside a string')
        if ch != '\\':
            out += ch.encode('utf-8')
            i += 1
            continue
        i += 1
        if i >= n:
            raise PoError(f'{where}: string ends with a backslash')
        esc = literal[i]
        if esc in _SIMPLE_ESCAPES:
            out += _SIMPLE_ESCAPES[esc]
            i += 1
        elif esc in '01234567':
            j = i
            while j < n and j < i + 3 and literal[j] in '01234567':
                j += 1
            out.append(int(literal[i:j], 8) & 0xFF)
            i = j
        elif esc == 'x':
            j = i + 1
            while j < n and literal[j] in '0123456789abcdefABCDEF':
                j += 1
            if j == i + 1:
                raise PoError(f'{where}: \\x without hex digits')
            out.append(int(literal[i + 1 : j], 16) & 0xFF)
            i = j
        else:
            raise PoError(f'{where}: unknown escape \\{esc}')
    try:
        return out.decode('utf-8')
    except UnicodeDecodeError as exc:
        raise PoError(f'{where}: invalid UTF-8 ({exc})') from exc


@dataclass
class Entry:
    msgid: str = ''
    msgctxt: str | None = None
    msgid_plural: str | None = None
    msgstr: str = ''
    msgstr_plural: dict[int, str] = field(default_factory=dict)
    flags: set[str] = field(default_factory=set)
    obsolete: bool = False
    line: int = 0

    @property
    def fuzzy(self) -> bool:
        return 'fuzzy' in self.flags

    @property
    def translated(self) -> bool:
        if self.fuzzy or self.obsolete:
            return False
        if self.msgid_plural is not None:
            return bool(self.msgstr_plural) and all(self.msgstr_plural.values())
        return bool(self.msgstr)


_KEYWORD = re.compile(r'^(msgctxt|msgid_plural|msgid|msgstr\[(\d+)\]|msgstr)\s+"(.*)"\s*$')
_CONTINUATION = re.compile(r'^"(.*)"\s*$')


def parse_po(path) -> list[Entry]:
    path = Path(path)
    text = path.read_text(encoding='utf-8')
    if text.startswith('﻿'):
        text = text[1:]
    entries: list[Entry] = []
    current: Entry | None = None
    pending_flags: set[str] = set()
    target = None  # (attribute, plural index)
    seen_keywords: set[str] = set()

    def finish():
        nonlocal current, target, seen_keywords
        if current is not None:
            if 'msgid' not in seen_keywords:
                raise PoError(f'{path}:{current.line}: entry without msgid')
            if current.msgid_plural is None and 'msgstr' not in seen_keywords:
                raise PoError(f'{path}:{current.line}: msgid without msgstr')
            if current.msgid_plural is not None and not current.msgstr_plural:
                raise PoError(f'{path}:{current.line}: msgid_plural without msgstr[N]')
            entries.append(current)
        current = None
        target = None
        seen_keywords = set()

    for lineno, raw in enumerate(text.splitlines(), start=1):
        line = raw.strip()
        obsolete = False
        if line.startswith('#~'):
            obsolete = True
            line = line[2:].strip()
            if not line:
                continue
        elif line.startswith('#'):
            if line.startswith('#,'):
                if current is not None and seen_keywords & {'msgstr', 'msgstr[]'}:
                    finish()
                pending_flags |= {f.strip() for f in line[2:].split(',') if f.strip()}
            elif current is not None and seen_keywords & {'msgstr', 'msgstr[]'}:
                finish()
            continue
        if not line:
            if current is not None and seen_keywords & {'msgstr', 'msgstr[]'}:
                finish()
            continue
        where = f'{path}:{lineno}'
        match = _KEYWORD.match(line)
        if match:
            keyword, index, body = match.groups()
            value = unescape(body, where)
            base = 'msgstr[]' if index is not None else keyword
            starts_entry = keyword in ('msgctxt', 'msgid')
            if (
                starts_entry
                and current is not None
                and (
                    seen_keywords & {'msgstr', 'msgstr[]'}
                    or keyword in seen_keywords
                    or (keyword == 'msgctxt' and 'msgid' in seen_keywords)
                )
            ):
                finish()
            if current is None:
                if not starts_entry:
                    raise PoError(f'{where}: {keyword} before msgid')
                current = Entry(line=lineno, flags=pending_flags, obsolete=obsolete)
                pending_flags = set()
            if base in seen_keywords and base != 'msgstr[]':
                raise PoError(f'{where}: duplicate {keyword}')
            seen_keywords.add(base)
            if keyword == 'msgctxt':
                current.msgctxt = value
                target = ('msgctxt', None)
            elif keyword == 'msgid':
                current.msgid = value
                target = ('msgid', None)
            elif keyword == 'msgid_plural':
                current.msgid_plural = value
                target = ('msgid_plural', None)
            elif index is not None:
                idx = int(index)
                if idx in current.msgstr_plural:
                    raise PoError(f'{where}: duplicate msgstr[{idx}]')
                current.msgstr_plural[idx] = value
                target = ('msgstr_plural', idx)
            else:
                current.msgstr = value
                target = ('msgstr', None)
            continue
        match = _CONTINUATION.match(line)
        if match and current is not None and target is not None:
            value = unescape(match.group(1), where)
            attr, idx = target
            if attr == 'msgstr_plural':
                current.msgstr_plural[idx] += value
            else:
                setattr(current, attr, getattr(current, attr) + value)
            continue
        raise PoError(f'{where}: cannot parse line {raw!r}')
    finish()
    _check_duplicates(path, entries)
    return entries


def _check_duplicates(path, entries):
    seen = {}
    for entry in entries:
        if entry.obsolete:
            continue
        key = (entry.msgctxt, entry.msgid)
        if key in seen:
            raise PoError(
                f'{path}:{entry.line}: duplicate message {entry.msgid!r} '
                f'(first at line {seen[key]})'
            )
        seen[key] = entry.line


_PLACEHOLDER = re.compile(
    r'%(?:\((?P<name>[^)]+)\))?[#0\- +]*(?:\d+|\*)?(?:\.\d+)?[hlL]?(?P<conv>[diouxXeEfFgGcrsa%])'
)


def placeholders(text: str):
    names = set()
    positional = 0
    for match in _PLACEHOLDER.finditer(text):
        if match.group('conv') == '%':
            continue
        if match.group('name'):
            names.add(match.group('name'))
        else:
            positional += 1
    return names, positional


def validate(path, entries):
    problems = []
    for entry in entries:
        if not entry.translated or 'python-format' not in entry.flags:
            continue
        source_names, source_positional = placeholders(entry.msgid)
        if entry.msgid_plural is not None:
            plural_names, _ = placeholders(entry.msgid_plural)
            source_names |= plural_names
            translations = entry.msgstr_plural.values()
        else:
            translations = [entry.msgstr]
        for translation in translations:
            names, positional = placeholders(translation)
            if names - source_names:
                problems.append(
                    f'{path}:{entry.line}: unknown placeholder(s) {sorted(names - source_names)} '
                    f'in translation of {entry.msgid!r}'
                )
            if positional != source_positional and entry.msgid_plural is None:
                problems.append(
                    f'{path}:{entry.line}: positional placeholder count differs in {entry.msgid!r}'
                )
            if entry.msgid_plural is None and names != source_names:
                problems.append(
                    f'{path}:{entry.line}: placeholders {sorted(source_names - names)} missing '
                    f'from translation of {entry.msgid!r}'
                )
    return problems


def mo_catalog(entries) -> dict[str, str]:
    catalog = {}
    for entry in entries:
        if not entry.translated:
            continue
        key = entry.msgid
        if entry.msgid_plural is not None:
            key = f'{key}\x00{entry.msgid_plural}'
            count = max(entry.msgstr_plural) + 1
            if sorted(entry.msgstr_plural) != list(range(count)):
                raise PoError(f'msgstr[N] indexes are not contiguous for {entry.msgid!r}')
            value = '\x00'.join(entry.msgstr_plural[i] for i in range(count))
        else:
            value = entry.msgstr
        if entry.msgctxt is not None:
            key = f'{entry.msgctxt}{CONTEXT_SEPARATOR}{key}'
        catalog[key] = value
    return catalog


def mo_bytes(catalog: dict[str, str]) -> bytes:
    items = sorted((k.encode('utf-8'), v.encode('utf-8')) for k, v in catalog.items())
    count = len(items)
    key_table_offset = 7 * 4
    value_table_offset = key_table_offset + count * 8
    data_offset = value_table_offset + count * 8
    ids = bytearray()
    strs = bytearray()
    key_index = []
    value_index = []
    for key, value in items:
        key_index.append((len(key), len(ids)))
        ids += key + b'\x00'
        value_index.append((len(value), len(strs)))
        strs += value + b'\x00'
    table = array.array('I')
    for length, offset in key_index:
        table.extend((length, data_offset + offset))
    for length, offset in value_index:
        table.extend((length, data_offset + len(ids) + offset))
    if sys.byteorder != 'little':
        table.byteswap()
    header = struct.pack(
        '<7I',
        MO_MAGIC,
        0,  # revision
        count,
        key_table_offset,
        value_table_offset,
        0,  # hash table size (none; readers fall back to binary search)
        data_offset,  # hash table offset
    )
    return header + table.tobytes() + bytes(ids) + bytes(strs)


def compile_po(po_path) -> tuple[Path, int]:
    po_path = Path(po_path)
    entries = parse_po(po_path)
    problems = validate(po_path, entries)
    if problems:
        raise PoError('\n'.join(problems))
    catalog = mo_catalog(entries)
    if '' not in catalog:
        raise PoError(f'{po_path}: missing header entry')
    mo_path = po_path.with_suffix('.mo')
    mo_path.write_bytes(mo_bytes(catalog))
    return mo_path, len(catalog) - 1


LOCALE_DIR = Path(__file__).resolve().parent.parent / 'locale'


def main(argv):
    command = argv[1] if len(argv) > 1 else 'compile'
    if command not in ('compile', 'check'):
        print(__doc__)
        return 2
    names = argv[2:] or sorted(str(path) for path in LOCALE_DIR.glob('*/LC_MESSAGES/*.po'))
    if not names:
        print(f'No .po files found under {LOCALE_DIR}', file=sys.stderr)
        return 1
    status = 0
    for name in names:
        try:
            if command == 'compile':
                mo_path, count = compile_po(name)
                print(f'{name} -> {mo_path.name} ({count} messages)')
            else:
                entries = parse_po(name)
                problems = validate(name, entries)
                for problem in problems:
                    print(problem)
                status |= bool(problems)
                translated = sum(1 for e in entries if e.translated and e.msgid)
                print(f'{name}: {translated} translated, {len(entries)} entries')
        except PoError as exc:
            print(f'error: {exc}', file=sys.stderr)
            status = 1
    return status


if __name__ == '__main__':
    sys.exit(main(sys.argv))
