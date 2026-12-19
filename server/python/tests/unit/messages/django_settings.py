"""The same Django settings as the add-on tests, so that either can run first."""

from __future__ import annotations


def configure() -> None:
    import django
    from django.conf import settings

    if not settings.configured:
        settings.configure(
            DEBUG=True,
            ALLOWED_HOSTS=["*"],
            ROOT_URLCONF="tests.unit.test_addons",
            MIDDLEWARE=["clikgate.django.ClikgateMiddleware"],
            CLIKGATE={"api_key": "cg_test_django000", "shutdown_hooks": False, "private_mode": False},
        )
        django.setup()
