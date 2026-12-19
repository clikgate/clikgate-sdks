"""Your own storage (a database in real life). Clikgate knows the IDs only."""

from __future__ import annotations

from typing import NamedTuple, Optional


class Customer(NamedTuple):
    first_name: str
    email: str
    phone: str


_CUSTOMERS = {"user_8841": Customer("Ada", "ada@shop.example", "+2348030000000")}


def find(customer_id: str) -> Optional[Customer]:
    return _CUSTOMERS.get(customer_id)
