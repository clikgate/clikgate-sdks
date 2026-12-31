"""A rich push from your own server: the rich part of a push send request, and what the push carries for the app's
rich push add-on."""

from __future__ import annotations

import re
from typing import Any, Callable, Dict, List, Mapping, Optional, Tuple, Union

from ._types import Message, RichPush

_DESIGN = re.compile("iam_[0-9A-Za-z]{26}")
_GROUP = re.compile("pug_[0-9A-Za-z]{26}")
_TEMPLATE = re.compile("[a-z][a-z_]{0,39}")
_VARIANT = re.compile("[a-e]")
_DIGITS = re.compile("[0-9]{1,15}")
#: The values that are whole numbers, with their ranges, and those that are texts
_NUMBERS: Dict[str, Tuple[int, int]] = {"ends_at": (0, 253_402_300_799), "progress": (0, 100)}
_TEXTS = ("reward_amount", "campaign_name", "first_name_of_referrer", "partner_display_name")
MAX_VALUES_BYTES = 512


def _whole(value: Any, low: int, high: int) -> Optional[int]:
    return value if isinstance(value, int) and not isinstance(value, bool) and low <= value <= high else None


def _text(given: Mapping[str, Any], name: str, shape: re.Pattern[str]) -> Optional[str]:
    value = given.get(name)
    return value if isinstance(value, str) and shape.fullmatch(value) else None


def read_rich(value: Any, fill: Callable[[str], str]) -> Optional[RichPush]:
    """The rich part of a push, its values filled (``fill`` fills one template, format line); None when there is none or
    one field can't be read: the plain push is sent then, as by an SDK that doesn't know it."""
    if not isinstance(value, dict):
        return None
    design_id, group, template = _text(value, "design_id", _DESIGN), _text(value, "group", _GROUP), _text(value, "template", _TEMPLATE)
    version = _whole(value.get("version"), 1, 2**53)
    android_data, variant, expires_at = value.get("android_data"), value.get("variant"), value.get("expires_at")
    fixed, items = value.get("fixed_values"), value.get("values")
    if design_id is None or group is None or template is None or version is None or not isinstance(android_data, bool):
        return None
    if not (variant is None or (isinstance(variant, str) and _VARIANT.fullmatch(variant))):
        return None
    if expires_at is not None and _whole(expires_at, 0, 253_402_300_799) is None:
        return None
    if not (fixed is None or isinstance(fixed, dict)) or not (items is None or isinstance(items, list)):
        return None
    values: Dict[str, Union[int, str]] = {}
    for known, (low, high) in _NUMBERS.items():
        number = _whole((fixed or {}).get(known), low, high)
        if number is not None:
            values[known] = number
    for item in items or []:
        if not isinstance(item, dict):
            continue
        name, kind, template_text = item.get("name"), item.get("kind"), item.get("template")
        if not isinstance(name, str) or not name or kind not in ("number", "text") or not isinstance(template_text, str):
            continue
        if not template_text or len(template_text) > 200:
            continue
        filled = fill(template_text)
        if name in _NUMBERS:
            low, high = _NUMBERS[name]
            if _DIGITS.fullmatch(filled) and low <= int(filled) <= high:
                values[name] = int(filled)
        elif name in _TEXTS and filled:
            values[name] = filled
    if len(values_json(values).encode("utf-8")) > MAX_VALUES_BYTES:
        values = {}
    return RichPush(
        design_id=design_id,
        version=version,
        variant=variant,
        group=group,
        template=template,
        android_data=android_data,
        values=dict(sorted(values.items())),
        expires_at=expires_at,
    )


def _quoted(text: str) -> str:
    return '"' + text.replace("\\", "\\\\").replace('"', '\\"') + '"'


def values_json(values: Mapping[str, Union[int, str]]) -> str:
    """``cg_x``: the names in order, no spaces, a text with only ``\\`` and ``"`` escaped."""
    parts: List[str] = []
    for name in sorted(values):
        value = values[name]
        parts.append(f"{_quoted(name)}:{_quoted(value) if isinstance(value, str) else str(int(value))}")
    return "{" + ",".join(parts) + "}"


def rich_push_data(message: Message) -> Optional[Dict[str, Any]]:
    """What a push of your own sender carries for the app's rich push add-on; None when the message isn't a rich push.

    ``data`` goes into the push's data (FCM, and Android's); ``data_only`` says whether Android gets a data message
    (every Android device of the person can draw the design) or the plain alert; ``apns`` holds the keys to add to an
    APNs payload's ``aps`` and its ``cg`` object; ``collapse_id`` is the APNs collapse ID and ``expires_at`` the end of
    the design (Unix seconds, or None). The connectors ``fcm`` and ``apns`` use it themselves::

        rich = clikgate.rich_push_data(message)
        if rich is not None:
            data.update(rich["data"])
    """
    push = getattr(message, "push", None)
    rich = getattr(push, "rich", None)
    if push is None or not isinstance(rich, RichPush):
        return None
    cg: Dict[str, Any] = {"t": "rp", "d": message.id, "m": rich.design_id, "v": rich.version}
    if rich.variant:
        cg["a"] = rich.variant
    cg["g"] = rich.group
    if push.deep_link:
        cg["l"] = push.deep_link
    if rich.values:
        cg["x"] = dict(rich.values)
    if rich.expires_at:
        cg["e"] = rich.expires_at
    data = {f"cg_{key}": values_json(value) if key == "x" else str(value) for key, value in cg.items()}
    data.update(cg_ft=push.title, cg_fb=push.body)
    return {
        "data": data,
        "data_only": rich.android_data,
        "apns": {"aps": {"mutable-content": 1, "category": f"cg_rp_{rich.template}", "thread-id": rich.group}, "cg": cg},
        "collapse_id": rich.group,
        "expires_at": rich.expires_at,
    }
