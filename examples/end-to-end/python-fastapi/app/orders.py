"""Which user each payment reference belongs to, and that its order was given. In memory here; a table in your app."""

from typing import Dict


class PaidOrders:
    """The sample has no orders, so the first user to confirm a reference owns it. In your app: your ``orders``
    table. Look the order up by the reference, check that it is the signed-in user's and that the amount and currency
    the gateway confirms are the order's, and mark it fulfilled in the same transaction (a unique key on the reference
    makes "once" hold when two requests race)."""

    def __init__(self) -> None:
        self._user_by_reference: Dict[str, str] = {}

    def claim(self, reference: str, user_id: str) -> str:
        """``"new"`` the first time, ``"given"`` when this user's order was already given, ``"not_yours"`` for
        another user's reference."""
        owner = self._user_by_reference.get(reference)
        if owner is None:
            self._user_by_reference[reference] = user_id
            return "new"
        return "given" if owner == user_id else "not_yours"
