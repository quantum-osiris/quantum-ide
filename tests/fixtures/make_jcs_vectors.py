"""Rebuild using Python 3.12 and rfc8785==0.1.4. Strict input checks precede encoding."""

import hashlib
import json

import rfc8785

assert rfc8785.__version__ == "0.1.4"
nums = [
    -0.0,
    0,
    1,
    -1,
    5e-324,
    -5e-324,
    2.2250738585072014e-308,
    1e-7,
    1e-6,
    1e20,
    1e21,
    1.7976931348623157e308,
    -1.7976931348623157e308,
    333333333.33333329,
    4.50,
    0.002,
    1e-27,
    9007199254740991,
    -9007199254740991,
    1.0000000000000002,
]
strings = [
    "",
    '"',
    "\n\t\b\f\r",
    "\\",
    "/",
    "Ω",
    "λ",
    "Ã",
    "é",
    "e\u0301",
    "\u0000",
    "\u001f",
    "\u2028",
    "\u2029",
    "𝄞",
    "\U00010000",
    "\ue000",
    "中",
    "مرحبا",
    "क",
]
raw = []
for i, (n, s) in enumerate(zip(nums, strings, strict=True)):
    for family, v in [
        ("num", n),
        ("text", s),
        ("sort", {"\ue000": s, "\U00010000": n, "key": i}),
        ("nested", {"z": [None, True, False, {"s": s, "n": n}], "a": []}),
        ("objects", [{"__proto__": s, "constructor": n}, {"": i, "a": s}, n]),
    ]:
        raw.append((family + str(i), json.dumps(v, ensure_ascii=True, allow_nan=False)))
invalid = [
    '{"a":1,"a":2}',
    r'{"a":{"b":2,"\u0062":3}}',
    r'"\ud800"',
    r'"\udfff"',
    r'{"\udf01":0}',
    "[1,]",
    "01",
    "true null",
    "1e999",
    "NaN",
    "Infinity",
    "-Infinity",
]


def unique(pairs):
    if len(dict(pairs)) != len(pairs):
        raise ValueError()
    return dict(pairs)


def reject(*args):
    raise ValueError()


def canon(s):
    return rfc8785.dumps(json.loads(s, object_pairs_hook=unique, parse_constant=reject))


result = []
for name, s in raw:
    b = canon(s)
    result.append(
        dict(name=name, raw=s, utf8=b.hex(), sha256=hashlib.sha256(b).hexdigest())
    )
for s in invalid:
    try:
        canon(s)
    except (ValueError, UnicodeError):
        continue
    raise RuntimeError(s)
assert len(result) == 100
print(json.dumps(dict(valid=result, invalid=invalid), indent=2))
