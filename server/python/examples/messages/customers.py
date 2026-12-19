"""Your own storage (a database in real life). Clikgate knows the IDs only."""

from __future__ import annotations

from typing import List, NamedTuple, Optional


class Customer(NamedTuple):
    first_name: str
    email: str
    phone: str
    device_tokens: List[str]


_CUSTOMERS = {"user_8841": Customer("Ada", "ada@shop.example", "+2348030000000", ["a-device-token"])}


def find(customer_id: str) -> Optional[Customer]:
    return _CUSTOMERS.get(customer_id)


def forget_device(customer_id: str, token: str) -> None:
    customer = find(customer_id)
    if customer is not None and token in customer.device_tokens:
        customer.device_tokens.remove(token)
